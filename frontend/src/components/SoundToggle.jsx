import React, { useEffect, useRef, useState } from 'react'
import { Bell, BellOff } from 'lucide-react'
import { isSoundEnabled, setSoundEnabled, unlockAudio, playPreview, SOUND_CHANGE_EVENT } from '../lib/sounds'

// Bell button for the attention chimes. By default it mutes/unmutes this device (per browser, default
// on). Controlled use (`enabled` + `onToggle`): the teacher console's class-wide switch. `locked`: the
// teacher turned chimes off for the class, so the button shows off and cannot be clicked; the device
// choice underneath is kept and comes back when the teacher turns chimes on again.
// Turning it ON happens inside a click, so it also unlocks audio and plays a short preview.
export default function SoundToggle({ style = {}, enabled: controlled, onToggle, labels, locked = false, lockedLabel = 'Chimes are turned off' }) {
  const [deviceOn, setDeviceOn] = useState(() => isSoundEnabled())
  // Locked: our own tooltip (the native `title` one is slow and missing on touch screens), shown on
  // hover / focus and for a few seconds after a tap.
  const [showTip, setShowTip] = useState(false)
  const tipTimer = useRef(null)
  const btnRef = useRef(null)
  const [tipMax, setTipMax] = useState(300)
  // Right-aligned under the bell; cap the width to the space left of the bell's right edge so it
  // wraps instead of running off a narrow (phone) screen.
  const openTip = () => {
    const r = btnRef.current?.getBoundingClientRect()
    if (r) setTipMax(Math.max(140, Math.min(300, Math.floor(r.right) - 12)))
    setShowTip(true)
  }
  useEffect(() => () => clearTimeout(tipTimer.current), [])
  useEffect(() => { if (!locked) setShowTip(false) }, [locked])

  useEffect(() => {
    const sync = (e) => setDeviceOn(e?.detail?.enabled ?? isSoundEnabled())
    window.addEventListener(SOUND_CHANGE_EVENT, sync)
    return () => window.removeEventListener(SOUND_CHANGE_EVENT, sync)
  }, [])

  const enabled = locked ? false : (controlled ?? deviceOn)

  const toggle = async () => {
    if (locked) {
      openTip()
      clearTimeout(tipTimer.current)
      tipTimer.current = setTimeout(() => setShowTip(false), 3000)
      return
    }
    const next = !enabled
    if (onToggle) onToggle(next)
    else {
      setSoundEnabled(next)
      setDeviceOn(next)
    }
    if (next) {
      await unlockAudio()
      playPreview()
    }
  }

  const label = locked ? lockedLabel
    : enabled ? (labels?.on || 'Sound on — click to mute chimes on this device')
      : (labels?.off || 'Sound off — click to enable chimes on this device')

  return (
    <span style={{ position: 'relative', display: 'inline-flex' }}
      onMouseEnter={locked ? openTip : undefined}
      onMouseLeave={locked ? () => setShowTip(false) : undefined}>
    <button
      ref={btnRef}
      type="button"
      onClick={toggle}
      onFocus={locked ? openTip : undefined}
      onBlur={locked ? () => setShowTip(false) : undefined}
      // Not `disabled`: browsers show no hover tooltip on a disabled button. Clicks are ignored in toggle().
      aria-disabled={locked || undefined}
      aria-pressed={enabled}
      aria-label={label}
      title={locked ? undefined : labels ? label : (enabled ? 'Sound on (click to mute)' : 'Sound off (click to enable)')}
      style={{
        padding: '8px 12px',
        background: 'var(--nav-hover)',
        color: 'var(--text-primary)',
        border: '1px solid var(--border-color)',
        borderRadius: '8px',
        fontSize: '14px',
        fontWeight: '500',
        cursor: locked ? 'not-allowed' : 'pointer',
        opacity: locked ? 0.5 : 1,
        display: 'flex',
        alignItems: 'center',
        gap: '6px',
        ...style
      }}
    >
      {enabled ? <Bell size={18} aria-hidden="true" /> : <BellOff size={18} aria-hidden="true" />}
    </button>
    {locked && showTip && (
      <span role="tooltip" style={{
        position: 'absolute', top: 'calc(100% + 6px)', right: 0, zIndex: 1000,
        padding: '6px 10px', borderRadius: '6px', background: '#111827', color: '#fff',
        fontSize: '12px', fontWeight: 500, lineHeight: 1.4, width: 'max-content', maxWidth: tipMax + 'px',
        whiteSpace: 'normal', boxShadow: '0 4px 12px rgba(0,0,0,0.25)',
        pointerEvents: 'none'
      }}>
        {lockedLabel}
      </span>
    )}
    </span>
  )
}
