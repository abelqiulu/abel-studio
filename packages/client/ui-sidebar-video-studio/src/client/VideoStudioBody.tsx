import { selectSessionDirectory } from '@deepseek-ai/dsh-api-session-controller/client/directories'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'

const API_BASE = 'http://127.0.0.1:3880'

const STAGES = [
  { id: 'topic', label: '① 选题', desc: '承接上集悬念，产出候选选题' },
  { id: 'outline', label: '② 梗概对白', desc: '故事线、对白脚本与知识点核对' },
  { id: 'roughcut', label: '③ 粗剪视频', desc: '童声配音 + 草图/卡片 + 机器质检' },
  { id: 'storyboard', label: '④ 首尾帧', desc: '锁定标准人设，生成各镜首尾帧' },
  { id: 'clips', label: '⑤ 动画镜头', desc: 'Seedance / Flow 生成各镜真动画' },
  { id: 'assembly', label: '⑥ 精剪拼接', desc: 'Remotion 精剪合成 + 机器质检' },
  { id: 'final', label: '⑦ 成片交付', desc: '终版 MP4 + 剧集记录 + 标题简介' },
] as const

interface CharacterSpec {
  displayName: string
  appearancePrompt: string
  referenceImages: string[]
}

interface SceneAssetSpec {
  displayName: string
  visualPrompt: string
  referenceImages: string[]
  kind?: 'scene' | 'prop' | 'style'
}

interface VoiceSpec {
  provider: string
  voice: string
  pitch?: string
  rate?: string
  samplePath?: string
}

interface ModelRef {
  provider: string
  model: string
}

interface ProjectConfig {
  id: string
  name: string
  description?: string
  workspaceDir: string
  guidelinesPath?: string
  episodeLogPath?: string
  characters: Record<string, CharacterSpec>
  scenes?: Record<string, SceneAssetSpec>
  voices: Record<string, VoiceSpec>
  modelsConfigured?: boolean
  models: {
    scriptLLM: ModelRef
    roughcut: ModelRef
    imageGen: ModelRef
    videoGen: ModelRef
    tts: ModelRef
  }
  review: {
    channels: string[]
    gates: string[]
    autoQcBeforeReview: boolean
    wechatWebhookUrl?: string
  }
}

interface ShotSpec {
  id: string
  sceneIndices?: number[]
  title: string
  type?: string
  durationSec?: number
  audioDurationSec?: number
  audioDurationEstimated?: boolean
  videoDurationSec?: number
  narrationPreview?: string
  status: string
  startFramePath?: string
  endFramePath?: string
  clipPath?: string
  feedback?: string
}

interface LiveAlert {
  episodeId: string
  stage: string
  summary?: string | undefined
  at: string
}

interface QcReport {
  passed: boolean
  checkedAt: string
  durationSec?: number
  fps?: number
  frameCount?: number
  issues: Array<{ severity: string; code: string; message: string }>
}

interface ReviewDecision {
  action: 'approve' | 'reject'
  reviewer: string
  channel: string
  feedback?: string
  redoShotIds?: string[]
  decidedAt: string
}

interface StageRecord {
  stage: string
  status: string
  version: number
  summary?: string
  artifacts: string[]
  qcReport?: QcReport
  updatedAt?: string
  reviewHistory?: ReviewDecision[]
}

interface EpisodeState {
  projectId: string
  episodeId: string
  title?: string
  currentStage: string
  updatedAt?: string
  stages: Record<string, StageRecord>
  shots: ShotSpec[]
}

const cardStyle: React.CSSProperties = {
  background: 'var(--bg-secondary, rgba(255,255,255,0.04))',
  border: '1px solid var(--border-primary, rgba(128,128,128,0.22))',
  borderRadius: 10,
  padding: 12,
  marginBottom: 12,
}

const inputStyle: React.CSSProperties = {
  width: '100%',
  padding: '6px 8px',
  borderRadius: 6,
  border: '1px solid var(--border-primary, rgba(128,128,128,0.3))',
  background: 'var(--bg-primary, transparent)',
  color: 'inherit',
  fontSize: 12,
  boxSizing: 'border-box',
}

const btnStyle = (primary = false): React.CSSProperties => ({
  padding: '6px 12px',
  borderRadius: 7,
  border: primary ? 'none' : '1px solid var(--border-primary, rgba(128,128,128,0.3))',
  background: primary ? '#407560' : 'transparent',
  color: primary ? '#fff' : 'inherit',
  fontWeight: 600,
  fontSize: 12,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
  flexShrink: 0,
})

const STATUS_META: Record<string, { label: string; color: string }> = {
  pending: { label: '未开始', color: 'rgba(128,128,128,0.45)' },
  running: { label: '生成中', color: '#3b82f6' },
  auto_qc: { label: '机器质检中', color: '#8b5cf6' },
  waiting_review: { label: '待人工审核', color: '#d97706' },
  approved: { label: '已通过', color: '#407560' },
  revision_requested: { label: '已打回返工', color: '#dc2626' },
}

