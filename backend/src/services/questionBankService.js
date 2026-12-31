import crypto from 'crypto'
import QuestionDraft from '../models/QuestionDraft.js'
import QuestionReview from '../models/QuestionReview.js'
import Transcript from '../models/Transcript.js'
import Room from '../models/Room.js'
import { generateQuestions, topUpQuestions } from './questionService.js'
import { getBankQueue, BANK_QUEUE, BANK_JOB, makeBullConnection } from './generationQueue.js'
import { toSnapshot } from './questionReviewService.js'
import { isRedisReady, getRedisClient } from '../config/redis.js'

// Question Bank (Session Mode "Question Bank"). Every segment the teacher's browser posts the segment's
// text; it is always saved as a Transcript, then generated into QuestionDrafts in the background (worker
// job, or inline without Redis). The teacher's console hears 'bank:updated' and refetches the bank.

// Same floor as review mode: shorter text never goes to the model (the browser skips it there too).
export const MIN_BATCH_CHARS = 50
const MAX_BATCH_CHARS = 100000 // same cap as POST /questions/generate
const MAX_SNIPPET = 5000

// Generation settings come from the room, never from the request.
export const bankConfig = (room) => {
  const s = room.settings || {}
  return {
    numQuestions: Math.min(Math.max(Number(s.questionsPerSegment) || 5, 1), 10),
    difficulty: s.difficulty || 'medium',
    provider: s.questionProvider || 'minimax',
    questionTypeMix: s.questionTypeMix ? { MCQ: s.questionTypeMix.MCQ ?? 0, TF: s.questionTypeMix.TF ?? 0, MSQ: s.questionTypeMix.MSQ ?? 0 } : null
  }
}

// A failed batch (error, or nothing usable) is retried after ~30 s and ~60 s: long enough for an
// overloaded model to recover. The teacher is not waiting on a bank batch, so the wait costs nothing.
const RETRY_DELAY_MS = Number(process.env.BANK_RETRY_DELAY_MS) || 30000
const jobOptions = {
  attempts: 3,
  backoff: { type: 'exponential', delay: RETRY_DELAY_MS },
  removeOnComplete: { age: 3600 },
  removeOnFail: { age: 3600 }
}

// Tell the room's teacher (every tab they have open) that the bank changed. Never sent to students.
// Tell every host of the room (owner + co-hosts) that the bank changed, on their private channels.
export const notifyHosts = (io, room, payload) => {
  for (const id of [room.teacher, ...(room.coHosts || [])]) {
    io?.to('user:' + String(id?._id ?? id)).emit('bank:updated', payload)
  }
}

// Save the generated questions of one batch. Safe to call twice for the same batch (unique batchId+position).
// startPosition: where a top-up's questions go after the first save's.
export const saveBatchQuestions = async (transcriptId, questions, provider, startPosition = 0) => {
  const t = await Transcript.findById(transcriptId)
  if (!t) return 0
  const docs = (questions || []).map((q, i) => ({
    roomId: t.roomId,
    teacherId: t.teacherId,
    segmentIndex: t.segmentIndex,
    batchId: t.batchId,
    position: startPosition + i,
    transcriptId: t._id,
    type: q.type,
    question: q.question,
    options: (q.options || []).map((o) => ({ text: String(o?.text ?? ''), isCorrect: o?.isCorrect === true })),
    explanation: q.explanation || '',
    provider: provider || ''
  })).filter((d) => ['MCQ', 'TF', 'MSQ'].includes(d.type) && d.question)
  let saved = 0
  if (docs.length) {
    try {
      saved = (await QuestionDraft.insertMany(docs, { ordered: false })).length
    } catch (err) {
      if (err?.code !== 11000 && !err?.writeErrors) throw err // duplicates from a retried job are fine
      saved = err.insertedDocs?.length ?? 0
    }
  }
  await Transcript.updateOne({ _id: t._id }, { $set: { generation: 'done' } })
  return saved
}

export const markBatchFailed = (transcriptId) =>
  Transcript.updateOne({ _id: transcriptId }, { $set: { generation: 'failed' } })

