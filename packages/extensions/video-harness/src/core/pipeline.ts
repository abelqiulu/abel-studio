import { ProjectStore } from './project-store.js'
import {
  AutoQcReport,
  EpisodeState,
  ReviewDecision,
  ReviewRequest,
  STAGE_LABELS,
  STAGE_ORDER,
  StageName,
} from './types.js'
import { ReviewGateway } from '../review/gateway.js'

export class VideoPipeline {
  constructor(
    private readonly store: ProjectStore,
    private readonly reviewGateway: ReviewGateway,
    private readonly reviewerPublicUrl: string,
  ) {}

  nextStage(stage: StageName): StageName | null {
    const idx = STAGE_ORDER.indexOf(stage)
    return idx >= 0 && idx < STAGE_ORDER.length - 1 ? (STAGE_ORDER[idx + 1] ?? null) : null
  }

  prevStage(stage: StageName): StageName | null {
    const idx = STAGE_ORDER.indexOf(stage)
    return idx > 0 ? (STAGE_ORDER[idx - 1] ?? null) : null
  }

  async submitStage(params: {
    projectId: string
    episodeId: string
    stage: StageName
    summary: string
    artifacts: string[]
    qcReport?: AutoQcReport | undefined
    title?: string | undefined
  }): Promise<{ state: EpisodeState; reviewRequest?: ReviewRequest; channelResults: Record<string, { ok: boolean; detail?: string }> }> {
    const project = this.store.loadProject(params.projectId)
    const state = this.store.loadOrCreateEpisode(params.projectId, params.episodeId, params.title)

    // Strict gate check: every preceding stage must be human-approved before submitting a later stage
    const targetIdx = STAGE_ORDER.indexOf(params.stage)
    for (let i = 0; i < targetIdx; i++) {
      const prior = STAGE_ORDER[i]
      if (prior && state.stages[prior].status !== 'approved') {
        throw new Error(
          `前置阶段「${STAGE_LABELS[prior]}」尚未审核通过（当前状态：${state.stages[prior].status}），不能跳过直接提交「${STAGE_LABELS[params.stage]}」。`,
        )
      }
    }

    if (params.title) state.title = params.title
    state.currentStage = params.stage

    const record = state.stages[params.stage]
    record.version += 1
    record.summary = params.summary
    record.artifacts = params.artifacts
    record.qcReport = params.qcReport
    record.updatedAt = new Date().toISOString()

    const requiresGate = project.review.gates.includes(params.stage)
    if (!requiresGate) {
      record.status = 'approved'
      const nxt = this.nextStage(params.stage)
      if (nxt) state.currentStage = nxt
      this.store.saveEpisode(state)
      return { state, channelResults: {} }
    }

    record.status = 'waiting_review'
    this.store.saveEpisode(state)

    const reviewRequest: ReviewRequest = {
      reviewId: `${params.projectId}-${params.episodeId}-${params.stage}-v${record.version}`,
      projectId: params.projectId,
      projectName: project.name,
      workspaceDir: project.workspaceDir,
      episodeId: params.episodeId,
      stage: params.stage,
      stageLabel: STAGE_LABELS[params.stage],
      version: record.version,
      summary: params.summary,
      artifacts: params.artifacts,
      qcReport: params.qcReport,
      shots: params.stage === 'storyboard' || params.stage === 'clips' ? state.shots : undefined,
      reviewUrl: `${this.reviewerPublicUrl.replace(/\/$/, '')}/review/${params.projectId}/${params.episodeId}`,
    }

    const channelResults = await this.reviewGateway.dispatch(project, reviewRequest)
    return { state, reviewRequest, channelResults }
  }

  applyDecision(decision: ReviewDecision): EpisodeState {
    const state = this.store.loadOrCreateEpisode(decision.projectId, decision.episodeId)
    const record = state.stages[decision.stage]
    record.reviewHistory.push(decision)
    record.updatedAt = decision.decidedAt

    if (decision.action === 'approve') {
      record.status = 'approved'
      const nxt = this.nextStage(decision.stage)
      if (nxt) state.currentStage = nxt
    } else {
      // Rollback: if rollbackToStage is specified (or earlier than current), revert to that stage
      // and reset all downstream stages back to pending so every step must be re-approved in order.
      const currentIdx = STAGE_ORDER.indexOf(decision.stage)
      const requestedTarget = decision.rollbackToStage ?? decision.stage
      const targetIdx = Math.min(currentIdx, Math.max(0, STAGE_ORDER.indexOf(requestedTarget)))
      const targetStage = STAGE_ORDER[targetIdx] ?? decision.stage

      state.stages[targetStage].status = 'revision_requested'
      state.stages[targetStage].updatedAt = decision.decidedAt
      for (let i = targetIdx + 1; i < STAGE_ORDER.length; i++) {
        const downstream = STAGE_ORDER[i]
        if (!downstream) continue
        state.stages[downstream].status = 'pending'
        state.stages[downstream].updatedAt = decision.decidedAt
      }
      state.currentStage = targetStage

      if (decision.redoShotIds && decision.redoShotIds.length > 0) {
        const redoSet = new Set(decision.redoShotIds)
        for (const shot of state.shots) {
          if (redoSet.has(shot.id)) {
            shot.status = 'needs_redo'
            shot.feedback = decision.feedback
          }
        }
      }
    }

    this.store.saveEpisode(state)
    return state
  }
}
