import { ImageProvider, TTSProvider, VideoProvider } from '../core/types.js';

export class MediaProviderRegistry {
  private images = new Map<string, ImageProvider>();
  private videos = new Map<string, VideoProvider>();
  private tts = new Map<string, TTSProvider>();

  registerImage(p: ImageProvider): void {
    this.images.set(p.id, p);
  }

  registerVideo(p: VideoProvider): void {
    this.videos.set(p.id, p);
  }

  registerTTS(p: TTSProvider): void {
    this.tts.set(p.id, p);
  }

  getImage(id: string): ImageProvider {
    const p = this.images.get(id);
    if (!p) throw new Error(`ImageProvider '${id}' not registered. Available: ${[...this.images.keys()].join(', ')}`);
    return p;
  }

  getVideo(id: string): VideoProvider {
    const p = this.videos.get(id);
    if (!p) throw new Error(`VideoProvider '${id}' not registered. Available: ${[...this.videos.keys()].join(', ')}`);
    return p;
  }

  getTTS(id: string): TTSProvider {
    const p = this.tts.get(id);
    if (!p) throw new Error(`TTSProvider '${id}' not registered. Available: ${[...this.tts.keys()].join(', ')}`);
    return p;
  }

  listAll() {
    return {
      imageProviders: [...this.images.keys()],
      videoProviders: [...this.videos.keys()],
      ttsProviders: [...this.tts.keys()],
    };
  }
}
