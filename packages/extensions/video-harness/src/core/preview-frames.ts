import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import zlib from 'node:zlib'
import { buildMediaEnv, probeMp4Metadata, resolveMediaBinaries, runAutoQc } from './media-binaries.js'

const execFileAsync = promisify(execFile)

export interface VideoPreviewInput {
  videoPath?: string | undefined
  remotionDir?: string | undefined
  compositionId?: string | undefined
  frames?: number[] | undefined
  count?: number | undefined
  outputDir: string
  workspaceDir?: string | undefined
  extraSearchDirs?: Array<string | undefined> | undefined
  concurrency?: number | undefined
  tileWidth?: number | undefined
}

export interface VideoPreviewResult {
  mode: 'video' | 'remotion'
  sourcePath: string
  contactSheets: string[]
  stillPaths?: string[] | undefined
  timestampsSec?: number[] | undefined
  frames?: number[] | undefined
  durationSec?: number | undefined
  ffmpegPath?: string | undefined
  errors?: Array<{ target: string; error: string }> | undefined
  hint?: string | undefined
}

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    }
    tbl[n] = c >>> 0
  }
  return tbl
})()

function crc32(buf: Buffer): number {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i += 1) {
    const byte = buf[i] ?? 0
    c = (CRC_TABLE[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

function makePngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, 'ascii')
  const body = Buffer.concat([typeBuf, data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body), 0)
  return Buffer.concat([len, body, crc])
}

interface DecodedRgbImage {
  width: number
  height: number
  rgb: Buffer
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

function decodePngToRgb(pngPath: string): DecodedRgbImage | null {
  const buf = fs.readFileSync(pngPath)
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) return null
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  const idatChunks: Buffer[] = []
  let offset = 8
  while (offset + 12 <= buf.length) {
    const length = buf.readUInt32BE(offset)
    const type = buf.toString('ascii', offset + 4, offset + 8)
    const dataStart = offset + 8
    const dataEnd = dataStart + length
    if (dataEnd + 4 > buf.length) break
    if (type === 'IHDR' && length >= 13) {
      width = buf.readUInt32BE(dataStart)
      height = buf.readUInt32BE(dataStart + 4)
      bitDepth = buf.readUInt8(dataStart + 8)
      colorType = buf.readUInt8(dataStart + 9)
    } else if (type === 'IDAT') {
      idatChunks.push(buf.subarray(dataStart, dataEnd))
    } else if (type === 'IEND') {
      break
    }
    offset = dataEnd + 4
  }
  if (!width || !height || bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) return null
  const bpp = colorType === 6 ? 4 : 3
  const stride = width * bpp
  const raw = zlib.inflateSync(Buffer.concat(idatChunks))
  const recon = Buffer.alloc(height * stride)
  let inPos = 0
  for (let y = 0; y < height; y += 1) {
    const filter = raw[inPos++] ?? 0
    const rowOff = y * stride
    for (let x = 0; x < stride; x += 1) {
      const val = raw[inPos++] ?? 0
      const left = x >= bpp ? (recon[rowOff + x - bpp] ?? 0) : 0
      const up = y > 0 ? (recon[rowOff - stride + x] ?? 0) : 0
      const upLeft = (x >= bpp && y > 0) ? (recon[rowOff - stride + x - bpp] ?? 0) : 0
      let out = val
      if (filter === 1) out = (val + left) & 0xff
      else if (filter === 2) out = (val + up) & 0xff
      else if (filter === 3) out = (val + ((left + up) >> 1)) & 0xff
      else if (filter === 4) out = (val + paeth(left, up, upLeft)) & 0xff
      recon[rowOff + x] = out
    }
  }
  if (bpp === 3) return { width, height, rgb: recon }
  const rgb = Buffer.alloc(width * height * 3)
  for (let i = 0, j = 0; i < recon.length; i += 4, j += 3) {
    rgb[j] = recon[i] ?? 0
    rgb[j + 1] = recon[i + 1] ?? 0
    rgb[j + 2] = recon[i + 2] ?? 0
  }
  return { width, height, rgb }
}

function encodeRgbToPng(width: number, height: number, rgb: Buffer): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr.writeUInt8(8, 8) // bit depth
  ihdr.writeUInt8(2, 9) // RGB
  const stride = width * 3
  const raw = Buffer.alloc(height * (stride + 1))
  for (let y = 0; y < height; y += 1) {
    raw[y * (stride + 1)] = 0 // filter None
    rgb.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  }
  const compressed = zlib.deflateSync(raw, { level: 6 })
  return Buffer.concat([
    PNG_SIG,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ])
}

