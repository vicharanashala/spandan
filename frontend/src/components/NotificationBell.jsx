import React, { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { Bell, X } from 'lucide-react'
import useAuthStore from '../stores/authStore'
import useUnreadNotifications from '../hooks/useUnreadNotifications'
import HelpInvitationsPanel from './HelpInvitationsPanel'

export default function NotificationBell({ style = {} }) {
  const { user } = useAuthStore()
  const role = user?.role
  const { unreadCount, setUnreadCount } = useUnreadNotifications(role)
  const [isOpen, setIsOpen] = useState(false)
  const [isMobile, setIsMobile] = useState(() => (
    typeof window !== 'undefined' ? window.innerWidth <= 768 : false
  ))

  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth <= 768)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  useEffect(() => {
    if (!isOpen) return
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setIsOpen(false)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isOpen])

  if (role !== 'student') return null

  return (
    <>
      <button
        type="button"
        data-tour="notifications-bell"
        onClick={() => setIsOpen(true)}
        aria-label="Notifications"
        title={unreadCount > 0 ? `Class invitations (${unreadCount} pending)` : 'Class invitations'}
        style={{
          position: 'relative',
          padding: '8px 12px',
          background: 'var(--nav-hover)',
          color: 'var(--text-primary)',
          border: '1px solid var(--border-color)',
          borderRadius: '8px',
          fontSize: '14px',
          fontWeight: '600',
          cursor: 'pointer',
          display: 'flex',
          alignItems: 'center',
          gap: '6px',
          ...style
        }}
      >
        <Bell size={18} aria-hidden="true" />
        {unreadCount > 0 && (
          <span
            data-testid="notifications-bell-badge"
            style={{
              position: 'absolute',
              top: -5,
              right: -5,
              minWidth: 18,
              height: 18,
              padding: '0 5px',
              borderRadius: 999,
              background: '#ef4444',
              color: '#fff',
              fontSize: 11,
              fontWeight: 750,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              lineHeight: 1,
              boxShadow: '0 0 0 2px var(--bg-card, #fff)'
            }}
          >
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {isOpen && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Notifications"
          style={{
            position: 'fixed',
            inset: 0,
            zIndex: 9000,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: isMobile ? '0' : '24px'
          }}
        >
          <div onClick={() => setIsOpen(false)} style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.5)' }} />
          <div
            style={{
              position: 'relative',
              width: isMobile ? '100%' : 'min(820px, 100%)',
              height: isMobile ? '100%' : 'min(75vh, 620px)',
              background: 'var(--bg-card)',
              color: 'var(--text-primary)',
              border: '1px solid var(--border-color)',
              borderRadius: isMobile ? 0 : '16px',
              boxShadow: '0 24px 64px rgba(0,0,0,0.35)',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden'
            }}
          >
            <div style={{
              padding: '14px 20px',
              borderBottom: '1px solid var(--border-color)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '12px'
            }}>
              <h2 style={{ margin: 0, fontSize: '18px', fontWeight: 700, display: 'flex', alignItems: 'center', gap: 8 }}>
                <Bell size={18} style={{ color: 'var(--accent)' }} aria-hidden="true" />
                Notifications
              </h2>
              <button
                type="button"
                onClick={() => setIsOpen(false)}
                aria-label="Close notifications"
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: 'var(--text-primary)',
                  fontSize: '22px',
                  cursor: 'pointer',
                  padding: '2px 8px',
                  lineHeight: 1,
                  display: 'inline-flex'
                }}
              >
                <X size={22} aria-hidden="true" />
              </button>
            </div>

            <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: isMobile ? 'column' : 'row' }}>
              <nav
                aria-label="Notification sections"
                style={{
                  width: isMobile ? '100%' : '240px',
                  flexShrink: 0,
                  borderRight: isMobile ? 'none' : '1px solid var(--border-color)',
                  borderBottom: isMobile ? '1px solid var(--border-color)' : 'none',
                  padding: isMobile ? '8px 12px' : '12px',
                  display: 'flex',
                  flexDirection: isMobile ? 'row' : 'column',
                  gap: '4px'
                }}
              >
                <button
                  type="button"
                  aria-current="true"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '10px',
                    width: isMobile ? 'auto' : '100%',
                    textAlign: 'left',
                    padding: isMobile ? '8px 12px' : '10px 12px',
                    borderRadius: '8px',
                    border: '1px solid var(--accent)',
                    background: 'color-mix(in srgb, var(--accent) 12%, transparent)',
                    color: 'var(--text-primary)',
                    fontSize: '14px',
                    fontWeight: 700,
                    cursor: 'pointer'
                  }}
                >
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                    <Bell size={16} style={{ color: 'var(--accent)' }} aria-hidden="true" />
                    <span>Class invitations</span>
                  </span>
                  {unreadCount > 0 && (
                    <span
                      data-testid="bell-panel-badge"
                      style={{
                        padding: '1px 7px',
                        borderRadius: 999,
                        fontSize: '11px',
                        fontWeight: 750,
                        background: '#ef4444',
                        color: '#fff',
                        lineHeight: 1.4
                      }}
                    >
                      {unreadCount}
                    </span>
                  )}
                </button>
              </nav>

              <div style={{ flex: 1, minWidth: 0, overflowY: 'auto', padding: isMobile ? '16px' : '20px 28px' }}>
                <h3 style={{ margin: '0 0 14px', fontSize: '18px', fontWeight: 700 }}>Class invitations</h3>
                <HelpInvitationsPanel isMobile={isMobile} onCountChange={setUnreadCount} />
              </div>
            </div>
          </div>
        </div>,
        document.body
      )}
    </>
  )
}
