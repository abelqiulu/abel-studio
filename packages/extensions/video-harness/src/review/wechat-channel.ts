import { resolveWorkspaceEnvVar } from '../core/env.js'
import { ReviewChannel, ReviewRequest } from '../core/types.js'

/**
 * WeChat / Enterprise WeChat (企业微信群机器人) Webhook Review Channel.
 * Sends a structured Markdown card whenever a pipeline stage enters WAITING_REVIEW.
 */
export class WeChatWeComChannel implements ReviewChannel {
  readonly id = 'wechat-wecom'

  constructor(private readonly defaultWebhookUrl?: string) {}

  async notifyGate(request: ReviewRequest): Promise<{ ok: boolean; detail?: string }> {
    const webhookUrl = this.defaultWebhookUrl || resolveWorkspaceEnvVar(request.workspaceDir, ['WECHAT_WEBHOOK_URL'])
    if (!webhookUrl || webhookUrl.includes('YOUR_KEY')) {
      return {
        ok: false,
        detail: 'WECHAT_WEBHOOK_URL not configured (skipped WeChat push)',
      }
    }

    const qcLine = request.qcReport
      ? request.qcReport.passed
        ? '✅ 机器质检通过'
        : `⚠️ 机器质检发现 ${request.qcReport.issues.length} 项提醒`
      : '— 未配置自动质检'

    const artifactLines = request.artifacts.slice(0, 5).map(a => `> - \`${a}\``).join('\n')

    const markdown = [
      `### 🎬 视频待审核｜${request.projectName}`,
      `> **剧集**：${request.episodeId}　｜　**阶段**：${request.stageLabel} (v${request.version})`,
      `> **机器质检**：${qcLine}`,
      `> **本阶段摘要**：${request.summary}`,
      artifactLines ? `> **产出文件**：\n${artifactLines}` : '',
      '',
      `👉 [打开本地审核台看图/播视频并审批](${request.reviewUrl})`,
      `或直接回调指令：\`通过 ${request.projectId}/${request.episodeId} ${request.stage}\``,
    ]
      .filter(Boolean)
      .join('\n')

    const resp = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        msgtype: 'markdown',
        markdown: { content: markdown },
      }),
    })

    const text = await resp.text()
    if (!resp.ok) {
      return { ok: false, detail: `WeChat webhook HTTP ${resp.status}: ${text.slice(0, 200)}` }
    }
    return { ok: true, detail: `Pushed to WeChat webhook: ${text.slice(0, 120)}` }
  }
}