function resizeNearest(img: DecodedRgbImage, dstW: number, dstH: number): Buffer {
  if (img.width === dstW && img.height === dstH) return img.rgb
  const out = Buffer.alloc(dstW * dstH * 3)
  for (let y = 0; y < dstH; y += 1) {
    const sy = Math.min(img.height - 1, Math.floor((y * img.height) / dstH))
    for (let x = 0; x < dstW; x += 1) {
      const sx = Math.min(img.width - 1, Math.floor((x * img.width) / dstW))
      const si = (sy * img.width + sx) * 3
      const di = (y * dstW + x) * 3
      out[di] = img.rgb[si] ?? 0
      out[di + 1] = img.rgb[si + 1] ?? 0
      out[di + 2] = img.rgb[si + 2] ?? 0
    }
  }
  return out
}

function stitchContactSheets(
  framePaths: string[],
  outputDir: string,
  prefix: string,
  tileWidth: number,
): string[] {
  if (framePaths.length === 0) return []
  fs.mkdirSync(outputDir, { recursive: true })
  const maxPerSheet = 9
  const pad = 6
  const sheets: string[] = []

  for (let sheetIdx = 0; sheetIdx * maxPerSheet < framePaths.length; sheetIdx += 1) {
    const batch = framePaths.slice(sheetIdx * maxPerSheet, (sheetIdx + 1) * maxPerSheet)
    const decoded = batch
      .map(p => decodePngToRgb(p))
      .filter((img): img is DecodedRgbImage => img !== null)
    const first = decoded[0]
    if (!first) continue

    const tileHeight = Math.max(1, Math.round((tileWidth * first.height) / first.width))
    const cols = Math.min(3, decoded.length)
    const rows = Math.ceil(decoded.length / cols)
    const gridW = cols * tileWidth + (cols + 1) * pad
    const gridH = rows * tileHeight + (rows + 1) * pad
    const canvas = Buffer.alloc(gridW * gridH * 3, 0x1e)

    const tileStride = tileWidth * 3
    const gridStride = gridW * 3
    for (let i = 0; i < decoded.length; i += 1) {
      const img = decoded[i]
      if (!img) continue
      const tileBuf = resizeNearest(img, tileWidth, tileHeight)
      const col = i % cols
      const row = Math.floor(i / cols)
      const destX = pad + col * (tileWidth + pad)
      const destY = pad + row * (tileHeight + pad)
      for (let y = 0; y < tileHeight; y += 1) {
        const srcStart = y * tileStride
        const dstStart = (destY + y) * gridStride + destX * 3
        tileBuf.copy(canvas, dstStart, srcStart, srcStart + tileStride)
      }
    }

    const sheetPath = path.join(outputDir, `${prefix}_sheet_${sheetIdx + 1}.png`)
    fs.writeFileSync(sheetPath, encodeRgbToPng(gridW, gridH, canvas))
    sheets.push(sheetPath)
  }

  return sheets
}

export function resolveRemotionBin(remotionDir: string): { cmd: string; prefixArgs: string[] } {
  const localBin = path.join(
    remotionDir,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'remotion.cmd' : 'remotion',
  )
  if (fs.existsSync(localBin)) {
    return { cmd: localBin, prefixArgs: [] }
  }
  return { cmd: process.platform === 'win32' ? 'npx.cmd' : 'npx', prefixArgs: ['remotion'] }
}

/**
 * Extract keyframe previews from an MP4 or Remotion composition and stitch them
 * into 1–2 compact 3x3 contact sheet PNGs so the agent can inspect an entire
 * video with 1–2 `read_image` calls instead of dozens.
 */
