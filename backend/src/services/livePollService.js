// Server-authoritative live-poll state: single source of truth for launching a poll, marking
// Room.currentQuestion, tracking the poll deadline, and replaying the active poll to late-joining
// or reconnecting students. Mirrors the Redis-with-local-fallback pattern used by roomLiveCache.js.
import { isRedisReady, getRedisClient } from '../config/redis.js'
import { setRoomLive } from './roomLiveCache.js'

const MAX_POLL_SEC = 600
const DEFAULT_GRACE_MS = 10000
const POLL_KEY = (roomId) => `live:poll:${roomId}`

// Process-local fallback when Redis is disabled or temporarily disconnected.
const activePollsLocal = new Map() // roomId(str) -> { questionId, question, endsAt }

function toPlain(q) {
  if (!q || typeof q !== 'object') return q
  return typeof q.toObject === 'function' ? q.toObject() : q
}

// Remove answer-revealing fields (which option is correct, and the explanation) from a question
// before it is broadcast or cached for STUDENTS. Option order/count are preserved (students submit
// answers by index).
export function sanitizeQuestionForStudents(q) {
  const plain = toPlain(q)
  if (!plain || typeof plain !== 'object') return plain
  const { explanation, ...rest } = plain
  if (Array.isArray(rest.options)) {
    rest.options = rest.options.map(o =>
      (o && typeof o === 'object') ? (({ isCorrect, ...opt }) => opt)(o) : o
    )
  }
  return rest
}

// Server-authoritative end time (epoch ms) for a poll launched at `now`.
export function computePollEndsAt(timeToAnswerSec, now = Date.now()) {
  const secs = Number(timeToAnswerSec)
  const clamped = Number.isFinite(secs) && secs > 0 ? Math.min(secs, MAX_POLL_SEC) : 0
  return now + clamped * 1000
}

// Cache the active (sanitized) poll so late joiners and reconnecting students can resume it with
// the server's exact deadline, and so scheduleSegmentFold knows when the poll stops taking answers.
export async function setActivePoll(roomId, question, { now = Date.now() } = {}) {
  const id = String(roomId)
  const sanitized = sanitizeQuestionForStudents(question)
  const qId = sanitized?._id || sanitized?.id
  if (!qId) return null

  const endsAt = computePollEndsAt(sanitized.timeToAnswer, now)
  const remainingMs = endsAt - now
  const payload = { ...sanitized, endsAt }

  if (remainingMs <= 0) {
    await clearActivePoll(id)
    return { questionId: String(qId), question: payload, endsAt, remainingSec: 0 }
  }

  const entry = { questionId: String(qId), question: payload, endsAt }
  activePollsLocal.set(id, entry)
  if (isRedisReady()) {
    try {
      await getRedisClient().set(POLL_KEY(id), JSON.stringify(entry), { PX: remainingMs })
    } catch { /* local entry remains as fallback */ }
  }
  return { ...entry, remainingSec: Math.ceil(remainingMs / 1000) }
}

// Record only the deadline (legacy/timer-only callers that do not pass the full question).
export async function recordPollEnd(roomId, timeToAnswerSec, { questionId = null, now = Date.now() } = {}) {
  const id = String(roomId)
  const endsAt = computePollEndsAt(timeToAnswerSec, now)
  const remainingMs = endsAt - now
  const prev = activePollsLocal.get(id)
  if (remainingMs <= 0) {
    await clearActivePoll(id)
    return endsAt
  }
  const entry = {
    questionId: questionId ? String(questionId) : (prev?.questionId || null),
    question: questionId && prev?.questionId === String(questionId) ? prev.question : null,
    endsAt
  }
  activePollsLocal.set(id, entry)
  if (isRedisReady()) {
    try {
      await getRedisClient().set(POLL_KEY(id), JSON.stringify(entry), { PX: remainingMs })
    } catch { /* local entry remains as fallback */ }
  }
  return endsAt
}

