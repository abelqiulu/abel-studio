import crypto from 'node:crypto'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ProjectStore } from '../core/project-store.js'
import { VideoPipeline } from '../core/pipeline.js'
import { EdgeTTSProvider } from '../providers/edge-tts.js'
import { EpisodeState, ReviewChannel, ReviewDecision, ReviewRequest, STAGE_LABELS, StageName } from '../core/types.js'

export interface VideoStudioEvent {
  type: 'stage_submitted' | 'review_decided' | 'workspace_updated' | 'pipeline_updated'
  cwd?: string | undefined
  projectId?: string | undefined
  episodeId?: string | undefined
  stage?: string | undefined
  summary?: string | undefined
  at: string
}

/** Fast 44-byte PCM WAV duration reader (no external process). */
function readWavDurationSec(filePath: string): number | undefined {
  try {
    if (!fs.existsSync(filePath)) return undefined
    const fd = fs.openSync(filePath, 'r')
    const buf = Buffer.alloc(44)
    const bytesRead = fs.readSync(fd, buf, 0, 44, 0)
    fs.closeSync(fd)
    if (bytesRead < 44) return undefined
    if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE') return undefined
    const byteRate = buf.readUInt32LE(28)
    if (!byteRate) return undefined
    const stat = fs.statSync(filePath)
    const dataBytes = Math.max(0, stat.size - 44)
    return Number((dataBytes / byteRate).toFixed(2))
  } catch {
    return undefined
  }
}

/** Enrich shots with audio vs video duration metadata from timing.json / audio/*.wav / dialogue.json. */
function enrichEpisodeShots(ep: EpisodeState): EpisodeState {
  if (!ep.shots || ep.shots.length === 0) return ep
  let timings: number[] | null = null
  let dialogue: Array<[string, string]> | null = null
  try {
    const timingPath = path.join(ep.episodeDir, 'timing.json')
    if (fs.existsSync(timingPath)) {
      const parsed = JSON.parse(fs.readFileSync(timingPath, 'utf8'))
      if (Array.isArray(parsed)) timings = parsed.map(n => Number(n) || 0)
    }
  } catch { /* ignore */ }
  try {
    const dialoguePath = path.join(ep.episodeDir, 'dialogue.json')
    if (fs.existsSync(dialoguePath)) {
      const parsed = JSON.parse(fs.readFileSync(dialoguePath, 'utf8'))
      if (Array.isArray(parsed)) dialogue = parsed as Array<[string, string]>
    }
  } catch { /* ignore */ }

  const enrichedShots = ep.shots.map((shot) => {
    let audioSec = shot.audioDurationSec
    let estimated = Boolean(shot.audioDurationEstimated)
    const indices = Array.isArray(shot.sceneIndices) ? shot.sceneIndices : []

    if (audioSec === undefined && indices.length > 0) {
      if (timings) {
        const frames = indices.reduce((acc, idx) => acc + (timings?.[idx] || 0), 0)
        if (frames > 0) {
          audioSec = Number((frames / 30).toFixed(2))
          estimated = false
        }
      }
      if (audioSec === undefined) {
        let wavSum = 0
        let wavHits = 0
        for (const idx of indices) {
          const d = readWavDurationSec(path.join(ep.episodeDir, 'audio', `${idx}.wav`))
          if (d !== undefined) {
            wavSum += d
            wavHits += 1
          }
        }
        if (wavHits > 0) {
          audioSec = Number(wavSum.toFixed(2))
          estimated = false
        }
      }
      if (audioSec === undefined && dialogue) {
        const chars = indices.reduce((acc, idx) => {
          const line = dialogue?.[idx]
          return acc + (line && typeof line[1] === 'string' ? line[1].replace(/\s+/g, '').length : 0)
        }, 0)
        if (chars > 0) {
          audioSec = Number((chars / 4.2).toFixed(2))
          estimated = true
        }
      }
    }

    let narrationPreview = shot.narrationPreview
    if (!narrationPreview && dialogue && indices.length > 0) {
      narrationPreview = indices
        .map((idx) => {
          const line = dialogue?.[idx]
          return line ? `${line[0]}：${line[1]}` : ''
        })
        .filter(Boolean)
        .join(' / ')
        .slice(0, 120)
    }

    return {
      ...shot,
      audioDurationSec: audioSec,
      audioDurationEstimated: estimated,
      videoDurationSec: shot.videoDurationSec ?? shot.durationSec,
      narrationPreview,
    }
  })

  return { ...ep, shots: enrichedShots }
}

const MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.wav': 'audio/wav',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c] || c))
}

export class LocalWebReviewer implements ReviewChannel {
  readonly id = 'local-web'
  private server: http.Server | null = null
  private latestRequests = new Map<string, ReviewRequest>()
  private sseClients = new Set<http.ServerResponse>()
  private heartbeatTimer: NodeJS.Timeout | null = null

  constructor(
    private readonly store: ProjectStore,
    private readonly getPipeline: () => VideoPipeline,
    private readonly port: number = 3880,
    private readonly onContextChanged?: () => void,
  ) {}

  broadcast(event: VideoStudioEvent): void {
    const payload = `data: ${JSON.stringify(event)}\n\n`
    for (const client of this.sseClients) {
      try {
        client.write(payload)
      } catch {
        this.sseClients.delete(client)
      }
    }
  }

  async notifyGate(request: ReviewRequest): Promise<{ ok: boolean; detail?: string }> {
    this.latestRequests.set(`${request.projectId}/${request.episodeId}`, request)
    this.broadcast({
      type: 'stage_submitted',
      projectId: request.projectId,
      episodeId: request.episodeId,
      stage: request.stage,
      summary: request.summary,
      at: new Date().toISOString(),
    })
    return { ok: true, detail: `Review ready at ${request.reviewUrl}` }
  }

