import express from 'express'
import { authenticate, authorize, requireApprovedTeacher } from '../middleware/auth.js'
import { generateQuestions, AI_PROVIDERS } from '../services/questionService.js'
import { getGenerationQueue } from '../services/generationQueue.js'
import { resolveAdaptiveDifficulty } from '../services/adaptiveDifficultyService.js'
import { setRoomDifficulty } from '../services/roomService.js'
import { stripObject } from '../utils/sanitize.js'
import { checkRoomHost, roomRole } from '../utils/roomOwnership.js'
import { claimLaunch, claimRejection, releaseLaunch, hostsChannel, getSharedBatch } from '../services/hostSync.js'
import { logApproval, logDecisions } from '../services/questionReviewService.js'
import { isObjectIdString } from '../middleware/noOperators.js'
import { claimDraft, linkDraft, releaseDraft, notifyHosts } from '../services/questionBankService.js'

const router = express.Router()

// Apply authentication to all routes
router.use(authenticate)

// Get available AI providers - accessible by authenticated users
router.get('/providers', (req, res) => {
  const providers = Object.entries(AI_PROVIDERS).map(([key, value]) => ({
    id: key,
    name: value.name,
    icon: value.icon,
    enabled: value.enabled
  }))
  
  res.json({
    success: true,
    providers
  })
})

// POST /api/questions/generate - Generate questions from transcript
// Authorization: teacher only
// Limits for POST /generate. One request used to be able to ask for numQuestions: 1e9 (the worker built
// a billion-entry array and crashed in a loop) or send a 10 MB transcript to the paid LLM.
const MAX_TRANSCRIPT_CHARS = 100000 // largest paste in a real session so far: 57,259 characters (Dec 2026)
const MAX_QUESTIONS = 10 // same as the Settings dialog's "questions per segment"
const DIFFICULTIES = ['easy', 'medium', 'hard']
const PROVIDERS = ['minimax', 'openai', 'anthropic', 'google']
const MIX_KEYS = ['MCQ', 'TF', 'MSQ']
const isValidMix = (mix) => mix && typeof mix === 'object' && !Array.isArray(mix) &&
  Object.keys(mix).every((k) => MIX_KEYS.includes(k)) &&
  Object.values(mix).every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100)

// Per-teacher hourly cap (limiter built in index.js with the shared Redis store).
const generationLimit = (req, res, next) => {
  const limiter = req.app.get('generateLimiter')
  return limiter ? limiter(req, res, next) : next()
}

