import React, { useEffect, useRef } from 'react'

// A small "are you sure?" dialog for actions that can't be undone (e.g. ending a class).
// The safe choice (cancel) has focus by default, so Enter or Escape never triggers the action.
function ConfirmDialog({ open, title, message, cancelLabel = 'Cancel', confirmLabel = 'Confirm', danger = false, onCancel, onConfirm }) {
  const cancelRef = useRef(null)
  const onCancelRef = useRef(onCancel)
  onCancelRef.current = onCancel

  // Runs only when the dialog opens, so a parent re-render (e.g. a live participant count) doesn't steal focus
  useEffect(() => {
    if (!open) return
    cancelRef.current?.focus()
    const onKey = (e) => { if (e.key === 'Escape') onCancelRef.current() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  if (!open) return null

  const button = (primary) => ({
    padding: '11px 18px',
    fontSize: '14px',
    fontWeight: 600,
    background: primary ? (danger ? '#dc2626' : 'var(--accent-gradient)') : 'transparent',
    color: primary ? '#fff' : 'var(--text-primary)',
    border: primary ? 'none' : '1px solid var(--border-color)',
    borderRadius: '12px',
    cursor: 'pointer'
  })

  return (
    <div role="alertdialog" aria-modal="true" aria-labelledby="confirm-dialog-title" aria-describedby="confirm-dialog-message" onClick={onCancel} style={{
      position: 'fixed', inset: 0, zIndex: 9998, background: 'rgba(0, 0, 0, 0.55)',
      display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px'
    }}>
      <div onClick={(e) => e.stopPropagation()} style={{
        background: 'var(--bg-card)', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-lg)',
        width: '100%', maxWidth: '440px', padding: '22px 24px 20px', boxShadow: 'var(--shadow-lg)'
      }}>
        <h2 id="confirm-dialog-title" style={{ fontSize: '19px', fontWeight: 700, color: 'var(--text-primary)', margin: '0 0 10px' }}>
          {title}
        </h2>
        <p id="confirm-dialog-message" style={{ fontSize: '14px', lineHeight: 1.55, color: 'var(--text-secondary)', margin: 0 }}>
          {message}
        </p>
        <div style={{ display: 'flex', justifyContent: 'flex-end', flexWrap: 'wrap', gap: '12px', marginTop: '20px' }}>
          <button ref={cancelRef} type="button" onClick={onCancel} style={button(false)}>{cancelLabel}</button>
          <button type="button" onClick={onConfirm} style={button(true)}>{confirmLabel}</button>
        </div>
      </div>
    </div>
  )
}

export default ConfirmDialog
