import React, { useState, useEffect, useCallback } from 'react'
import { Check, X, School, CheckCircle2 } from 'lucide-react'
import { renderIcon } from './icons'
import { notificationApi } from '../lib/api'
import { CodeChip, Pill, primaryButton, ghostButton } from './AppUI'
import useSocketStore from '../stores/socketStore'
import useAuthStore from '../stores/authStore'

export default function HelpInvitationsPanel({ isMobile, onCountChange }) {
  const { user } = useAuthStore()
  const { socket } = useSocketStore()
  const [notifications, setNotifications] = useState([])
  const [isLoading, setIsLoading] = useState(true)
  const [error, setError] = useState(null)
  const [successMsg, setSuccessMsg] = useState(null)
  const [processingId, setProcessingId] = useState(null)

  const fetchInvites = useCallback(async () => {
    try {
      const data = await notificationApi?.getAll?.()
      const list = data?.notifications || []
      setNotifications(list)
      if (onCountChange) onCountChange(list.length)
    } catch (err) {
      setError(err?.message || 'Failed to load invitations')
    } finally {
      setIsLoading(false)
    }
  }, [onCountChange])

  useEffect(() => {
    fetchInvites()
  }, [fetchInvites])

  useEffect(() => {
    if (!socket) return

    const handleNotificationEvent = (data) => {
      if (!data?.userId || String(data.userId) === String(user?._id)) {
        fetchInvites()
      }
    }

    socket.on('notification:new', handleNotificationEvent)
    socket.on('notification:updated', handleNotificationEvent)
    socket.on('class:member-updated', handleNotificationEvent)
    return () => {
      socket.off('notification:new', handleNotificationEvent)
      socket.off('notification:updated', handleNotificationEvent)
      socket.off('class:member-updated', handleNotificationEvent)
    }
  }, [socket, user, fetchInvites])

  const handleAccept = async (notification) => {
    setProcessingId(notification._id)
    setError(null)
    setSuccessMsg(null)
    try {
      await notificationApi?.accept?.(notification._id)
      const next = notifications.filter((n) => n._id !== notification._id)
      setNotifications(next)
      if (onCountChange) onCountChange(next.length)
      window.dispatchEvent(new CustomEvent('spandan:notifications-changed'))
      const className = notification.class?.name || notification.payload?.className || 'the class'
      setSuccessMsg(`Enrolled in ${className} successfully!`)
    } catch (err) {
      setError(err?.message || 'Failed to accept invitation')
    } finally {
      setProcessingId(null)
    }
  }

  const handleDecline = async (notification) => {
    setProcessingId(notification._id)
    setError(null)
    setSuccessMsg(null)
    try {
      await notificationApi?.decline?.(notification._id)
      const next = notifications.filter((n) => n._id !== notification._id)
      setNotifications(next)
      if (onCountChange) onCountChange(next.length)
      window.dispatchEvent(new CustomEvent('spandan:notifications-changed'))
      setSuccessMsg('Invitation declined.')
    } catch (err) {
      setError(err?.message || 'Failed to decline invitation')
    } finally {
      setProcessingId(null)
    }
  }

  if (isLoading) {
    return (
      <div style={{ padding: '36px 0', textAlign: 'center', color: 'var(--text-secondary)', fontSize: '14px' }}>
        Loading invitations…
      </div>
    )
  }

  return (
    <div>
      {successMsg && (
        <div
          data-testid="help-invite-success"
          style={{
            padding: '10px 14px',
            borderRadius: '10px',
            background: 'color-mix(in srgb, #10b981 12%, var(--bg-card))',
            border: '1px solid color-mix(in srgb, #10b981 35%, transparent)',
            color: '#10b981',
            marginBottom: '14px',
            fontSize: '13px',
            display: 'flex',
            alignItems: 'center',
            gap: '8px'
          }}
        >
          <CheckCircle2 size={16} />
          <span>{successMsg}</span>
        </div>
      )}

      {error && (
        <div
          data-testid="help-invite-error"
          style={{
            padding: '10px 14px',
            borderRadius: '10px',
            background: 'color-mix(in srgb, #ef4444 12%, var(--bg-card))',
            border: '1px solid color-mix(in srgb, #ef4444 35%, transparent)',
            color: '#ef4444',
            marginBottom: '14px',
            fontSize: '13px'
          }}
        >
          {error}
        </div>
      )}

      {notifications.length === 0 ? (
        <div
          data-testid="help-invite-empty"
          style={{
            padding: '36px 16px',
            textAlign: 'center',
            color: 'var(--text-secondary)',
            fontSize: '14px'
          }}
        >
          No class invitations right now.
        </div>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          {notifications.map((n) => {
            const cls = n.class || {}
            const isArchived = cls.isActive === false
            const isBusy = processingId === n._id
            const teacherName = n.teacher?.name || n.payload?.teacherName || 'An instructor'
            const className = cls.name || n.payload?.className || 'Class Series'
            const classCode = cls.code || n.payload?.classCode || ''
            const dateStr = n.createdAt
              ? new Date(n.createdAt).toLocaleDateString(undefined, {
                  month: 'short',
                  day: 'numeric',
                  year: 'numeric'
                })
              : ''

            return (
              <div
                key={n._id}
                data-testid={`help-invite-item-${n._id}`}
                style={{
                  position: 'relative',
                  padding: '14px 16px',
                  borderRadius: '12px',
                  background: 'var(--bg-primary)',
                  border: '1px solid var(--border-color)',
                  display: 'flex',
                  flexDirection: isMobile ? 'column' : 'row',
                  alignItems: isMobile ? 'flex-start' : 'center',
                  justifyContent: 'space-between',
                  gap: '12px',
                  overflow: 'hidden'
                }}
              >
                <span
                  aria-hidden="true"
                  style={{
                    position: 'absolute',
                    inset: '0 0 auto 0',
                    height: 3,
                    background: isArchived
                      ? 'linear-gradient(90deg, #94a3b8, #cbd5e1)'
                      : 'linear-gradient(90deg, var(--accent), color-mix(in srgb, var(--accent) 35%, transparent))'
                  }}
                />

                <div style={{ display: 'flex', alignItems: 'flex-start', gap: '12px', minWidth: 0 }}>
                  <span
                    aria-hidden="true"
                    style={{
                      width: 38,
                      height: 38,
                      borderRadius: 10,
                      display: 'inline-flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                      background: 'color-mix(in srgb, var(--accent) 12%, transparent)',
                      color: 'var(--accent)',
                      border: '1px solid color-mix(in srgb, var(--accent) 25%, transparent)'
                    }}
                  >
                    {renderIcon(School, 20)}
                  </span>

                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: '14px', color: 'var(--text-primary)', lineHeight: 1.4 }}>
                      <span style={{ fontWeight: 700 }}>{teacherName}</span> invited you to join{' '}
                      <span style={{ fontWeight: 750, color: 'var(--accent)' }}>{className}</span>
                    </div>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '6px', flexWrap: 'wrap' }}>
                      {classCode && <CodeChip code={classCode} />}
                      {isArchived ? (
                        <Pill tone="archived">Archived</Pill>
                      ) : (
                        <Pill tone="var(--accent)">Class Invite</Pill>
                      )}
                      {dateStr && (
                        <span style={{ fontSize: '12px', color: 'var(--text-secondary)' }}>
                          {dateStr}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '8px',
                    width: isMobile ? '100%' : 'auto',
                    justifyContent: isMobile ? 'flex-end' : 'initial',
                    flexShrink: 0
                  }}
                >
                  {isArchived ? (
                    <span style={{ fontSize: '13px', color: 'var(--text-secondary)', fontStyle: 'italic' }}>
                      Class is archived
                    </span>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => handleAccept(n)}
                        disabled={isBusy}
                        style={primaryButton(isBusy, {
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          fontSize: '13px',
                          padding: '6px 14px',
                          background: 'linear-gradient(135deg, #10b981, #059669)'
                        })}
                      >
                        <Check size={14} /> Accept
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDecline(n)}
                        disabled={isBusy}
                        style={ghostButton({
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          fontSize: '13px',
                          padding: '6px 12px',
                          color: '#ef4444'
                        })}
                      >
                        <X size={14} /> Decline
                      </button>
                    </>
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