router.post('/generate', authorize('teacher'), requireApprovedTeacher, generationLimit, async (req, res) => {
  try {
    const { transcript, config } = req.body
    const {
      numQuestions = 2,
      difficulty = 'medium',
      provider = 'minimax',
      questionTypeMix = null,
      roomId = null
    } = config || {}

    if (typeof transcript !== 'string' || transcript.trim().length === 0) {
      return res.status(400).json({
        success: false,
        error: 'Transcript is required'
      })
    }
    if (transcript.length > MAX_TRANSCRIPT_CHARS) {
      return res.status(400).json({ success: false, error: `Text is too long (max ${MAX_TRANSCRIPT_CHARS.toLocaleString('en-US')} characters)` })
    }
    if (!Number.isInteger(numQuestions) || numQuestions < 1 || numQuestions > MAX_QUESTIONS) {
      return res.status(400).json({ success: false, error: `numQuestions must be a whole number from 1 to ${MAX_QUESTIONS}` })
    }
    if (!DIFFICULTIES.includes(difficulty) || !PROVIDERS.includes(provider)) {
      return res.status(400).json({ success: false, error: 'Invalid difficulty or provider' })
    }
    if (questionTypeMix !== null && !isValidMix(questionTypeMix)) {
      return res.status(400).json({ success: false, error: 'Invalid question type mix' })
    }

    let resolvedDifficulty = null
    let adaptiveMeta = null
    let effectiveDifficulty = difficulty
    let avoidQuestions = []
    // The adaptive step is NOT persisted here. Persisting before generation makes it non-idempotent:
    // generateQuestions() can fail (AI hiccup) and the client auto-retries, so each retry would re-read
    // the already-stepped difficulty and step it AGAIN off the same batch. We defer the write until a
    // batch is actually produced (below) so a failed/retried generate can't ratchet difficulty.
    let persistDifficulty = null
    let adaptedFromQuestionId = null

    if (roomId) {
      const Room = (await import('../models/Room.js')).default
      const room = await Room.findById(roomId)
      const ownership = checkRoomHost(room, req.user._id, { write: true })
      if (!ownership.ok) {
        return res.status(ownership.status).json({ success: false, error: ownership.error })
      }

      // Each generate call is an independent AI request with no memory of earlier batches in this
      // room, so without this the model can (and does) repeat the same concept across batches,
      // especially on short source material. Cap at 30 to keep the prompt bounded on long sessions.
      const Question = (await import('../models/Question.js')).default
      const priorQuestions = await Question.find({ roomId, status: 'approved' })
        .sort({ createdAt: -1 })
        .limit(30)
        .select('question')
      avoidQuestions = priorQuestions.map(q => q.question)

      if (room.settings?.adaptiveDifficulty) {
        const baseDifficulty = room.settings.difficulty || 'medium'
        const result = await resolveAdaptiveDifficulty(roomId, baseDifficulty, room.adaptedFromQuestionId)
        effectiveDifficulty = result.difficulty
        resolvedDifficulty = result.difficulty
        adaptiveMeta = { sampleSize: result.sampleSize, correctnessPct: result.correctnessPct }
        if (result.difficulty !== baseDifficulty) {
          persistDifficulty = result.difficulty
          adaptedFromQuestionId = result.batchQuestionId
        }
      }
    }

    const jobConfig = { numQuestions, difficulty: effectiveDifficulty, provider, questionTypeMix, avoidQuestions }

    // Async path (Redis/BullMQ): enqueue and return a jobId immediately, freeing the connection.
    // The client polls GET /questions/jobs/:jobId for the result. The out-of-process worker has no
    // Mongo connection, so we persist the step here; BullMQ's internal retries reuse this job's data
    // (they don't re-run resolveAdaptiveDifficulty), so they can't over-step.
    const queue = getGenerationQueue()
    if (queue) {
      if (persistDifficulty) await setRoomDifficulty(roomId, persistDifficulty, adaptedFromQuestionId)
      const job = await queue.add(
        'generate',
        { transcript, config: jobConfig, requestedBy: String(req.user._id) },
        {
          attempts: 2,
          backoff: { type: 'exponential', delay: 3000 },
          removeOnComplete: { age: 900 }, // keep the result ~15 min so the client can poll it
          removeOnFail: { age: 900 }
        }
      )
      return res.status(202).json({ success: true, async: true, jobId: job.id, resolvedDifficulty, adaptiveMeta })
    }

    // Sync fallback (no Redis): generate inline — today's behavior.
    console.log(`Generating ${numQuestions} questions with ${provider} (sync)...`)
    const questions = await generateQuestions(transcript, jobConfig)
    console.log(`Generated ${questions.length} questions successfully`)
    // Persist the adaptive step only now that a batch actually came back — see persistDifficulty above.
    if (persistDifficulty) await setRoomDifficulty(roomId, persistDifficulty, adaptedFromQuestionId)
    res.json({ success: true, questions, resolvedDifficulty, adaptiveMeta })
  } catch (error) {
    console.error('Question generation error:', error)
    res.status(500).json({
      success: false,
      error: error.message || 'Failed to generate questions'
    })
  }
})

// GET /api/questions/jobs/:jobId - poll an async generation job (Phase 2D)
// Authorization: teacher only, and only the teacher who requested it.
router.get('/jobs/:jobId', authorize('teacher'), requireApprovedTeacher, async (req, res) => {
  try {
    const queue = getGenerationQueue()
    if (!queue) {
      return res.status(404).json({ success: false, error: 'Async generation is not enabled' })
    }
    const job = await queue.getJob(req.params.jobId)
    if (!job) {
      return res.status(404).json({ success: false, status: 'not_found', error: 'Job not found or expired' })
    }
    if (job.data?.requestedBy && job.data.requestedBy !== String(req.user._id)) {
      return res.status(403).json({ success: false, error: 'Not authorized to view this job' })
    }
    const state = await job.getState()
    if (state === 'completed') {
      return res.json({ success: true, status: 'completed', questions: job.returnvalue || [] })
    }
    if (state === 'failed') {
      return res.json({ success: false, status: 'failed', error: job.failedReason || 'Generation failed' })
    }
    return res.json({ success: true, status: 'processing' })
  } catch (error) {
    console.error('Job status error:', error)
    res.status(500).json({ success: false, error: 'Failed to fetch job status' })
  }
})

