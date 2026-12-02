import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import type { AutoQcReport } from './types.js'

const execFileAsync = promisify(execFile)

export interface ResolvedMediaBinaries {
  ffmpeg?: string | undefined
  ffprobe?: string | undefined
  source: {
    ffmpeg?: string | undefined
    ffprobe?: string | undefined
  }
}

export interface Mp4ProbeResult {
  durationSec?: number | undefined
  fps?: number | undefined
  frameCount?: number | undefined
  hasVideo: boolean
  hasAudio: boolean
}

export interface AutoQcDetailedReport extends AutoQcReport {
  probeEngine: 'ffprobe' | 'mp4-box-parser' | 'none'
  ffprobePath?: string | undefined
}

function isExecutableFile(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath)
    if (!stat.isFile()) return false
    if (process.platform === 'win32') return true
    fs.accessSync(filePath, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

function remotionCompositorPlatformTag(): string {
  const plat = process.platform === 'win32' ? 'win32' : process.platform
  const arch = process.arch
  return `compositor-${plat}-${arch}`
}

function collectRemotionSearchRoots(workspaceDir?: string, extraSearchDirs?: Array<string | undefined>): string[] {
  const roots: string[] = []
  const seen = new Set<string>()
  const add = (dir?: string): void => {
    if (!dir) return
    const resolved = path.resolve(dir)
    if (!seen.has(resolved) && fs.existsSync(resolved)) {
      seen.add(resolved)
      roots.push(resolved)
    }
  }

  for (const extra of extraSearchDirs ?? []) add(extra)
  if (workspaceDir) {
    add(workspaceDir)
    try {
      const entries = fs.readdirSync(workspaceDir, { withFileTypes: true })
      for (const entry of entries) {
        if (!entry.isDirectory()) continue
        if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
        add(path.join(workspaceDir, entry.name))
      }
    } catch {
      // Ignore unreadable workspace directory
    }
  }
  add(process.cwd())
  return roots
}

function findBinary(
  name: 'ffmpeg' | 'ffprobe',
  workspaceDir?: string,
  extraSearchDirs?: Array<string | undefined>,
): { binPath?: string; source?: string } {
  const exe = process.platform === 'win32' ? `${name}.exe` : name

  // 1. Explicit environment override
  const envKeys = name === 'ffmpeg'
    ? ['DSH_FFMPEG_PATH', 'FFMPEG_PATH']
    : ['DSH_FFPROBE_PATH', 'FFPROBE_PATH']
  for (const key of envKeys) {
    const val = process.env[key]?.trim()
    if (val && isExecutableFile(val)) {
      return { binPath: val, source: `env:${key}` }
    }
  }

  // 2. System PATH
  const pathEnv = process.env.PATH || ''
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue
    const candidate = path.join(dir, exe)
    if (isExecutableFile(candidate)) {
      return { binPath: candidate, source: 'PATH' }
    }
  }

  // 3. Common Homebrew / Unix locations
  if (process.platform !== 'win32') {
    for (const dir of ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin']) {
      const candidate = path.join(dir, exe)
      if (isExecutableFile(candidate)) {
        return { binPath: candidate, source: dir }
      }
    }
  }

  // 4. Remotion bundled compositor binaries in workspace or project subdirectories
  const tag = remotionCompositorPlatformTag()
  for (const root of collectRemotionSearchRoots(workspaceDir, extraSearchDirs)) {
    const direct = path.join(root, 'node_modules', '@remotion', tag, exe)
    if (isExecutableFile(direct)) {
      return { binPath: direct, source: `remotion:${path.basename(root)}` }
    }
  }

  return {}
}

/**
 * Resolve `ffmpeg` and `ffprobe` across env overrides, PATH, common Unix paths,
 * and Remotion's bundled `@remotion/compositor-*` binaries.
 */
export function resolveMediaBinaries(
  workspaceDir?: string,
  extraSearchDirs?: Array<string | undefined>,
): ResolvedMediaBinaries {
  const ff = findBinary('ffmpeg', workspaceDir, extraSearchDirs)
  const fp = findBinary('ffprobe', workspaceDir, extraSearchDirs)
  return {
    ...(ff.binPath ? { ffmpeg: ff.binPath } : {}),
    ...(fp.binPath ? { ffprobe: fp.binPath } : {}),
    source: {
      ...(ff.source ? { ffmpeg: ff.source } : {}),
      ...(fp.source ? { ffprobe: fp.source } : {}),
    },
  }
}

/**
 * Build a child-process env with resolved `ffmpeg`/`ffprobe` directories prepended to PATH
 * and shared-library search paths (`DYLD_LIBRARY_PATH` / `LD_LIBRARY_PATH`) so Remotion's
 * shared-linked compositor binaries and `<OffthreadVideo>` work without global installs.
 */
