import React, { useCallback, useEffect, useRef, useState } from 'react'
import { Check, Copy, X } from 'lucide-react'
import { showConfirm } from '../lib/appDialog'
import useSocketStore from '../stores/socketStore'
import {
  getCohostInvite, createCohostInvite, revokeCohostInvite, inviteCohostByEmail, removeCohost,
  approveCohostRequest, declineCohostRequest, cohostLink
} from '../services/cohostService'

// Owner only: invite other Spandan teachers to run this room with you. Two ways: share the co-host link or
// code (anyone who uses it ASKS to join and you approve or decline), or send a personal invite to a teacher's
// email (it arrives in their notifications and joins directly). Co-hosts get the same console except End Room.
// After the room ends only the co-host list (with Remove) is shown.
const MAX = 5

export default function CohostDialog({ open, roomId, ended = false, onClose, onChange }) {
  const socket = useSocketStore((st) => st.socket)
  const [invite, setInvite] = useState(null)
  const [coHosts, setCoHosts] = useState([])
  const [requests, setRequests] = useState([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState('')
  const [email, setEmail] = useState('')
  const [emailMsg, setEmailMsg] = useState('')
  const closeRef = useRef(null)
  const loadSeq = useRef(0) // only the latest load may update the dialog (an older, slower response must not undo an action)

  const load = useCallback(async () => {
    const seq = ++loadSeq.current
    try {
      const data = await getCohostInvite(roomId)
      if (seq !== loadSeq.current) return
      setInvite(data.invite)
      setCoHosts(data.coHosts || [])
      setRequests(data.requests || [])
      setError('')
      onChange?.({ coHosts: (data.coHosts || []).length, requests: (data.requests || []).length })
    } catch (e) { setError(e.message) }
  }, [roomId])

  useEffect(() => {
    if (!open) return
    load()
    setEmailMsg('')
    closeRef.current?.focus()
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, load, onClose])

  // A request or a join for this room arrives in the bell: refresh the open dialog
  useEffect(() => {
    if (!open || !socket || typeof socket.on !== 'function') return
    const onNew = (n) => { if (String(n?.data?.roomId) === String(roomId) && /^cohost:(request|joined)$/.test(n?.type || '')) load() }
    socket.on('notification:new', onNew)
    return () => socket.off('notification:new', onNew)
  }, [open, socket, roomId, load])

  if (!open) return null

  const run = async (fn) => {
    setBusy(true); setError('')
    try { await fn() } catch (e) { setError(e.message) } finally { setBusy(false) }
  }
  const create = () => run(async () => { loadSeq.current++; setInvite((await createCohostInvite(roomId)).invite); await load() })
  const regenerate = async () => {
    if (!(await showConfirm('The current link and code stop working. Teachers who already joined stay co-hosts.', { title: 'Make a new link and code?', confirmLabel: 'Make new' }))) return
    create()
  }
  const revoke = async () => {
    if (!(await showConfirm('The link and code stop working, and so do email invites not used yet. Teachers who already joined stay co-hosts.', { title: 'Turn off invites?', confirmLabel: 'Turn off' }))) return
    run(async () => { loadSeq.current++; await revokeCohostInvite(roomId); setInvite(null); await load() })
  }
  const remove = async (c) => {
    // (the list refresh below also updates the header chip through onChange)
    if (!(await showConfirm(`${c.name} leaves the console at once and can no longer open this room or its results.`, { title: `Remove ${c.name}?`, confirmLabel: 'Remove', danger: true }))) return
    run(async () => { await removeCohost(roomId, c.id); await load() })
  }
  const approve = (r) => run(async () => { await approveCohostRequest(roomId, r.id); await load() })
  const decline = (r) => run(async () => { await declineCohostRequest(roomId, r.id); await load() })
  const sendEmail = (e) => {
    e.preventDefault()
    if (!email.trim()) return
    run(async () => {
      const res = await inviteCohostByEmail(roomId, email.trim())
      setEmailMsg(res.message)
      setEmail('')
    })
  }
  const copy = async (what, text) => {
    try { await navigator.clipboard.writeText(text); setCopied(what); setTimeout(() => setCopied(''), 1500) } catch { /* no clipboard */ }
  }

  const btn = (primary) => ({
    padding: '8px 14px', fontSize: 13, fontWeight: 600, borderRadius: 10, cursor: busy ? 'not-allowed' : 'pointer',
    border: primary ? 'none' : '1px solid var(--border-color)', background: primary ? 'var(--accent-gradient)' : 'var(--bg-card)',
    color: primary ? '#fff' : 'var(--text-primary)', opacity: busy ? 0.7 : 1, display: 'inline-flex', alignItems: 'center', gap: 6
  })
  const section = { marginTop: 18 }
  const h3 = { margin: '0 0 8px', fontSize: 14, fontWeight: 700, color: 'var(--text-primary)' }
  const field = { flex: 1, minWidth: 0, padding: '9px 12px', borderRadius: 10, border: '1px solid var(--border-color)', background: 'var(--input-bg)', color: 'var(--text-primary)', fontSize: 13 }
  const full = coHosts.length >= MAX
  const person = (p, actions) => (
    <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0', borderTop: '1px solid var(--border-color)' }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 14, fontWeight: 600 }}>{p.name}</div>
        {p.email && <div style={{ fontSize: 12, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.email}</div>}
      </div>
      {actions}
    </div>
  )

  return (
    <div role="dialog" aria-modal="true" aria-labelledby="cohost-title" onClick={onClose} style={{
      position: 'fixed', inset: 0, zIndex: 9998, background: 'rgba(0, 0, 0, 0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16
    }}>
      <div onClick={(e) => e.stopPropagation()} style={{
        background: 'var(--bg-card)', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-lg)', width: '100%', maxWidth: 480,
        maxHeight: 'calc(100vh - 32px)', overflowY: 'auto', padding: '22px 24px', boxShadow: 'var(--shadow-lg)', color: 'var(--text-primary)'
      }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12 }}>
          <div style={{ flex: 1 }}>
            <h2 id="cohost-title" style={{ margin: 0, fontSize: 19, fontWeight: 700 }}>{ended ? 'Co-hosts' : 'Invite co-hosts'}</h2>
            <p style={{ margin: '6px 0 0', fontSize: 13, lineHeight: 1.5, color: 'var(--text-secondary)' }}>
              Co-hosts are Spandan teachers who run this room with you: the same console, except End Room. Up to {MAX}.
              They can see this room's student names, emails and answers, also after it ends, until you remove them.
            </p>
          </div>
          <button ref={closeRef} type="button" onClick={onClose} aria-label="Close" style={{ background: 'none', border: 'none', color: 'var(--text-secondary)', cursor: 'pointer', padding: 4 }}><X size={20} /></button>
        </div>

        {error && <p role="alert" style={{ margin: '12px 0 0', fontSize: 13, color: '#dc2626' }}>{error}</p>}

        {!ended && requests.length > 0 && (
          <div style={section}>
            <h3 style={h3}>Asking to join ({requests.length})</h3>
            {requests.map((r) => person(r, (
              <div style={{ display: 'flex', gap: 6 }}>
                <button type="button" disabled={busy || full} onClick={() => approve(r)} style={btn(true)} aria-label={`Approve ${r.name}`}>Approve</button>
                <button type="button" disabled={busy} onClick={() => decline(r)} style={btn(false)} aria-label={`Decline ${r.name}`}>Decline</button>
              </div>
            )))}
          </div>
        )}

        {!ended && (
          <div style={section}>
            <h3 style={h3}>Share a link or code</h3>
            {invite ? (
              <>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input readOnly value={cohostLink(invite.token)} aria-label="Co-host link" style={field} onFocus={(e) => e.target.select()} />
                  <button type="button" onClick={() => copy('link', cohostLink(invite.token))} style={btn(false)}>
                    {copied === 'link' ? <Check size={14} /> : <Copy size={14} />} {copied === 'link' ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>Code</span>
                  <b aria-label={`Co-host code ${invite.code.split('').join(' ')}`} style={{ fontSize: 20, letterSpacing: '0.12em', fontFamily: 'ui-monospace, monospace' }}>{invite.code}</b>
                  <button type="button" onClick={() => copy('code', invite.code)} style={btn(false)}>
                    {copied === 'code' ? <Check size={14} /> : <Copy size={14} />} {copied === 'code' ? 'Copied' : 'Copy'}
                  </button>
                </div>
                <p style={{ margin: '8px 0 0', fontSize: 12, color: 'var(--text-secondary)' }}>
                  A teacher opens the link, or types the code in Co-host Room (in their sidebar), and asks to join; you approve here.
                  It works until the room ends, for at most 24 hours (make a new link after that).
                </p>
                <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                  <button type="button" disabled={busy} onClick={regenerate} style={btn(false)}>Make a new link</button>
                  <button type="button" disabled={busy} onClick={revoke} style={btn(false)}>Turn off invite</button>
                </div>
              </>
            ) : (
              <button type="button" disabled={busy || full} onClick={create} style={btn(true)}>Create a co-host link</button>
            )}
          </div>
        )}

        {!ended && (
          <form style={section} onSubmit={sendEmail}>
            <h3 style={h3}>Invite by email</h3>
            <div style={{ display: 'flex', gap: 8 }}>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="teacher@college.edu" aria-label="Teacher's email" style={field} />
              <button type="submit" disabled={busy || full || !email.trim()} style={btn(true)}>Send invite</button>
            </div>
            <p role="status" style={{ margin: '8px 0 0', fontSize: 12, color: 'var(--text-secondary)' }}>
              {emailMsg || 'A personal invite appears in their notifications (the bell); only they can use it, and they join directly. No email is sent.'}
            </p>
          </form>
        )}

        <div style={section}>
          <h3 style={h3}>Co-hosts ({coHosts.length}/{MAX})</h3>
          {!coHosts.length && <p style={{ margin: 0, fontSize: 13, color: 'var(--text-secondary)' }}>Nobody yet.</p>}
          {coHosts.map((c) => person(c, <button type="button" disabled={busy} onClick={() => remove(c)} style={btn(false)}>Remove</button>))}
        </div>
      </div>
    </div>
  )
}