// One bank batch: generate, save the good questions at once (the teacher can already launch them), then,
// if the batch is short, one top-up call for only the missing ones, saved after them. Throws when nothing
// usable came back (GenerationEmptyError), so the job is retried. Returns the number of questions saved.
export const runBankBatch = async (transcript, config) => {
  const questions = await generateQuestions(transcript.text, { ...config, topUp: false, extra: 0 })
  let saved = await saveBatchQuestions(transcript._id, questions, config.provider)
  if (questions.length < (config.numQuestions || 0)) {
    const more = await topUpQuestions(transcript.text, config, questions)
    if (more.length) saved += await saveBatchQuestions(transcript._id, more, config.provider, questions.length)
  }
  return saved
}

// Without Redis there is no queue to retry a batch, so retry it here the same way (~30 s, then ~60 s).
const runInlineWithRetry = async (transcript, config, attempts = jobOptions.attempts) => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await runBankBatch(transcript, config)
    } catch (err) {
      if (attempt >= attempts) throw err
      console.warn(`[bank] inline batch ${transcript.batchId} attempt ${attempt} failed (${err.message}); retrying`)
      await new Promise((r) => setTimeout(r, RETRY_DELAY_MS * 2 ** (attempt - 1)))
    }
  }
}

// Generate one batch: on the bank queue when Redis is on, otherwise inline (after the HTTP reply).
const startGeneration = async (transcript, room, io) => {
  const config = bankConfig(room)
  const queue = getBankQueue()
  if (queue) {
    // jobId per attempt round, so a retry after a failure is a fresh job (a failed jobId cannot be re-added).
    await queue.add(BANK_JOB, { transcriptId: String(transcript._id), config }, { ...jobOptions, jobId: `${transcript.batchId}-${Date.now()}` })
    return
  }
  setImmediate(async () => {
    try {
      const count = await runInlineWithRetry(transcript, config)
      notifyHosts(io, room, { segmentIndex: transcript.segmentIndex, status: 'done', count })
    } catch (err) {
      console.error(`[bank] inline generation failed for ${transcript.batchId}:`, err.message)
      await markBatchFailed(transcript._id).catch(() => {})
      notifyHosts(io, room, { segmentIndex: transcript.segmentIndex, status: 'failed' })
    }
  })
}

// POST /rooms/:id/bank/batches. Saves the segment's text and starts generation. Posting the same segment
// again returns the first batch (the browser retries once on a network error).
export const submitBatch = async ({ room, teacherId, segmentIndex, text, duration, io }) => {
  const existing = await Transcript.findOne({ roomId: room._id, segmentIndex, batchId: { $ne: null } })
  if (existing) return { batchId: existing.batchId, generation: existing.generation, duplicate: true }

  const clean = String(text || '').slice(0, MAX_BATCH_CHARS)
  const enough = clean.trim().length >= MIN_BATCH_CHARS
  const transcript = await Transcript.create({
    roomId: room._id,
    teacherId,
    segmentIndex,
    source: 'audio',
    text: clean.trim() || '(no speech)',
    duration: Number.isFinite(duration) ? Math.max(0, duration) : 0,
    wordCount: clean.trim() ? clean.trim().split(/\s+/).length : 0,
    batchId: `bank-${room._id}-${segmentIndex}-${crypto.randomBytes(4).toString('hex')}`,
    generation: enough ? 'pending' : 'skipped'
  })
  if (enough) await startGeneration(transcript, room, io)
  return { batchId: transcript.batchId, generation: transcript.generation, duplicate: false }
}

// POST /rooms/:id/bank/batches/:segmentIndex/retry. Only a failed batch can be retried.
export const retryBatch = async ({ room, segmentIndex, io }) => {
  const t = await Transcript.findOneAndUpdate(
    { roomId: room._id, segmentIndex, batchId: { $ne: null }, generation: 'failed' },
    { $set: { generation: 'pending' } },
    { new: true }
  )
  if (!t) return null
  await startGeneration(t, room, io)
  return { batchId: t.batchId, generation: t.generation }
}

// GET /rooms/:id/bank: every bank question of the room, grouped by segment, latest segment first.
export const listBank = async (roomId) => {
  const [transcripts, drafts] = await Promise.all([
    Transcript.find({ roomId, batchId: { $ne: null } }).sort({ segmentIndex: -1 }).lean(),
    QuestionDraft.find({ roomId }).sort({ segmentIndex: -1, position: 1 }).lean()
  ])
  const bySegment = new Map()
  for (const d of drafts) {
    if (!bySegment.has(d.segmentIndex)) bySegment.set(d.segmentIndex, [])
    bySegment.get(d.segmentIndex).push(d)
  }
  return transcripts.map((t) => ({
    segmentIndex: t.segmentIndex,
    batchId: t.batchId,
    generation: t.generation,
    createdAt: t.createdAt,
    duration: t.duration,
    transcript: t.text.length > MAX_SNIPPET ? t.text.slice(0, MAX_SNIPPET) + '…' : t.text,
    questions: (bySegment.get(t.segmentIndex) || []).map((d) => ({
      _id: d._id,
      batchId: d.batchId,
      position: d.position,
      segmentIndex: d.segmentIndex,
      type: d.type,
      question: d.question,
      options: d.options,
      explanation: d.explanation,
      status: d.status,
      questionId: d.questionId
    }))
  }))
}

