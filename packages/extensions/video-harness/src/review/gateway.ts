import { ReviewChannel, ReviewRequest, VideoProjectConfig } from '../core/types.js';

export class ReviewGateway {
  private channels = new Map<string, ReviewChannel>();

  register(channel: ReviewChannel): void {
    this.channels.set(channel.id, channel);
  }

  listChannels(): string[] {
    return [...this.channels.keys()];
  }

  async dispatch(
    project: VideoProjectConfig,
    request: ReviewRequest,
  ): Promise<Record<string, { ok: boolean; detail?: string }>> {
    const results: Record<string, { ok: boolean; detail?: string }> = {};
    for (const id of project.review.channels) {
      const ch = this.channels.get(id);
      if (!ch) {
        results[id] = { ok: false, detail: `Channel '${id}' not registered` };
        continue;
      }
      try {
        results[id] = await ch.notifyGate(request);
      } catch (err) {
        results[id] = { ok: false, detail: err instanceof Error ? err.message : String(err) };
      }
    }
    return results;
  }
}

export class DshChatReviewChannel implements ReviewChannel {
  readonly id = 'dsh-chat';

  async notifyGate(request: ReviewRequest): Promise<{ ok: boolean; detail?: string }> {
    return {
      ok: true,
      detail: `Waiting for approval in DSH chat for ${request.projectId}/${request.episodeId} [${request.stageLabel} v${request.version}]`,
    };
  }
}