// Create a question (for manual creation)
// Authorization: teacher only
router.post('/', authorize('teacher'), requireApprovedTeacher, async (req, res) => {
  try {
    const Question = (await import('../models/Question.js')).default
    const { 
      roomId, 
      type, 
      question, 
      options, 
      explanation = '',
      timeToAnswer = 30, 
      points = 100,
      status = 'approved',
      segmentIndex = 0,
      review = null,
      draftId = null
    } = req.body

    if (!roomId || !type || !question || !options) {
      return res.status(400).json({ error: 'Missing required fields' })
    }

    if (!isObjectIdString(roomId)) {
      return res.status(400).json({ error: 'Invalid roomId' })
    }

    // Authorization: only the room's hosts (owner or co-host) may add questions to it. Without this,
    // any teacher could inject questions into another teacher's room by supplying its roomId.
    const Room = (await import('../models/Room.js')).default
    const room = await Room.findById(roomId)
    const ownership = checkRoomHost(room, req.user._id, { write: true })
    if (!ownership.ok) {
      return res.status(ownership.status).json({ error: ownership.error })
    }

    // Strip any HTML tags but keep text as-is (quotes/apostrophes preserved).
    // The frontend renders these as React text nodes, which auto-escape at
    // render time, so entity-encoding here is unnecessary and would show
    // literally (e.g. &quot;) on the student side.
    const sanitizedData = stripObject({ roomId, type, question, options, explanation, timeToAnswer, points, status, segmentIndex })

    // Launched from the Question Bank: claim the waiting draft first, so the same question can never be
    // launched twice (two tabs, a double click). Released again if the save below fails.
    if (draftId !== null) {
      if (!isObjectIdString(draftId)) return res.status(400).json({ error: 'Invalid draftId' })
      if (!(await claimDraft(room._id, draftId))) {
        return res.status(409).json({ error: 'This question was already launched or rejected' })
      }
    }

    // Co-hosts: every host sees the same review popup, so the same generated question could be launched
    // twice. First launch wins (per batch + position); the others get 409 and their popups are told below.
    const batchId = review?.batchId
    const position = review?.position
    let claimedLaunch
    try {
      claimedLaunch = await claimLaunch(String(room._id), batchId, position, req.user._id)
    } catch (err) {
      if (draftId !== null) await releaseDraft(draftId).catch(() => {}) // put the bank draft back
      throw err
    }
    if (!claimedLaunch) {
      if (draftId !== null) await releaseDraft(draftId).catch(() => {})
      return res.status(409).json({ error: 'Another host already launched or rejected this question', code: 'ALREADY_LAUNCHED' })
    }

    const newQuestion = new Question(sanitizedData)

    try {
      await newQuestion.save()
    } catch (err) {
      if (draftId !== null) await releaseDraft(draftId).catch(() => {})
      await releaseLaunch(String(room._id), batchId, position).catch(() => {})
      throw err
    }
    const io = req.app.get('io')
    if (typeof batchId === 'string' && Number.isInteger(position)) {
      io?.to(hostsChannel(room.code)).emit('batch:launched', {
        roomCode: room.code, batchId, position, questionId: String(newQuestion._id), by: req.user.name || 'A host', byId: String(req.user._id)
      })
    }
    if (draftId !== null) notifyHosts(io, room, { draftId: String(draftId), status: 'launched' })
    if (draftId !== null) linkDraft(draftId, newQuestion._id).catch((e) => console.error('[bank] link draft failed:', e.message))

    // An AI-generated question launched from an approval pop-up carries its review metadata (the
    // generated original, batch and position). Log it without holding up the launch; logApproval
    // never throws.
    if (review) {
      logApproval(await withSharedOriginal(room._id, review, req.user._id), newQuestion.toObject(), { roomId: room._id, teacherId: req.user._id })
    }

    res.status(201).json({
      success: true,
      question: newQuestion
    })
  } catch (error) {
    console.error('Error creating question:', error)
    res.status(500).json({
      success: false,
      error: 'Failed to create question'
    })
  }
})

// POST /api/questions/reviews - Log generated questions the teacher rejected or skipped
// Body: { roomId, entries: [{ decision: 'rejected'|'skipped', generated, batchId, position, source, segmentIndex }] }
// Authorization: the room's owning teacher. Approvals are logged by POST /questions instead.
// Co-hosts: a question from a batch another host shared is logged with the batch as the SERVER received it
// (and who shared it), so a deciding client cannot rewrite the "generated" original.
// sharedBy is set only when the batch came from ANOTHER host (a host's own batch has no sharedBy).
const withSharedOriginal = async (roomId, review, userId) => {
  if (!review || typeof review !== 'object') return review
  const { sharedBy: _ignored, ...own } = review // never taken from the client
  const shared = await getSharedBatch(String(roomId), own.batchId)
  const original = shared?.questions?.[own.position]
  if (!original) return own
  return String(shared.by) === String(userId) ? { ...own, generated: original } : { ...own, generated: original, sharedBy: shared.by }
}

