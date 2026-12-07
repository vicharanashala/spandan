// Server-owned poll window.
//
// The answer clock is the question's persisted `endsAt`, not any browser timer.
// `timeToAnswer` is the duration already stored on the question (room setting,
// default 30s, 0 means "no automatic deadline" — the settings UI allows 0).
// POLL_RESPONSE_GRACE_MS (default 10s) is only for a POST that was already
// locked in before the poll stopped and is still in the client's 0–2s send
// jitter. A vote started after the stop is rejected even inside that window.
// Click-time scoring is not involved here.

export const DISTRIBUTION_EVENT = 'poll:distribution'
export const POLL_STATE_EVENT = 'poll:state'

export function pollGraceMs() {
  const n = Number(process.env.POLL_RESPONSE_GRACE_MS)
  return Number.isFinite(n) && n >= 0 ? n : 10000
}

export function teacherChannel(roomId) {
  return `teacher:${roomId}`
}

// Same strip the live socket uses before a question reaches a student.
export function stripAnswerKey(q) {
  if (!q || typeof q !== 'object') return q
  const { explanation, ...rest } = q
  if (Array.isArray(rest.options)) {
    rest.options = rest.options.map(o =>
      (o && typeof o === 'object') ? (({ isCorrect, ...opt }) => opt)(o) : o
    )
  }
  return rest
}

// Only the room's owning teacher may be placed on the private distribution channel.
// Socket.IO clients cannot join a room by name; the server joins them, or it does not.
export function mayReceiveDistribution({ role, userId, room }) {
  if (!room || role !== 'teacher' || userId == null || userId === '') return false
  const teacherId = String(room.teacher?._id ?? room.teacher ?? '')
  return teacherId !== '' && teacherId === String(userId)
}

export function teacherChannelForJoin({ role, userId, room }) {
  return mayReceiveDistribution({ role, userId, room }) ? teacherChannel(room._id) : null
}

// Duration comes from the question. Missing/invalid falls back to the schema default (30).
// Zero is intentional: no endsAt, so the poll stays open until the next launch or the room ends.
export function timingForLaunch(timeToAnswer, now = Date.now()) {
  const seconds = Number(timeToAnswer)
  const tta = Number.isFinite(seconds) && seconds >= 0 ? Math.floor(seconds) : 30
  const startedAt = new Date(now)
  if (tta <= 0) return { startedAt, endsAt: null, timeToAnswer: 0 }
  return { startedAt, endsAt: new Date(now + tta * 1000), timeToAnswer: tta }
}

// The instant new votes must stop: the server deadline, or an earlier close
// (timer, next launch, teacher end). A legacy superseded poll may only have
// closeAt, which is that instant plus grace.
function voteStop({ isCurrent, endsAt, closedAt, closeAt, grace }) {
  const ends = toMs(endsAt)
  const closed = toMs(closedAt)
  let stop = null
  if (ends != null) stop = ends
  if (closed != null) stop = stop == null ? closed : Math.min(stop, closed)
  if (stop == null && !isCurrent) {
    const until = toMs(closeAt)
    if (until == null) return null
    return until - grace
  }
  return stop
}

// Whether a POST /responses for this question is still legal.
// Before the stop, new votes are accepted. After it, only a submission whose
// initiatedAt is at or before the stop, and whose POST arrives within grace.
//
// Trust limit: initiatedAt is supplied by the client (serverNow offset applied
// in the browser). A modified client can set it earlier than the real click
// and still be accepted inside the grace window. It is not a signature.
// It cannot change points — callers must keep scoring on responseTime — and
// it cannot reopen an ended room: roomEnded is decided before initiatedAt
// is read. Answer-key reveal is a separate rule and is not decided here.
export function submissionDecision({ roomEnded, isCurrent, endsAt, closedAt, closeAt, initiatedAt, now = Date.now() }) {
  if (roomEnded) return { accept: false, reason: 'poll_closed' }
  const grace = pollGraceMs()
  const stop = voteStop({ isCurrent, endsAt, closedAt, closeAt, grace })
  if (stop == null) {
    if (!isCurrent) return { accept: false, reason: 'poll_closed' }
    return { accept: true }
  }
  if (now < stop) return { accept: true }
  if (now >= stop + grace) return { accept: false, reason: 'poll_closed' }
  const initiated = toMs(initiatedAt)
  if (initiated == null || initiated > stop) return { accept: false, reason: 'poll_closed' }
  return { accept: true, reason: 'in_flight' }
}

