// One finalization path for a live poll: the server timer, an early next launch,
// a teacher `question:end`, and room-end all call `endQuestion`. Closing is
// idempotent (compare-and-set on `closedAt`) and does not rescore anything.
//
// Multi-instance: every API process can reject a late POST because `endsAt` /
// `closedAt` live on the Question document. The in-memory timer only emits
// `question:ended`. If the process that armed it dies, `reconcile()` (startup +
// a slow sweep) closes anything whose deadline has already passed. No new queue.
import Question from '../models/Question.js'
import Room from '../models/Room.js'
import RoomMember from '../models/RoomMember.js'
import Response from '../models/Response.js'
import { setRoomLive, markRoomLiveClosed } from './roomLiveCache.js'
import { primeQuestionWindow } from '../routes/responses.js'
import {
  DISTRIBUTION_EVENT,
  POLL_STATE_EVENT,
  timingForLaunch,
  teacherChannel,
  buildDistribution,
  createTimerRegistry,
  sanitizePollState,
  mayReceiveDistribution,
  stripAnswerKey
} from './pollClock.js'

const SWEEP_MS = Number(process.env.POLL_SWEEP_MS) || 15000

function iso(value) {
  if (!value) return null
  const d = new Date(value)
  return Number.isFinite(d.getTime()) ? d.toISOString() : null
}

