// Points for one answer. The teacher splits each question's max points between correctness and speed
// (Settings → Advanced settings → Scoring): correctness 50-100 %, speed = the rest (0-50 %), whole numbers.
//   correct: maxPoints × (C + S × timeRemaining / tta) / 100   → between C % and 100 % of maxPoints
//   wrong:   0
// Rooms saved before the setting existed have no value and score with the default 80 / 20.
export const DEFAULT_CORRECTNESS_PERCENT = 80

// A stored value we can trust: a whole number in [50, 100]; anything else falls back to the default.
export function normaliseCorrectnessPercent(value) {
  const n = Number(value)
  return (Number.isInteger(n) && n >= 50 && n <= 100) ? n : DEFAULT_CORRECTNESS_PERCENT
}

export function computePoints({ isCorrect, maxPoints = 100, timeToAnswer = 30, responseTime, correctnessPercent }) {
  if (!isCorrect) return 0
  const max = maxPoints || 100
  const tta = timeToAnswer || 30
  // responseTime is client-supplied. A genuine value is `tta - timeLeft` and so always lies in [0, tta].
  // Anything outside that range is forged or untrusted (e.g. a negative value crafted to inflate the
  // score), so it counts as the slowest possible answer (no speed share). We do NOT clamp a negative to
  // 0 — that would award the full speed share.
  const raw = Number(responseTime)
  const respTime = (Number.isFinite(raw) && raw >= 0 && raw <= tta) ? raw : tta
  const c = normaliseCorrectnessPercent(correctnessPercent)
  const speedFactor = Math.max(0, tta - respTime) / tta
  const points = Math.round(max * (c + (100 - c) * speedFactor) / 100)
  // Defence in depth: one answer can never be worth more than the question's max, nor less than 0.
  return Math.max(0, Math.min(points, max))
}