export function buildMediaEnv(binaries: ResolvedMediaBinaries): NodeJS.ProcessEnv {
  const extraDirs: string[] = []
  if (binaries.ffmpeg) extraDirs.push(path.dirname(binaries.ffmpeg))
  if (binaries.ffprobe) {
    const dir = path.dirname(binaries.ffprobe)
    if (!extraDirs.includes(dir)) extraDirs.push(dir)
  }
  const existingPath = process.env.PATH || ''
  const nextPath = extraDirs.length > 0
    ? `${extraDirs.join(path.delimiter)}${existingPath ? `${path.delimiter}${existingPath}` : ''}`
    : existingPath

  const libEnv: Record<string, string> = {}
  if (extraDirs.length > 0 && process.platform === 'darwin') {
    const prev = process.env.DYLD_LIBRARY_PATH || ''
    libEnv.DYLD_LIBRARY_PATH = `${extraDirs.join(':')}${prev ? `:${prev}` : ''}`
  } else if (extraDirs.length > 0 && process.platform === 'linux') {
    const prev = process.env.LD_LIBRARY_PATH || ''
    libEnv.LD_LIBRARY_PATH = `${extraDirs.join(':')}${prev ? `:${prev}` : ''}`
  }

  return {
    ...process.env,
    PATH: nextPath,
    ...libEnv,
    ...(binaries.ffmpeg ? { FFMPEG_PATH: binaries.ffmpeg } : {}),
    ...(binaries.ffprobe ? { FFPROBE_PATH: binaries.ffprobe } : {}),
  }
}

interface Mp4Box {
  type: string
  dataStart: number
  end: number
}

function iterMp4Boxes(buf: Buffer, start: number, end: number): Mp4Box[] {
  const boxes: Mp4Box[] = []
  let offset = start
  while (offset + 8 <= end) {
    let size = buf.readUInt32BE(offset)
    const type = buf.toString('ascii', offset + 4, offset + 8)
    let headerSize = 8
    if (size === 1) {
      if (offset + 16 > end) break
      size = Number(buf.readBigUInt64BE(offset + 8))
      headerSize = 16
    } else if (size === 0) {
      size = end - offset
    }
    if (size < headerSize || offset + size > end) break
    boxes.push({ type, dataStart: offset + headerSize, end: offset + size })
    offset += size
  }
  return boxes
}

/**
 * Pure-TS MP4 `moov` box metadata parser used when `ffprobe` is not installed.
 * Extracts duration, video/audio stream presence, frame count, and average fps.
 */
export function probeMp4Metadata(videoPath: string): Mp4ProbeResult | null {
  try {
    const buf = fs.readFileSync(videoPath)
    if (buf.length < 16) return null
    const topBoxes = iterMp4Boxes(buf, 0, buf.length)
    const moov = topBoxes.find(b => b.type === 'moov')
    if (!moov) return null

    const moovChildren = iterMp4Boxes(buf, moov.dataStart, moov.end)
    let movieDurationSec: number | undefined
    const mvhd = moovChildren.find(b => b.type === 'mvhd')
    if (mvhd && mvhd.end - mvhd.dataStart >= 20) {
      const version = buf.readUInt8(mvhd.dataStart)
      if (version === 1 && mvhd.end - mvhd.dataStart >= 32) {
        const timescale = buf.readUInt32BE(mvhd.dataStart + 20)
        const duration = Number(buf.readBigUInt64BE(mvhd.dataStart + 24))
        if (timescale > 0) movieDurationSec = duration / timescale
      } else if (version === 0) {
        const timescale = buf.readUInt32BE(mvhd.dataStart + 12)
        const duration = buf.readUInt32BE(mvhd.dataStart + 16)
        if (timescale > 0) movieDurationSec = duration / timescale
      }
    }

    let hasVideo = false
    let hasAudio = false
    let videoDurationSec: number | undefined
    let videoFrameCount: number | undefined

    for (const trak of moovChildren.filter(b => b.type === 'trak')) {
      const trakChildren = iterMp4Boxes(buf, trak.dataStart, trak.end)
      const mdia = trakChildren.find(b => b.type === 'mdia')
      if (!mdia) continue
      const mdiaChildren = iterMp4Boxes(buf, mdia.dataStart, mdia.end)

      const hdlr = mdiaChildren.find(b => b.type === 'hdlr')
      let handlerType = ''
      if (hdlr && hdlr.end - hdlr.dataStart >= 12) {
        handlerType = buf.toString('ascii', hdlr.dataStart + 8, hdlr.dataStart + 12)
      }
      if (handlerType === 'vide') hasVideo = true
      if (handlerType === 'soun') hasAudio = true
      if (handlerType !== 'vide') continue

      const mdhd = mdiaChildren.find(b => b.type === 'mdhd')
      let trackTimescale = 0
      let trackDuration = 0
      if (mdhd && mdhd.end - mdhd.dataStart >= 20) {
        const version = buf.readUInt8(mdhd.dataStart)
        if (version === 1 && mdhd.end - mdhd.dataStart >= 32) {
          trackTimescale = buf.readUInt32BE(mdhd.dataStart + 20)
          trackDuration = Number(buf.readBigUInt64BE(mdhd.dataStart + 24))
        } else if (version === 0) {
          trackTimescale = buf.readUInt32BE(mdhd.dataStart + 12)
          trackDuration = buf.readUInt32BE(mdhd.dataStart + 16)
        }
        if (trackTimescale > 0) videoDurationSec = trackDuration / trackTimescale
      }

      const minf = mdiaChildren.find(b => b.type === 'minf')
      if (!minf) continue
      const stbl = iterMp4Boxes(buf, minf.dataStart, minf.end).find(b => b.type === 'stbl')
      if (!stbl) continue
      const stts = iterMp4Boxes(buf, stbl.dataStart, stbl.end).find(b => b.type === 'stts')
      if (stts && stts.end - stts.dataStart >= 8) {
        const entryCount = buf.readUInt32BE(stts.dataStart + 4)
        let totalSamples = 0
        let pos = stts.dataStart + 8
        for (let i = 0; i < entryCount && pos + 8 <= stts.end; i += 1) {
          totalSamples += buf.readUInt32BE(pos)
          pos += 8
        }
        if (totalSamples > 0) videoFrameCount = totalSamples
      }
    }

    const durationSec = videoDurationSec ?? movieDurationSec
    const fps = durationSec && durationSec > 0 && videoFrameCount
      ? Number((videoFrameCount / durationSec).toFixed(2))
      : undefined

    return {
      durationSec: durationSec !== undefined ? Number(durationSec.toFixed(3)) : undefined,
      fps,
      frameCount: videoFrameCount,
      hasVideo,
      hasAudio,
    }
  } catch {
    return null
  }
}

