import fs from 'node:fs';
import path from 'node:path';
import { ImageGenInput, ImageProvider, ModelRef, VideoGenInput, VideoProvider } from '../core/types.js';

/**
 * Manual-Flow provider: exports prompt + reference frames manifest for Google Flow (Frames to Video),
 * and checks whether the user has dropped the generated MP4 into the expected outputPath.
 */
export class ManualFlowVideoProvider implements VideoProvider {
  readonly id = 'manual-flow';

  async submit(input: VideoGenInput): Promise<{ taskId: string; status: 'manual_pending'; note?: string }> {
    const manifestPath = input.outputPath.replace(/\.mp4$/i, '.flow-task.json');
    fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
    fs.writeFileSync(
      manifestPath,
      JSON.stringify(
        {
          targetOutput: input.outputPath,
          firstFrame: input.firstFrame,
          lastFrame: input.lastFrame,
          refImages: input.refImages || [],
          durationSec: input.durationSec,
          prompt: input.prompt,
          instructions: 'Upload firstFrame + lastFrame to Google Flow (Frames to Video), paste prompt, and save MP4 to targetOutput.',
        },
        null,
        2,
      ),
      'utf8',
    );
    return {
      taskId: manifestPath,
      status: 'manual_pending',
      note: `Exported Flow manifest to ${manifestPath}. Drop finished MP4 at ${input.outputPath}.`,
    };
  }

  async poll(
    _taskId: string,
    outputPath: string,
    _model: ModelRef,
  ): Promise<{ status: 'running' | 'succeeded' | 'failed'; path?: string }> {
    if (fs.existsSync(outputPath) && fs.statSync(outputPath).size > 1024) {
      return { status: 'succeeded', path: outputPath };
    }
    return { status: 'running' };
  }
}

export class ManualImportImageProvider implements ImageProvider {
  readonly id = 'manual-import';

  async generate(input: ImageGenInput): Promise<{ path: string; note?: string }> {
    const promptPath = input.outputPath.replace(/\.(png|jpg|jpeg)$/i, '.prompt.json');
    fs.mkdirSync(path.dirname(promptPath), { recursive: true });
    fs.writeFileSync(
      promptPath,
      JSON.stringify(
        {
          targetOutput: input.outputPath,
          refImages: input.refImages,
          lockedFrame: input.lockedFrame,
          prompt: input.prompt,
        },
        null,
        2,
      ),
      'utf8',
    );
    return {
      path: input.outputPath,
      note: `Saved image prompt spec to ${promptPath}. Place rendered frame at ${input.outputPath}.`,
    };
  }
}
