// Core domain abstractions for Video Harness Agent (DSH / Cordis)

export type StageName =
  | 'topic'       // 1. 选题
  | 'outline'     // 2. 故事梗概与对白脚本
  | 'roughcut'    // 3. 粗剪视频（配音 + 草图/卡片 + 机器质检）
  | 'storyboard'  // 4. 分镜表与首尾帧（锁角色形象）
  | 'clips'       // 5. 视频模型生成真动画镜头（如 Seedance）
  | 'assembly'    // 6. Remotion 精剪拼接 + 机器质检
  | 'final'      // 7. 定稿交付（更新剧集记录 + 标题简介）

export const STAGE_ORDER: StageName[] = [
  'topic',
  'outline',
  'roughcut',
  'storyboard',
  'clips',
  'assembly',
  'final',
]

export const STAGE_LABELS: Record<StageName, string> = {
  topic: '① 选题',
  outline: '② 故事梗概与对白',
  roughcut: '③ 粗剪视频',
  storyboard: '④ 分镜与首尾帧',
  clips: '⑤ 动画镜头生成',
  assembly: '⑥ 精剪拼接',
  final: '⑦ 最终成片交付',
}

export type StageStatus =
  | 'pending'
  | 'running'
  | 'auto_qc'
  | 'waiting_review'
  | 'approved'
  | 'revision_requested'

export interface CharacterSpec {
  displayName: string
  appearancePrompt: string
  referenceImages: string[]
}

export interface SceneAssetSpec {
  displayName: string
  visualPrompt: string
  referenceImages: string[]
  kind?: 'scene' | 'prop' | 'style' | undefined
}

export interface VoiceSpec {
  provider: 'edge-tts' | 'volc-tts'
  voice: string
  pitch?: string | undefined
  rate?: string | undefined
  samplePath?: string | undefined
}

export interface ModelRef {
  provider: string   // e.g. 'volc-seedance', 'volc-seedream', 'manual-flow', 'remotion-animatic', 'edge-tts'
  model: string      // e.g. 'doubao-seedance-2-5-flash-261115', 'doubao-seedream-5-0-pro-260628'
  options?: Record<string, unknown>
}

export interface VideoProjectConfig {
  id: string
  name: string
  description?: string
  workspaceDir: string
  guidelinesPath?: string
  episodeLogPath?: string
  remotionTemplateDir?: string
  characters: Record<string, CharacterSpec>
  scenes?: Record<string, SceneAssetSpec> | undefined
  voices: Record<string, VoiceSpec>
  modelsConfigured?: boolean | undefined
  models: {
    scriptLLM: ModelRef
    roughcut: ModelRef
    imageGen: ModelRef
    videoGen: ModelRef
    tts: ModelRef
  }
  review: {
    channels: string[]
    gates: StageName[]
    autoQcBeforeReview: boolean
    wechatWebhookUrl?: string
  }
}

export interface ShotSpec {
  id: string                   // e.g. 'shot-01'
  sceneIndices: number[]       // dialogue line indices covered by this shot
  title: string
  type: 'story' | 'card'       // 'story' uses AI video; 'card' uses Remotion UI
  durationSec: number
  audioDurationSec?: number | undefined
  audioDurationEstimated?: boolean | undefined
  videoDurationSec?: number | undefined
  narrationPreview?: string | undefined
  imagePromptStart?: string
  imagePromptEnd?: string
  videoPrompt?: string
  startFramePath?: string
  endFramePath?: string
  clipPath?: string
  status: 'pending' | 'keyframes_ready' | 'generating' | 'ready' | 'needs_redo'
  taskId?: string | undefined
  feedback?: string | undefined
}

export interface AutoQcReport {
  passed: boolean
  checkedAt: string
  videoPath: string
  durationSec?: number | undefined
  fps?: number | undefined
  frameCount?: number | undefined
  issues: Array<{
    severity: 'error' | 'warning'
    code: string
    timeRange?: string | undefined
    message: string
  }>
}

export interface StageRecord {
  stage: StageName
  status: StageStatus
  version: number
  summary?: string | undefined
  artifacts: string[]          // file paths produced in this stage
  qcReport?: AutoQcReport | undefined
  updatedAt: string
  reviewHistory: ReviewDecision[]
}

export interface EpisodeState {
  projectId: string
  episodeId: string            // e.g. 'ep07'
  title?: string | undefined
  currentStage: StageName
  createdAt: string
  updatedAt: string
  episodeDir: string
  stages: Record<StageName, StageRecord>
  shots: ShotSpec[]
}

export interface ReviewRequest {
  reviewId: string
  projectId: string
  projectName: string
  workspaceDir?: string | undefined
  episodeId: string
  stage: StageName
  stageLabel: string
  version: number
  summary: string
  artifacts: string[]
  qcReport?: AutoQcReport | undefined
  shots?: ShotSpec[] | undefined
  reviewUrl: string
}

export interface ReviewDecision {
  projectId: string
  episodeId: string
  stage: StageName
  action: 'approve' | 'reject'
  reviewer: string
  channel: string
  feedback?: string | undefined
  redoShotIds?: string[] | undefined       // optional shot-level redo list
  rollbackToStage?: StageName | undefined  // optional target stage to roll back to on reject
  decidedAt: string
}

export interface ImageGenInput {
  prompt: string
  refImages: string[]
  lockedFrame?: string | undefined
  aspectRatio?: '16:9' | '9:16' | undefined
  outputPath: string
  model: ModelRef
  workspaceDir?: string | undefined
}

export interface VideoGenInput {
  prompt: string
  firstFrame: string
  lastFrame?: string | undefined
  refImages?: string[] | undefined
  durationSec: number
  resolution?: '720p' | '1080p' | undefined
  aspectRatio?: '16:9' | '9:16' | undefined
  outputPath: string
  model: ModelRef
  workspaceDir?: string | undefined
}

export interface ImageProvider {
  readonly id: string
  generate(input: ImageGenInput): Promise<{ path: string; note?: string }>
}

export interface VideoProvider {
  readonly id: string
  submit(input: VideoGenInput): Promise<{ taskId: string; status: 'submitted' | 'manual_pending'; note?: string }>
  poll(taskId: string, outputPath: string, model: ModelRef, workspaceDir?: string): Promise<{ status: 'running' | 'succeeded' | 'failed'; path?: string; error?: string }>
}

export interface TTSProvider {
  readonly id: string
  synthesizeLine(text: string, voice: VoiceSpec, outputWavPath: string): Promise<{ wavPath: string; durationFrames: number }>
}

export interface ReviewChannel {
  readonly id: string
  notifyGate(request: ReviewRequest): Promise<{ ok: boolean; detail?: string }>
}
