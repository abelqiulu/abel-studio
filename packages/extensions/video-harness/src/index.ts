/**
 * Native DeepSeek Harness (DSH) Video Production Harness: multi-project context,
 * 7-stage human review, pluggable providers & bundled video skills.
 */

import fs from 'node:fs'
import { readFile } from 'node:fs/promises'
import path, { join, sep } from 'node:path'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { BUNDLED_SKILL_RANK, type SkillCandidate } from '@deepseek-ai/dsh-skill'
import type {} from '@deepseek-ai/dsh-system-prompt'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { JsonValue } from '@deepseek-ai/dsh-util-values'
import { parse as parseYaml } from 'yaml'
import { ProjectStore } from './core/project-store.js'
import { VideoPipeline } from './core/pipeline.js'
import { buildMediaEnv, resolveMediaBinaries, runAutoQc } from './core/media-binaries.js'
import { generatePreviewFrames, resolveRemotionBin } from './core/preview-frames.js'
import type { AutoQcReport, ShotSpec, StageName } from './core/types.js'
import { MediaProviderRegistry } from './providers/registry.js'
import { VolcSeedanceProvider } from './providers/volc-seedance.js'
import { VolcSeedreamProvider } from './providers/volc-seedream.js'
import { ManualFlowVideoProvider, ManualImportImageProvider } from './providers/manual-flow.js'
import { EdgeTTSProvider } from './providers/edge-tts.js'
import { DshChatReviewChannel, ReviewGateway } from './review/gateway.js'
import { WeChatWeComChannel } from './review/wechat-channel.js'
import { LocalWebReviewer } from './review/web-reviewer.js'

const execFileAsync = promisify(execFile)
const SKILL_NAMES = ['remotion-compose', 'video-auto-qc', 'script-continuity', 'media-api-cookbook'] as const

export interface Config {
  projectsRoot?: string
  skillsRoot?: string
  defaultProject?: string
  reviewerPort?: number
  reviewerPublicUrl?: string
  autoStartReviewer?: boolean
  wechatWebhookUrl?: string
}

export interface ResolvedConfig extends Config {
  defaultProject: string
  reviewerPort: number
  autoStartReviewer: boolean
}

export const Config: z<Config, ResolvedConfig> = z.object({
  projectsRoot: z.string().min(1),
  skillsRoot: z.string().min(1),
  defaultProject: z.string().default(''),
  reviewerPort: z.number().default(3880),
  reviewerPublicUrl: z.string(),
  autoStartReviewer: z.boolean().default(true),
  wechatWebhookUrl: z.string(),
})

export const name = 'video-harness'
export const inject = ['tools', 'skills', 'systemPrompt']

function parseSkill(raw: string, filePath: string): { description: string; content: string } {
  const fm = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/u.exec(raw)
  if (fm?.[1] === undefined) throw new Error(`video-harness: ${filePath} missing YAML frontmatter`)
  const meta = parseYaml(fm[1]) as { description?: unknown } | null
  if (typeof meta?.description !== 'string' || !meta.description) {
    throw new Error(`video-harness: ${filePath} missing description`)
  }
  return { description: meta.description, content: raw.slice(fm[0].length).trim() }
}

const jsonOutput = {
  schema: { type: 'json' as const },
  render: (_args: unknown, value: JsonValue) => [{ type: 'text' as const, text: JSON.stringify(value, null, 2) }],
}

/**
 * Strip `undefined` object properties and non-finite numbers so tool outputs
 * always satisfy DSH's strict lossless-JSON validation.
 */
function toLosslessJson(value: unknown): JsonValue {
  if (value === null || value === undefined) return null
  if (typeof value === 'boolean' || typeof value === 'string') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (Array.isArray(value)) return value.map(item => toLosslessJson(item))
  if (typeof value === 'object') {
    const out: { [key: string]: JsonValue } = {}
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue
      if (typeof v === 'number' && !Number.isFinite(v)) continue
      out[k] = toLosslessJson(v)
    }
    return out
  }
  return String(value)
}

function hasNonEmptyFile(filePath: string): boolean {
  try {
    return fs.statSync(filePath).size > 0
  } catch {
    return false
  }
}

const MAX_GLOBAL_REF_IMAGES = 4

