import React, { useEffect, useRef, useState } from 'react'

// Seconds left until `deadlineAt` (ms), shown as a whole number the way the old counter did (30, 29, ... 1).
export function secondsLeft(deadlineAt, now = Date.now()) {
  if (!deadlineAt) return 0
  return Math.max(0, Math.ceil((deadlineAt - now) / 1000))
}

// The live question's countdown. It owns its own tick, so only this small piece redraws every second;
// the student page does not. Counting against the deadline (not "minus one per tick") also keeps it right
// when a phone slows timers in a background tab. onExpire runs once when it reaches 0.
export default function QuestionCountdown({ deadlineAt, onExpire, color }) {
  const [left, setLeft] = useState(() => secondsLeft(deadlineAt))
  const expireRef = useRef(onExpire)
  expireRef.current = onExpire

  useEffect(() => {
    if (!deadlineAt) return undefined
    let fired = false
    const tick = () => {
      const s = secondsLeft(deadlineAt)
      setLeft(s) // same number -> React skips the redraw
      if (s <= 0 && !fired) {
        fired = true
        clearInterval(id)
        expireRef.current?.()
      }
    }
    const id = setInterval(tick, 250)
    tick()
    return () => clearInterval(id)
  }, [deadlineAt])

  return (
    <span data-testid="question-countdown" style={{ fontSize: '36px', fontWeight: '700', color }}>{left}</span>
  )
}