export async function generatePreviewFrames(input: VideoPreviewInput): Promise<VideoPreviewResult> {
  const binaries = resolveMediaBinaries(input.workspaceDir, [
    ...(input.extraSearchDirs ?? []),
    input.remotionDir,
  ])
  const env = buildMediaEnv(binaries)
  const tileWidth = Math.min(Math.max(240, Math.floor(input.tileWidth ?? 480)), 960)
  fs.mkdirSync(input.outputDir, { recursive: true })

  if (input.videoPath) {
    const videoPath = input.videoPath
    if (!fs.existsSync(videoPath)) {
      throw new Error(`video_preview_frames: video file not found: ${videoPath}`)
    }
    const ffmpegPath = binaries.ffmpeg
    if (!ffmpegPath) {
      throw new Error(
        'video_preview_frames: ffmpeg not found in PATH or Remotion compositor; install ffmpeg (e.g. `brew install ffmpeg`) or set DSH_FFMPEG_PATH',
      )
    }

    const qc = await runAutoQc(videoPath, input.workspaceDir, input.extraSearchDirs)
    const durationSec = qc.durationSec ?? probeMp4Metadata(videoPath)?.durationSec ?? 5
    const count = Math.min(Math.max(1, Math.floor(input.count ?? 9)), 24)
    const timestampsSec: number[] = []
    for (let i = 0; i < count; i += 1) {
      const t = Number((((i + 0.5) / count) * durationSec).toFixed(2))
      timestampsSec.push(Math.max(0, Math.min(t, Math.max(0, durationSec - 0.05))))
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-preview-'))
    const extracted: string[] = new Array(timestampsSec.length)
    const errors: Array<{ target: string; error: string }> = []
    const limit = Math.min(Math.max(1, Math.floor(input.concurrency ?? 4)), 6)
    let cursor = 0

    try {
      const worker = async (): Promise<void> => {
        while (cursor < timestampsSec.length) {
          const idx = cursor++
          const ts = timestampsSec[idx]
          if (ts === undefined) continue
          const outPng = path.join(tmpDir, `f_${String(idx).padStart(3, '0')}.png`)
          try {
            await execFileAsync(
              ffmpegPath,
              [
                '-y',
                '-ss', String(ts),
                '-i', videoPath,
                '-frames:v', '1',
                '-vf', `scale=${tileWidth}:-2:force_original_aspect_ratio=decrease`,
                outPng,
              ],
              { env, maxBuffer: 8 * 1024 * 1024 },
            )
            if (fs.existsSync(outPng) && fs.statSync(outPng).size > 0) {
              extracted[idx] = outPng
            }
          } catch (err) {
            errors.push({ target: `${ts}s`, error: err instanceof Error ? err.message : String(err) })
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(limit, timestampsSec.length) }, () => worker()))

      const validFrames = extracted.filter((p): p is string => Boolean(p))
      const stem = path.basename(input.videoPath, path.extname(input.videoPath)).replace(/[^a-zA-Z0-9_-]+/g, '_')
      const contactSheets = stitchContactSheets(
        validFrames,
        input.outputDir,
        `${stem}_preview`,
        tileWidth,
      )

      return {
        mode: 'video',
        sourcePath: input.videoPath,
        contactSheets,
        timestampsSec,
        durationSec,
        ffmpegPath: binaries.ffmpeg,
        ...(errors.length > 0 ? { errors } : {}),
        hint: `已将 ${validFrames.length} 帧拼成 ${contactSheets.length} 张网格总览图（按从左到右、从上到下对应 timestampsSec），直接用 read_image 查看 contactSheets 即可完成视觉核对。`,
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }

  if (input.remotionDir && input.compositionId) {
    const compositionId = input.compositionId
    if (!fs.existsSync(input.remotionDir)) {
      throw new Error(`video_preview_frames: remotionDir not found: ${input.remotionDir}`)
    }
    const frames = (input.frames && input.frames.length > 0 ? input.frames : [0, 60, 120, 240, 360, 480])
      .map(n => Math.max(0, Math.floor(n)))
      .slice(0, 24)
    const { cmd, prefixArgs } = resolveRemotionBin(input.remotionDir)
    const stillDir = path.join(input.outputDir, 'stills')
    fs.mkdirSync(stillDir, { recursive: true })

    const stillPaths: string[] = new Array(frames.length)
    const errors: Array<{ target: string; error: string }> = []
    const limit = Math.min(Math.max(1, Math.floor(input.concurrency ?? 3)), 6)
    let cursor = 0

    const worker = async (): Promise<void> => {
      while (cursor < frames.length) {
        const idx = cursor++
        const frame = frames[idx]
        if (frame === undefined) continue
        const outPng = path.join(stillDir, `frame_${String(frame).padStart(5, '0')}.png`)
        try {
          await execFileAsync(
            cmd,
            [...prefixArgs, 'still', compositionId, outPng, `--frame=${frame}`],
            { cwd: input.remotionDir, env, maxBuffer: 16 * 1024 * 1024 },
          )
          if (fs.existsSync(outPng) && fs.statSync(outPng).size > 0) {
            stillPaths[idx] = outPng
          }
        } catch (err) {
          errors.push({ target: `frame ${frame}`, error: err instanceof Error ? err.message : String(err) })
        }
      }
    }

    await Promise.all(Array.from({ length: Math.min(limit, frames.length) }, () => worker()))

    const validStills = stillPaths.filter((p): p is string => Boolean(p))
    const contactSheets = validStills.length > 0
      ? stitchContactSheets(
        validStills,
        input.outputDir,
        `${input.compositionId}_stills`,
        tileWidth,
      )
      : []

    return {
      mode: 'remotion',
      sourcePath: input.remotionDir,
      contactSheets,
      stillPaths: validStills,
      frames,
      ...(binaries.ffmpeg ? { ffmpegPath: binaries.ffmpeg } : {}),
      ...(errors.length > 0 ? { errors } : {}),
      hint: contactSheets.length > 0
        ? `已渲染 ${validStills.length} 张 Remotion 关键帧并拼成 ${contactSheets.length} 张网格总览图，直接用 read_image 查看 contactSheets 即可。`
        : `已渲染 ${validStills.length} 张 Remotion 关键帧（未检测到 ffmpeg 拼图，可按需抽查 stillPaths）。`,
    }
  }

  throw new Error('video_preview_frames: provide either `videoPath` (MP4) or both `remotionDir` and `compositionId`')
}
