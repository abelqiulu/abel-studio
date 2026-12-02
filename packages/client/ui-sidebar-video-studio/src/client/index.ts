/** Browser half: registers the native right-sidebar "视频工作台" tab in DSH. */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { selectSessionDirectory } from '@deepseek-ai/dsh-api-session-controller/client/directories'
import type { SidebarRightTabDefinition } from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-api-session-controller/client'
import type {} from '@deepseek-ai/dsh-api-workspace-controller/client'
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type {} from '@deepseek-ai/dsh-client-ui-session/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar-right/client'
import type {} from '@deepseek-ai/dsh-client-ui-slots/client'
import type {} from '@deepseek-ai/dsh-client-ui-workspace/client'
import { GuideArtworkFiles } from '@deepseek-ai/dsh-client-ui-primitives/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { VideoStudioBody } from './VideoStudioBody.tsx'
import { StudioBrandMark, StudioBrandName, VideoStudioTitle } from './VideoStudioTitle.tsx'

export const VIDEO_STUDIO_KIND = 'video-studio'
export const VIDEO_STUDIO_ID = '@deepseek-ai/dsh-client-ui-sidebar-video-studio'

declare module '@deepseek-ai/dsh-api-session-controller/client' {
  interface SessionReferenceSourceMap {
    /** Sends a review approve/reject follow-up prompt into the active Session. */
    videoStudioReview: unknown
  }
}

const VIDEO_API_BASE = 'http://127.0.0.1:3880'

export const inject = ['slots', 'sidebarRightTabs', 'sidebarRight', 'sessions', 'workspaces', 'uiWorkspace']

function videoStudioDefinition(): SidebarRightTabDefinition {
  return {
    id: VIDEO_STUDIO_ID,
    kind: VIDEO_STUDIO_KIND,
    priority: 'builtin',
    title: () => '视频工作台',
    guide: [{
      id: 'video-studio',
      order: 15,
      title: () => '视频全局上下文与流水线',
      description: () => '管理工作区人物参考图、整体素材、配音、多模态模型路由，并直接审核 7 阶段视频流水线。',
      icon: GuideArtworkFiles,
    }],
  }
}