const reviewBase = (d) => ({
  roomId: d.roomId,
  teacherId: d.teacherId,
  source: 'bank',
  segmentIndex: d.segmentIndex,
  batchId: d.batchId,
  position: d.position,
  generated: toSnapshot(d)
})

// PATCH /rooms/:id/bank/:draftId { status: 'rejected' }. Only a waiting question can be rejected.
export const rejectDraft = async (roomId, draftId) => {
  const d = await QuestionDraft.findOneAndUpdate({ _id: draftId, roomId, status: 'new' }, { $set: { status: 'rejected' } }, { new: true }).lean()
  if (!d) return null
  QuestionReview.create({ ...reviewBase(d), decision: 'rejected' })
    .catch((e) => console.error('[bank] review log (rejected) failed:', e.message))
  return d
}

// Launch (POST /questions with draftId): claim a waiting draft so it can only ever be launched once.
export const claimDraft = (roomId, draftId) =>
  QuestionDraft.findOneAndUpdate({ _id: draftId, roomId, status: 'new' }, { $set: { status: 'launched' } }, { new: true })
export const linkDraft = (draftId, questionId) => QuestionDraft.updateOne({ _id: draftId }, { $set: { questionId } })
export const releaseDraft = (draftId) => QuestionDraft.updateOne({ _id: draftId, questionId: null }, { $set: { status: 'new' } })

// Room end: whatever is still waiting becomes 'unused', and is logged in the review log. Never throws.
export const markUnused = async (roomId) => {
  try {
    const waiting = await QuestionDraft.find({ roomId, status: 'new' }).lean()
    if (!waiting.length) return 0
    await QuestionDraft.updateMany({ _id: { $in: waiting.map((d) => d._id) }, status: 'new' }, { $set: { status: 'unused' } })
    const entries = waiting.map((d) => ({ ...reviewBase(d), decision: 'unused' })).filter((e) => e.generated)
    if (entries.length) await QuestionReview.insertMany(entries)
    return waiting.length
  } catch (err) {
    console.error('[bank] marking unused questions failed:', err.message)
    return 0
  }
}

// API side of the worker queue: when a bank job finishes (or fails for good), tell the room's hosts. Both
// backend instances hear every event, so a short Redis SET NX makes exactly one of them send it.
export const startBankEvents = async (io) => {
  if (!getBankQueue()) return null
  const { QueueEvents } = await import('bullmq')
  const events = new QueueEvents(BANK_QUEUE, { connection: makeBullConnection() })
  const once = async (key) => {
    if (!isRedisReady()) return true
    try { return !!(await getRedisClient().set(key, '1', { NX: true, PX: 60000 })) } catch { return true }
  }
  const report = async (jobId, status) => {
    try {
      const job = await getBankQueue().getJob(jobId)
      if (!job) return
      if (status === 'failed' && job.attemptsMade < (job.opts?.attempts || 1)) return // a retry is still coming
      if (!(await once(`bank:evt:${jobId}:${status}`))) return
      const t = await Transcript.findById(job.data.transcriptId).select('roomId teacherId segmentIndex').lean()
      if (!t) return
      const count = status === 'done' ? await QuestionDraft.countDocuments({ roomId: t.roomId, segmentIndex: t.segmentIndex }) : 0
      const room = await Room.findById(t.roomId).select('teacher coHosts').lean()
      notifyHosts(io, room || { teacher: t.teacherId }, { segmentIndex: t.segmentIndex, status, count })
    } catch (err) {
      console.error('[bank] event relay failed:', err.message)
    }
  }
  events.on('completed', ({ jobId }) => report(jobId, 'done'))
  events.on('failed', ({ jobId }) => report(jobId, 'failed'))
  events.on('error', (err) => console.error('[bank] queue events error:', err.message))
  return events
}
