import React, { useState, useEffect, useRef } from 'react'
import { Bell } from 'lucide-react'
import { Ico } from './icons'

// Question Bank mode: "Ring class" plays the chime on every student's device (the only chime in that mode).
// Used in the Question Bank popup and in the Paste & Generate / Create Q popups. onRing() resolves to
// { ok, error, cooldown, cooldownMs } (server: owner only, class chime on, once per 10 s per room).
// While the class chime is off it does nothing; after a ring it counts down until it can ring again.
function RingClassButton({ onRing, classChimeOn = true, onError }) {
  const [cooldown, setCooldown] = useState(0)
  const timerRef = useRef(null)
  useEffect(() => () => clearInterval(timerRef.current), [])

  const blocked = !classChimeOn || cooldown > 0
  const ring = async () => {
    if (blocked) return
    const res = await onRing()
    if (!res?.ok) {
      onError?.(res?.error || 'Could not ring the class')
      if (!res?.cooldown) return
    }
    const until = Date.now() + (res?.cooldownMs || 10000)
    setCooldown(Math.ceil((until - Date.now()) / 1000))
    clearInterval(timerRef.current)
    timerRef.current = setInterval(() => {
      const left = Math.max(0, Math.ceil((until - Date.now()) / 1000))
      setCooldown(left)
      if (!left) clearInterval(timerRef.current)
    }, 250)
  }

  const label = !classChimeOn ? 'Class chime is off' : (cooldown > 0 ? `Ring again in ${cooldown}s` : 'Ring class')
  return (
    <button
      type="button"
      onClick={ring}
      aria-disabled={blocked}
      title={!classChimeOn ? 'Turn the class chime on (bell in the console) to ring the class' : 'Play the chime on every student\'s device'}
      style={{
        padding: '6px 12px', borderRadius: '20px', border: '1px solid var(--accent)', background: 'transparent',
        color: 'var(--accent)', fontSize: '13px', fontWeight: 600, display: 'inline-flex', alignItems: 'center',
        gap: '6px', whiteSpace: 'nowrap', opacity: blocked ? 0.5 : 1, cursor: blocked ? 'not-allowed' : 'pointer'
      }}
    >
      <Ico as={Bell} /> {label}
    </button>
  )
}

export default RingClassButton