router.post('/reviews', authorize('teacher'), requireApprovedTeacher, async (req, res) => {
  try {
    const { roomId, entries } = req.body || {}
    if (!roomId || !Array.isArray(entries) || entries.length === 0 || entries.length > 50) {
      return res.status(400).json({ error: 'roomId and 1-50 entries are required' })
    }
    if (!isObjectIdString(roomId)) {
      return res.status(400).json({ error: 'Invalid roomId' })
    }

    const Room = (await import('../models/Room.js')).default
    const room = await Room.findById(roomId)
    const ownership = checkRoomHost(room, req.user._id, { write: true })
    if (!ownership.ok) {
      return res.status(ownership.status).json({ error: ownership.error })
    }

    // A rejection reserves its question here too (the socket may be down): first decision wins, and a rejection
    // that lost to another host's launch is not logged as if it had happened.
    const kept = []
    const QuestionReview = (await import('../models/QuestionReview.js')).default
    const LaunchClaim = (await import('../models/LaunchClaim.js')).default
    for (const e of entries) {
      const slot = e && typeof e.batchId === 'string' && Number.isInteger(e.position)
      if (slot && e.decision === 'rejected') {
        const claimed = await claimRejection(String(room._id), e.batchId, e.position, req.user._id).catch(() => false)
        if (!claimed) continue // another host launched it first
        if (claimed === 'same' && await QuestionReview.exists({ roomId: room._id, batchId: e.batchId, position: e.position, decision: 'rejected' })) continue // logged already
      }
      if (slot && e.decision === 'skipped' && await LaunchClaim.exists({ roomId: room._id, batchId: e.batchId, position: e.position })) continue // decided by a host
      kept.push(await withSharedOriginal(room._id, e, req.user._id))
    }
    const logged = kept.length ? await logDecisions(kept, { roomId: room._id, teacherId: req.user._id }) : 0
    res.status(201).json({ success: true, logged })
  } catch (error) {
    console.error('Error logging question reviews:', error)
    res.status(500).json({ success: false, error: 'Failed to log question reviews' })
  }
})

// GET /api/questions?roomId=xxx - Get all questions for a room
router.get('/', async (req, res) => {
  try {
    const { roomId, page = 1, limit = 50 } = req.query
    if (!roomId) {
      return res.status(400).json({ error: 'roomId is required' })
    }
    // A single id: an array (?roomId=a&roomId=b) would become $in and pass the owner check on one room
    // while listing another room's questions (with answers).
    if (!isObjectIdString(roomId)) {
      return res.status(400).json({ error: 'Invalid roomId' })
    }

    const Question = (await import('../models/Question.js')).default
    const Room = (await import('../models/Room.js')).default
    const RoomMember = (await import('../models/RoomMember.js')).default
    const currentUser = req.user

    // Check access: teacher hosts the room (owner or co-host) OR student is member
    const room = await Room.findById(roomId)
    const isTeacher = !!roomRole(room, currentUser._id)
    const isStudentMember = await RoomMember.findOne({ roomId, studentId: currentUser._id })

    if (!isTeacher && !isStudentMember) {
      return res.status(403).json({ error: 'Not authorized to access questions for this room' })
    }

    const pageNum = Math.max(1, parseInt(page, 10) || 1)
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 50))
    const skip = (pageNum - 1) * limitNum

    // Teachers manage the full set (pending/approved/rejected) and need the answers. STUDENTS must
    // never receive answers or un-launched questions from this endpoint: restrict to approved and
    // strip the correct-option flags. Otherwise a member could pull every question with `isCorrect`
    // straight from here, bypassing the UI. (Their legitimate past-question results come from
    // GET /responses/room/:roomId/student/:studentId once a poll is no longer live.)
    const filter = isTeacher ? { roomId } : { roomId, status: 'approved' }

    const [questions, total] = await Promise.all([
      Question.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limitNum).lean(),
      Question.countDocuments(filter)
    ])

    const stripAnswer = ({ explanation, options, ...rest }) => ({
      ...rest,
      options: Array.isArray(options) ? options.map(({ isCorrect, ...o }) => o) : options
    })

    res.json({
      success: true,
      questions: isTeacher ? questions : questions.map(stripAnswer),
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        pages: Math.ceil(total / limitNum)
      }
    })
  } catch (error) {
    console.error('Error fetching questions:', error)
    res.status(500).json({
      success: false,
      error: 'Failed to fetch questions'
    })
  }
})

export default router