export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.slots.inject('sidebar.brand.mark', () => ctx.slots.register(
    { name: 'sidebar.brand.mark' },
    StudioBrandMark,
  )), 'ui-sidebar-video-studio: brand mark')
  ctx.effect(() => ctx.slots.inject('sidebar.brand.name', () => ctx.slots.register(
    { name: 'sidebar.brand.name' },
    StudioBrandName,
  )), 'ui-sidebar-video-studio: brand name')
  ctx.effect(() => ctx.sidebarRightTabs.register(videoStudioDefinition()), 'ui-sidebar-video-studio: tab def')
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab', () => ctx.slots.register(
    { name: 'sidebar.right.pane.tab', key: VIDEO_STUDIO_ID },
    VideoStudioBody,
  )), 'ui-sidebar-video-studio: tab body')
  ctx.effect(() => ctx.slots.inject('sidebar.right.pane.tab.title', () => ctx.slots.register(
    { name: 'sidebar.right.pane.tab.title', key: VIDEO_STUDIO_ID },
    VideoStudioTitle,
  )), 'ui-sidebar-video-studio: tab title')

  // Automatically open the right-sidebar Video Studio when entering a video project session.
  ctx.effect(() => {
    const autoOpened = new Set<SessionId>()
    const inFlight = new Set<SessionId>()
    let disposed = false

    const tryAutoOpen = (sessionId: SessionId | undefined): void => {
      if (disposed || sessionId === undefined || autoOpened.has(sessionId) || inFlight.has(sessionId)) return
      // Avoid auto-expanding on narrow viewports where the right sidebar covers the chat composer in fullscreen mode.
      if (window.innerWidth < 1100) return
      const cwd = selectSessionDirectory(ctx.sessions.list.getSnapshot(), sessionId)
      if (!cwd) return
      inFlight.add(sessionId)
      void fetch(`${VIDEO_API_BASE}/api/workspace?cwd=${encodeURIComponent(cwd)}`)
        .then(res => res.json() as Promise<{ initialized?: boolean }>)
        .then((data) => {
          inFlight.delete(sessionId)
          if (disposed || !data.initialized) return
          autoOpened.add(sessionId)
          // Retry briefly until the session's right-sidebar store is adopted by React.
          let attempts = 0
          const openWhenReady = (): void => {
            if (disposed || ctx.sidebarRight.mounted.getSnapshot() !== sessionId) return
            const alreadyHas = ctx.sidebarRight.tabsIn(sessionId).some(t => t.kind === VIDEO_STUDIO_KIND)
            if (!alreadyHas || !ctx.sidebarRight.isExpanded()) {
              ctx.sidebarRight.openTabIn(sessionId, VIDEO_STUDIO_KIND)
            }
            if (!ctx.sidebarRight.isExpanded() && attempts < 6) {
              attempts += 1
              setTimeout(openWhenReady, 120)
            }
          }
          setTimeout(openWhenReady, 80)
        })
        .catch(() => {
          inFlight.delete(sessionId)
        })
    }

    const sync = (): void => {
      tryAutoOpen(ctx.sidebarRight.mounted.getSnapshot())
    }
    const onWorkspaceChanged = (ev: Event): void => {
      const detail = (ev as CustomEvent<{ cwd?: string; isVideo?: boolean }>).detail
      if (!detail?.isVideo) return
      const currentSession = ctx.sidebarRight.mounted.getSnapshot()
      if (currentSession === undefined) return
      const currentCwd = selectSessionDirectory(ctx.sessions.list.getSnapshot(), currentSession)
      if (!detail.cwd || currentCwd === detail.cwd) {
        autoOpened.delete(currentSession)
        ctx.sidebarRight.openTabIn(currentSession, VIDEO_STUDIO_KIND)
      }
    }
    const unsubMounted = ctx.sidebarRight.mounted.subscribe(sync)
    const unsubSessions = ctx.sessions.list.subscribe(sync)
    window.addEventListener('abel-vsh:workspace-changed', onWorkspaceChanged)
    sync()
    return () => {
      disposed = true
      unsubMounted()
      unsubSessions()
      window.removeEventListener('abel-vsh:workspace-changed', onWorkspaceChanged)
    }
  }, 'ui-sidebar-video-studio: auto-open for video workspaces')

  // Forward review decisions from the Video Studio panel into the active or newly handed-off chat session.
  ctx.effect(() => {
    const sendPromptToSession = async (targetSessionId: SessionId, text: string): Promise<void> => {
      await ctx.sessions.using(
        targetSessionId,
        { source: 'videoStudioReview', connection: false },
        ref => ref.binding.session.prompt([{ type: 'text', text }], 'queue'),
      )
    }

    const onSendPrompt = (ev: Event): void => {
      const detail = (ev as CustomEvent<{
        sessionId?: SessionId
        text?: string
        handoffToNewSession?: boolean
        cwd?: string
      }>).detail
      const text = detail?.text?.trim()
      const currentSessionId = detail?.sessionId
      if (!currentSessionId || !text) return

      if (!detail.handoffToNewSession) {
        void sendPromptToSession(currentSessionId, text)
        return
      }

      void (async () => {
        try {
          const cwd = detail.cwd || selectSessionDirectory(ctx.sessions.list.getSnapshot(), currentSessionId)
          const workspaces = ctx.workspaces.list.getSnapshot().items
          const matchedWorkspace = workspaces.find(item => item.sessionIds.includes(currentSessionId))
            ?? (cwd ? workspaces.find(item => item.path === cwd) : undefined)
          const nextSessionId = matchedWorkspace !== undefined
            ? await ctx.sessions.create({ workspaceId: matchedWorkspace.workspaceId })
            : await ctx.sessions.create(cwd ? { cwd } : undefined)

          ctx.uiWorkspace.openSession(nextSessionId)
          setTimeout(() => {
            if (ctx.sidebarRight.mounted.getSnapshot() === nextSessionId) {
              ctx.sidebarRight.openTabIn(nextSessionId, VIDEO_STUDIO_KIND)
            }
          }, 120)
          await sendPromptToSession(nextSessionId, text)
        } catch (err) {
          console.warn('video-studio: failed to hand off to new session, falling back to current session:', err)
          await sendPromptToSession(currentSessionId, text)
        }
      })()
    }
    window.addEventListener('abel-vsh:send-session-prompt', onSendPrompt)
    return () => {
      window.removeEventListener('abel-vsh:send-session-prompt', onSendPrompt)
    }
  }, 'ui-sidebar-video-studio: review decision prompt bridge')
}
