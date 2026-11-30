import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import {
  EpisodeState,
  STAGE_ORDER,
  StageName,
  StageRecord,
  VideoProjectConfig,
} from './types.js';

export interface HydratedProjectContext {
  config: VideoProjectConfig;
  guidelinesText: string;
  episodeLogText: string;
  existingEpisodes: string[];
}

export class ProjectStore {
  constructor(private readonly fallbackProjectsRoot: string) {}

  /** Resolve a workspace directory (cwd) into its local .dsh-video/project.yaml config. */
  private workspaceConfigPath(cwd: string): string {
    return path.join(cwd, '.dsh-video', 'project.yaml');
  }

  private workspaceEpisodesRoot(cwd: string): string {
    return path.join(cwd, 'episodes');
  }

  private isDirectoryPath(idOrCwd: string): boolean {
    return path.isAbsolute(idOrCwd);
  }

  listProjects(): string[] {
    if (!fs.existsSync(this.fallbackProjectsRoot)) return [];
    return fs
      .readdirSync(this.fallbackProjectsRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && fs.existsSync(path.join(this.fallbackProjectsRoot, d.name, 'project.yaml')))
      .map((d) => d.name);
  }

  /** Find a bundled template project whose workspaceDir matches the given cwd. */
  private findBundledTemplateForCwd(cwd: string): VideoProjectConfig | null {
    const normalized = path.resolve(cwd);
    for (const pid of this.listProjects()) {
      const cfg = this.loadBundledProject(pid);
      if (path.resolve(cfg.workspaceDir) === normalized) return cfg;
    }
    return null;
  }

  private loadBundledProject(projectId: string): VideoProjectConfig {
    const filePath = path.join(this.fallbackProjectsRoot, projectId, 'project.yaml');
    if (!fs.existsSync(filePath)) {
      throw new Error(`Project '${projectId}' not found at ${filePath}`);
    }
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = parseYaml(raw) as VideoProjectConfig;
    return { ...parsed, id: parsed.id || projectId };
  }

  hasWorkspaceProject(cwd: string): boolean {
    return fs.existsSync(this.workspaceConfigPath(path.resolve(cwd)));
  }

  /** Safely remove the video project marker without deleting user assets or episodes. */
  unmarkWorkspaceProject(cwd: string): boolean {
    const resolved = path.resolve(cwd);
    const activePath = this.workspaceConfigPath(resolved);
    if (!fs.existsSync(activePath)) return false;
    const backupPath = `${activePath}.disabled`;
    fs.renameSync(activePath, backupPath);
    return true;
  }

