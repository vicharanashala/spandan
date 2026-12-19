import React, { useEffect, useRef } from 'react'
import { CircleAlert, Info, TriangleAlert, Trash2 } from 'lucide-react'
import { useAppDialogStore } from '../lib/appDialog'

// Draws the dialog requested through lib/appDialog.js (showAlert / showConfirm), replacing the
// browser's grey alert / confirm boxes. Mounted once in App.jsx, above pop-ups and tours.
const TONES = {
  error: { color: '#dc2626', icon: CircleAlert },
  warning: { color: '#d97706', icon: TriangleAlert },
  info: { color: 'var(--accent)', icon: Info },
}

function AppDialog() {
  const dialog = useAppDialogStore((s) => s.queue[0])
  const answer = useAppDialogStore((s) => s.answer)
  const defaultRef = useRef(null)

  useEffect(() => {
    if (!dialog) return
    defaultRef.current?.focus()
    const onKey = (e) => {
      if (e.key === 'Escape') { e.stopPropagation(); answer(false) }
    }
    // Capture phase, so Escape closes this dialog and not a pop-up underneath it.
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [dialog, answer])

  if (!dialog) return null

  const isConfirm = dialog.kind === 'confirm'
  const tone = isConfirm
    ? (dialog.danger ? { color: '#dc2626', icon: Trash2 } : TONES.info)
    : (TONES[dialog.tone] || TONES.error)
  const Icon = tone.icon
  const title = dialog.title || (isConfirm ? 'Please confirm' : dialog.tone === 'info' ? 'Note' : 'Something went wrong')

  const button = (primary) => ({
    padding: '11px 18px',
    fontSize: '14px',
    fontWeight: 600,
    borderRadius: '12px',
    cursor: 'pointer',
    background: primary ? (isConfirm && !dialog.danger ? 'var(--accent-gradient)' : tone.color) : 'transparent',
    color: primary ? '#fff' : 'var(--text-primary)',
    border: primary ? 'none' : '1px solid var(--border-color)',
  })

  return (
    <div role="alertdialog" aria-modal="true" aria-labelledby="app-dialog-title" aria-describedby="app-dialog-msg"
      onClick={() => answer(false)} style={{
        position: 'fixed', inset: 0, zIndex: 10000, background: 'rgba(0, 0, 0, 0.55)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px'
      }}>
      <div onClick={(e) => e.stopPropagation()} style={{
        background: 'var(--bg-card)', border: '1px solid var(--border-color)', borderRadius: 'var(--radius-lg)',
        borderTop: `4px solid ${tone.color}`, width: '100%', maxWidth: '440px', padding: '22px 24px', boxShadow: 'var(--shadow-lg)'
      }}>
        <div style={{ display: 'flex', gap: '14px', alignItems: 'flex-start' }}>
          <span aria-hidden="true" style={{
            flexShrink: 0, width: '40px', height: '40px', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center',
            color: tone.color, background: `color-mix(in srgb, ${tone.color} 14%, transparent)`
          }}>
            <Icon size={21} />
          </span>
          <div style={{ minWidth: 0 }}>
            <h2 id="app-dialog-title" style={{ margin: '2px 0 0', fontSize: '18px', fontWeight: 700, color: 'var(--text-primary)' }}>{title}</h2>
            <p id="app-dialog-msg" style={{ margin: '8px 0 0', fontSize: '14px', lineHeight: 1.55, color: 'var(--text-secondary)', whiteSpace: 'pre-line', overflowWrap: 'anywhere' }}>
              {dialog.message}
            </p>
          </div>
        </div>
        <div style={{ display: 'flex', gap: '10px', justifyContent: 'flex-end', flexWrap: 'wrap', marginTop: '20px' }}>
          {isConfirm ? (
            <>
              <button ref={dialog.danger ? defaultRef : undefined} type="button" onClick={() => answer(false)} style={button(false)}>{dialog.cancelLabel}</button>
              <button ref={dialog.danger ? undefined : defaultRef} type="button" onClick={() => answer(true)} style={button(true)}>{dialog.confirmLabel}</button>
            </>
          ) : (
            <button ref={defaultRef} type="button" onClick={() => answer(true)} style={button(true)}>{dialog.okLabel}</button>
          )}
        </div>
      </div>
    </div>
  )
}

export default AppDialog
