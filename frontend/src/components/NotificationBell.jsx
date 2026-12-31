import React, { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Bell } from 'lucide-react'
import useSocketStore from '../stores/socketStore'
import useAuthStore from '../stores/authStore'
import { listNotifications, markNotificationRead, markAllNotificationsRead } from '../services/notificationService'

// The bell in every signed-in page header (left of the ⓘ help button). Shows the unread count and a list of
// the latest notifications (any kind: co-host invites, joins, removals so far). New ones arrive live over
// the user's private socket channel ('notification:new'). Clicking one marks it read and opens its link.
const ago = (iso) => {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`
  return `${Math.floor(s / 86400)} d ago`
}

const srOnly = { position: 'absolute', width: 1, height: 1, padding: 0, margin: -1, overflow: 'hidden', clip: 'rect(0,0,0,0)', whiteSpace: 'nowrap', border: 0 }

export default function NotificationBell() {
  const navigate = useNavigate()
  const socket = useSocketStore((st) => st.socket)
  const [open, setOpen] = useState(false)
  const [items, setItems] = useState([])
  const [unread, setUnread] = useState(0)
  const [loading, setLoading] = useState(false)
  const boxRef = useRef(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const data = await listNotifications()
      setItems(data.notifications || [])
      setUnread(data.unread || 0)
    } catch (err) {
      console.error('[notifications] load failed:', err.message)
    } finally {
      setLoading(false)
    }
  }, [])

  // Load for the signed-in user; another account signing in (same tab) clears the previous user's list first
  const userId = String(useAuthStore((st) => st.user?._id) ?? '') // a plain string: stable across renders
  useEffect(() => { setItems([]); setUnread(0); setOpen(false); load() }, [load, userId])

  // Live: a new notification goes on top; reconnecting reloads (one may have been missed meanwhile)
  useEffect(() => {
    if (!socket || typeof socket.on !== 'function') return // no live socket yet (or a partial one): the list still loads
    const onNew = (n) => {
      setItems((prev) => [n, ...prev.filter((x) => x.id !== n.id)].slice(0, 30))
      setUnread((u) => u + 1)
    }
    socket.on('notification:new', onNew)
    socket.on('connect', load)
    return () => { socket.off('notification:new', onNew); socket.off('connect', load) }
  }, [socket, load])

  // Close on a click outside or Escape
  useEffect(() => {
    if (!open) return
    const onDown = (e) => { if (boxRef.current && !boxRef.current.contains(e.target)) setOpen(false) }
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey) }
  }, [open])

  const toggle = () => { if (!open) load(); setOpen((o) => !o) }

  const openItem = async (n) => {
    if (!n.read) {
      setItems((prev) => prev.map((x) => (x.id === n.id ? { ...x, read: true } : x)))
      setUnread((u) => Math.max(0, u - 1))
      markNotificationRead(n.id).catch(() => {})
    }
    if (n.link) { setOpen(false); navigate(n.link) }
  }

  const readAll = async () => {
    setItems((prev) => prev.map((x) => ({ ...x, read: true })))
    setUnread(0)
    markAllNotificationsRead().catch(() => {})
  }

  const label = unread ? `Notifications, ${unread} unread` : 'Notifications'
  return (
    <div ref={boxRef} style={{ position: 'relative' }}>
      <button type="button" onClick={toggle} aria-label={label} title={label} aria-haspopup="true" aria-expanded={open}
        data-tour="notifications"
        style={{ position: 'relative', padding: '8px 12px', background: 'rgba(255,255,255,0.2)', color: 'white', border: 'none', borderRadius: 8, cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <Bell size={18} aria-hidden="true" />
        {unread > 0 && (
          <span aria-hidden="true" style={{ position: 'absolute', top: 2, right: 4, minWidth: 16, height: 16, padding: '0 4px', borderRadius: 8, background: '#ef4444', color: 'white', fontSize: 10, fontWeight: 700, lineHeight: '16px', textAlign: 'center', boxSizing: 'border-box' }}>
            {unread > 9 ? '9+' : unread}
          </span>
        )}
      </button>

      {open && (
        <div role="dialog" aria-label="Notifications" style={{
          position: 'absolute', top: '100%', right: 0, marginTop: 8, width: 'min(340px, calc(100vw - 32px))',
          background: 'var(--bg-card)', color: 'var(--text-primary)', borderRadius: 12, boxShadow: '0 10px 40px rgba(0,0,0,0.15)',
          border: '1px solid var(--border-color)', zIndex: 100, overflow: 'hidden'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 16px', borderBottom: '1px solid var(--border-color)' }}>
            <b style={{ fontSize: 14 }}>Notifications</b>
            {unread > 0 && (
              <button type="button" onClick={readAll} style={{ background: 'none', border: 'none', color: 'var(--accent)', cursor: 'pointer', fontSize: 12, fontWeight: 600 }}>
                Mark all read
              </button>
            )}
          </div>
          <div style={{ maxHeight: 360, overflowY: 'auto' }}>
            {!items.length && (
              <p style={{ margin: 0, padding: '20px 16px', fontSize: 13, color: 'var(--text-secondary)', textAlign: 'center' }}>
                {loading ? 'Loading…' : 'No notifications yet.'}
              </p>
            )}
            {items.map((n) => (
              <button key={n.id} type="button" onClick={() => openItem(n)}
                style={{
                  display: 'flex', gap: 10, width: '100%', textAlign: 'left', padding: '12px 16px', border: 'none',
                  borderBottom: '1px solid var(--border-color)', background: n.read ? 'transparent' : 'var(--nav-hover)',
                  color: 'var(--text-primary)', cursor: n.link ? 'pointer' : 'default'
                }}>
                <span aria-hidden="true" style={{ width: 8, height: 8, marginTop: 6, flexShrink: 0, borderRadius: '50%', background: n.read ? 'transparent' : 'var(--accent)' }} />
                <span style={{ minWidth: 0 }}>
                  <span style={{ display: 'block', fontSize: 13, fontWeight: n.read ? 500 : 650, lineHeight: 1.4 }}>{n.title}{!n.read && <span style={srOnly}> (unread)</span>}</span>
                  {n.body && <span style={{ display: 'block', fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>{n.body}</span>}
                  <span style={{ display: 'block', fontSize: 11, color: 'var(--text-secondary)', marginTop: 4 }}>{ago(n.createdAt)}</span>
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