// Return the room's currently active poll if it has not expired yet, else null.
export async function getActivePoll(roomId, { now = Date.now() } = {}) {
  const id = String(roomId)
  let entry = null
  if (isRedisReady()) {
    try {
      const raw = await getRedisClient().get(POLL_KEY(id))
      if (raw) entry = JSON.parse(raw)
    } catch { /* fall through to local */ }
  }
  if (!entry) {
    entry = activePollsLocal.get(id) || null
  }
  if (!entry || !Number.isFinite(entry.endsAt) || entry.endsAt <= now) {
    if (entry) activePollsLocal.delete(id)
    return null
  }
  return {
    questionId: entry.questionId || null,
    question: entry.question || null,
    endsAt: entry.endsAt,
    remainingSec: Math.max(1, Math.ceil((entry.endsAt - now) / 1000))
  }
}

export async function pollRemainingMs(roomId, { now = Date.now() } = {}) {
  const id = String(roomId)
  let endsAt = 0
  const local = activePollsLocal.get(id)
  if (local && Number.isFinite(local.endsAt)) endsAt = local.endsAt
  if (isRedisReady()) {
    try {
      const raw = await getRedisClient().get(POLL_KEY(id))
      if (raw) {
        const parsed = JSON.parse(raw)
        if (Number.isFinite(parsed?.endsAt)) endsAt = Math.max(endsAt, parsed.endsAt)
      }
    } catch { /* use local */ }
  }
  return Math.max(0, endsAt - now)
}

export async function clearActivePoll(roomId) {
  const id = String(roomId)
  activePollsLocal.delete(id)
  if (isRedisReady()) {
    try { await getRedisClient().del(POLL_KEY(id)) } catch { /* non-fatal */ }
  }
}

// Mark which question is CURRENTLY LIVE for a room. Awaited before broadcasting so a fast student
// submitting right after receiving `new_question` never hits a stale `409 poll_closed`.
export async function setLiveQuestion(roomId, questionId, { Room, Question } = {}) {
  try {
    const RoomModel = Room || (await import('../models/Room.js')).default
    const QuestionModel = Question || (await import('../models/Question.js')).default
    const GRACE = Number(process.env.POLL_RESPONSE_GRACE_MS) || DEFAULT_GRACE_MS
    const room = await RoomModel.findById(roomId).select('currentQuestion settings.scoringCorrectnessPercent')
    const outgoing = room?.currentQuestion
    if (outgoing && String(outgoing) !== String(questionId)) {
      await QuestionModel.updateOne({ _id: outgoing }, { $set: { closeAt: new Date(Date.now() + GRACE) } })
    }
    // The incoming poll is now live — clear any stale closeAt (e.g. if it is being re-launched).
    await QuestionModel.updateOne({ _id: questionId }, { $set: { closeAt: null } })
    await RoomModel.updateOne({ _id: roomId }, { currentQuestion: questionId })
    await setRoomLive(roomId, questionId, room?.settings?.scoringCorrectnessPercent)
  } catch (err) {
    console.error('[livePollService] setLiveQuestion failed:', err?.message)
  }
}

// Single authoritative launch path: update live pointer + cache sanitized active poll + broadcast
// `new_question` with server `endsAt`. Called from POST /api/questions so a teacher's dropped socket
// can never leave a saved-but-unbroadcast "ghost poll".
export async function launchLiveQuestion({ io, room, question, now = Date.now(), Room, Question }) {
  const qId = question?._id || question?.id
  if (!room?._id || !qId) return null

  await setLiveQuestion(room._id, qId, { Room, Question })
  const active = await setActivePoll(room._id, question, { now })
  const payload = active ? active.question : { ...sanitizeQuestionForStudents(question), endsAt: now }
  if (room.code) {
    io?.to(room.code).emit('new_question', payload)
  }
  return { payload, endsAt: payload.endsAt }
}

// Tests only.
export function _resetActivePollLocal() {
  activePollsLocal.clear()
}