export function VideoStudioBody(props: PropsRuntime<'sidebar.right.pane.tab'>): ReactNode {
  const { sessionId, useSessions } = props
  const workspaceCwd = useSessions(sessions => selectSessionDirectory(sessions, sessionId)) || ''

  const [tab, setTab] = useState<'dashboard' | 'context' | 'models'>('dashboard')
  const [initialized, setInitialized] = useState<boolean | null>(null)
  const [initName, setInitName] = useState('')
  const [initEpId, setInitEpId] = useState('ep01')
  const [initCharName, setInitCharName] = useState('')
  const [initCharPrompt, setInitCharPrompt] = useState('')
  const [initCharImg, setInitCharImg] = useState('')
  const [initVideoProvider, setInitVideoProvider] = useState('volc-seedance')
  const [config, setConfig] = useState<ProjectConfig | null>(null)
  const [episodeLog, setEpisodeLog] = useState('')
  const [episodes, setEpisodes] = useState<EpisodeState[]>([])
  const [selectedEp, setSelectedEp] = useState('')
  const [inspectStage, setInspectStage] = useState<string>('')
  const [newEpId, setNewEpId] = useState('')
  const [showNewEp, setShowNewEp] = useState(false)
  const [newCharName, setNewCharName] = useState('')
  const [newSceneName, setNewSceneName] = useState('')
  const [feedback, setFeedback] = useState('')
  const [redoShots, setRedoShots] = useState<string[]>([])
  const [rollbackTo, setRollbackTo] = useState<string>('')
  const [handoffNewSession, setHandoffNewSession] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('abel-vsh:handoff-new-session') !== 'false'
    } catch {
      return true
    }
  })
  const [statusMsg, setStatusMsg] = useState('')
  const [sseConnected, setSseConnected] = useState(false)
  const [liveAlert, setLiveAlert] = useState<LiveAlert | null>(null)
  const [previewLoadingRole, setPreviewLoadingRole] = useState<string | null>(null)
  const [playingRole, setPlayingRole] = useState<string | null>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const audioUrlRef = useRef<string | null>(null)

  const stopVoicePreview = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause()
      audioRef.current = null
    }
    if (audioUrlRef.current) {
      URL.revokeObjectURL(audioUrlRef.current)
      audioUrlRef.current = null
    }
    setPlayingRole(null)
  }, [])

  useEffect(() => () => { stopVoicePreview() }, [stopVoicePreview])

  const previewVoice = useCallback(async (role: string, spec: VoiceSpec) => {
    if (playingRole === role) {
      stopVoicePreview()
      return
    }
    stopVoicePreview()
    setPreviewLoadingRole(role)
    try {
      const res = await fetch(`${API_BASE}/api/tts/preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          role,
          voice: spec.voice,
          pitch: spec.pitch || '+0Hz',
          rate: spec.rate || '+0%',
          samplePath: spec.samplePath,
        }),
      })
      if (!res.ok) {
        const err = (await res.json().catch(() => ({}))) as { error?: string }
        setStatusMsg(`❌ 试听合成失败：${err.error || `HTTP ${res.status}`}`)
        return
      }
      const blob = await res.blob()
      const objectUrl = URL.createObjectURL(blob)
      audioUrlRef.current = objectUrl
      const audio = new Audio(objectUrl)
      audioRef.current = audio
      audio.onended = () => { stopVoicePreview() }
      audio.onerror = () => {
        stopVoicePreview()
        setStatusMsg('❌ 音频播放失败')
      }
      setPlayingRole(role)
      await audio.play()
    } catch (e) {
      setStatusMsg(`❌ 试听失败：${String(e)}`)
      stopVoicePreview()
    } finally {
      setPreviewLoadingRole(null)
    }
  }, [playingRole, stopVoicePreview])

  const loadAll = useCallback(async (cwd: string) => {
    if (!cwd) {
      setConfig(null)
      setEpisodes([])
      setStatusMsg('请先在左侧选择一个工作区项目。')
      return
    }
    try {
      const res = await fetch(`${API_BASE}/api/workspace?cwd=${encodeURIComponent(cwd)}`)
      const data = (await res.json()) as {
        initialized?: boolean
        context?: { config: ProjectConfig; episodeLogText: string }
        episodes?: EpisodeState[]
        error?: string
      }
      if (data.error) {
        setStatusMsg(`加载工作区失败：${data.error}`)
        return
      }
      if (data.initialized === false) {
        setInitialized(false)
        setConfig(null)
        setEpisodes([])
        setInitName(cwd.split('/').pop() || '新视频项目')
        setStatusMsg('')
        return
      }
      setInitialized(true)
      if (data.context?.config) {
        setConfig(data.context.config)
        setEpisodeLog(data.context.episodeLogText || '')
      }
      const eps = data.episodes || []
      setEpisodes(eps)
      setSelectedEp((prev) => {
        const nextId = prev && eps.some(e => e.episodeId === prev) ? prev : (eps[eps.length - 1]?.episodeId || '')
        const found = eps.find(e => e.episodeId === nextId)
        setInspectStage(found ? found.currentStage : 'topic')
        return nextId
      })
      setStatusMsg('')
    } catch (err) {
      setStatusMsg(`连接视频 Harness 后端失败（端口 3880）：${String(err)}`)
    }
  }, [])

  useEffect(() => {
    setInitialized(null)
    setConfig(null)
    setEpisodes([])
    setSelectedEp('')
    setInspectStage('')
    void loadAll(workspaceCwd)
    const onWorkspaceChanged = (ev: Event): void => {
      const detail = (ev as CustomEvent<{ cwd?: string }>).detail
      if (!detail?.cwd || detail.cwd === workspaceCwd) {
        void loadAll(workspaceCwd)
      }
    }
    window.addEventListener('abel-vsh:workspace-changed', onWorkspaceChanged)
    return () => {
      window.removeEventListener('abel-vsh:workspace-changed', onWorkspaceChanged)
    }
  }, [workspaceCwd, loadAll])

  // Real-time SSE connection for instant auto-refresh & pending-review alerts
  useEffect(() => {
    if (!workspaceCwd) return
    const es = new EventSource(`${API_BASE}/api/events`)
    es.onopen = () => setSseConnected(true)
    es.onerror = () => setSseConnected(false)
    es.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data) as {
          type?: string
          cwd?: string
          projectId?: string
          episodeId?: string
          stage?: string
          summary?: string
          at?: string
        }
        // Reload current workspace immediately on any pipeline/workspace event
        void loadAll(workspaceCwd)
        if (msg.type === 'workspace_updated') {
          window.dispatchEvent(new CustomEvent('abel-vsh:workspace-changed', { detail: { cwd: msg.cwd } }))
        }
        if (msg.type === 'stage_submitted' && msg.episodeId && msg.stage) {
          setSelectedEp(msg.episodeId)
          setInspectStage(msg.stage)
          setTab('dashboard')
          setLiveAlert({
            episodeId: msg.episodeId,
            stage: msg.stage,
            summary: msg.summary,
            at: msg.at || new Date().toISOString(),
          })
        }
        if (msg.type === 'review_decided') {
          setLiveAlert(null)
        }
      } catch { /* ignore malformed SSE payload */ }
    }
    return () => {
      es.close()
      setSseConnected(false)
    }
  }, [workspaceCwd, loadAll])

  const saveConfig = async () => {
    if (!config || !workspaceCwd) return
    setStatusMsg('正在保存至当前工作区 .dsh-video/project.yaml 并同步至 DSH Prompt...')
    const res = await fetch(`${API_BASE}/api/workspace?cwd=${encodeURIComponent(workspaceCwd)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(config),
    })
    const data = (await res.json()) as { ok?: boolean; error?: string }
    setStatusMsg(data.ok ? '✅ 已保存至当前工作区，后续对话已自动同步' : `❌ 保存失败：${data.error}`)
  }

  const addCharacter = () => {
    if (!config || !newCharName.trim()) return
    const key = newCharName.trim()
    setConfig({
      ...config,
      characters: {
        ...config.characters,
        [key]: { displayName: key, appearancePrompt: '', referenceImages: [] },
      },
    })
    setNewCharName('')
  }

  const addScene = () => {
    if (!config || !newSceneName.trim()) return
    const key = newSceneName.trim()
    setConfig({
      ...config,
      scenes: {
        ...(config.scenes ?? {}),
        [key]: { displayName: key, visualPrompt: '', referenceImages: [], kind: 'scene' },
      },
    })
    setNewSceneName('')
  }

  const initVideoProject = async () => {
    if (!workspaceCwd) return
    setStatusMsg('正在初始化视频项目、素材目录与默认仪表盘...')
    const res = await fetch(`${API_BASE}/api/workspace/init?cwd=${encodeURIComponent(workspaceCwd)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: initName,
        initialEpisodeId: initEpId,
        videoGenProvider: initVideoProvider,
        imageGenProvider: initVideoProvider === 'manual-flow' ? 'manual-import' : 'volc-seedream',
        initialCharacters: initCharName.trim()
          ? [{ name: initCharName.trim(), appearancePrompt: initCharPrompt, referenceImage: initCharImg }]
          : [],
      }),
    })
    const data = (await res.json()) as { ok?: boolean; error?: string }
    if (data.ok) {
      await loadAll(workspaceCwd)
      setTab('dashboard')
      window.dispatchEvent(new CustomEvent('abel-vsh:workspace-changed', { detail: { cwd: workspaceCwd } }))
    } else {
      setStatusMsg(`❌ 初始化失败：${data.error}`)
    }
  }

  const createEpisode = async () => {
    const id = newEpId.trim()
    if (!id || !workspaceCwd) return
    await fetch(`${API_BASE}/api/workspace/episode/init?cwd=${encodeURIComponent(workspaceCwd)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ episodeId: id, title: id }),
    })
    setNewEpId('')
    setShowNewEp(false)
    await loadAll(workspaceCwd)
    setSelectedEp(id)
    setInspectStage('topic')
  }

  const submitDecision = async (action: 'approve' | 'reject') => {
    const ep = episodes.find(e => e.episodeId === selectedEp)
    if (!ep || !workspaceCwd) return
    const targetStage = inspectStage || ep.currentStage
    const submittedFeedback = feedback.trim()
    const submittedRedoShots = [...redoShots]
    const res = await fetch(`${API_BASE}/api/review/decision`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        projectId: workspaceCwd,
        episodeId: ep.episodeId,
        stage: targetStage,
        action,
        feedback: submittedFeedback,
        redoShotIds: submittedRedoShots,
        rollbackToStage: action === 'reject' && rollbackTo ? rollbackTo : undefined,
        channel: 'dsh-sidebar',
      }),
    })
    const data = (await res.json()) as { ok?: boolean; state?: EpisodeState; error?: string }
    const stageLabel = STAGES.find(s => s.id === targetStage)?.label ?? targetStage
    const nextStage = data.state?.currentStage ?? targetStage
    const nextStageLabel = STAGES.find(s => s.id === nextStage)?.label ?? nextStage
    const isFinalApproved = action === 'approve' && targetStage === 'final'

    if (data.ok && !isFinalApproved) {
      const latestState = data.state ?? ep
      const distillHint = action === 'approve' && targetStage === 'storyboard'
        ? '在开始生成动画前，如本集过审首尾帧中出现了新角色或可复用的常驻场景/风格，'
          + '请先调用 video_update_context（upsertCharacter / upsertScene）沉淀到全局资产（不要覆盖老角色锁定人设）。'
        : action === 'approve' && nextStage === 'final'
          ? '在提交成片交付（final）前，请先调用 video_update_context：通过 appendEpisodeLog 沉淀本集摘要、知识点与下集悬念，'
            + '并补齐本集确认的新角色/新场景/新音色。'
          : ''

      const handoffLines: string[] = []
      if (action === 'approve') {
        const targetIdx = STAGES.findIndex(s => s.id === targetStage)
        const stageBriefs: string[] = []
        const seenArtifacts = new Set<string>()
        const artifactList: string[] = []
        for (let i = 0; i <= targetIdx; i += 1) {
          const st = STAGES[i]
          if (!st) continue
          const rec = latestState.stages[st.id]
          if (!rec) continue
          if (rec.summary) {
            stageBriefs.push(`- ${st.label} (v${rec.version}): ${rec.summary}`)
          }
          for (const art of rec.artifacts) {
            if (art && !seenArtifacts.has(art)) {
              seenArtifacts.add(art)
              artifactList.push(art)
            }
          }
        }
        if (stageBriefs.length > 0) {
          handoffLines.push('### 上游已过审摘要\n' + stageBriefs.join('\n'))
        }
        if (artifactList.length > 0) {
          handoffLines.push('### 上游产物路径清单\n' + artifactList.map(p => `- ${p}`).join('\n'))
        }
        if (latestState.shots.length > 0) {
          const storyCount = latestState.shots.filter(sh => sh.type === 'story').length
          const kfReady = latestState.shots.filter(sh => sh.startFramePath || sh.endFramePath).length
          const clipReady = latestState.shots.filter(sh => sh.status === 'ready').length
          handoffLines.push(
            `### 分镜状态\n- 共 ${latestState.shots.length} 镜（story: ${storyCount}，已有首尾帧: ${kfReady}，成片就绪: ${clipReady}）；详情见 episodes/${ep.episodeId}/state.json`,
          )
        }
      }

      const rollbackAssetLines: string[] = []
      if (action === 'reject') {
        const seenArts = new Set<string>()
        const existingArts: string[] = []
        for (const st of STAGES) {
          const rec = latestState.stages[st.id]
          if (!rec) continue
          for (const art of rec.artifacts) {
            if (art && !seenArts.has(art)) {
              seenArts.add(art)
              existingArts.push(`- [${st.label}] ${art}`)
            }
          }
        }
        if (existingArts.length > 0) {
          rollbackAssetLines.push('### 现有磁盘资产盘点（请先检查可复用部分，避免重复生成）\n' + existingArts.join('\n'))
        }
        const storyShots = latestState.shots.filter(sh => sh.type === 'story')
        if (storyShots.length > 0) {
          const shotLines = storyShots.map((sh) => {
            const parts = [sh.id, `status=${sh.status}`]
            if (sh.startFramePath) parts.push(`start=${sh.startFramePath}`)
            if (sh.endFramePath) parts.push(`end=${sh.endFramePath}`)
            if (sh.clipPath) parts.push(`clip=${sh.clipPath}`)
            return `- ${parts.join(' | ')}`
          })
          rollbackAssetLines.push('### 现有故事镜状态（未标 needs_redo 且未受影响的直接复用）\n' + shotLines.join('\n'))
        }
      }

      const useNewSession = action === 'approve' && handoffNewSession
      const promptText = action === 'approve'
        ? [
          `【阶段交接】${ep.episodeId}${latestState.title ? `（${latestState.title}）` : ''} → ${nextStageLabel}（${nextStage}）`,
          `我已在右侧视频工作台审核通过「${ep.episodeId}」的「${stageLabel}」阶段，流水线已推进至「${nextStageLabel}」（${nextStage}）阶段。`,
          submittedFeedback ? `审核备注：${submittedFeedback}` : '',
          ...handoffLines,
          distillHint,
          useNewSession
            ? `本会话为过审交接后的干净会话（上下文已清理），所有上游产物路径与状态已列在上方。请直接按路径读取所需文件，只执行「${nextStageLabel}」阶段的工作，完成后调用 video_stage_submit 提交审核，并立刻停下来等我审核确认。`
            : `请现在只执行「${nextStageLabel}」阶段的工作，完成后调用 video_stage_submit 提交审核，并立刻停下来等我审核确认。`,
        ].filter(Boolean).join('\n\n')
        : [
          `我已在右侧视频工作台打回「${ep.episodeId}」的「${stageLabel}」阶段，流水线当前回退至「${nextStageLabel}」（${nextStage}）阶段。`,
          submittedFeedback ? `修改意见：${submittedFeedback}` : '',
          submittedRedoShots.length > 0 ? `需重做镜头：${submittedRedoShots.join(', ')}` : '',
          ...rollbackAssetLines,
          `请先核对上述现有资产中哪些仍可直接复用（未受修改影响的音频、首尾帧 PNG、动画镜头 MP4 请直接沿用，不要重复调用生图/生视频），仅按修改意见增量重做「${nextStageLabel}」阶段，完成后重新调用 video_stage_submit 提交审核，并停下来等我确认。`,
        ].filter(Boolean).join('\n\n')
      window.dispatchEvent(new CustomEvent('abel-vsh:send-session-prompt', {
        detail: {
          sessionId,
          text: promptText,
          handoffToNewSession: useNewSession,
          cwd: workspaceCwd,
        },
      }))
    }

    setStatusMsg(
      data.ok
        ? isFinalApproved
          ? '✅ 终版成片已审核通过！'
          : action === 'approve'
            ? handoffNewSession
              ? `✅ 审核通过，已交接至新会话继续执行 ${nextStageLabel}`
              : `✅ 审核通过，已推进至 ${nextStageLabel}，并已自动通知 Agent 继续执行`
            : `↩️ 已打回并回退至 ${nextStageLabel}，并已自动通知 Agent 返工`
        : `❌ ${data.error}`,
    )
    setFeedback('')
    setRedoShots([])
    setRollbackTo('')
    if (data.state) setInspectStage(data.state.currentStage)
    await loadAll(workspaceCwd)
  }

  const currentEpisode = episodes.find(e => e.episodeId === selectedEp)
  const activeStageKey = inspectStage || currentEpisode?.currentStage || 'topic'
  const stageRec = currentEpisode?.stages[activeStageKey]
  const waitingStages = currentEpisode
    ? STAGES.filter(s => currentEpisode.stages[s.id]?.status === 'waiting_review')
    : []
  const pendingReviewCount = episodes.reduce(
    (sum, ep) => sum + STAGES.filter(s => ep.stages[s.id]?.status === 'waiting_review').length,
    0,
  )

  useEffect(() => {
    window.dispatchEvent(new CustomEvent('abel-vsh:pending-review', { detail: { count: pendingReviewCount } }))
  }, [pendingReviewCount])

  const approvedCount = currentEpisode
    ? STAGES.filter(s => currentEpisode.stages[s.id]?.status === 'approved').length
    : 0
  const readyShots = currentEpisode
    ? currentEpisode.shots.filter(sh => sh.status === 'ready').length
    : 0
  const totalArtifacts = currentEpisode
    ? STAGES.reduce((acc, s) => acc + (currentEpisode.stages[s.id]?.artifacts.length || 0), 0)
    : 0

  return (
    <div style={{ padding: 14, height: '100%', overflowY: 'auto', fontSize: 13, lineHeight: 1.5 }}>
      {/* Top Bar: Bound Workspace Directory + Sub-tabs + Live SSE Status */}
      <div style={{ marginBottom: 10 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 6 }}>
          <div style={{ fontSize: 11, opacity: 0.75, wordBreak: 'break-all', minWidth: 0 }}>
            📁 绑定工作区：<b>{workspaceCwd || '未选择工作区'}</b>
          </div>
          <span
            title={sseConnected ? 'SSE 实时联动已连接：智能体提交产物将自动刷新' : '实时联动重连中...'}
            style={{
              flexShrink: 0,
              fontSize: 10,
              fontWeight: 700,
              padding: '1px 7px',
              borderRadius: 999,
              background: sseConnected ? 'rgba(16,185,129,0.14)' : 'rgba(128,128,128,0.14)',
              color: sseConnected ? '#059669' : '#6b7280',
              border: `1px solid ${sseConnected ? 'rgba(16,185,129,0.35)' : 'rgba(128,128,128,0.3)'}`,
            }}
          >
            {sseConnected ? '● 实时联动' : '○ 重连中'}
          </span>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button type="button" style={btnStyle(tab === 'dashboard')} onClick={() => setTab('dashboard')}>
            📊 流水线仪表盘
          </button>
          <button type="button" style={btnStyle(tab === 'context')} onClick={() => setTab('context')}>
            🎨 全局素材上下文
          </button>
          <button type="button" style={btnStyle(tab === 'models')} onClick={() => setTab('models')}>
            🤖 模型路由{config?.modelsConfigured === false ? ' · 待配置' : ''}
          </button>
          <button type="button" style={btnStyle(false)} onClick={() => void loadAll(workspaceCwd)}>
            刷新
          </button>
        </div>
      </div>

      {/* Live Pending-Review Banner */}
      {(liveAlert || waitingStages.length > 0) && (
        <div
          style={{
            ...cardStyle,
            background: 'rgba(217,119,6,0.13)',
            border: '1.5px solid #d97706',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 8,
            padding: '9px 12px',
          }}
        >
          <div style={{ minWidth: 0 }}>
            <div style={{ fontWeight: 800, fontSize: 12, color: '#b45309' }}>
              🔔 待人工审核：{liveAlert
                ? `${liveAlert.episodeId} · ${STAGES.find(s => s.id === liveAlert.stage)?.label || liveAlert.stage}`
                : waitingStages.map(s => s.label).join('、')}
            </div>
            {liveAlert?.summary && (
              <div style={{ fontSize: 11, opacity: 0.85, marginTop: 2 }}>{liveAlert.summary}</div>
            )}
          </div>
          <button
            type="button"
            style={{ ...btnStyle(true), background: '#d97706', flexShrink: 0, fontSize: 11, padding: '4px 10px' }}
            onClick={() => {
              const targetEp = liveAlert?.episodeId || currentEpisode?.episodeId
              const targetStage = liveAlert?.stage || waitingStages[0]?.id
              if (targetEp) setSelectedEp(targetEp)
              if (targetStage) setInspectStage(targetStage)
              setTab('dashboard')
              setLiveAlert(null)
            }}
          >
            立即审核
          </button>
        </div>
      )}

      {statusMsg && (
        <div style={{ ...cardStyle, padding: '8px 10px', fontSize: 12 }}>{statusMsg}</div>
      )}

      {/* INITIALIZATION WIZARD FOR NON-VIDEO WORKSPACES */}
      {initialized === false && workspaceCwd && (
        <div style={cardStyle}>
          <div style={{ fontWeight: 800, fontSize: 15, marginBottom: 6 }}>🎬 将当前工作区初始化为视频项目</div>
          <div style={{ fontSize: 12, opacity: 0.8, marginBottom: 12 }}>
            当前目录尚未配置视频项目。启用后会自动建好 <code>.dsh-video/project.yaml</code>、
            <code>素材/角色设定/</code>、<code>episodes/</code> 与完整 7 阶段仪表盘，且不污染其他普通代码工作区。
          </div>

          <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>项目名称</div>
          <input value={initName} onChange={e => setInitName(e.target.value)} style={{ ...inputStyle, marginBottom: 8 }} />

          <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>首集 ID</div>
          <input value={initEpId} onChange={e => setInitEpId(e.target.value)} style={{ ...inputStyle, marginBottom: 8 }} />

          <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 4 }}>视频生成方式</div>
          <select
            value={initVideoProvider}
            onChange={e => setInitVideoProvider(e.target.value)}
            style={{ ...inputStyle, marginBottom: 10 }}
          >
            <option value="volc-seedance">火山方舟 Seedance + Seedream（全自动 API）</option>
            <option value="manual-flow">Google Flow 人工首尾帧模式（manual-flow）</option>
          </select>

          <div style={{ borderTop: '1px solid rgba(128,128,128,0.2)', paddingTop: 8, marginBottom: 10 }}>
            <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 6 }}>预设首个主角 / 整体素材（可选，建完也可随时加）</div>
            <input placeholder="角色或素材名（如 小猫）" value={initCharName} onChange={e => setInitCharName(e.target.value)} style={{ ...inputStyle, marginBottom: 6 }} />
            <input placeholder="外观描述 Prompt 锚点" value={initCharPrompt} onChange={e => setInitCharPrompt(e.target.value)} style={{ ...inputStyle, marginBottom: 6 }} />
            <input placeholder="参考图绝对路径（可选）" value={initCharImg} onChange={e => setInitCharImg(e.target.value)} style={inputStyle} />
          </div>

          <button type="button" style={{ ...btnStyle(true), width: '100%', padding: '10px 14px' }} onClick={() => void initVideoProject()}>
            🚀 指定为视频项目并创建完整仪表盘
          </button>
        </div>
      )}

      {/* SUB-TAB 1: 7-STEP WORKFLOW DASHBOARD & INTERMEDIATE ARTIFACTS */}
      {initialized !== false && tab === 'dashboard' && (
        <div>
          {/* Episode Bar (project-level switcher & new episode trigger) */}
          <div style={{ ...cardStyle, padding: '8px 10px' }}>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <span style={{ fontSize: 11, opacity: 0.68, whiteSpace: 'nowrap', flexShrink: 0 }}>当前剧集</span>
              <select
                value={selectedEp}
                onChange={(e) => {
                  setSelectedEp(e.target.value)
                  const ep = episodes.find(x => x.episodeId === e.target.value)
                  if (ep) setInspectStage(ep.currentStage)
                }}
                style={{ ...inputStyle, flex: 1, minWidth: 0, fontWeight: 600 }}
              >
                {episodes.length === 0 && <option value="">暂无剧集</option>}
                {episodes.map(e => (
                  <option key={e.episodeId} value={e.episodeId}>
                    {e.title && e.title !== e.episodeId ? `${e.episodeId} · ${e.title}` : e.episodeId}
                  </option>
                ))}
              </select>
              <button
                type="button"
                style={btnStyle(false)}
                onClick={() => {
                  setShowNewEp(v => !v)
                  if (!newEpId) {
                    const nums = episodes
                      .map(e => Number(e.episodeId.match(/\d+/)?.[0] ?? 0))
                      .filter(n => n > 0)
                    const nextNum = (nums.length > 0 ? Math.max(...nums) : episodes.length) + 1
                    setNewEpId(`ep${String(nextNum).padStart(2, '0')}`)
                  }
                }}
              >
                {showNewEp ? '收起' : '+ 新建剧集'}
              </button>
            </div>
            {showNewEp && (
              <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginTop: 8, paddingTop: 8, borderTop: '1px solid rgba(128,128,128,0.16)' }}>
                <input
                  placeholder="输入新剧集 ID（如 ep09）"
                  value={newEpId}
                  onChange={e => setNewEpId(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void createEpisode()
                  }}
                  style={{ ...inputStyle, flex: 1, minWidth: 0 }}
                />
                <button type="button" style={btnStyle(true)} onClick={() => void createEpisode()}>创建并切换</button>
              </div>
            )}
          </div>

          {currentEpisode && (
            <>
              {/* Compact KPI Overview Strip */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8, marginBottom: 10 }}>
                <div style={{ ...cardStyle, marginBottom: 0, padding: '8px 12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 11, opacity: 0.68 }}>阶段进度</span>
                  <span style={{ fontSize: 15, fontWeight: 700, color: '#407560' }}>{approvedCount} / 7</span>
                </div>
                <div style={{ ...cardStyle, marginBottom: 0, padding: '8px 12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 11, opacity: 0.68 }}>动画镜头</span>
                  <span style={{ fontSize: 15, fontWeight: 700 }}>
                    {currentEpisode.shots.length > 0 ? `${readyShots} / ${currentEpisode.shots.length}` : '待分镜'}
                  </span>
                </div>
                <div style={{ ...cardStyle, marginBottom: 0, padding: '8px 12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 11, opacity: 0.68 }}>中间产物</span>
                  <span style={{ fontSize: 15, fontWeight: 700 }}>{totalArtifacts} 份</span>
                </div>
              </div>

              {/* Clickable 7-Stage Single-Row Progress Timeline */}
              <div style={cardStyle}>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'baseline',
                    gap: 8,
                    marginBottom: 10,
                    flexWrap: 'wrap',
                  }}
                >
                  <div style={{ fontWeight: 700, fontSize: 13 }}>
                    {currentEpisode.episodeId} · {currentEpisode.title || '未命名'}
                  </div>
                  <div style={{ fontSize: 11, opacity: 0.55 }}>点击任意阶段查看产物</div>
                </div>
                <div style={{ overflowX: 'auto', paddingBottom: 2 }}>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, minmax(76px, 1fr))', gap: 6 }}>
                    {STAGES.map((s) => {
                      const rec = currentEpisode.stages[s.id]
                      const status = rec?.status || 'pending'
                      const meta = STATUS_META[status] || { label: status, color: '#666' }
                      const selected = activeStageKey === s.id
                      const isDone = status === 'approved'
                      const isWaiting = status === 'waiting_review'
                      return (
                        <button
                          key={s.id}
                          type="button"
                          onClick={() => setInspectStage(s.id)}
                          style={{
                            textAlign: 'left',
                            padding: '7px 8px',
                            borderRadius: 8,
                            cursor: 'pointer',
                            color: 'inherit',
                            minWidth: 0,
                            background: selected
                              ? 'rgba(64,117,96,0.14)'
                              : isWaiting
                                ? 'rgba(217,119,6,0.08)'
                                : isDone
                                  ? 'rgba(64,117,96,0.05)'
                                  : 'transparent',
                            border: selected
                              ? '1px solid #407560'
                              : isWaiting
                                ? '1px solid rgba(217,119,6,0.5)'
                                : '1px solid rgba(128,128,128,0.22)',
                            boxShadow: selected ? 'inset 0 0 0 1px #407560' : 'none',
                          }}
                        >
                          <div
                            style={{
                              fontWeight: 600,
                              fontSize: 11.5,
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                            title={s.label}
                          >
                            {s.label}
                          </div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 4, fontSize: 10, whiteSpace: 'nowrap' }}>
                            <span
                              style={{
                                width: 6,
                                height: 6,
                                borderRadius: '50%',
                                background: meta.color,
                                flexShrink: 0,
                                display: 'inline-block',
                              }}
                            />
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', opacity: status === 'pending' ? 0.65 : 0.92 }}>
                              {meta.label}
                            </span>
                            {rec && rec.version > 0 && <span style={{ opacity: 0.55 }}>v{rec.version}</span>}
                          </div>
                        </button>
                      )
                    })}
                  </div>
                </div>
              </div>

              {/* Stage Detail & Intermediate Artifacts */}
              {stageRec && (
                <div style={cardStyle}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                    <div style={{ fontWeight: 700 }}>
                      {STAGES.find(s => s.id === activeStageKey)?.label} · 中间结果与质检
                    </div>
                    <span style={{ fontSize: 11, padding: '2px 8px', borderRadius: 99, background: (STATUS_META[stageRec.status]?.color || '#666'), color: '#fff' }}>
                      {STATUS_META[stageRec.status]?.label || stageRec.status} (v{stageRec.version})
                    </span>
                  </div>
                  <div style={{ fontSize: 12, opacity: 0.85, marginBottom: 10 }}>
                    {stageRec.summary || STAGES.find(s => s.id === activeStageKey)?.desc}
                  </div>

                  {/* Auto-QC Report Box */}
                  {stageRec.qcReport && (
                    <div style={{
                      padding: '8px 10px', borderRadius: 8, marginBottom: 10, fontSize: 12,
                      background: stageRec.qcReport.passed ? 'rgba(64,117,96,0.12)' : 'rgba(217,119,6,0.14)',
                      border: `1px solid ${stageRec.qcReport.passed ? '#407560' : '#d97706'}`,
                    }}>
                      <div style={{ fontWeight: 700 }}>
                        {stageRec.qcReport.passed ? '✅ 机器质检通过' : '⚠️ 机器质检发现提醒'}
                        {stageRec.qcReport.durationSec ? ` · ${stageRec.qcReport.durationSec.toFixed(1)}s` : ''}
                        {stageRec.qcReport.fps ? ` · ${stageRec.qcReport.fps}fps` : ''}
                      </div>
                      {stageRec.qcReport.issues.map((iss, idx) => (
                        <div key={idx} style={{ fontSize: 11, marginTop: 3 }}>
                          [{iss.severity}] {iss.code}: {iss.message}
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Artifacts Gallery */}
                  {stageRec.artifacts.length > 0 ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginBottom: 10 }}>
                      {stageRec.artifacts.map((art) => {
                        const lower = art.toLowerCase()
                        const src = `${API_BASE}/media?path=${encodeURIComponent(art)}`
                        const name = art.split('/').pop() || art
                        if (lower.endsWith('.mp4')) {
                          return (
                            <div key={art}>
                              <div style={{ fontSize: 11, opacity: 0.75, marginBottom: 3 }}>🎬 {name}</div>
                              <video controls src={src} style={{ width: '100%', borderRadius: 8 }} />
                            </div>
                          )
                        }
                        if (lower.endsWith('.jpg') || lower.endsWith('.jpeg') || lower.endsWith('.png')) {
                          return (
                            <div key={art}>
                              <div style={{ fontSize: 11, opacity: 0.75, marginBottom: 3 }}>🖼️ {name}</div>
                              <img src={src} alt={name} style={{ width: '100%', borderRadius: 8 }} />
                            </div>
                          )
                        }
                        if (lower.endsWith('.wav')) {
                          return (
                            <div key={art}>
                              <div style={{ fontSize: 11, opacity: 0.75, marginBottom: 3 }}>🎙️ {name}</div>
                              <audio controls src={src} style={{ width: '100%' }} />
                            </div>
                          )
                        }
                        return (
                          <a key={art} href={src} target="_blank" rel="noreferrer" style={{ fontSize: 12, color: '#407560' }}>
                            📄 {name}
                          </a>
                        )
                      })}
                    </div>
                  ) : (
                    <div style={{ fontSize: 12, opacity: 0.6, marginBottom: 10 }}>该步骤暂无已提交的中间产物。</div>
                  )}

                  {/* Per-Shot Storyboard (stage 4) or Clips (stage 5) Matrix ONLY */}
                  {(activeStageKey === 'storyboard' || activeStageKey === 'clips') && currentEpisode.shots.length > 0 && (() => {
                    const shots = currentEpisode.shots
                    const maxDur = Math.max(
                      1,
                      ...shots.map(sh => Math.max(sh.audioDurationSec ?? 0, sh.videoDurationSec ?? sh.durationSec ?? 0)),
                    )
                    const totalAudio = shots.reduce((s, sh) => s + (sh.audioDurationSec ?? 0), 0)
                    const totalVideo = shots.reduce((s, sh) => s + (sh.videoDurationSec ?? sh.durationSec ?? 0), 0)
                    const driftCount = shots.filter((sh) => {
                      if (sh.audioDurationSec === undefined) return false
                      const v = sh.videoDurationSec ?? sh.durationSec ?? 0
                      return Math.abs(v - sh.audioDurationSec) > 0.5
                    }).length

                    return (
                      <div style={{ borderTop: '1px solid rgba(128,128,128,0.2)', paddingTop: 10, marginTop: 10 }}>
                        {/* Lightweight Audio vs Video Duration Alignment Strip */}
                        <div
                          style={{
                            padding: '9px 10px',
                            borderRadius: 8,
                            marginBottom: 10,
                            background: 'rgba(14,165,233,0.06)',
                            border: '1px solid rgba(14,165,233,0.22)',
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, flexWrap: 'wrap', gap: 4 }}>
                            <span style={{ fontWeight: 700, fontSize: 12 }}>🎙️ 镜头配音 vs 动画时长对照</span>
                            <span style={{ fontSize: 11, opacity: 0.85 }}>
                              配音 {totalAudio.toFixed(1)}s / 动画 {totalVideo.toFixed(1)}s
                              {driftCount > 0 ? (
                                <b style={{ color: '#d97706', marginLeft: 6 }}>⚠ {driftCount} 镜需对齐</b>
                              ) : (
                                <b style={{ color: '#059669', marginLeft: 6 }}>✓ 整体对齐</b>
                              )}
                            </span>
                          </div>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                            {shots.map((sh) => {
                              const audioSec = sh.audioDurationSec
                              const videoSec = sh.videoDurationSec ?? sh.durationSec ?? 0
                              const delta = audioSec !== undefined ? videoSec - audioSec : undefined
                              const audioPct = audioSec !== undefined ? Math.max(4, Math.min(100, (audioSec / maxDur) * 100)) : 0
                              const videoPct = Math.max(4, Math.min(100, (videoSec / maxDur) * 100))
                              const deltaColor = delta === undefined
                                ? '#6b7280'
                                : Math.abs(delta) <= 0.5
                                  ? '#059669'
                                  : delta < -0.5
                                    ? '#dc2626'
                                    : '#d97706'
                              const deltaText = delta === undefined
                                ? '无配音'
                                : Math.abs(delta) <= 0.5
                                  ? `✓ 对齐 (${delta >= 0 ? '+' : ''}${delta.toFixed(1)}s)`
                                  : delta < -0.5
                                    ? `⚠ 动画偏短 (${delta.toFixed(1)}s)`
                                    : `⏱ 留白偏长 (+${delta.toFixed(1)}s)`

                              return (
                                <div key={`align-${sh.id}`} style={{ fontSize: 11 }}>
                                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 2 }}>
                                    <span style={{ fontWeight: 600 }}>
                                      {sh.id} · {sh.title}
                                    </span>
                                    <span style={{ fontWeight: 700, color: deltaColor, fontSize: 10 }}>{deltaText}</span>
                                  </div>
                                  {sh.narrationPreview && (
                                    <div style={{ fontSize: 10, opacity: 0.7, marginBottom: 3, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                      「{sh.narrationPreview}」
                                    </div>
                                  )}
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                      <span style={{ width: 58, flexShrink: 0, fontSize: 10, opacity: 0.8 }}>
                                        🎙️ {audioSec !== undefined ? `${audioSec.toFixed(1)}s${sh.audioDurationEstimated ? '~' : ''}` : '--'}
                                      </span>
                                      <div style={{ flex: 1, height: 6, borderRadius: 3, background: 'rgba(128,128,128,0.15)', overflow: 'hidden' }}>
                                        {audioSec !== undefined && (
                                          <div style={{ width: `${audioPct}%`, height: '100%', background: '#0ea5e9', borderRadius: 3 }} />
                                        )}
                                      </div>
                                    </div>
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                      <span style={{ width: 58, flexShrink: 0, fontSize: 10, opacity: 0.8 }}>
                                        🎬 {videoSec.toFixed(1)}s
                                      </span>
                                      <div style={{ flex: 1, height: 6, borderRadius: 3, background: 'rgba(128,128,128,0.15)', overflow: 'hidden' }}>
                                        <div style={{ width: `${videoPct}%`, height: '100%', background: '#10b981', borderRadius: 3 }} />
                                      </div>
                                    </div>
                                  </div>
                                </div>
                              )
                            })}
                          </div>
                        </div>

                        <div style={{ fontWeight: 700, fontSize: 12, marginBottom: 8 }}>
                          {activeStageKey === 'storyboard'
                            ? '🖼️ 分镜首尾帧对比（可勾选单独重画）'
                            : '🎞️ 单镜动画生成结果（可勾选单独重抽）'}
                        </div>
                        {shots.map(sh => (
                          <div key={sh.id} style={{ padding: 8, borderRadius: 8, border: '1px solid rgba(128,128,128,0.2)', marginBottom: 8 }}>
                            <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12, marginBottom: 6 }}>
                              <span>
                                <input
                                  type="checkbox"
                                  checked={redoShots.includes(sh.id)}
                                  onChange={e =>
                                    setRedoShots(prev => (e.target.checked ? [...prev, sh.id] : prev.filter(x => x !== sh.id)))
                                  }
                                />{' '}
                                <b>{sh.id}</b> · {sh.title}
                              </span>
                              <span style={{ fontSize: 11, opacity: 0.75 }}>
                                {sh.audioDurationSec !== undefined ? `🎙️${sh.audioDurationSec.toFixed(1)}s / ` : ''}
                                🎬{(sh.videoDurationSec ?? sh.durationSec ?? 0).toFixed(1)}s · {sh.status}
                              </span>
                            </label>
                            {activeStageKey === 'storyboard' && (
                              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                                {sh.startFramePath && (
                                  <img
                                    src={`${API_BASE}/media?path=${encodeURIComponent(sh.startFramePath)}`}
                                    alt="start"
                                    style={{ width: '100%', borderRadius: 6 }}
                                  />
                                )}
                                {sh.endFramePath && (
                                  <img
                                    src={`${API_BASE}/media?path=${encodeURIComponent(sh.endFramePath)}`}
                                    alt="end"
                                    style={{ width: '100%', borderRadius: 6 }}
                                  />
                                )}
                              </div>
                            )}
                            {activeStageKey === 'clips' && (
                              sh.clipPath && sh.status === 'ready' ? (
                                <video
                                  controls
                                  src={`${API_BASE}/media?path=${encodeURIComponent(sh.clipPath)}`}
                                  style={{ width: '100%', borderRadius: 6, marginTop: 6 }}
                                />
                              ) : (
                                <div style={{ fontSize: 11, opacity: 0.65 }}>等待生成或待重抽视频片段...</div>
                              )
                            )}
                          </div>
                        ))}
                      </div>
                    )
                  })()}

                  {/* Review Action Box */}
                  <div style={{ borderTop: '1px solid rgba(128,128,128,0.2)', paddingTop: 10, marginTop: 10 }}>
                    <textarea
                      rows={2}
                      placeholder="填写本步骤审核意见或打回修改要求..."
                      value={feedback}
                      onChange={e => setFeedback(e.target.value)}
                      style={{ ...inputStyle, marginBottom: 8 }}
                    />
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, opacity: 0.85, marginBottom: 8, cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={handoffNewSession}
                        onChange={(e) => {
                          const next = e.target.checked
                          setHandoffNewSession(next)
                          try {
                            window.localStorage.setItem('abel-vsh:handoff-new-session', String(next))
                          } catch {
                            // Ignore storage quota or private-mode restrictions
                          }
                        }}
                      />
                      <span>过审后自动交接至新会话（清理上下文，附带上游产物清单）</span>
                    </label>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                      <button type="button" style={btnStyle(true)} onClick={() => void submitDecision('approve')}>
                        ✅ 审核通过，走下一步
                      </button>
                      <select
                        value={rollbackTo}
                        onChange={e => setRollbackTo(e.target.value)}
                        style={{ ...inputStyle, width: 'auto' }}
                      >
                        <option value="">打回重做当前步</option>
                        {STAGES.slice(0, STAGES.findIndex(s => s.id === activeStageKey)).map(s => (
                          <option key={s.id} value={s.id}>回退到 {s.label}</option>
                        ))}
                      </select>
                      <button type="button" style={btnStyle(false)} onClick={() => void submitDecision('reject')}>
                        ↩️ 未通过，回退状态
                      </button>
                    </div>
                  </div>

                  {/* Review History Log */}
                  {stageRec.reviewHistory && stageRec.reviewHistory.length > 0 && (
                    <div style={{ borderTop: '1px solid rgba(128,128,128,0.2)', paddingTop: 8, marginTop: 10 }}>
                      <div style={{ fontSize: 11, fontWeight: 700, opacity: 0.75, marginBottom: 4 }}>审批记录</div>
                      {stageRec.reviewHistory.map((h, idx) => (
                        <div key={idx} style={{ fontSize: 11, opacity: 0.85, marginBottom: 3 }}>
                          {h.action === 'approve' ? '✅ 通过' : '↩️ 打回'} · {h.channel} · {h.decidedAt.slice(0, 19).replace('T', ' ')}
                          {h.feedback ? ` — ${h.feedback}` : ''}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* SUB-TAB 2: GLOBAL WORKSPACE CONTEXT & ASSETS */}
      {tab === 'context' && config && (
        <div>
          <div style={cardStyle}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginBottom: 8, flexWrap: 'wrap' }}>
              <div style={{ fontWeight: 700 }}>🎨 人物形象与整体素材（自动注入 DSH 全局 Prompt）</div>
              <button
                type="button"
                style={{ ...btnStyle(false), fontSize: 11, padding: '3px 8px' }}
                onClick={() => {
                  const promptText = [
                    `请通过简洁的对话一步步帮我配置或更新「${config.name}」（${workspaceCwd}）的全局素材上下文，最后调用 video_update_context 帮我保存：`,
                    '1. 人物形象（角色名、固定外观 Prompt、参考图路径）',
                    '2. 常驻场景与整体风格素材（常驻场景/画风 Prompt、参考图路径）',
                    '3. 角色配音设定（Edge-TTS 音色、音高、语速）',
                    '4. 如当前工作区已有历史剧集素材，可先帮我自动整理沉淀',
                  ].join('\n')
                  window.dispatchEvent(new CustomEvent('abel-vsh:send-session-prompt', {
                    detail: { sessionId, text: promptText },
                  }))
                }}
              >
                💬 对话式配置素材
              </button>
            </div>
            {Object.entries(config.characters).map(([key, char]) => (
              <div key={key} style={{ borderTop: '1px solid rgba(128,128,128,0.18)', paddingTop: 10, marginTop: 10 }}>
                <div style={{ fontWeight: 600, marginBottom: 6 }}>{char.displayName}</div>
                {char.referenceImages.length > 0 && (
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
                    {char.referenceImages.map(imgPath => (
                      <img
                        key={imgPath}
                        src={`${API_BASE}/media?path=${encodeURIComponent(imgPath)}`}
                        alt={key}
                        title={imgPath}
                        style={{ width: 76, height: 76, objectFit: 'cover', borderRadius: 8, border: '1px solid rgba(128,128,128,0.3)' }}
                      />
                    ))}
                  </div>
                )}
                <div style={{ fontSize: 11, opacity: 0.75, marginBottom: 4 }}>固定外观锚点（Prompt）：</div>
                <textarea
                  value={char.appearancePrompt}
                  rows={2}
                  style={inputStyle}
                  onChange={e =>
                    setConfig({
                      ...config,
                      characters: {
                        ...config.characters,
                        [key]: { ...char, appearancePrompt: e.target.value },
                      },
                    })
                  }
                />
                <div style={{ fontSize: 11, opacity: 0.75, margin: '6px 0 4px' }}>参考图绝对路径（每行一条）：</div>
                <textarea
                  value={char.referenceImages.join('\n')}
                  rows={2}
                  style={inputStyle}
                  onChange={e =>
                    setConfig({
                      ...config,
                      characters: {
                        ...config.characters,
                        [key]: {
                          ...char,
                          referenceImages: e.target.value.split('\n').map(s => s.trim()).filter(Boolean),
                        },
                      },
                    })
                  }
                />
              </div>
            ))}
            <div style={{ display: 'flex', gap: 6, marginTop: 10 }}>
              <input
                placeholder="新增角色名..."
                value={newCharName}
                onChange={e => setNewCharName(e.target.value)}
                style={inputStyle}
              />
              <button type="button" style={btnStyle(false)} onClick={addCharacter}>+ 新增</button>
            </div>
          </div>

          <div style={cardStyle}>
            <div style={{ fontWeight: 700, marginBottom: 4 }}>🏞️ 常驻场景与整体风格素材（每集自动沉淀）</div>
            <div style={{ fontSize: 11, opacity: 0.72, marginBottom: 8 }}>
              ④ 首尾帧过审与 ⑦ 成片交付时会自动归档新角色/新场景至此，并实时注入 DSH 全局 Prompt。
            </div>
            {Object.entries(config.scenes ?? {}).length === 0 && (
              <div style={{ fontSize: 12, opacity: 0.65, padding: '4px 0' }}>
                暂无常驻场景素材（可手动新增，或等首尾帧过审后由 Agent 自动沉淀）。
              </div>
            )}
            {Object.entries(config.scenes ?? {}).map(([key, sc]) => (
              <div key={key} style={{ borderTop: '1px solid rgba(128,128,128,0.18)', paddingTop: 10, marginTop: 10 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <span style={{ fontWeight: 600 }}>{sc.displayName}</span>
                  <button
                    type="button"
                    style={{ ...btnStyle(false), padding: '2px 8px', fontSize: 11 }}
                    onClick={() => {
                      const next = Object.fromEntries(
                        Object.entries(config.scenes ?? {}).filter(([k]) => k !== key),
                      )
                      setConfig({ ...config, scenes: next })
                    }}
                  >
                    删除
                  </button>
                </div>
                {sc.referenceImages.length > 0 && (
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
                    {sc.referenceImages.map(imgPath => (
                      <img
                        key={imgPath}
                        src={`${API_BASE}/media?path=${encodeURIComponent(imgPath)}`}
                        alt={key}
                        title={imgPath}
                        style={{
                          width: 96,
                          height: 54,
                          objectFit: 'cover',
                          borderRadius: 6,
                          border: '1px solid rgba(128,128,128,0.3)',
                        }}
                      />
                    ))}
                  </div>
                )}
                <div style={{ fontSize: 11, opacity: 0.75, marginBottom: 4 }}>场景 / 风格提示词（Prompt）：</div>
                <textarea
                  value={sc.visualPrompt}
                  rows={2}
                  style={inputStyle}
                  onChange={e =>
                    setConfig({
                      ...config,
                      scenes: {
                        ...(config.scenes ?? {}),
                        [key]: { ...sc, visualPrompt: e.target.value },
                      },
                    })
                  }
                />
                <div style={{ fontSize: 11, opacity: 0.75, margin: '6px 0 4px' }}>参考图绝对路径（每行一条，最多 4 张）：</div>
                <textarea
                  value={sc.referenceImages.join('\n')}
                  rows={2}
                  style={inputStyle}
                  onChange={e =>
                    setConfig({
                      ...config,
                      scenes: {
                        ...(config.scenes ?? {}),
                        [key]: {
                          ...sc,
                          referenceImages: e.target.value.split('\n').map(s => s.trim()).filter(Boolean),
                        },
                      },
                    })
                  }
                />
              </div>
            ))}
            <div style={{ display: 'flex', gap: 6, marginTop: 10 }}>
              <input
                placeholder="新增常驻场景或风格名（如：客厅、绘本总画风）..."
                value={newSceneName}
                onChange={e => setNewSceneName(e.target.value)}
                style={inputStyle}
              />
              <button type="button" style={btnStyle(false)} onClick={addScene}>+ 新增</button>
            </div>
          </div>

          <div style={cardStyle}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', marginBottom: 8 }}>
              <div style={{ fontWeight: 700 }}>🎙️ 角色配音设定</div>
              <span style={{ fontSize: 11, opacity: 0.6 }}>调整音色/音高/语速后可直接点试听</span>
            </div>
            {Object.entries(config.voices).map(([role, v]) => {
              const isLoading = previewLoadingRole === role
              const isPlaying = playingRole === role
              return (
                <div
                  key={role}
                  style={{ display: 'grid', gridTemplateColumns: '56px 1fr 66px 60px auto', gap: 6, marginBottom: 6, alignItems: 'center' }}
                >
                  <span style={{ fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={role}>
                    {role}
                  </span>
                  <input
                    value={v.voice}
                    style={inputStyle}
                    onChange={e => setConfig({ ...config, voices: { ...config.voices, [role]: { ...v, voice: e.target.value } } })}
                  />
                  <input
                    value={v.pitch || ''}
                    placeholder="音高"
                    style={inputStyle}
                    onChange={e => setConfig({ ...config, voices: { ...config.voices, [role]: { ...v, pitch: e.target.value } } })}
                  />
                  <input
                    value={v.rate || ''}
                    placeholder="语速"
                    style={inputStyle}
                    onChange={e => setConfig({ ...config, voices: { ...config.voices, [role]: { ...v, rate: e.target.value } } })}
                  />
                  <button
                    type="button"
                    disabled={isLoading}
                    style={{ ...btnStyle(isPlaying), padding: '5px 9px', fontSize: 11 }}
                    onClick={() => void previewVoice(role, v)}
                  >
                    {isLoading ? '⏳ 合成中' : isPlaying ? '⏹ 停止' : '▶ 试听'}
                  </button>
                </div>
              )
            })}
          </div>

          <button type="button" style={{ ...btnStyle(true), width: '100%', padding: '10px 14px' }} onClick={() => void saveConfig()}>
            💾 保存工作区全局素材（立即同步至 DSH Prompt）
          </button>

          {episodeLog && (
            <div style={{ ...cardStyle, marginTop: 12 }}>
              <div style={{ fontWeight: 700, marginBottom: 6 }}>📚 已产出内容记忆（剧集历史）</div>
              <pre style={{ whiteSpace: 'pre-wrap', fontSize: 11, opacity: 0.85, maxHeight: 180, overflowY: 'auto', margin: 0 }}>
                {episodeLog}
              </pre>
            </div>
          )}
        </div>
      )}

      {/* SUB-TAB 3: MULTIMODAL MODEL ROUTING & REVIEW WEBHOOK */}
      {tab === 'models' && config && (
        <div>
          <div style={cardStyle}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8, gap: 6, flexWrap: 'wrap' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span style={{ fontWeight: 700 }}>🤖 多模态模型路由</span>
                <span
                  style={{
                    fontSize: 10,
                    fontWeight: 700,
                    padding: '1px 6px',
                    borderRadius: 999,
                    background: config.modelsConfigured === false ? 'rgba(217,119,6,0.14)' : 'rgba(16,185,129,0.14)',
                    color: config.modelsConfigured === false ? '#b45309' : '#059669',
                  }}
                >
                  {config.modelsConfigured === false ? '待对话配置' : '已配置'}
                </span>
              </div>
              <button
                type="button"
                style={{ ...btnStyle(false), fontSize: 11, padding: '3px 8px' }}
                onClick={() => {
                  window.dispatchEvent(new CustomEvent('abel-vsh:start-model-setup', { detail: { cwd: workspaceCwd, name: config.name } }))
                }}
              >
                💬 对话式配置厂商
              </button>
            </div>
            <div style={{ fontSize: 11, opacity: 0.72, marginBottom: 10 }}>
              各环节模型与 API Key（写入工作区 <code>.env</code> 后热生效，无需重启）。
            </div>
            {([
              ['scriptLLM', '编剧 LLM'],
              ['roughcut', '粗剪引擎'],
              ['imageGen', '首尾帧生图'],
              ['videoGen', '视频生成模型'],
              ['tts', '配音引擎'],
            ] as const).map(([key, label]) => (
              <div key={key} style={{ display: 'grid', gridTemplateColumns: '86px 120px 1fr', gap: 6, marginBottom: 6, alignItems: 'center' }}>
                <span style={{ fontSize: 12 }}>{label}</span>
                <input
                  value={config.models[key].provider}
                  style={inputStyle}
                  onChange={e =>
                    setConfig({
                      ...config,
                      models: { ...config.models, [key]: { ...config.models[key], provider: e.target.value } },
                    })
                  }
                />
                <input
                  value={config.models[key].model}
                  style={inputStyle}
                  onChange={e =>
                    setConfig({
                      ...config,
                      models: { ...config.models, [key]: { ...config.models[key], model: e.target.value } },
                    })
                  }
                />
              </div>
            ))}
          </div>

          <div style={cardStyle}>
            <div style={{ fontWeight: 700, marginBottom: 6 }}>💬 人工审核微信 Webhook（企微机器人）</div>
            <input
              placeholder="https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=..."
              value={config.review.wechatWebhookUrl || ''}
              style={inputStyle}
              onChange={e =>
                setConfig({
                  ...config,
                  review: { ...config.review, wechatWebhookUrl: e.target.value },
                })
              }
            />
          </div>

          <button type="button" style={{ ...btnStyle(true), width: '100%', padding: '10px 14px' }} onClick={() => void saveConfig()}>
            💾 保存模型路由与通知配置
          </button>
        </div>
      )}
    </div>
  )
}
