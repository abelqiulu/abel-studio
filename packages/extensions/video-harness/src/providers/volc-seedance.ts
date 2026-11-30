import fs from 'node:fs';
import path from 'node:path';
import { ModelRef, VideoGenInput, VideoProvider } from '../core/types.js';

function fileToDataUrl(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase().replace('.', '') || 'png';
  const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : `image/${ext}`;
  const b64 = fs.readFileSync(filePath).toString('base64');
  return `data:${mime};base64,${b64}`;
}

export class VolcSeedanceProvider implements VideoProvider {
  readonly id = 'volc-seedance';

  private getConfig() {
    const apiKey = process.env.ARK_API_KEY;
    if (!apiKey) throw new Error('ARK_API_KEY environment variable is required for volc-seedance');
    const baseUrl = (process.env.ARK_BASE_URL || 'https://ark.cn-beijing.volces.com/api/v3').replace(/\/$/, '');
    return { apiKey, baseUrl };
  }

  async submit(input: VideoGenInput): Promise<{ taskId: string; status: 'submitted'; note?: string }> {
    const { apiKey, baseUrl } = this.getConfig();
    const ratio = input.aspectRatio || (input.model.options?.aspectRatio as string) || '16:9';
    const res = input.resolution || (input.model.options?.resolution as string) || '720p';
    const dur = Math.max(3, Math.min(12, Math.round(input.durationSec || 5)));

    const content: Array<Record<string, unknown>> = [
      {
        type: 'text',
        text: `${input.prompt} --ratio ${ratio} --dur ${dur} --rs ${res}`,
      },
      {
        type: 'image_url',
        image_url: { url: fileToDataUrl(input.firstFrame) },
        role: 'first_frame',
      },
    ];

    if (input.lastFrame && fs.existsSync(input.lastFrame)) {
      content.push({
        type: 'image_url',
        image_url: { url: fileToDataUrl(input.lastFrame) },
        role: 'last_frame',
      });
    }

    const resp = await fetch(`${baseUrl}/contents/generations/tasks`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: input.model.model,
        content,
      }),
    });

    const data = (await resp.json()) as { id?: string; error?: { code?: string; message?: string } };
    if (!resp.ok || !data.id) {
      throw new Error(`Seedance submit failed (${resp.status}): ${data.error?.message || JSON.stringify(data)}`);
    }

    return {
      taskId: data.id,
      status: 'submitted',
      note: `Submitted to ${input.model.model} (${dur}s, ${res})`,
    };
  }

  async poll(
    taskId: string,
    outputPath: string,
    _model: ModelRef,
  ): Promise<{ status: 'running' | 'succeeded' | 'failed'; path?: string; error?: string }> {
    const { apiKey, baseUrl } = this.getConfig();
    const resp = await fetch(`${baseUrl}/contents/generations/tasks/${taskId}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    const data = (await resp.json()) as {
      status?: string;
      content?: { video_url?: string };
      error?: { message?: string };
    };

    if (!resp.ok) {
      return { status: 'failed', error: `HTTP ${resp.status}: ${data.error?.message || JSON.stringify(data)}` };
    }

    if (data.status === 'succeeded' && data.content?.video_url) {
      const vidResp = await fetch(data.content.video_url);
      if (!vidResp.ok) {
        return { status: 'failed', error: `Failed to download video: HTTP ${vidResp.status}` };
      }
      const buf = Buffer.from(await vidResp.arrayBuffer());
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      fs.writeFileSync(outputPath, buf);
      return { status: 'succeeded', path: outputPath };
    }

    if (data.status === 'failed' || data.status === 'cancelled') {
      return { status: 'failed', error: data.error?.message || `Task ${data.status}` };
    }

    return { status: 'running' };
  }
}
