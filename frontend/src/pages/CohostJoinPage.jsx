import React, { useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import useAuthStore from '../stores/authStore'
import Sidebar from '../components/Sidebar'
import useIsMobile from '../hooks/useIsMobile'
import { PageHeader, pageWash, primaryButton, inputStyle } from '../components/AppUI'
import { UserPlus } from 'lucide-react'
import { previewCohostInvite, acceptCohostInvite } from '../services/cohostService'

// "Co-host Room" (sidebar) — /teacher/cohost: type the 8-character code another teacher gave you. A co-host
// link or a personal invite from the notifications opens /teacher/cohost#<key>. The key is after '#', so it never
// reaches the server or its access logs. A personal invite joins directly; the room link / code sends a request
// the owner approves.
const keyFromHash = (hash) => {
  try { return decodeURIComponent((hash || '').replace(/^#/, '')).trim() } catch { return '' } // malformed link: treat as none
}
export default function CohostJoinPage() {
  const { hash } = useLocation()
  const key = keyFromHash(hash)
  const navigate = useNavigate()
  const { user } = useAuthStore()
  const isMobile = useIsMobile()
  const [info, setInfo] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [requested, setRequested] = useState(false)
  const [code, setCode] = useState('')

  useEffect(() => {
    let alive = true
    setInfo(null); setError(''); setRequested(false)
    if (!key) return // no key yet: show the code form
    previewCohostInvite(key)
      .then((d) => { if (alive) { setInfo(d); setRequested(!!d.pending) } })
      .catch((e) => { if (alive) setError(e.message) })
    return () => { alive = false }
  }, [key])

  const accept = async () => {
    setBusy(true); setError('')
    try {
      const res = await acceptCohostInvite(key)
      if (res.pending) { setRequested(true); setBusy(false); return }
      navigate(`/teacher/room/${res.roomId}`)
    } catch (e) {
      setError(e.message)
      setBusy(false)
    }
  }

  const inRoom = info?.role === 'owner' || info?.role === 'cohost'
  const secondary = { ...primaryButton(false), background: 'var(--bg-card)', color: 'var(--text-primary)', border: '1px solid var(--border-color)', boxShadow: 'none' }
  return (
    <div style={{ display: 'flex', minHeight: '100vh', background: 'var(--bg-primary)', maxWidth: '100%' }}>
      <Sidebar user={user} />
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', marginLeft: 'var(--sidebar-width, 240px)', minWidth: 0, maxWidth: '100%' }}>
        <PageHeader isMobile={isMobile} icon={UserPlus} title="Co-host Room" subtitle="Run a room together with its owner" />
        <div style={{ flex: 1, padding: isMobile ? 16 : '40px 32px', display: 'flex', justifyContent: 'center', alignItems: 'flex-start', boxSizing: 'border-box', background: pageWash }}>
          <div style={{ background: 'var(--bg-card)', borderRadius: 22, border: '1px solid var(--border-color)', width: '100%', maxWidth: 480, boxSizing: 'border-box', padding: isMobile ? '24px 20px' : '28px 32px', boxShadow: '0 1px 2px rgba(16,24,40,0.04), 0 14px 36px rgba(16,24,40,0.08)', color: 'var(--text-primary)' }}>
            {!key && (
              <form onSubmit={(e) => { e.preventDefault(); const c = code.trim().replace(/[\s-]/g, ''); if (c) navigate(`/teacher/cohost#${encodeURIComponent(c)}`) }}>
                <h2 style={{ margin: '0 0 6px', fontSize: 20, fontWeight: 750 }}>Enter a co-host code</h2>
                <p style={{ margin: '0 0 18px', color: 'var(--text-secondary)', fontSize: 14, lineHeight: 1.55 }}>
                  Another teacher can let you run their room with them. Type the 8-character code they gave you; the room owner then approves your request. A personal invite or co-host link opens this page by itself.
                </p>
                <label htmlFor="cohost-code" style={{ display: 'block', fontSize: 13, fontWeight: 650, marginBottom: 6 }}>Co-host code</label>
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  <input id="cohost-code" value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="e.g. AB12CD34" maxLength={12} autoComplete="off" autoFocus
                    style={inputStyle({ flex: '1 1 220px', minWidth: '15ch', letterSpacing: '0.12em', fontFamily: 'ui-monospace, monospace', fontSize: 16 })} />
                  <button type="submit" disabled={!code.trim()} style={primaryButton(!code.trim())}>Continue</button>
                </div>
              </form>
            )}

            {key && !info && !error && <p style={{ margin: 0, color: 'var(--text-secondary)' }}>Checking the invite…</p>}

            {error && !info && (
              <>
                <h2 style={{ margin: '0 0 8px', fontSize: 20, fontWeight: 750 }}>This invite can't be used</h2>
                <p role="alert" style={{ margin: '0 0 18px', color: 'var(--text-secondary)', fontSize: 14, lineHeight: 1.5 }}>
                  {error}. Ask the room owner for a new co-host link or code.
                </p>
                <button type="button" onClick={() => { setError(''); navigate('/teacher/cohost') }} style={primaryButton(false)}>Try another code</button>
              </>
            )}

            {info && (
              <>
                <h2 style={{ margin: '0 0 8px', fontSize: 20, fontWeight: 750 }}>
                  {inRoom ? info.roomName
                    : requested ? <>Request sent for <span style={{ color: 'var(--accent)' }}>{info.roomName}</span></>
                      : info.needsApproval ? <>Ask to co-host <span style={{ color: 'var(--accent)' }}>{info.roomName}</span>?</>
                        : <>Join <span style={{ color: 'var(--accent)' }}>{info.roomName}</span> as co-host?</>}
                </h2>
                <p style={{ margin: '0 0 18px', color: 'var(--text-secondary)', fontSize: 14, lineHeight: 1.55 }}>
                  {info.role === 'owner' && 'This is your own room.'}
                  {info.role === 'cohost' && 'You already co-host this room.'}
                  {!inRoom && requested && <>Room owner: <b style={{ color: 'var(--text-primary)' }}>{info.ownerName || 'another teacher'}</b>. You'll get a notification (the bell) when they approve or decline.</>}
                  {!inRoom && !requested && <>Room owner: <b style={{ color: 'var(--text-primary)' }}>{info.ownerName || 'another teacher'}</b>. Co-hosts get the same console as the owner (capture, questions, settings, results with student names), except ending the room.{info.needsApproval && ' The owner approves each request.'}</>}
                </p>
                {error && <p role="alert" style={{ margin: '0 0 14px', color: '#dc2626', fontSize: 14 }}>{error}</p>}
                {!inRoom && !requested && info.full ? (
                  <p role="alert" style={{ margin: 0, color: '#dc2626', fontSize: 14 }}>This room already has the maximum of 5 co-hosts.</p>
                ) : (
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                    {inRoom && <button type="button" onClick={() => navigate(`/teacher/room/${info.roomId}`)} style={primaryButton(false)}>Open the room</button>}
                    {!inRoom && !requested && (
                      <button type="button" disabled={busy} onClick={accept} style={primaryButton(busy)}>
                        {busy ? 'Please wait…' : info.needsApproval ? 'Ask to co-host' : 'Join as co-host'}
                      </button>
                    )}
                    <button type="button" onClick={() => navigate('/teacher')} style={inRoom || requested ? secondary : secondary}>{requested ? 'Back to Dashboard' : 'Not now'}</button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