/**
 * Run automated MP4 quality check using resolved `ffprobe`, falling back cleanly
 * to the pure-TS MP4 box parser when `ffprobe` is unavailable.
 */
export async function runAutoQc(
  videoPath: string,
  workspaceDir?: string,
  extraSearchDirs?: Array<string | undefined>,
): Promise<AutoQcDetailedReport> {
  const issues: AutoQcReport['issues'] = []
  if (!fs.existsSync(videoPath)) {
    return {
      passed: false,
      checkedAt: new Date().toISOString(),
      videoPath,
      probeEngine: 'none',
      issues: [{ severity: 'error', code: 'FILE_MISSING', message: `File not found: ${videoPath}` }],
    }
  }
  const stat = fs.statSync(videoPath)
  if (stat.size < 10_000) {
    issues.push({ severity: 'error', code: 'FILE_TOO_SMALL', message: `Video size only ${stat.size} bytes` })
  }

  let durationSec: number | undefined
  let fps: number | undefined
  let frameCount: number | undefined
  let probeEngine: 'ffprobe' | 'mp4-box-parser' | 'none' = 'none'

  const binaries = resolveMediaBinaries(workspaceDir, extraSearchDirs)
  if (binaries.ffprobe) {
    try {
      const { stdout } = await execFileAsync(
        binaries.ffprobe,
        ['-v', 'quiet', '-print_format', 'json', '-show_streams', '-show_format', videoPath],
        { env: buildMediaEnv(binaries) },
      )
      const parsed = JSON.parse(stdout) as {
        format?: { duration?: string }
        streams?: Array<{ codec_type?: string; r_frame_rate?: string; nb_frames?: string }>
      }
      durationSec = parsed.format?.duration ? Number(parsed.format.duration) : undefined
      const vStream = parsed.streams?.find(s => s.codec_type === 'video')
      const aStream = parsed.streams?.find(s => s.codec_type === 'audio')
      if (!vStream) issues.push({ severity: 'error', code: 'NO_VIDEO_STREAM', message: 'No video stream detected' })
      if (!aStream) issues.push({ severity: 'warning', code: 'NO_AUDIO_STREAM', message: 'No audio stream detected' })
      if (vStream?.r_frame_rate?.includes('/')) {
        const [num, den] = vStream.r_frame_rate.split('/').map(Number)
        if (num && den) fps = Number((num / den).toFixed(2))
      }
      if (vStream?.nb_frames) frameCount = Number(vStream.nb_frames)
      probeEngine = 'ffprobe'
    } catch {
      // Fall through to pure-TS MP4 parser below
    }
  }

  if (probeEngine === 'none') {
    const mp4 = probeMp4Metadata(videoPath)
    if (mp4) {
      durationSec = mp4.durationSec
      fps = mp4.fps
      frameCount = mp4.frameCount
      if (!mp4.hasVideo) issues.push({ severity: 'error', code: 'NO_VIDEO_STREAM', message: 'No video stream detected' })
      if (!mp4.hasAudio) issues.push({ severity: 'warning', code: 'NO_AUDIO_STREAM', message: 'No audio stream detected' })
      probeEngine = 'mp4-box-parser'
    } else {
      issues.push({
        severity: 'warning',
        code: 'FFPROBE_UNAVAILABLE',
        message: 'ffprobe not found and MP4 box metadata could not be parsed',
      })
    }
  }

  return {
    passed: !issues.some(i => i.severity === 'error'),
    checkedAt: new Date().toISOString(),
    videoPath,
    ...(durationSec !== undefined ? { durationSec } : {}),
    ...(fps !== undefined ? { fps } : {}),
    ...(frameCount !== undefined ? { frameCount } : {}),
    probeEngine,
    ...(binaries.ffprobe ? { ffprobePath: binaries.ffprobe } : {}),
    issues,
  }
}