  /** Explicitly initialize a workspace directory as a Video Project with initial assets & first episode. */
  initWorkspaceProject(
    cwd: string,
    opts: {
      name?: string;
      description?: string;
      template?: 'blank' | 'tuantuan';
      initialEpisodeId?: string;
      initialCharacters?: Array<{ name: string; appearancePrompt: string; referenceImage?: string }>;
      imageGenProvider?: string;
      videoGenProvider?: string;
    },
  ): { config: VideoProjectConfig; initialEpisode: EpisodeState } {
    const resolved = path.resolve(cwd);
    const activePath = this.workspaceConfigPath(resolved);
    const backupPath = `${activePath}.disabled`;
    if (!fs.existsSync(activePath) && fs.existsSync(backupPath)) {
      fs.renameSync(backupPath, activePath);
      const restored = this.loadProject(resolved);
      const episodes = this.listEpisodes(resolved);
      const initialEpisode = episodes[0] || this.loadOrCreateEpisode(resolved, opts.initialEpisodeId?.trim() || 'ep01', '第 1 集');
      return { config: restored, initialEpisode };
    }
    const baseName = opts.name?.trim() || `${path.basename(resolved)} 视频项目`;

    let config: VideoProjectConfig;
    if (opts.template === 'tuantuan') {
      const tpl = this.loadBundledProject('tuantuan');
      config = { ...tpl, id: path.basename(resolved), name: baseName, workspaceDir: resolved };
    } else {
      config = {
        id: path.basename(resolved),
        name: baseName,
        description: opts.description?.trim() || `绑定到工作区 ${resolved} 的视频项目`,
        workspaceDir: resolved,
        modelsConfigured: Boolean(opts.imageGenProvider || opts.videoGenProvider),
        characters: {},
        voices: {
          旁白: { provider: 'edge-tts', voice: 'zh-CN-XiaoyiNeural', pitch: '+0Hz', rate: '+0%' },
        },
        models: {
          scriptLLM: { provider: 'deepseek', model: 'deepseek-chat' },
          roughcut: { provider: 'remotion-animatic', model: 'remotion-4', options: { fps: 24, width: 1280, height: 720 } },
          imageGen: {
            provider: opts.imageGenProvider || 'volc-seedream',
            model: opts.imageGenProvider === 'manual-import' ? 'manual' : 'doubao-seedream-5-0-pro-260628',
            options: { size: '1280x720' },
          },
          videoGen: {
            provider: opts.videoGenProvider || 'volc-seedance',
            model: opts.videoGenProvider === 'manual-flow' ? 'google-flow' : 'doubao-seedance-2-5-flash-261115',
            options: { resolution: '720p', aspectRatio: '16:9' },
          },
          tts: { provider: 'edge-tts', model: 'neural-zh-cn' },
        },
        review: {
          channels: ['wechat-wecom', 'local-web', 'dsh-chat'],
          gates: ['topic', 'outline', 'roughcut', 'storyboard', 'clips', 'assembly', 'final'],
          autoQcBeforeReview: true,
        },
      };
    }

    if (opts.initialCharacters && opts.initialCharacters.length > 0) {
      for (const ch of opts.initialCharacters) {
        const key = ch.name.trim();
        if (!key) continue;
        config.characters[key] = {
          displayName: key,
          appearancePrompt: ch.appearancePrompt.trim(),
          referenceImages: ch.referenceImage?.trim() ? [ch.referenceImage.trim()] : [],
        };
      }
    }

    // Create standard workspace asset folders upfront
    fs.mkdirSync(path.join(resolved, '素材', '角色设定'), { recursive: true });
    fs.mkdirSync(path.join(resolved, 'episodes'), { recursive: true });
    this.saveProject(config, resolved);

    const epId = opts.initialEpisodeId?.trim() || 'ep01';
    const initialEpisode = this.loadOrCreateEpisode(resolved, epId, '第 1 集');
    return { config, initialEpisode };
  }

  /** Load project config either by workspace directory path (cwd) or legacy projectId. */
  loadProject(idOrCwd: string): VideoProjectConfig {
    if (this.isDirectoryPath(idOrCwd)) {
      const cwd = path.resolve(idOrCwd);
      const localPath = this.workspaceConfigPath(cwd);
      if (fs.existsSync(localPath)) {
        const parsed = parseYaml(fs.readFileSync(localPath, 'utf8')) as VideoProjectConfig;
        return { ...parsed, id: parsed.id || path.basename(cwd), workspaceDir: cwd };
      }
      // Auto-seed from matching bundled template (e.g. /Users/choulu/Documents/自媒体 -> tuantuan)
      const matched = this.findBundledTemplateForCwd(cwd);
      if (matched) {
        return this.saveProject({ ...matched, workspaceDir: cwd }, cwd);
      }
      // Otherwise initialize a clean workspace-bound video project config right inside <cwd>/.dsh-video/project.yaml
      const fresh: VideoProjectConfig = {
        id: path.basename(cwd),
        name: `${path.basename(cwd)} 视频项目`,
        description: `绑定到工作区 ${cwd} 的视频制作上下文`,
        workspaceDir: cwd,
        characters: {},
        voices: {},
        models: {
          scriptLLM: { provider: 'deepseek', model: 'deepseek-chat' },
          roughcut: { provider: 'remotion-animatic', model: 'remotion-4', options: { fps: 24, width: 1280, height: 720 } },
          imageGen: { provider: 'volc-seedream', model: 'doubao-seedream-5-0-pro-260628', options: { size: '1280x720' } },
          videoGen: { provider: 'volc-seedance', model: 'doubao-seedance-2-5-flash-261115', options: { resolution: '720p', aspectRatio: '16:9' } },
          tts: { provider: 'edge-tts', model: 'neural-zh-cn' },
        },
        review: {
          channels: ['wechat-wecom', 'local-web', 'dsh-chat'],
          gates: ['topic', 'outline', 'roughcut', 'storyboard', 'clips', 'assembly', 'final'],
          autoQcBeforeReview: true,
        },
      };
      return this.saveProject(fresh, cwd);
    }
    return this.loadBundledProject(idOrCwd);
  }

