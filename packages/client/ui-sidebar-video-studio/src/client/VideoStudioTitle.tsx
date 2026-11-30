import { useEffect, useState, type ReactNode } from 'react'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots/client'

export function VideoStudioTitle({ useTabInfo }: PropsRuntime<'sidebar.right.pane.tab.title'>): ReactNode {
  const { tab } = useTabInfo()
  const [pendingCount, setPendingCount] = useState(0)

  useEffect(() => {
    const onPending = (ev: Event): void => {
      const count = (ev as CustomEvent<{ count?: number }>).detail?.count ?? 0
      setPendingCount(count)
    }
    window.addEventListener('abel-vsh:pending-review', onPending)
    return () => {
      window.removeEventListener('abel-vsh:pending-review', onPending)
    }
  }, [])

  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
      <span aria-hidden="true">🎬</span>
      {tab.title}
      {pendingCount > 0 && (
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            padding: '0 5px',
            height: 15,
            borderRadius: 999,
            fontSize: 10,
            fontWeight: 700,
            background: '#d97706',
            color: '#fff',
          }}
        >
          待审 {pendingCount}
        </span>
      )}
    </span>
  )
}

export function StudioBrandMark(): ReactNode {
  return (
    <svg width="22" height="22" viewBox="0 0 64 64" fill="none" aria-hidden="true" style={{ display: 'block', flexShrink: 0 }}>
      <rect x="4" y="4" width="56" height="56" rx="16" fill="#407560" />
      <rect x="13" y="16" width="38" height="32" rx="7" stroke="#FFF2D4" strokeWidth="3.5" />
      <path d="M27.5 24.5L40.5 32L27.5 39.5V24.5Z" fill="#FBBF43" />
      <circle cx="19" cy="22" r="2.2" fill="#FFF2D4" />
      <circle cx="19" cy="42" r="2.2" fill="#FFF2D4" />
    </svg>
  )
}

export function StudioBrandName(): ReactNode {
  return <span style={{ fontWeight: 800, fontSize: 15, letterSpacing: '-0.02em' }}>abel-studio</span>
}
