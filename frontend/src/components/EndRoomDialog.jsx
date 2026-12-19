import React, { useEffect, useRef } from 'react'

// "End this class?" check before End Room. Ending can't be undone (students get their results and can't
// answer any more, and the room can't be reopened), so a stray click must not end a live class.
// "Keep teaching" is the default (focused) choice; Escape or a click outside also keeps teaching.
function EndRoomDialog({ open, participants = 0, ending = false, onCancel, onConfirm }) {
  const keepRef = useRef(null)

  useEffect(() => {
    if (!open) return
    keepRef.current?.focus()
    const onKey = (e) => { if (e.key === 'Escape') onCancel() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onCancel])

  if (!open) return null

  const who = participants === 1 ? 'the 1 student' : participants > 1 ? `all ${participants} students` : 'everyone'
  const button = (danger) => ({
    padding: '11px 18px',
    fontSize: '14px',
    fontWeight: 600,
    background: danger ? '#dc2626' : 'var(--accent-gradient)',
    color: '#fff',
    border: 'none',
    borderRadius: '12px',
    cursor: ending ? 'not-allowed' : 'pointer',
    opacity: ending ? 0.7 : 1
  })

  return (
    <div role="alertdialog" aria-modal="true" aria-labelledby="end-room-title" aria-describedby="end-room-desc" onClick={onCancel} style={{
      position: 'fixed', inset: 0, zIndex: 9998, background: 'rgba(0, 0, 0, 0.55)',
      display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px'
    }}>
      <div onClick={(e) => e.stopPropagation()} style={{
        background: 'var(--bg-card)', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-lg)',
        width: '100%', maxWidth: '440px', padding: '22px 24px', boxShadow: 'var(--shadow-lg)'
      }}>
        <h2 id="end-room-title" style={{ margin: 0, fontSize: '19px', fontWeight: 700, color: 'var(--text-primary)' }}>
          End this class for {who}?
        </h2>
        <p id="end-room-desc" style={{ margin: '10px 0 20px', fontSize: '14px', lineHeight: 1.55, color: 'var(--text-secondary)' }}>
          Students will see their results and can't answer any more. You can't reopen the class.
        </p>
        <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
          <button ref={keepRef} type="button" onClick={onCancel} disabled={ending} style={button(false)}>
            Keep teaching
          </button>
          <button type="button" onClick={onConfirm} disabled={ending} style={button(true)}>
            {ending ? 'Ending…' : 'End class'}
          </button>
        </div>
      </div>
    </div>
  )
}

export default EndRoomDialog