  saveProject(config: VideoProjectConfig, cwd?: string): VideoProjectConfig {
    const targetDir = cwd
      ? path.join(path.resolve(cwd), '.dsh-video')
      : this.isDirectoryPath(config.workspaceDir)
        ? path.join(path.resolve(config.workspaceDir), '.dsh-video')
        : path.join(this.fallbackProjectsRoot, config.id);
    fs.mkdirSync(targetDir, { recursive: true });
    const filePath = path.join(targetDir, 'project.yaml');
    fs.writeFileSync(filePath, stringifyYaml(config), 'utf8');
    return config;
  }

  hydrateContext(idOrCwd: string): HydratedProjectContext {
    const config = this.loadProject(idOrCwd);
    const readIfExists = (p?: string) => {
      if (!p) return '';
      const resolved = path.isAbsolute(p) ? p : path.resolve(config.workspaceDir, p);
      return fs.existsSync(resolved) ? fs.readFileSync(resolved, 'utf8') : '';
    };

    const episodesRoot = this.workspaceEpisodesRoot(config.workspaceDir);
    const existingEpisodes = fs.existsSync(episodesRoot)
      ? fs.readdirSync(episodesRoot).filter((d) => fs.existsSync(path.join(episodesRoot, d, 'state.json')))
      : [];

    return {
      config,
      guidelinesText: readIfExists(config.guidelinesPath),
      episodeLogText: readIfExists(config.episodeLogPath),
      existingEpisodes,
    };
  }

  getEpisodeDir(idOrCwd: string, episodeId: string): string {
    const config = this.loadProject(idOrCwd);
    return path.join(this.workspaceEpisodesRoot(config.workspaceDir), episodeId);
  }

  listEpisodes(idOrCwd: string): EpisodeState[] {
    const config = this.loadProject(idOrCwd);
    const epRoot = this.workspaceEpisodesRoot(config.workspaceDir);
    if (!fs.existsSync(epRoot)) return [];
    const list: EpisodeState[] = [];
    for (const epId of fs.readdirSync(epRoot).sort()) {
      const sp = path.join(epRoot, epId, 'state.json');
      if (!fs.existsSync(sp)) continue;
      list.push(JSON.parse(fs.readFileSync(sp, 'utf8')) as EpisodeState);
    }
    return list;
  }

  loadOrCreateEpisode(idOrCwd: string, episodeId: string, title?: string): EpisodeState {
    const config = this.loadProject(idOrCwd);
    const epDir = this.getEpisodeDir(idOrCwd, episodeId);
    const statePath = path.join(epDir, 'state.json');
    if (fs.existsSync(statePath)) {
      return JSON.parse(fs.readFileSync(statePath, 'utf8')) as EpisodeState;
    }
    fs.mkdirSync(epDir, { recursive: true });
    for (const sub of ['audio', 'keyframes', 'clips', 'roughcut', 'renders', 'qc']) {
      fs.mkdirSync(path.join(epDir, sub), { recursive: true });
    }
    const now = new Date().toISOString();
    const stages = {} as Record<StageName, StageRecord>;
    for (const s of STAGE_ORDER) {
      stages[s] = {
        stage: s,
        status: 'pending',
        version: 0,
        artifacts: [],
        updatedAt: now,
        reviewHistory: [],
      };
    }
    const state: EpisodeState = {
      projectId: config.workspaceDir,
      episodeId,
      title,
      currentStage: 'topic',
      createdAt: now,
      updatedAt: now,
      episodeDir: epDir,
      stages,
      shots: [],
    };
    this.saveEpisode(state);
    return state;
  }

  saveEpisode(state: EpisodeState): void {
    state.updatedAt = new Date().toISOString();
    const statePath = path.join(state.episodeDir, 'state.json');
    fs.mkdirSync(state.episodeDir, { recursive: true });
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2), 'utf8');
  }

  listPendingReviews(): Array<{ projectId: string; episodeId: string; stage: StageName; state: EpisodeState }> {
    const pending: Array<{ projectId: string; episodeId: string; stage: StageName; state: EpisodeState }> = [];
    for (const pid of this.listProjects()) {
      for (const st of this.listEpisodes(pid)) {
        const rec = st.stages[st.currentStage];
        if (rec && rec.status === 'waiting_review') {
          pending.push({ projectId: st.projectId, episodeId: st.episodeId, stage: st.currentStage, state: st });
        }
      }
    }
    return pending;
  }
}
