import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { TTSProvider, VoiceSpec } from '../core/types.js';

const execFileAsync = promisify(execFile);

export class EdgeTTSProvider implements TTSProvider {
  readonly id = 'edge-tts';

  async synthesizeLine(
    text: string,
    voice: VoiceSpec,
    outputWavPath: string,
  ): Promise<{ wavPath: string; durationFrames: number }> {
    fs.mkdirSync(path.dirname(outputWavPath), { recursive: true });
    const pyScript = `
import asyncio, subprocess, sys, wave, tempfile, os
import edge_tts

text, voice, rate, pitch, out_wav = sys.argv[1:6]
async def run():
    fd, mp3 = tempfile.mkstemp(suffix='.mp3')
    os.close(fd)
    try:
        await edge_tts.Communicate(text, voice, rate=rate, pitch=pitch).save(mp3)
        subprocess.run(['afconvert', '-f', 'WAVE', '-d', 'LEI16@24000', mp3, out_wav], check=True)
        with wave.open(out_wav) as w:
            frames = round(w.getnframes() / w.getframerate() * 24) + 12
        print(frames)
    finally:
        if os.path.exists(mp3):
            os.remove(mp3)
asyncio.run(run())
`;

    const { stdout } = await execFileAsync('uv', [
      'run',
      '--with',
      'edge-tts',
      'python',
      '-c',
      pyScript,
      text,
      voice.voice,
      voice.rate || '+0%',
      voice.pitch || '+0Hz',
      outputWavPath,
    ]);

    const durationFrames = Number.parseInt(stdout.trim(), 10);
    return {
      wavPath: outputWavPath,
      durationFrames: Number.isFinite(durationFrames) ? durationFrames : 120,
    };
  }
}