  start(): Promise<void> {
    if (this.server) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const srv = http.createServer((req, res) => {
        void this.handleRequest(req, res)
      })
      srv.once('error', (err) => {
        this.server = null
        reject(err)
      })
      srv.listen(this.port, '127.0.0.1', () => {
        this.server = srv
        this.heartbeatTimer = setInterval(() => {
          for (const client of this.sseClients) {
            try {
              client.write(': ping\n\n')
            } catch {
              this.sseClients.delete(client)
            }
          }
        }, 25000)
        resolve()
      })
    })
  }

  stop(): Promise<void> {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
    }
    for (const client of this.sseClients) {
      try {
        client.end()
      } catch { /* ignore */ }
    }
    this.sseClients.clear()
    if (!this.server) return Promise.resolve()
    const srv = this.server
    this.server = null
    return new Promise(resolve => srv.close(() => resolve()))
  }

  private async handleRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const url = new URL(req.url || '/', `http://127.0.0.1:${this.port}`)

    // CORS headers so DSH native frontend (127.0.0.1:3080) can call the workspace context API directly
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT, OPTIONS')
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Range')
    res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, Content-Length')
    if (req.method === 'OPTIONS') {
      res.writeHead(204).end()
      return
    }

    const sendJson = (code: number, data: unknown) => {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(data))
    }

    // 0a. Real-time Server-Sent Events stream for Video Studio auto-refresh & pending-review alerts
    if (url.pathname === '/api/events' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'Access-Control-Allow-Origin': '*',
      })
      res.write(': connected\n\n')
      this.sseClients.add(res)
      req.on('close', () => {
        this.sseClients.delete(res)
      })
      return
    }

    // 0. Batch check which workspace directories are initialized video projects
    if (url.pathname === '/api/workspaces/check' && req.method === 'POST') {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      try {
        const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
        const cwds: string[] = Array.isArray(body.cwds) ? body.cwds.filter((c: unknown): c is string => typeof c === 'string') : []
        const videoCwds = cwds.filter(cwd => this.store.hasWorkspaceProject(cwd))
        sendJson(200, { videoCwds })
      } catch (err) {
        sendJson(400, { error: String(err) })
      }
      return
    }

    // 0. Workspace-bound Global Context API: GET/PUT /api/workspace?cwd=/abs/dir
    if (url.pathname === '/api/workspace') {
      const cwd = url.searchParams.get('cwd') || ''
      if (!cwd) {
        sendJson(400, { error: 'Missing cwd query parameter' })
        return
      }
      if (req.method === 'GET') {
        try {
          if (!this.store.hasWorkspaceProject(cwd)) {
            sendJson(200, { initialized: false, cwd })
            return
          }
          const context = this.store.hydrateContext(cwd)
          const episodes = this.store.listEpisodes(cwd).map(enrichEpisodeShots)
          sendJson(200, { initialized: true, cwd, context, episodes })
        } catch (err) {
          sendJson(500, { error: String(err) })
        }
        return
      }
      if (req.method === 'PUT') {
        const chunks: Buffer[] = []
        for await (const chunk of req) chunks.push(chunk as Buffer)
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          const saved = this.store.saveProject({ ...body, modelsConfigured: true, workspaceDir: cwd }, cwd)
          this.onContextChanged?.()
          this.broadcast({ type: 'workspace_updated', cwd, projectId: saved.id, at: new Date().toISOString() })
          sendJson(200, { ok: true, config: saved })
        } catch (err) {
          sendJson(400, { error: String(err) })
        }
        return
      }
    }

    if (url.pathname === '/api/workspace/unmark' && req.method === 'POST') {
      const cwd = url.searchParams.get('cwd') || ''
      if (!cwd) {
        sendJson(400, { error: 'Missing cwd' })
        return
      }
      try {
        const unmarked = this.store.unmarkWorkspaceProject(cwd)
        this.onContextChanged?.()
        sendJson(200, { ok: true, unmarked })
      } catch (err) {
        sendJson(500, { error: String(err) })
      }
      return
    }

    if (url.pathname === '/api/workspace/init' && req.method === 'POST') {
      const cwd = url.searchParams.get('cwd') || ''
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
      if (!cwd) {
        sendJson(400, { error: 'Missing cwd' })
        return
      }
      try {
        const result = this.store.initWorkspaceProject(cwd, body)
        this.onContextChanged?.()
        this.broadcast({
          type: 'workspace_updated',
          cwd,
          projectId: result.config.id,
          episodeId: result.initialEpisode.episodeId,
          at: new Date().toISOString(),
        })
        sendJson(200, { ok: true, needsModelSetup: result.config.modelsConfigured === false, ...result })
      } catch (err) {
        sendJson(500, { error: String(err) })
      }
      return
    }

    if (url.pathname === '/api/workspace/episode/init' && req.method === 'POST') {
      const cwd = url.searchParams.get('cwd') || ''
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
      if (!cwd || !body.episodeId) {
        sendJson(400, { error: 'Missing cwd or episodeId' })
        return
      }
      const state = this.store.loadOrCreateEpisode(cwd, String(body.episodeId), typeof body.title === 'string' ? body.title : undefined)
      this.onContextChanged?.()
      sendJson(200, { ok: true, state })
      return
    }

    // Legacy project-ID API
    if (url.pathname === '/api/projects' && req.method === 'GET') {
      sendJson(200, { projects: this.store.listProjects() })
      return
    }

    const projMatch = url.pathname.match(/^\/api\/project\/([^/]+)$/)
    if (projMatch && projMatch[1]) {
      const pid = decodeURIComponent(projMatch[1])
      if (req.method === 'GET') {
        try {
          const context = this.store.hydrateContext(pid)
          const episodes = this.store.listEpisodes(pid)
          sendJson(200, { context, episodes })
        } catch (err) {
          sendJson(404, { error: String(err) })
        }
        return
      }
      if (req.method === 'PUT') {
        const chunks: Buffer[] = []
        for await (const chunk of req) chunks.push(chunk as Buffer)
        try {
          const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
          const saved = this.store.saveProject({ ...body, id: pid })
          this.onContextChanged?.()
          sendJson(200, { ok: true, config: saved })
        } catch (err) {
          sendJson(400, { error: String(err) })
        }
        return
      }
    }

    const epInitMatch = url.pathname.match(/^\/api\/episode\/([^/]+)\/([^/]+)\/init$/)
    if (epInitMatch && epInitMatch[1] && epInitMatch[2] && req.method === 'POST') {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}
      const state = this.store.loadOrCreateEpisode(
        decodeURIComponent(epInitMatch[1]),
        decodeURIComponent(epInitMatch[2]),
        typeof body.title === 'string' ? body.title : undefined,
      )
      this.onContextChanged?.()
      sendJson(200, { ok: true, state })
      return
    }

    // 1. Static media preview with HTTP Range support: /media?path=/abs/path
    if (url.pathname === '/media') {
      const target = url.searchParams.get('path')
      if (!target || !fs.existsSync(target)) {
        res.writeHead(404).end('File not found')
        return
      }
      const stat = fs.statSync(target)
      if (!stat.isFile()) {
        res.writeHead(404).end('Not a file')
        return
      }
      const fileSize = stat.size
      const ext = path.extname(target).toLowerCase()
      const contentType = MIME[ext] || 'application/octet-stream'
      const rangeHeader = req.headers.range

      if (rangeHeader && fileSize > 0) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim())
        if (!match) {
          res.writeHead(416, { 'Content-Range': `bytes */${fileSize}` }).end()
          return
        }
        let start: number
        let end: number
        if (match[1] === '' && match[2] !== '') {
          const suffix = Number(match[2])
          start = Math.max(0, fileSize - suffix)
          end = fileSize - 1
        } else {
          start = Number(match[1])
          end = match[2] ? Math.min(Number(match[2]), fileSize - 1) : fileSize - 1
        }
        if (Number.isNaN(start) || Number.isNaN(end) || start < 0 || start >= fileSize || start > end) {
          res.writeHead(416, { 'Content-Range': `bytes */${fileSize}` }).end()
          return
        }
        res.writeHead(206, {
          'Content-Type': contentType,
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes ${start}-${end}/${fileSize}`,
          'Content-Length': String(end - start + 1),
          'Cache-Control': 'no-cache',
        })
        if (req.method === 'HEAD') {
          res.end()
          return
        }
        fs.createReadStream(target, { start, end }).pipe(res)
        return
      }

      res.writeHead(200, {
        'Content-Type': contentType,
        'Accept-Ranges': 'bytes',
        'Content-Length': String(fileSize),
        'Cache-Control': 'no-cache',
      })
      if (req.method === 'HEAD') {
        res.end()
        return
      }
      fs.createReadStream(target).pipe(res)
      return
    }

    // 1b. Live TTS voice preview (cached in tmpdir by voice/pitch/rate/text)
    if (url.pathname === '/api/tts/preview' && req.method === 'POST') {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          voice?: string
          pitch?: string
          rate?: string
          role?: string
          text?: string
          samplePath?: string
        }
        const voice = body.voice?.trim()
        if (!voice) {
          res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'Missing voice' }))
          return
        }
        const pitch = body.pitch?.trim() || '+0Hz'
        const rate = body.rate?.trim() || '+0%'
        const text = body.text?.trim() || `你好呀，我是${body.role || '角色'}，这是我的配音试听效果。`
        const cacheDir = path.join(os.tmpdir(), 'dsh-tts-preview')
        const hash = crypto.createHash('sha256').update(`${voice}|${pitch}|${rate}|${text}`).digest('hex').slice(0, 16)
        const wavPath = path.join(cacheDir, `${hash}.wav`)
        if (!fs.existsSync(wavPath) || fs.statSync(wavPath).size <= 44) {
          try {
            const tts = new EdgeTTSProvider()
            await tts.synthesizeLine(text, { provider: 'edge-tts', voice, pitch, rate }, wavPath)
          } catch (ttsErr) {
            if (body.samplePath && fs.existsSync(body.samplePath)) {
              res.writeHead(200, { 'Content-Type': 'audio/wav' })
              fs.createReadStream(body.samplePath).pipe(res)
              return
            }
            throw ttsErr
          }
        }
        res.writeHead(200, { 'Content-Type': 'audio/wav' })
        fs.createReadStream(wavPath).pipe(res)
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: String(err) }))
      }
      return
    }

    // 2. Decision API (also callable from WeChat bots / Apple Shortcuts)
    if (url.pathname === '/api/review/decision' && req.method === 'POST') {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
      try {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Partial<ReviewDecision>
        if (!body.projectId || !body.episodeId || !body.stage || !body.action) {
          res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'Missing required fields' }))
          return
        }
        const decision: ReviewDecision = {
          projectId: body.projectId,
          episodeId: body.episodeId,
          stage: body.stage as StageName,
          action: body.action,
          reviewer: body.reviewer || 'human',
          channel: body.channel || 'local-web',
          feedback: body.feedback,
          redoShotIds: body.redoShotIds,
          rollbackToStage: body.rollbackToStage as StageName | undefined,
          decidedAt: new Date().toISOString(),
        }
        const updated = this.getPipeline().applyDecision(decision)
        this.broadcast({
          type: 'review_decided',
          projectId: decision.projectId,
          episodeId: decision.episodeId,
          stage: decision.stage,
          summary: decision.action === 'approve' ? '审核已通过' : (decision.feedback || '已打回返工'),
          at: new Date().toISOString(),
        })
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ ok: true, state: updated }))
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: String(err) }))
      }
      return
    }

    // 3. Home: list pending reviews
    if (url.pathname === '/') {
      const pending = this.store.listPendingReviews()
      const items = pending.length
        ? pending
          .map(
            p =>
              `<li><a href="/review/${p.projectId}/${p.episodeId}">${escapeHtml(p.projectId)} / ${escapeHtml(p.episodeId)} — ${STAGE_LABELS[p.stage]}</a></li>`,
          )
          .join('')
        : '<li>当前没有待审核的卡点。</li>'
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html>
<html><head><meta charset="utf-8"><title>Video Harness 审核台</title>
<style>body{font-family:-apple-system,sans-serif;max-width:860px;margin:40px auto;padding:0 20px;background:#fffaf0;color:#493223}a{color:#407560;font-weight:600}</style></head>
<body><h1>🎬 Video Harness 本地审核台</h1><ul>${items}</ul></body></html>`)
      return
    }

    // 4. Episode review page: /review/:projectId/:episodeId
    const match = url.pathname.match(/^\/review\/([^/]+)\/([^/]+)$/)
    if (match && match[1] && match[2]) {
      const projectId = match[1]
      const episodeId = match[2]
      try {
        const state = this.store.loadOrCreateEpisode(projectId, episodeId)
        const rec = state.stages[state.currentStage]
        const mediaHtml = rec.artifacts
          .map((filePath) => {
            const ext = path.extname(filePath).toLowerCase()
            const src = `/media?path=${encodeURIComponent(filePath)}`
            if (ext === '.mp4') {
              return `<div class="card"><p>${escapeHtml(path.basename(filePath))}</p><video controls src="${src}" style="width:100%;max-width:720px;border-radius:12px"></video></div>`
            }
            if (ext === '.png' || ext === '.jpg' || ext === '.jpeg') {
              return `<div class="card"><p>${escapeHtml(path.basename(filePath))}</p><img src="${src}" style="max-width:420px;border-radius:12px"/></div>`
            }
            return `<div class="card"><a href="${src}" target="_blank">${escapeHtml(filePath)}</a></div>`
          })
          .join('')

        const shotsHtml = state.shots.length
          ? '<h3>分镜列表（可勾选单镜打回重抽）</h3>' +
            state.shots
              .map(
                s =>
                  `<label style="display:block;margin:6px 0"><input type="checkbox" class="redoShot" value="${escapeHtml(s.id)}"/> <b>${escapeHtml(s.id)}</b> ${escapeHtml(s.title)} [${s.status}]</label>`,
              )
              .join('')
          : ''

        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html>
<html><head><meta charset="utf-8"><title>审核 ${escapeHtml(projectId)}/${escapeHtml(episodeId)}</title>
<style>
body{font-family:-apple-system,sans-serif;max-width:920px;margin:32px auto;padding:0 20px;background:#fffaf0;color:#493223}
.card{background:#fff;border:2px solid #e2cfa9;border-radius:14px;padding:16px;margin:14px 0}
button{padding:10px 22px;border:none;border-radius:10px;font-size:16px;font-weight:700;cursor:pointer;margin-right:10px}
.ok{background:#407560;color:#fff}.no{background:#b87248;color:#fff}
textarea{width:100%;height:80px;padding:10px;border-radius:10px;border:2px solid #c8a777;margin:10px 0}
</style></head><body>
<p><a href="/">← 返回待审列表</a></p>
<h1>${escapeHtml(projectId)} / ${escapeHtml(episodeId)} · ${STAGE_LABELS[state.currentStage]} (v${rec.version})</h1>
<p><b>状态：</b>${rec.status}</p>
<p><b>本阶段摘要：</b>${escapeHtml(rec.summary || '无')}</p>
${mediaHtml}
${shotsHtml}
<div class="card">
  <textarea id="fb" placeholder="填写审核意见或打回修改要求（可选）"></textarea><br/>
  <button class="ok" onclick="decide('approve')">✅ 通过，进入下一阶段</button>
  <button class="no" onclick="decide('reject')">↩️ 打回修改</button>
  <p id="msg"></p>
</div>
<script>
async function decide(action){
  const redoShotIds = [...document.querySelectorAll('.redoShot:checked')].map(el => el.value);
  const res = await fetch('/api/review/decision', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({
      projectId: ${JSON.stringify(projectId)},
      episodeId: ${JSON.stringify(episodeId)},
      stage: ${JSON.stringify(state.currentStage)},
      action,
      feedback: document.getElementById('fb').value,
      redoShotIds
    })
  });
  const data = await res.json();
  document.getElementById('msg').innerText = data.ok ? '已提交审批结果！当前阶段：' + data.state.currentStage : ('失败：' + data.error);
}
</script></body></html>`)
        return
      } catch (err) {
        res.writeHead(500).end(String(err))
        return
      }
    }

    res.writeHead(404).end('Not Found')
  }
}