function archiveReferenceImages(
  workspaceDir: string,
  subdir: string,
  assetId: string,
  existing: string[],
  added: string[],
): string[] {
  const archiveDir = path.join(workspaceDir, '素材', subdir)
  const resolvedArchiveDir = path.resolve(archiveDir)
  const safeId = assetId.replace(/[/\\:*?"<>|\s]+/g, '_')
  const merged = [...existing]
  const seen = new Set(merged.map(p => path.resolve(p)))

  for (const raw of added) {
    const trimmed = raw.trim()
    if (!trimmed) continue
    const resolvedSrc = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(workspaceDir, trimmed)
    let targetPath = resolvedSrc
    const insideArchive = resolvedSrc.startsWith(`${resolvedArchiveDir}${path.sep}`)
    if (!insideArchive && fs.existsSync(resolvedSrc)) {
      fs.mkdirSync(archiveDir, { recursive: true })
      const base = path.basename(resolvedSrc)
      const destName = base.startsWith(`${safeId}_`) ? base : `${safeId}_${base}`
      const destPath = path.join(archiveDir, destName)
      if (path.resolve(destPath) !== resolvedSrc) {
        fs.copyFileSync(resolvedSrc, destPath)
      }
      targetPath = destPath
    }
    const key = path.resolve(targetPath)
    if (!seen.has(key)) {
      seen.add(key)
      merged.push(targetPath)
    }
  }
  return merged.slice(0, MAX_GLOBAL_REF_IMAGES)
}

export function apply(ctx: Context, config: ResolvedConfig): void {
  const projectsRoot = config.projectsRoot
    ?? fileURLToPath(new URL('../assets/projects/', import.meta.url))
  const skillsRoot = config.skillsRoot
    ?? fileURLToPath(new URL('../assets/skills/', import.meta.url))
  const defaultProject = config.defaultProject || ''
  const resolveProjectTarget = (explicit?: string, sessionCwd?: string): string => {
    const target = explicit?.trim() || sessionCwd?.trim() || defaultProject
    if (!target) {
      throw new Error('video-harness: missing projectId or active session workspace directory; initialize with video_init_project first')
    }
    return target
  }
  const port = config.reviewerPort || Number(process.env.REVIEWER_PORT || 3880)
  const publicUrl = config.reviewerPublicUrl || process.env.REVIEWER_PUBLIC_URL || `http://127.0.0.1:${port}`

  const store = new ProjectStore(projectsRoot)
  const providers = new MediaProviderRegistry()
  providers.registerImage(new VolcSeedreamProvider())
  providers.registerImage(new ManualImportImageProvider())
  providers.registerVideo(new VolcSeedanceProvider())
  providers.registerVideo(new ManualFlowVideoProvider())
  providers.registerTTS(new EdgeTTSProvider())

  const reviewGateway = new ReviewGateway()
  const pipeline = new VideoPipeline(store, reviewGateway, publicUrl)
  const webReviewer = new LocalWebReviewer(store, () => pipeline, port, () => {
    ctx.emit('system-prompt/change')
  })

  reviewGateway.register(new DshChatReviewChannel())
  reviewGateway.register(new WeChatWeComChannel(config.wechatWebhookUrl))
  reviewGateway.register(webReviewer)

  // 0. Automatically inject Workspace Global Context (characters, assets, voices, models, history) for video-project workspaces
  ctx.effect(() => ctx.systemPrompt.section({
    name: 'video-workspace-context',
    order: 65,
    text: ({ session }) => {
      try {
        const sessionCwd = session?.header?.cwd
        const target = sessionCwd && store.hasWorkspaceProject(sessionCwd)
          ? sessionCwd
          : (defaultProject && (store.hasWorkspaceProject(defaultProject) || store.listProjects().includes(defaultProject))
            ? defaultProject
            : '')
        if (!target) return ''
        const hydrated = store.hydrateContext(target)
        const cfg = hydrated.config
        const charLines = Object.entries(cfg.characters)
          .map(([k, c]) => `- **${k}**: ${c.appearancePrompt}\n  参考图: ${c.referenceImages.join(', ')}`)
          .join('\n')
        const sceneLines = Object.entries(cfg.scenes ?? {})
          .map(([k, s]) => {
            const tag = s.kind ? `[${s.kind}] ` : ''
            return `- **${k}** (${tag}${s.displayName}): ${s.visualPrompt}\n  参考图: ${s.referenceImages.join(', ')}`
          })
          .join('\n')
        const voiceLines = Object.entries(cfg.voices)
          .map(([k, v]) => `- **${k}**: ${v.provider} / ${v.voice} (pitch=${v.pitch ?? '0'}, rate=${v.rate ?? '0'})`)
          .join('\n')
        const apiExamplesPath = path.join(cfg.workspaceDir, '.dsh-video', 'api-examples.md')
        const apiExamplesLine = fs.existsSync(apiExamplesPath)
          ? `- 自定义 API 调用示例（调试/换模型优先参考）: ${apiExamplesPath}`
          : ''
        const mediaBins = resolveMediaBinaries(cfg.workspaceDir, [cfg.remotionTemplateDir])
        const mediaBinsLine = (mediaBins.ffmpeg || mediaBins.ffprobe)
          ? `- 媒体二进制（已自动托管）: ffmpeg=${mediaBins.ffmpeg ?? '未检测到'} | ffprobe=${mediaBins.ffprobe ?? '未检测到（video_auto_qc 自动走纯 TS 解析兜底）'}`
          : ''
        const episodes = store.listEpisodes(target)
        const activeLine = episodes.length
          ? episodes.map(e => `- ${e.episodeId} (${e.title ?? '未命名'}): 当前阶段 \`${e.currentStage}\` [${e.stages[e.currentStage].status}]`).join('\n')
          : '- 暂无进行中的剧集（可用 video_pipeline_status 初始化）'
        return [
          `## 工作区全局视频上下文（${cfg.name} / id: ${cfg.id}）`,
          '所有角色设定、整体素材、配音参数、模型路由与剧集记忆已由工作区全局上下文托管，可直接在此基础上推进 7 阶段视频流水线。',
          [
            '### 人工审核卡点硬规则（必须严格遵守）',
            '1. 每轮只执行**当前 1 个阶段**的工作；阶段完成后（需质检的先跑 `video_auto_qc`）调用 `video_stage_submit` 提交审核。',
            '2. 只要 `video_stage_submit` 返回 `waiting_review`（或 `STOP_AND_WAIT_FOR_HUMAN_REVIEW`），**必须立刻停止后续工具调用并结束本轮回复**，简洁汇报产物，等待用户在右侧「视频工作台」点击「审核通过，走下一步」或「打回重做」。',
            '3. 在人工审核通过前，**严禁**提前执行下一阶段任务（脚本/配音/生图/生视频/渲染）、**严禁**轮询 `video_pipeline_status`、**严禁**代替用户调用 `video_review_decide`。',
            '4. **② 梗概对白**提交审核前，须在摘要与文档中明确列出**核心知识点展开深度**与**镜头视觉形式分配**（哪些镜头用 `story` 生图/动画，哪些用 `card` 卡片），减少粗剪返工。',
            '5. **④ 首尾帧 / ⑤ 动画镜头**直接调用 `video_generate_keyframes` / `video_generate_clips`（内置并发与断点续跑），不要手写临时生图脚本或 `sleep` 轮询。',
            '6. **③ 粗剪 / ⑥ 精剪渲染与抽检**优先调用 `video_render_remotion`（自动注入 `ffmpeg`/`ffprobe`、完成渲染 + `video_auto_qc` + 网格总览图）或 `video_preview_frames`（批量抽帧拼成 1–2 张网格总览图），用 `read_image` 核对总览图即可，避免连调数十次 `read_image` 撑爆上下文。',
            '7. **打回/回退后先盘点现有资产**：每一步处于 `revision_requested` 或回退后重新推进时，先检查 `episodes/<ep>/state.json` 与磁盘已有产物（配音 WAV、首尾帧 PNG、动画镜头 MP4），未受修改影响的资产直接复用，仅增量重做受影响或标记 `needs_redo` 的部分。',
          ].join('\n'),
          [
            '### 每集资产自动沉淀规则',
            '1. **④ 首尾帧审核通过后**：若本集过审首尾帧中出现**新角色**或**可复用常驻场景/风格**，'
              + '调用 `video_update_context`（`upsertCharacter` / `upsertScene`）沉淀到全局（老角色已锁定设定默认不覆盖）。',
            '2. **⑦ 成片交付阶段**：提交 `final` 前调用 `video_update_context` 的 `appendEpisodeLog` '
              + '记录本集摘要、知识点与下集悬念，并补齐本集确认的新角色/新场景/新音色。视频交付无需执行 `git` 检查或提交操作，直接核对终版 MP4、撰写发布标题简介并提交 `final` 即可。',
          ].join('\n'),
          '### 人物形象与整体素材',
          charLines || '- 暂无全局角色（可在 ④ 首尾帧过审后自动沉淀）',
          sceneLines ? `### 常驻场景与整体风格素材\n${sceneLines}` : '',
          '### 配音设定',
          voiceLines,
          '### 模型路由',
          [
            `- 编剧: ${cfg.models.scriptLLM.provider}/${cfg.models.scriptLLM.model} | 粗剪: ${cfg.models.roughcut.provider}/${cfg.models.roughcut.model} | 首尾帧生图: ${cfg.models.imageGen.provider}/${cfg.models.imageGen.model} | 视频生成: ${cfg.models.videoGen.provider}/${cfg.models.videoGen.model} | 配音: ${cfg.models.tts.provider}`,
            mediaBinsLine,
            apiExamplesLine,
          ].filter(Boolean).join('\n'),
          '### 当前流水线进度',
          activeLine,
          hydrated.episodeLogText ? `### 历史剧集记录摘要\n${hydrated.episodeLogText.slice(0, 1200)}` : '',
        ].filter(Boolean).join('\n\n')
      } catch {
        return ''
      }
    },
  }), 'video-harness: system-prompt section')

  if (config.autoStartReviewer) {
    ctx.effect(() => {
      void webReviewer.start().catch((err: unknown) => {
        ctx.logger.warn(`video-harness: reviewer server port ${port} unavailable: ${String(err)}`)
      })
      return () => {
        void webReviewer.stop()
      }
    })
  }

  // 1. Register bundled Video Skills (remotion-compose, video-auto-qc, script-continuity)
  ctx.skills.registerProvider(() => ({
    name: 'dsh-video-harness',
    async list(options) {
      const candidates: SkillCandidate[] = []
      for (const skillName of SKILL_NAMES) {
        const dir = join(skillsRoot, skillName)
        const filePath = join(dir, 'SKILL.md')
        try {
          const raw = await readFile(filePath, { encoding: 'utf8', signal: options.signal })
          const parsed = parseSkill(raw, filePath)
          candidates.push({
            name: skillName,
            description: parsed.description,
            invocation: { modelInvocable: true, userInvocable: true },
            provider: 'dsh-video-harness',
            source: 'bundled',
            rank: BUNDLED_SKILL_RANK,
            resourceBase: { kind: 'directory', path: dir.split(sep).join('/') },
            locator: filePath,
          })
        } catch {
          // Skip unavailable skill file
        }
      }
      return { candidates, complete: true }
    },
    async get(candidate, options) {
      const { rank: _rank, locator: _locator, ...summary } = candidate
      const filePath = join(skillsRoot, candidate.name, 'SKILL.md')
      const raw = await readFile(filePath, { encoding: 'utf8', signal: options.signal })
      const parsed = parseSkill(raw, filePath)
      return { ...summary, content: parsed.content }
    },
  }))

  // 2. Register 8 native Video Harness tools
  ctx.tools.register(defineTool({
    name: 'video_project_context',
    description: '读取指定视频项目的完整上下文（人物外观与参考图、配音参数、剧集历史、制作准则、绑定的粗剪/生图/视频模型与审核通道）。',
    parameters: {
      projectId: { type: 'string', description: '项目 ID 或工作区绝对路径（默认当前会话工作区）' },
    },
    output: jsonOutput,
    isConcurrencySafe: () => true,
    async execute({ projectId }, exec): Promise<JsonValue> {
      const pid = resolveProjectTarget(projectId, exec?.agent?.session?.header?.cwd)
      const context = store.hydrateContext(pid)
      return toLosslessJson({
        availableProjects: store.listProjects(),
        providers: providers.listAll(),
        reviewChannels: reviewGateway.listChannels(),
        mediaBinaries: resolveMediaBinaries(context.config.workspaceDir, [context.config.remotionTemplateDir]),
        context,
      })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'video_init_project',
    description: '在聊天中直接把指定工作区初始化为视频项目（生成 .dsh-video/project.yaml、素材/角色设定/、首集 7 阶段仪表盘），并可一次性建好首批主角、场景素材与模型路由。',
    parameters: {
      workspaceDir: { type: 'string', required: true, description: '目标工作区绝对路径' },
      name: { type: 'string', description: '视频项目名称' },
      description: { type: 'string', description: '项目画风或定位简介' },
      initialEpisodeId: { type: 'string', description: '首集 ID，默认 ep01' },
      imageGenProvider: { type: 'string', description: '首尾帧生图提供者，如 volc-seedream 或 manual-import' },
      videoGenProvider: { type: 'string', description: '视频生成提供者，如 volc-seedance 或 manual-flow' },
      initialCharacters: {
        type: 'json',
        description: '可选：首批角色/整体素材数组 [{ name, appearancePrompt, referenceImage }]',
      },
    },
    output: jsonOutput,
    async execute({
      workspaceDir,
      name: projName,
      description,
      initialEpisodeId,
      imageGenProvider,
      videoGenProvider,
      initialCharacters,
    }): Promise<JsonValue> {
      const opts: Parameters<typeof store.initWorkspaceProject>[1] = {}
      if (projName) opts.name = projName
      if (description) opts.description = description
      if (initialEpisodeId) opts.initialEpisodeId = initialEpisodeId
      if (imageGenProvider) opts.imageGenProvider = imageGenProvider
      if (videoGenProvider) opts.videoGenProvider = videoGenProvider
      if (Array.isArray(initialCharacters)) {
        opts.initialCharacters = initialCharacters as unknown as Array<{ name: string; appearancePrompt: string; referenceImage?: string }>
      }
      const res = store.initWorkspaceProject(workspaceDir, opts)
      ctx.emit('system-prompt/change')
      webReviewer.broadcast({ type: 'workspace_updated', cwd: workspaceDir, projectId: res.config.id, episodeId: res.initialEpisode.episodeId, at: new Date().toISOString() })
      return toLosslessJson({ ok: true, ...res })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'video_update_context',
    description: '由智能体在制作过程中增量更新当前工作区的全局素材与上下文（新增/更新人物或场景参考图、配音设定、模型路由，或向剧集历史追加已定稿记录），保存至 <workspaceDir>/.dsh-video/project.yaml 并实时刷新全局 System Prompt。',
    parameters: {
      workspaceDir: { type: 'string', description: '工作区绝对路径（默认当前项目）' },
      upsertCharacter: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', required: true, description: '角色 ID/名称' },
          displayName: { type: 'string' },
          appearancePrompt: { type: 'string' },
          addReferenceImages: { type: 'array', items: { type: 'string' }, description: '要追加并归档到 素材/角色设定/ 的参考图路径' },
          replaceReferenceImages: { type: 'array', items: { type: 'string' }, description: '可选：全量替换参考图路径' },
        },
      },
      upsertScene: {
        type: 'object',
        additionalProperties: false,
        properties: {
          id: { type: 'string', required: true, description: '常驻场景 / 道具 / 风格素材 ID' },
          displayName: { type: 'string' },
          visualPrompt: { type: 'string', description: '固定场景/风格视觉提示词' },
          kind: { type: 'string', enum: ['scene', 'prop', 'style'] },
          addReferenceImages: { type: 'array', items: { type: 'string' }, description: '要追加并归档到 素材/场景素材/ 的参考图路径' },
          replaceReferenceImages: { type: 'array', items: { type: 'string' }, description: '可选：全量替换参考图路径' },
        },
      },
      upsertVoice: {
        type: 'object',
        additionalProperties: false,
        properties: {
          role: { type: 'string', required: true },
          provider: { type: 'string', enum: ['edge-tts', 'volc-tts'] },
          voice: { type: 'string', required: true },
          pitch: { type: 'string' },
          rate: { type: 'string' },
          samplePath: { type: 'string' },
        },
      },
      updateModels: {
        type: 'json',
        description: '可选：部分更新 models（如 { videoGen: { provider: "volc-seedance", model: "doubao-seedance-2-5-flash-261115" } }）',
      },
      providerEnv: {
        type: 'json',
        description: '可选：将各多模态厂商 API Key / 环境变量安全写入该项目目录的 .env（如 { ARK_API_KEY: "..." }，写入后立即生效无需重启）',
      },
      appendEpisodeLog: {
        type: 'string',
        description: '可选：向项目 episodeLogPath 末尾追加一行已定稿剧集记录',
      },
    },
    output: jsonOutput,
    async execute({
      workspaceDir,
      upsertCharacter,
      upsertScene,
      upsertVoice,
      updateModels,
      providerEnv,
      appendEpisodeLog,
    }, exec): Promise<JsonValue> {
      const target = resolveProjectTarget(workspaceDir, exec?.agent?.session?.header?.cwd)
      const cfg = store.loadProject(target)

      if (upsertCharacter) {
        const existing = cfg.characters[upsertCharacter.id]
        const nextRefs = upsertCharacter.replaceReferenceImages
          ? archiveReferenceImages(cfg.workspaceDir, '角色设定', upsertCharacter.id, [], upsertCharacter.replaceReferenceImages)
          : archiveReferenceImages(
            cfg.workspaceDir,
            '角色设定',
            upsertCharacter.id,
            existing?.referenceImages ?? [],
            upsertCharacter.addReferenceImages ?? [],
          )
        cfg.characters[upsertCharacter.id] = {
          displayName: upsertCharacter.displayName || existing?.displayName || upsertCharacter.id,
          appearancePrompt: upsertCharacter.appearancePrompt ?? existing?.appearancePrompt ?? '',
          referenceImages: nextRefs,
        }
      }

      if (upsertScene) {
        const scenes = cfg.scenes ?? {}
        const existing = scenes[upsertScene.id]
        const nextRefs = upsertScene.replaceReferenceImages
          ? archiveReferenceImages(cfg.workspaceDir, '场景素材', upsertScene.id, [], upsertScene.replaceReferenceImages)
          : archiveReferenceImages(
            cfg.workspaceDir,
            '场景素材',
            upsertScene.id,
            existing?.referenceImages ?? [],
            upsertScene.addReferenceImages ?? [],
          )
        scenes[upsertScene.id] = {
          displayName: upsertScene.displayName || existing?.displayName || upsertScene.id,
          visualPrompt: upsertScene.visualPrompt ?? existing?.visualPrompt ?? '',
          kind: (upsertScene.kind as 'scene' | 'prop' | 'style' | undefined) ?? existing?.kind ?? 'scene',
          referenceImages: nextRefs,
        }
        cfg.scenes = scenes
      }

      if (upsertVoice) {
        cfg.voices[upsertVoice.role] = {
          provider: (upsertVoice.provider as 'edge-tts' | 'volc-tts' | undefined) || cfg.voices[upsertVoice.role]?.provider || 'edge-tts',
          voice: upsertVoice.voice,
          pitch: upsertVoice.pitch ?? cfg.voices[upsertVoice.role]?.pitch,
          rate: upsertVoice.rate ?? cfg.voices[upsertVoice.role]?.rate,
          samplePath: upsertVoice.samplePath ?? cfg.voices[upsertVoice.role]?.samplePath,
        }
      }

      if (updateModels && typeof updateModels === 'object' && !Array.isArray(updateModels)) {
        cfg.models = { ...cfg.models, ...(updateModels as Partial<typeof cfg.models>) }
        cfg.modelsConfigured = true
      }

      const envKeysWritten: string[] = []
      if (providerEnv && typeof providerEnv === 'object' && !Array.isArray(providerEnv)) {
        const envPath = path.join(cfg.workspaceDir, '.env')
        const existingLines = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8').split(/\r?\n/) : []
        const envMap = new Map<string, string>()
        for (const line of existingLines) {
          const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
          if (m && m[1]) envMap.set(m[1], m[2] ?? '')
        }
        for (const [k, v] of Object.entries(providerEnv as Record<string, unknown>)) {
          if (/^[A-Z0-9_]+$/.test(k) && typeof v === 'string' && v.trim()) {
            envMap.set(k, v.trim())
            envKeysWritten.push(k)
          }
        }
        if (envKeysWritten.length > 0) {
          const out = Array.from(envMap.entries()).map(([k, v]) => `${k}=${v}`).join('\n') + '\n'
          fs.writeFileSync(envPath, out, 'utf8')
          cfg.modelsConfigured = true
        }
      }

      let logUpdated = false
      if (appendEpisodeLog && appendEpisodeLog.trim()) {
        if (!cfg.episodeLogPath) {
          cfg.episodeLogPath = path.join(cfg.workspaceDir, '.dsh-video', 'episode-log.md')
        }
        const logPath = path.isAbsolute(cfg.episodeLogPath)
          ? cfg.episodeLogPath
          : path.resolve(cfg.workspaceDir, cfg.episodeLogPath)
        fs.mkdirSync(path.dirname(logPath), { recursive: true })
        const prefix = fs.existsSync(logPath) && fs.statSync(logPath).size > 0 ? '\n' : ''
        fs.appendFileSync(logPath, `${prefix}${appendEpisodeLog.trim()}\n`, 'utf8')
        logUpdated = true
      }

      const saved = store.saveProject(cfg, cfg.workspaceDir)

      ctx.emit('system-prompt/change')
      webReviewer.broadcast({ type: 'workspace_updated', cwd: saved.workspaceDir, projectId: saved.id, at: new Date().toISOString() })
      return toLosslessJson({ ok: true, workspaceDir: saved.workspaceDir, envKeysWritten, logUpdated, config: saved })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'video_pipeline_status',
    description: '查看或初始化某集的 7 阶段视频制作状态机（选题→梗概→粗剪→首尾帧→动画镜头→精剪→成片）。',
    parameters: {
      projectId: { type: 'string', description: '项目 ID 或工作区绝对路径（默认当前会话工作区）' },
      episodeId: { type: 'string', required: true, description: '剧集 ID，例如 ep07' },
      title: { type: 'string', description: '可选：新集标题' },
    },
    output: jsonOutput,
    isConcurrencySafe: () => true,
    async execute({ projectId, episodeId, title }, exec): Promise<JsonValue> {
      return toLosslessJson(store.loadOrCreateEpisode(resolveProjectTarget(projectId, exec?.agent?.session?.header?.cwd), episodeId, title))
    },
  }))

  ctx.tools.register(defineTool({
    name: 'video_stage_submit',
    description:
      '提交当前阶段产物并触发人工审核卡点。返回 waiting_review 后必须立刻停止后续工具调用并结束本轮回复，等待人工审核通过再继续下一阶段。',
    parameters: {
      projectId: { type: 'string' },
      episodeId: { type: 'string', required: true },
      stage: { type: 'string', required: true, enum: ['topic', 'outline', 'roughcut', 'storyboard', 'clips', 'assembly', 'final'] },
      summary: { type: 'string', required: true, description: '本阶段摘要，供审核人快速决策' },
      artifacts: { type: 'array', required: true, items: { type: 'string' }, description: '产物路径列表' },
      qcReport: { type: 'json', description: '可选：video_auto_qc 返回的质检报告' },
      title: { type: 'string' },
    },
    output: jsonOutput,
    async execute({ projectId, episodeId, stage, summary, artifacts, qcReport, title }, exec): Promise<JsonValue> {
      const stageName = stage as StageName
      const res = await pipeline.submitStage({
        projectId: resolveProjectTarget(projectId, exec?.agent?.session?.header?.cwd),
        episodeId,
        stage: stageName,
        summary,
        artifacts,
        qcReport: qcReport as unknown as AutoQcReport | undefined,
        title,
      })
      if (res.state.stages[stageName].status === 'waiting_review') {
        return toLosslessJson({
          ...res,
          nextAction: 'STOP_AND_WAIT_FOR_HUMAN_REVIEW',
          instruction:
            '当前阶段已进入 waiting_review 人工审核卡点。请立刻停止调用任何工具并结束本轮回复，'
            + '向用户简洁汇报本阶段产物，等待用户在右侧「视频工作台」点击审核通过或打回。'
            + '严禁提前执行下一阶段、严禁轮询状态、严禁自行审批。',
        })
      }
      return toLosslessJson(res)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'video_review_decide',
    description:
      '记录人工审核结论（仅当用户在对话中明确口头给出通过或打回指令时调用；严禁模型代替用户自行审批）。',
    parameters: {
      projectId: { type: 'string' },
      episodeId: { type: 'string', required: true },
      stage: { type: 'string', required: true, enum: ['topic', 'outline', 'roughcut', 'storyboard', 'clips', 'assembly', 'final'] },
      action: { type: 'string', required: true, enum: ['approve', 'reject'] },
      feedback: { type: 'string' },
      redoShotIds: { type: 'array', items: { type: 'string' } },
      rollbackToStage: { type: 'string', enum: ['topic', 'outline', 'roughcut', 'storyboard', 'clips', 'assembly', 'final'], description: '打回时可选回退到的前置阶段' },
    },
    output: jsonOutput,
    async execute({ projectId, episodeId, stage, action, feedback, redoShotIds, rollbackToStage }, exec): Promise<JsonValue> {
      const pid = resolveProjectTarget(projectId, exec?.agent?.session?.header?.cwd)
      const st = pipeline.applyDecision({
        projectId: pid,
        episodeId,
        stage: stage as StageName,
        action: action as 'approve' | 'reject',
        reviewer: 'human',
        channel: 'dsh-chat',
        feedback,
        redoShotIds,
        rollbackToStage: rollbackToStage as StageName | undefined,
        decidedAt: new Date().toISOString(),
      })
      webReviewer.broadcast({
        type: 'review_decided',
        projectId: pid,
        episodeId,
        stage,
        summary: action === 'approve' ? '审核已通过' : (feedback || '已打回返工'),
        at: new Date().toISOString(),
      })
      return toLosslessJson(st)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'video_generate_tts',
    description: '按项目角色配音表批量合成对白 WAV 并写出 dialogue.json 与 timing.json。',
    parameters: {
      projectId: { type: 'string' },
      episodeId: { type: 'string', required: true },
      dialogue: { type: 'json', required: true, description: '二维数组：[["豆豆","台词1"],["小禾","台词2"]]' },
    },
    output: jsonOutput,
    async execute({ projectId, episodeId, dialogue }, exec): Promise<JsonValue> {
      const pid = resolveProjectTarget(projectId, exec?.agent?.session?.header?.cwd)
      const project = store.loadProject(pid)
      const state = store.loadOrCreateEpisode(pid, episodeId)
      const tts = providers.getTTS(project.models.tts.provider)
      const rows = dialogue as unknown as Array<[string, string]>
      const timings: number[] = []
      const wavPaths: string[] = []

      for (let i = 0; i < rows.length; i++) {
        const row = rows[i]
        if (!row) continue
        const [role, text] = row
        const voice = project.voices[role]
        if (!voice) throw new Error(`Voice config for role '${role}' missing in project '${pid}'`)
        const outWav = path.join(state.episodeDir, 'audio', `${i}.wav`)
        const res = await tts.synthesizeLine(text, voice, outWav)
        timings.push(res.durationFrames)
        wavPaths.push(res.wavPath)
      }

      const dialoguePath = path.join(state.episodeDir, 'dialogue.json')
      const timingPath = path.join(state.episodeDir, 'timing.json')
      fs.writeFileSync(dialoguePath, JSON.stringify(rows, null, 2), 'utf8')
      fs.writeFileSync(timingPath, JSON.stringify(timings), 'utf8')
      webReviewer.broadcast({ type: 'pipeline_updated', cwd: project.workspaceDir, projectId: pid, episodeId, stage: 'roughcut', at: new Date().toISOString() })
      return toLosslessJson({ dialoguePath, timingPath, timings, wavPaths })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'video_generate_keyframes',
    description: '调用项目配置的 imageGen 模型（如火山方舟 Seedream 或 manual-import）并发生成严格锁定角色参考图的首尾帧，默认跳过已存在的非空 PNG 以支持断点续跑，并保存分镜状态。',
    parameters: {
      projectId: { type: 'string' },
      episodeId: { type: 'string', required: true },
      shots: {
        type: 'json',
        required: true,
        description:
          'ShotSpec 数组，每项包含：id (如 "shot-01")、sceneIndices (number[])、title (string)、type ("story" | "card")、durationSec (number)、status ("pending")；story 镜头填 imagePromptStart（首帧提示词）、可选 imagePromptEnd（尾帧提示词，自动锁定首帧）、可选 videoPrompt。',
      },
      overwrite: {
        type: 'boolean',
        description: '是否覆盖已存在的非空首尾帧 PNG（默认 false，跳过已有文件实现断点续跑）',
      },
      concurrency: {
        type: 'number',
        description: '并发生成的镜头数（默认 3，范围 1-6；单镜内仍先首帧后尾帧以锁定首帧）',
      },
    },
    output: jsonOutput,
    async execute({ projectId, episodeId, shots, overwrite, concurrency }, exec): Promise<JsonValue> {
      const pid = resolveProjectTarget(projectId, exec?.agent?.session?.header?.cwd)
      const project = store.loadProject(pid)
      const state = store.loadOrCreateEpisode(pid, episodeId)
      const imgProvider = providers.getImage(project.models.imageGen.provider)
      const allRefs = Object.values(project.characters).flatMap(c => c.referenceImages)
      const list = shots as unknown as ShotSpec[]
      const keyframesDir = path.join(state.episodeDir, 'keyframes')
      fs.mkdirSync(keyframesDir, { recursive: true })

      const forceOverwrite = overwrite === true
      const storyShots = list.filter(shot => shot.type === 'story')
      const limit = Math.min(Math.max(1, Math.floor(concurrency ?? 3)), 6)

      interface KeyframeShotResult {
        shotId: string
        start?: string | undefined
        end?: string | undefined
        reusedStart?: boolean | undefined
        reusedEnd?: boolean | undefined
        error?: string | undefined
      }
      const results: KeyframeShotResult[] = new Array(storyShots.length)
      let cursor = 0

      const worker = async (): Promise<void> => {
        while (cursor < storyShots.length) {
          const idx = cursor++
          const shot = storyShots[idx]
          if (!shot) continue
          const startPath = path.join(keyframesDir, `${shot.id}_start.png`)
          const endPath = path.join(keyframesDir, `${shot.id}_end.png`)
          let reusedStart = false
          let reusedEnd = false
          try {
            if (shot.imagePromptStart) {
              if (!forceOverwrite && hasNonEmptyFile(startPath)) {
                reusedStart = true
              } else {
                await imgProvider.generate({
                  prompt: shot.imagePromptStart,
                  refImages: allRefs,
                  aspectRatio: '16:9',
                  outputPath: startPath,
                  model: project.models.imageGen,
                  workspaceDir: project.workspaceDir,
                })
              }
              shot.startFramePath = startPath
            }
            if (shot.imagePromptEnd) {
              if (!forceOverwrite && hasNonEmptyFile(endPath)) {
                reusedEnd = true
              } else {
                await imgProvider.generate({
                  prompt: shot.imagePromptEnd,
                  refImages: allRefs,
                  lockedFrame: shot.startFramePath,
                  aspectRatio: '16:9',
                  outputPath: endPath,
                  model: project.models.imageGen,
                  workspaceDir: project.workspaceDir,
                })
              }
              shot.endFramePath = endPath
            }
            shot.status = 'keyframes_ready'
            results[idx] = {
              shotId: shot.id,
              start: shot.startFramePath,
              end: shot.endFramePath,
              ...(reusedStart ? { reusedStart: true } : {}),
              ...(reusedEnd ? { reusedEnd: true } : {}),
            }
          } catch (err) {
            shot.status = 'needs_redo'
            results[idx] = {
              shotId: shot.id,
              start: shot.startFramePath,
              end: shot.endFramePath,
              error: err instanceof Error ? err.message : String(err),
            }
          }
        }
      }

      const workerCount = Math.min(limit, storyShots.length)
      await Promise.all(Array.from({ length: workerCount }, () => worker()))

      state.shots = list
      store.saveEpisode(state)
      webReviewer.broadcast({ type: 'pipeline_updated', cwd: project.workspaceDir, projectId: pid, episodeId, stage: 'storyboard', at: new Date().toISOString() })
      return toLosslessJson({ results })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'video_generate_clips',
    description: '调用项目配置的 videoGen 模型（如火山方舟 Seedance 或 manual-flow）批量或按 shotIds 单镜生成真动画 MP4；submit 时默认跳过磁盘已存在且未标记 needs_redo 的成片以复用资产。',
    parameters: {
      projectId: { type: 'string' },
      episodeId: { type: 'string', required: true },
      action: { type: 'string', required: true, enum: ['submit', 'poll'] },
      shotIds: { type: 'array', items: { type: 'string' }, description: '可选：仅针对指定镜头 ID 列表提交或轮询' },
      overwrite: { type: 'boolean', description: '默认 false：submit 时跳过磁盘已存在（>10KB）且非 needs_redo 的镜头；传 true 强制重生成' },
    },
    output: jsonOutput,
    async execute({ projectId, episodeId, action, shotIds, overwrite }, exec): Promise<JsonValue> {
      const pid = resolveProjectTarget(projectId, exec?.agent?.session?.header?.cwd)
      const project = store.loadProject(pid)
      const state = store.loadOrCreateEpisode(pid, episodeId)
      const vidProvider = providers.getVideo(project.models.videoGen.provider)
      const filter = shotIds && shotIds.length > 0 ? new Set(shotIds) : null
      const forceOverwrite = overwrite === true
      const outputs: unknown[] = []

      for (const shot of state.shots) {
        if (shot.type !== 'story') continue
        if (filter && !filter.has(shot.id)) continue
        const outMp4 = path.join(state.episodeDir, 'clips', `${shot.id}.mp4`)

        if (action === 'submit') {
          const hasExistingClip = fs.existsSync(outMp4) && fs.statSync(outMp4).size > 10_000
          if (!forceOverwrite && !filter && shot.status !== 'needs_redo' && hasExistingClip) {
            shot.clipPath = outMp4
            shot.status = 'ready'
            outputs.push({ shotId: shot.id, status: 'ready', reused: true, path: outMp4 })
            continue
          }
          if (!shot.startFramePath || !shot.videoPrompt) {
            outputs.push({ shotId: shot.id, error: 'Missing startFramePath or videoPrompt' })
            continue
          }
          const sub = await vidProvider.submit({
            prompt: shot.videoPrompt,
            firstFrame: shot.startFramePath,
            lastFrame: shot.endFramePath,
            durationSec: shot.durationSec,
            outputPath: outMp4,
            model: project.models.videoGen,
            workspaceDir: project.workspaceDir,
          })
          shot.taskId = sub.taskId
          shot.clipPath = outMp4
          shot.status = 'generating'
          outputs.push({ shotId: shot.id, ...sub })
        } else {
          if (!shot.taskId) continue
          const polled = await vidProvider.poll(shot.taskId, outMp4, project.models.videoGen, project.workspaceDir)
          if (polled.status === 'succeeded') shot.status = 'ready'
          outputs.push({ shotId: shot.id, ...polled })
        }
      }
      store.saveEpisode(state)
      webReviewer.broadcast({ type: 'pipeline_updated', cwd: project.workspaceDir, projectId: pid, episodeId, stage: 'clips', at: new Date().toISOString() })
      return toLosslessJson({ outputs })
    },
  }))

  ctx.tools.register(defineTool({
    name: 'video_auto_qc',
    description: '视频机器质检：检查 MP4 文件完整性、时长、帧率与音视频轨道；自动复用 PATH/Remotion 内置 ffprobe，无 ffprobe 时自动走纯 TS MP4 解析兜底。',
    parameters: {
      videoPath: { type: 'string', required: true, description: '待检 MP4 路径' },
      projectId: { type: 'string', description: '可选：项目 ID 或工作区路径，用于探测 Remotion 内置 ffprobe' },
    },
    output: jsonOutput,
    isConcurrencySafe: () => true,
    async execute({ videoPath, projectId }, exec): Promise<JsonValue> {
      let workspaceDir: string | undefined
      let remotionTemplateDir: string | undefined
      try {
        const proj = store.loadProject(resolveProjectTarget(projectId, exec?.agent?.session?.header?.cwd))
        workspaceDir = proj.workspaceDir
        remotionTemplateDir = proj.remotionTemplateDir
      } catch {
        workspaceDir = path.dirname(videoPath)
      }
      const report = await runAutoQc(videoPath, workspaceDir, [remotionTemplateDir])
      return toLosslessJson(report)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'video_preview_frames',
    description:
      '批量抽帧并自动拼成 1–2 张 3×3 网格总览图（Contact Sheet）：支持对已渲染 MP4 等间隔抽帧，或对 Remotion 工程按帧号并发渲染 still 并拼图。调用后只需 read_image 查看返回的 contactSheets，避免连调数十次 read_image 撑爆上下文。',
    parameters: {
      projectId: { type: 'string', description: '可选：项目 ID 或工作区绝对路径（默认当前会话工作区）' },
      episodeId: { type: 'string', description: '可选：剧集 ID（用于默认输出到 episodes/<ep>/qc）' },
      videoPath: { type: 'string', description: '模式 A：待抽帧 MP4 绝对路径' },
      remotionDir: { type: 'string', description: '模式 B：Remotion 工程目录绝对路径' },
      compositionId: { type: 'string', description: '模式 B：Remotion Composition ID（与 remotionDir 同用）' },
      frames: { type: 'array', items: { type: 'number' }, description: '模式 B 可选：要渲染的帧号数组（最多 24 帧）' },
      count: { type: 'number', description: '模式 A 可选：MP4 等间隔抽帧数量（默认 9，范围 1–24）' },
      outputDir: { type: 'string', description: '可选：总览图输出目录（默认 episodes/<ep>/qc 或视频同目录 qc/）' },
      concurrency: { type: 'number', description: '可选：并发数（MP4 默认 4，Remotion 默认 3，上限 6）' },
      tileWidth: { type: 'number', description: '可选：单格宽度像素（默认 480，范围 240–960）' },
    },
    output: jsonOutput,
    async execute({
      projectId,
      episodeId,
      videoPath,
      remotionDir,
      compositionId,
      frames,
      count,
      outputDir,
      concurrency,
      tileWidth,
    }, exec): Promise<JsonValue> {
      let workspaceDir: string | undefined
      let remotionTemplateDir: string | undefined
      let defaultOutDir: string | undefined
      try {
        const pid = resolveProjectTarget(projectId, exec?.agent?.session?.header?.cwd)
        const proj = store.loadProject(pid)
        workspaceDir = proj.workspaceDir
        remotionTemplateDir = proj.remotionTemplateDir
        if (episodeId) {
          const st = store.loadOrCreateEpisode(pid, episodeId)
          defaultOutDir = path.join(st.episodeDir, 'qc')
        }
      } catch {
        workspaceDir = remotionDir || (videoPath ? path.dirname(videoPath) : undefined)
      }

      const resolvedOutputDir = outputDir
        || defaultOutDir
        || path.join(videoPath ? path.dirname(videoPath) : (remotionDir || process.cwd()), 'qc')

      const res = await generatePreviewFrames({
        videoPath,
        remotionDir,
        compositionId,
        frames,
        count,
        outputDir: resolvedOutputDir,
        workspaceDir,
        extraSearchDirs: [remotionTemplateDir],
        concurrency,
        tileWidth,
      })
      return toLosslessJson(res)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'video_render_remotion',
    description:
      'Remotion 一键渲染 + 机器质检 + 关键帧网格总览一体化：自动注入托管的 ffmpeg/ffprobe 环境变量，执行 remotion render，完成后自动跑 video_auto_qc 并生成 3×3 关键帧总览图。',
    parameters: {
      projectId: { type: 'string', description: '可选：项目 ID 或工作区绝对路径（默认当前会话工作区）' },
      episodeId: { type: 'string', description: '可选：剧集 ID（用于广播进度与默认 qc 输出目录）' },
      remotionDir: { type: 'string', required: true, description: 'Remotion 工程目录绝对路径' },
      compositionId: { type: 'string', required: true, description: 'Remotion Composition ID' },
      outputPath: { type: 'string', required: true, description: '输出 MP4 路径（绝对路径或相对 remotionDir）' },
      stage: { type: 'string', enum: ['roughcut', 'assembly', 'final'], description: '可选：当前渲染所属阶段（用于通知工作台刷新）' },
      extraArgs: { type: 'array', items: { type: 'string' }, description: '可选：透传给 remotion render 的额外 CLI 参数（如 ["--concurrency=4"]）' },
      runQc: { type: 'boolean', description: '渲染完成后是否自动执行 video_auto_qc（默认 true）' },
      previewCount: { type: 'number', description: '渲染完成后自动抽帧拼总览图的帧数（默认 9；传 0 跳过抽帧）' },
    },
    output: jsonOutput,
    async execute({
      projectId,
      episodeId,
      remotionDir,
      compositionId,
      outputPath,
      stage,
      extraArgs,
      runQc,
      previewCount,
    }, exec): Promise<JsonValue> {
      let pid = ''
      let workspaceDir: string | undefined
      let remotionTemplateDir: string | undefined
      let qcDir: string | undefined
      try {
        pid = resolveProjectTarget(projectId, exec?.agent?.session?.header?.cwd)
        const proj = store.loadProject(pid)
        workspaceDir = proj.workspaceDir
        remotionTemplateDir = proj.remotionTemplateDir
        if (episodeId) {
          const st = store.loadOrCreateEpisode(pid, episodeId)
          qcDir = path.join(st.episodeDir, 'qc')
        }
      } catch {
        workspaceDir = remotionDir
      }

      if (!fs.existsSync(remotionDir)) {
        throw new Error(`video_render_remotion: remotionDir not found: ${remotionDir}`)
      }
      const resolvedOutput = path.isAbsolute(outputPath) ? outputPath : path.resolve(remotionDir, outputPath)
      fs.mkdirSync(path.dirname(resolvedOutput), { recursive: true })

      const mediaBinaries = resolveMediaBinaries(workspaceDir, [remotionTemplateDir, remotionDir])
      const env = buildMediaEnv(mediaBinaries)
      const { cmd, prefixArgs } = resolveRemotionBin(remotionDir)

      const renderArgs = [...prefixArgs, 'render', compositionId, resolvedOutput, ...(extraArgs ?? [])]
      const { stdout, stderr } = await execFileAsync(cmd, renderArgs, {
        cwd: remotionDir,
        env,
        maxBuffer: 32 * 1024 * 1024,
      })

      const qcReport = runQc === false
        ? undefined
        : await runAutoQc(resolvedOutput, workspaceDir, [remotionTemplateDir, remotionDir])

      const count = previewCount === undefined ? 9 : Math.max(0, Math.floor(previewCount))
      let preview: Awaited<ReturnType<typeof generatePreviewFrames>> | undefined
      let previewWarning: string | undefined
      if (count > 0) {
        try {
          preview = await generatePreviewFrames({
            videoPath: resolvedOutput,
            count,
            outputDir: qcDir || path.join(path.dirname(resolvedOutput), 'qc'),
            workspaceDir,
            extraSearchDirs: [remotionTemplateDir, remotionDir],
          })
        } catch (err) {
          previewWarning = err instanceof Error ? err.message : String(err)
        }
      }

      if (workspaceDir && episodeId) {
        webReviewer.broadcast({
          type: 'pipeline_updated',
          cwd: workspaceDir,
          projectId: pid,
          episodeId,
          stage: (stage as StageName | undefined) ?? 'assembly',
          at: new Date().toISOString(),
        })
      }

      return toLosslessJson({
        ok: true,
        outputPath: resolvedOutput,
        mediaBinaries,
        qcReport,
        contactSheets: preview?.contactSheets ?? [],
        timestampsSec: preview?.timestampsSec,
        previewWarning,
        logTail: (stdout || stderr).trim().split(/\r?\n/).slice(-12).join('\n'),
      })
    },
  }))
}