export function createPollSession(io) {
  let sweepTimer = null
  const timers = createTimerRegistry((questionId) => {
    endQuestion(questionId).catch((err) => console.error('[poll] timer close failed:', err.message))
  })

  async function emitDistribution(roomId, questionId) {
    const q = await Question.findById(questionId).select('options startedAt endsAt closedAt timeToAnswer').lean()
    if (!q) return null
    const [responses, joined] = await Promise.all([
      Response.find({ roomId, questionId }).select('studentId selectedOption selectedOptions').lean(),
      RoomMember.countDocuments({ roomId })
    ])
    const now = Date.now()
    const endsMs = q.endsAt ? new Date(q.endsAt).getTime() : null
    const open = !q.closedAt && (endsMs == null || now < endsMs)
    const payload = buildDistribution({
      questionId,
      optionCount: Array.isArray(q.options) ? q.options.length : 0,
      responses,
      joined,
      open,
      startedAt: q.startedAt,
      endsAt: q.endsAt,
      timeToAnswer: q.timeToAnswer
    })
    // Teacher channel only. Students are joined to the room code, never to this room.
    io.to(teacherChannel(roomId)).emit(DISTRIBUTION_EVENT, payload)
    return payload
  }

  async function endQuestion(questionId, { roomCode, roomId } = {}) {
    if (!questionId) return { closed: false }
    timers.clear(questionId)
    const now = new Date()
    // Only the first caller finalizes. A second timer, sweep, or next-launch is a no-op.
    const updated = await Question.findOneAndUpdate(
      { _id: questionId, closedAt: null },
      { $set: { closedAt: now } },
      { new: true }
    ).select('roomId closedAt').lean()
    if (!updated) return { closed: false }

    primeQuestionWindow(questionId, { closedAt: now })
    const rid = roomId || updated.roomId
    if (rid) await markRoomLiveClosed(rid, now.toISOString())

    let code = roomCode
    if (!code && rid) {
      const room = await Room.findById(rid).select('code').lean()
      code = room?.code
    }
    if (code) {
      // No results and no answer key. Clients learn that the window is over, then
      // refetch. Correctness stays on the existing currentQuestion rule.
      io.to(code).emit('question:ended', { questionId: String(questionId), closed: true })
    }
    if (rid) await emitDistribution(rid, questionId)
    return { closed: true, closedAt: now }
  }

  async function openLiveQuestion(room, questionId) {
    const roomId = room._id
    const GRACE = Number(process.env.POLL_RESPONSE_GRACE_MS)
    const grace = Number.isFinite(GRACE) && GRACE >= 0 ? GRACE : 10000
    const current = await Room.findById(roomId).select('currentQuestion code').lean()
    const outgoing = current?.currentQuestion
    if (outgoing && String(outgoing) !== String(questionId)) {
      // Early close of the poll being replaced. closeAt keeps the existing
      // in-flight grace for that outgoing poll; endQuestion marks it closed.
      await Question.updateOne({ _id: outgoing }, { $set: { closeAt: new Date(Date.now() + grace) } })
      await endQuestion(outgoing, { roomCode: room.code || current.code, roomId })
    }

    const existing = await Question.findById(questionId).select('timeToAnswer').lean()
    const timing = timingForLaunch(existing?.timeToAnswer)
    await Question.updateOne({ _id: questionId }, {
      $set: {
        startedAt: timing.startedAt,
        endsAt: timing.endsAt,
        timeToAnswer: timing.timeToAnswer,
        closedAt: null,
        closeAt: null
      }
    })
    primeQuestionWindow(questionId, {
      startedAt: timing.startedAt,
      endsAt: timing.endsAt,
      timeToAnswer: timing.timeToAnswer,
      closedAt: null,
      closeAt: null
    })
    await Room.updateOne({ _id: roomId }, { currentQuestion: questionId })
    await setRoomLive(roomId, questionId, { pollEndsAt: iso(timing.endsAt) })
    timers.arm(questionId, timing.endsAt)
    // Awaited so a slow tally from this launch cannot arrive after a later close
    // and paint the poll open again.
    await emitDistribution(roomId, questionId)
    return timing
  }

  function statePayload(question, { open, roomId, hideKey }) {
    return sanitizePollState({
      roomId: String(roomId),
      questionId: String(question._id),
      open,
      startedAt: iso(question.startedAt),
      endsAt: iso(question.endsAt),
      serverNow: new Date().toISOString(),
      timeToAnswer: question.timeToAnswer ?? null,
      question,
      sanitize: hideKey ? stripAnswerKey : undefined
    })
  }

  async function sendState(socket, room) {
    if (!room?.currentQuestion || room.endedAt) return
    const q = await Question.findById(room.currentQuestion).lean()
    if (!q) return
    const now = Date.now()
    const endsMs = q.endsAt ? new Date(q.endsAt).getTime() : null
    // Past the deadline but not yet marked: this is the restart path. Close it
    // (idempotent) and tell this socket the window is over. Still no answer key.
    if (endsMs != null && now >= endsMs && !q.closedAt) {
      await endQuestion(q._id, { roomCode: room.code, roomId: room._id })
    }
    const fresh = await Question.findById(q._id).lean()
    const latest = fresh || q
    const openNow = !!(latest && !latest.closedAt && (latest.endsAt == null || now < new Date(latest.endsAt).getTime()))
    const allowed = mayReceiveDistribution({ role: socket.data?.role, userId: socket.data?.userId, room })
    socket.emit(POLL_STATE_EVENT, statePayload(latest, { open: openNow, roomId: room._id, hideKey: !allowed }))
    // Distribution is not part of poll:state. Only the owner, already joined to the
    // teacher channel by the caller, receives it — and only via that channel.
    if (allowed) await emitDistribution(room._id, latest._id)
  }

  async function endCurrent(room) {
    if (!room?.currentQuestion) return { closed: false }
    timers.clear(room.currentQuestion)
    return endQuestion(room.currentQuestion, { roomCode: room.code, roomId: room._id })
  }

  async function reconcile() {
    const due = await Question.find({
      endsAt: { $ne: null, $lte: new Date() },
      closedAt: null
    }).select('_id roomId').limit(100).lean()
    for (const q of due) {
      const room = await Room.findById(q.roomId).select('code').lean()
      await endQuestion(q._id, { roomCode: room?.code, roomId: q.roomId })
    }
    return due.length
  }

  function startSweep() {
    if (sweepTimer) return
    sweepTimer = setInterval(() => {
      reconcile().catch((err) => console.error('[poll] sweep failed:', err.message))
    }, SWEEP_MS)
    if (sweepTimer.unref) sweepTimer.unref()
  }

  function dispose() {
    timers.dispose()
    if (sweepTimer) clearInterval(sweepTimer)
    sweepTimer = null
  }

  return {
    openLiveQuestion,
    endQuestion,
    endCurrent,
    sendState,
    emitDistribution,
    reconcile,
    startSweep,
    dispose
  }
}