function toMs(value) {
  if (value == null || value === '') return null
  const ms = new Date(value).getTime()
  return Number.isFinite(ms) ? ms : null
}

// Per-option tally for the owning teacher. Percentages use submitted answers as the
// denominator (an MSQ respondent can increment more than one option, so bars need not
// sum to 100). No student ids, no correctness, no explanation.
export function buildDistribution({ questionId, optionCount, responses, joined, open, startedAt, endsAt, timeToAnswer }) {
  const nOptions = Math.max(0, Number(optionCount) || 0)
  const counts = Array.from({ length: nOptions }, () => 0)
  const seen = new Set()
  let answered = 0
  for (const r of responses || []) {
    const sid = String(r?.studentId?._id ?? r?.studentId ?? '')
    if (!sid || seen.has(sid)) continue
    seen.add(sid)
    answered += 1
    const picks = Array.isArray(r.selectedOptions) && r.selectedOptions.length
      ? r.selectedOptions
      : [r.selectedOption]
    const unique = new Set()
    for (const p of picks) {
      if (!Number.isInteger(p) || p < 0 || p >= nOptions || unique.has(p)) continue
      unique.add(p)
      counts[p] += 1
    }
  }
  const joinedN = Number.isFinite(Number(joined)) ? Number(joined) : 0
  return {
    questionId: String(questionId),
    answered,
    joined: joinedN,
    unanswered: Math.max(0, joinedN - answered),
    options: counts.map((count, index) => ({
      index,
      count,
      percentage: answered ? Math.round((count / answered) * 100) : 0
    })),
    open: !!open,
    startedAt: startedAt ? new Date(startedAt).toISOString() : null,
    endsAt: endsAt ? new Date(endsAt).toISOString() : null,
    timeToAnswer: timeToAnswer ?? null
  }
}

// What a joining or reconnecting client is allowed to see. The question is passed
// through `sanitize` (students: no isCorrect / explanation). Counts are never included.
export function sanitizePollState({ roomId, questionId, open, startedAt, endsAt, serverNow, timeToAnswer, question, sanitize }) {
  const safeQuestion = typeof sanitize === 'function' ? sanitize(question) : question
  return {
    roomId: roomId != null ? String(roomId) : null,
    questionId: questionId != null ? String(questionId) : null,
    open: !!open,
    startedAt: startedAt || null,
    endsAt: endsAt || null,
    serverNow: serverNow || new Date().toISOString(),
    timeToAnswer: timeToAnswer ?? null,
    question: safeQuestion || null
  }
}

// counts:updated is a map of question id → how many students submitted. Nothing else.
export function roomCountsPayload(counts) {
  const payload = { counts: {} }
  for (const [id, value] of Object.entries(counts || {})) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new Error('counts:updated values are submission totals')
    }
    payload.counts[id] = value
  }
  return payload
}

export function distributionIsSafe(payload) {
  const blob = JSON.stringify(payload)
  if (/"isCorrect"|"studentId"|"explanation"|"studentName"/.test(blob)) return false
  if (!payload || payload.questionId == null || !Array.isArray(payload.options)) return false
  return payload.options.every((o) =>
    Number.isInteger(o.index) && Number.isInteger(o.count) && Number.isInteger(o.percentage)
    && o.count >= 0 && o.percentage >= 0 && o.percentage <= 100
  )
}

// In-memory arm/disarm. The callback receives only the question id it was armed with,
// so a late timer cannot be pointed at a newer question. Persistence of endsAt is what
// actually rejects late submits if this process dies before the timer fires.
export function createTimerRegistry(onFire) {
  const timers = new Map()
  function clear(questionId) {
    const key = String(questionId)
    const handle = timers.get(key)
    if (handle) clearTimeout(handle)
    timers.delete(key)
  }
  function arm(questionId, endsAt, now = Date.now()) {
    clear(questionId)
    const ends = toMs(endsAt)
    if (ends == null) return
    const key = String(questionId)
    const handle = setTimeout(() => {
      if (timers.get(key) !== handle) return
      timers.delete(key)
      onFire(key)
    }, Math.max(0, ends - now))
    timers.set(key, handle)
  }
  function dispose() {
    for (const handle of timers.values()) clearTimeout(handle)
    timers.clear()
  }
  return { arm, clear, dispose, size: () => timers.size }
}
