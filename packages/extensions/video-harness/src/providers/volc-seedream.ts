import fs from 'node:fs'
import path from 'node:path'
import { resolveWorkspaceEnvVar } from '../core/env.js'
import { ImageGenInput, ImageProvider } from '../core/types.js'

function fileToDataUrl(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase().replace('.', '') || 'png'
  const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : `image/${ext}`
  const b64 = fs.readFileSync(filePath).toString('base64')
  return `data:${mime};base64,${b64}`
}

export class VolcSeedreamProvider implements ImageProvider {
  readonly id = 'volc-seedream'

  async generate(input: ImageGenInput): Promise<{ path: string; note?: string }> {
    const apiKey = resolveWorkspaceEnvVar(input.workspaceDir, ['ARK_API_KEY', 'VOLC_ARK_API_KEY'])
    if (!apiKey) {
      throw new Error('ARK_API_KEY (or VOLC_ARK_API_KEY) is required in workspace .env or process.env for volc-seedream')
    }
    const baseUrl = (
      resolveWorkspaceEnvVar(input.workspaceDir, ['ARK_BASE_URL', 'VOLC_ARK_BASE_URL'])
      || 'https://ark.cn-beijing.volces.com/api/v3'
    ).replace(/\/$/, '')

    const refs: string[] = []
    for (const p of input.refImages) {
      if (fs.existsSync(p)) refs.push(fileToDataUrl(p))
    }
    if (input.lockedFrame && fs.existsSync(input.lockedFrame)) {
      refs.push(fileToDataUrl(input.lockedFrame))
    }

    const size = (input.model.options?.size as string) || (input.aspectRatio === '9:16' ? '720x1280' : '1280x720')
    const payload: Record<string, unknown> = {
      model: input.model.model,
      prompt: input.prompt,
      size,
      response_format: 'b64_json',
      watermark: false,
    }
    if (refs.length > 0) {
      payload.image = refs.length === 1 ? refs[0] : refs
    }

    const resp = await fetch(`${baseUrl}/images/generations`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    })

    const data = (await resp.json()) as {
      data?: Array<{ b64_json?: string; url?: string }>
      error?: { message?: string }
    }
    if (!resp.ok || !data.data?.[0]) {
      throw new Error(`Seedream generate failed (${resp.status}): ${data.error?.message || JSON.stringify(data)}`)
    }

    fs.mkdirSync(path.dirname(input.outputPath), { recursive: true })
    const item = data.data[0]
    if (item.b64_json) {
      fs.writeFileSync(input.outputPath, Buffer.from(item.b64_json, 'base64'))
    } else if (item.url) {
      const imgResp = await fetch(item.url)
      fs.writeFileSync(input.outputPath, Buffer.from(await imgResp.arrayBuffer()))
    } else {
      throw new Error('Seedream returned neither b64_json nor url')
    }

    return { path: input.outputPath, note: `Generated via ${input.model.model} (${size})` }
  }
}
