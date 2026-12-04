import express from 'express'
import { authenticate, authorize } from '../middleware/auth.js'
import { isBatchEnabled, bufferResponse } from '../services/responseBuffer.js'
import * as resultsSnapshot from '../services/resultsSnapshot.js'
import { PICKS_EXPR, buildQuestionStats } from '../services/questionStats.js'
import { computeRankedIncremental } from '../services/leaderboardCache.js'
import { anonymizeBoard, buildStudentBoard } from '../services/anonymizeLeaderboard.js'
import { checkRoomOwnership } from '../utils/roomOwnership.js'
import { computeInsights } from '../services/insightsService.js'
import { getInsightsBody, roomVersion } from '../services/insightsCache.js'
import { debug } from '../utils/debug.js'
const router = express.Router()

// How many ranks are shown PUBLICLY to a student (the rest see only their own row). Must match the
// socket broadcast cutoff in index.js — both read the same env so the value is a single knob.
const LEADERBOARD_TOP_N = Number(process.env.LEADERBOARD_TOP_N) || 10

// Apply authentication to all routes
router.use(authenticate)

// --- Hot-path read caches (Stage 2, Fix 4 + Fix 3a) --------------------------------------------
// The POST /responses handler runs on every student answer; under a synchronized burst that is
// hundreds of concurrent requests. Two of its DB reads are cacheable because their inputs are
// effectively immutable during a live poll, so we cache them to cut per-response Mongo round-trips
// WITHOUT changing how/when the response itself is written (dedup, points, durability unchanged).

// Membership: cache ONLY confirmed memberships (never negatives) and always fall through to the DB
// on a miss — so a student who just joined is never wrongly rejected. Short TTL bounds staleness
// (a student who left still passes for up to TTL, which is benign).
const MEMBER_TTL_MS = Number(process.env.MEMBER_CACHE_TTL_MS) || 60000
const memberCache = new Map() // `${roomId}:${studentId}` -> expiresAt(ms)

async function isRoomMember(RoomMember, roomId, studentId) {
  const key = `${roomId}:${studentId}`
  const exp = memberCache.get(key)
  if (exp && exp > Date.now()) return true
  const found = await RoomMember.findOne({ roomId, studentId }).select('_id').lean()
  if (found) {
    if (memberCache.size > 50000) memberCache.clear() // safe bound: a miss just re-hits the DB
    memberCache.set(key, Date.now() + MEMBER_TTL_MS)
    return true
  }
  return false
}

// Question: an approved question is immutable while it is being answered (teacher edits happen
// pre-launch), so cache the lean doc used for scoring. Short TTL so any change still propagates.
const QUESTION_TTL_MS = Number(process.env.QUESTION_CACHE_TTL_MS) || 30000
const questionCache = new Map() // questionId -> { q, expiresAt(ms) }

async function getQuestionCached(Question, questionId) {
  const id = String(questionId)
  const hit = questionCache.get(id)
  if (hit && hit.expiresAt > Date.now()) return hit.q
  const q = await Question.findById(questionId).lean()
  if (q) {
    if (questionCache.size > 50000) questionCache.clear()
    questionCache.set(id, { q, expiresAt: Date.now() + QUESTION_TTL_MS })
  }
  return q
}

// The GET /responses/room/:id/student/:id read path fetches the room's FULL approved-question list.
// That list is student-INDEPENDENT (identical for everyone in the room), yet every student hits the
// endpoint when their poll timer expires — at classroom scale that is hundreds of identical
// Question.find + serializations per poll transition. Cache the list per room so the herd collapses
// to ~one query per TTL per instance. The per-student response merge in the handler stays fresh (it
// comes from a separate Response.find); the cached array is only ever read, never mutated. Staleness
// is bounded by the TTL and benign: a question is approved at launch (~a poll-length before its poll
// ends), so it is always in the cache by the time students read; the live question arrives via the
// new_question socket, not this endpoint.
const ROOM_QUESTIONS_TTL_MS = Number(process.env.ROOM_QUESTIONS_CACHE_TTL_MS) || 10000
const roomQuestionsCache = new Map()    // roomId(str) -> { questions, expiresAt(ms) }
const roomQuestionsInflight = new Map() // roomId(str) -> Promise<questions>  (single-flight)

async function getRoomQuestionsCached(Question, roomObjectId) {
  const key = String(roomObjectId)
  const hit = roomQuestionsCache.get(key)
  if (hit && hit.expiresAt > Date.now()) return hit.questions
  // Single-flight: if a query for this room is already running, share it instead of firing another.
  // This matters most at a congested transition where the whole room misses at once and the first
  // query is slow — without this, everyone who arrives before it returns would each hit Mongo.
  const inflight = roomQuestionsInflight.get(key)
  if (inflight) return inflight
  const p = (async () => {
    try {
      const questions = await Question.find({ roomId: roomObjectId, status: 'approved' })
        .sort({ createdAt: -1 }).lean()
      if (roomQuestionsCache.size > 50000) roomQuestionsCache.clear()
      roomQuestionsCache.set(key, { questions, expiresAt: Date.now() + ROOM_QUESTIONS_TTL_MS })
      return questions
    } finally {
      roomQuestionsInflight.delete(key)
    }
  })()
  roomQuestionsInflight.set(key, p)
  return p
}
// ----------------------------------------------------------------------------------------------

// POST /api/responses - Save a student's answer
// Authorization: student only, and studentId must match authenticated user
router.post('/', authorize('student'), async (req, res) => {
  try {
    const Response = (await import('../models/Response.js')).default
    const Question = (await import('../models/Question.js')).default
    const RoomMember = (await import('../models/RoomMember.js')).default
    
    const { roomId, questionId, selectedOptions, responseTime } = req.body
    const studentId = req.user._id // Must be authenticated user

    // Verify student is in the room (member of RoomMember) — cached (Fix 4), DB fallback on miss.
    const isMember = await isRoomMember(RoomMember, roomId, studentId)
    if (!isMember) {
      return res.status(403).json({ error: 'You have not joined this room' })
    }

    if (!roomId || !questionId || !selectedOptions || !Array.isArray(selectedOptions)) {
      return res.status(400).json({ error: 'Missing required fields: roomId, questionId, and selectedOptions (array)' })
    }

    // Get the question to check correct answer and points — cached (Fix 3a); immutable while live.
    const question = await getQuestionCached(Question, questionId)
    if (!question) {
      return res.status(404).json({ error: 'Question not found' })
    }

    // Phase 3 — response-window enforcement. A poll is answerable only while it is the room's LIVE
    // poll (room.currentQuestion), or briefly after it is superseded (until its closeAt = next-launch
    // time + POLL_RESPONSE_GRACE_MS, which covers in-flight/late submits — see setLiveQuestion). Any
    // other case — an old poll a bot tries to back-fill, a never-launched question, or ANY poll once
    // the room has ended — is refused. This does not weaken the live poll (still answerable) and
    // reveals nothing; it only closes the back-fill hole. Room is read fresh (the live pointer must
    // not be stale); closeAt is read fresh only on the rare non-current path (the cached question copy
    // can lag the stamp written on launch), so the hot path stays a single small room read.
    const Room = (await import('../models/Room.js')).default
    const { getRoomLive } = await import('../services/roomLiveCache.js')
    const roomLive = await getRoomLive(Room, roomId) // Redis hit → no Mongo read; miss/Redis-off → Mongo
    if (!roomLive || roomLive.endedAt) {
      return res.status(409).json({ error: 'poll_closed' })
    }
    if (String(questionId) !== String(roomLive.currentQuestion || '')) {
      const fresh = await Question.findById(questionId).select('closeAt')
      const closeAt = fresh?.closeAt ? new Date(fresh.closeAt).getTime() : 0
      if (!closeAt || Date.now() >= closeAt) {
        return res.status(409).json({ error: 'poll_closed' })
      }
    }

    // Check if answer is correct based on question type
    let isCorrect = false
    
    if (question.type === 'MSQ') {
      // MSQ: ALL correct options must be selected AND NO incorrect options selected
      const correctIndices = question.options
        .map((opt, idx) => opt.isCorrect ? idx : -1)
        .filter(idx => idx !== -1)
      
      const selectedSet = new Set(selectedOptions)
      const correctSet = new Set(correctIndices)
      
      // Check all correct are selected AND no incorrect selected
      const allCorrectSelected = correctIndices.every(idx => selectedSet.has(idx))
      const noIncorrectSelected = selectedOptions.every(idx => correctSet.has(idx))
      
      isCorrect = allCorrectSelected && noIncorrectSelected
    } else {
      // MCQ/TF: Single correct answer
      const selectedOptionData = question.options[selectedOptions[0]]
      isCorrect = selectedOptionData?.isCorrect || false
    }
    
    // Time-decay points calculation
    // Formula: earnedPoints = isCorrect ? maxPoints × max(0.1, (tta - respTime) / tta) : 0
    // Minimum 10% of max points for correct answers (even if time runs out)
    const maxPoints = question.points || 100
    const tta = question.timeToAnswer || 30

    // Guard 1 (input validation): responseTime is client-supplied. A genuine value is
    // `tta - timeLeft` and therefore always falls within [0, tta]. Anything outside that range
    // is forged or untrusted (e.g. a negative value crafted to inflate the score), so we treat it
    // as the slowest possible answer (respTime = tta -> 10% floor for a correct answer). Honest
    // clients keep their fair, receipt-based timing; a forged value can never earn a bonus.
    // NOTE: we intentionally do NOT clamp a negative to 0 — that would award full (max) points.
    const rawRespTime = Number(responseTime)
    const respTime = (Number.isFinite(rawRespTime) && rawRespTime >= 0 && rawRespTime <= tta)
      ? rawRespTime
      : tta
    let points = 0

    if (isCorrect) {
      const timeRemaining = Math.max(0, tta - respTime)
      const timeDecayFactor = Math.max(0.1, timeRemaining / tta) // Minimum 10% even if slow
      points = Math.round(maxPoints * timeDecayFactor)
    }
    // Incorrect answers get 0 points

    // Guard 2 (defense in depth): a single answer can never be worth more than the question's
    // configured max points, nor go below 0 — regardless of the decay factor or any future change
    // upstream. This hard-caps the stored score to the valid [0, maxPoints] range.
    points = Math.max(0, Math.min(points, maxPoints))

    const responseData = {
      roomId,
      questionId,
      studentId,
      selectedOption: selectedOptions[0], // Store first selection for MCQ compatibility
      selectedOptions, // Store all selections for MSQ
      isCorrect,
      responseTime: respTime,
      points
    }

    // Persist. DEFAULT path: save() immediately and let the unique index
    // {roomId,questionId,studentId} reject duplicates as a 409 (no pre-check → no extra query, no
    // check-then-act race). OPTIONAL path (RESPONSE_BATCH=on, Fix 3b): buffer the doc for a batched
    // insertMany — the SAME unique index still enforces dedup/no-double-scoring at flush, so a
    // duplicate is dropped there rather than returned as a 409. Points are already computed above
    // and returned to the student immediately in BOTH paths.
    let savedResponse = responseData
    if (isBatchEnabled()) {
      await bufferResponse(responseData)
    } else {
      const response = new Response(responseData)
      try {
        await response.save()
        savedResponse = response.toObject()
      } catch (saveErr) {
        if (saveErr.code === 11000) {
          const existingResponse = await Response.findOne({ roomId, questionId, studentId })
          return res.status(409).json({
            success: false,
            error: 'Already responded to this question',
            existingResponse: existingResponse ? {
              selectedOption: existingResponse.selectedOption,
              selectedOptions: existingResponse.selectedOptions
              // isCorrect + points withheld — same reason as the success response above.
            } : undefined
          })
        }
        throw saveErr
      }
    }

    // Live answer-counts update immediately (throttled) so the teacher's "X/total answered" badge
    // stays current. The ranked leaderboard is NOT triggered from here: it is recomputed once per
    // segment, when the teacher's question pop-up closes (the 'leaderboard:segment-done' socket
    // event, see index.js). Return this student's current rank ("rank on submit") from the board as
    // of the last segment fold (Option A) — the student still gets their points immediately below.
    const live = req.app.get('liveUpdates')
    live?.scheduleCounts(roomId)
    if (!isCorrect) live?.scheduleRemediation?.(roomId, questionId)
    const rankInfo = (live ? await live.getRank(roomId, studentId) : null) || {}

    // Withhold the answerer's OWN correctness (isCorrect + points) from the immediate response while
    // the session is live — otherwise a student (or a dummy / second account) learns the answer the
    // instant they submit, straight from the Network tab, and can relay it. The answer is still
    // SCORED and saved server-side; the student sees their result via the results path once polls are
    // no longer live. The client only uses `rank` from this response, so nothing it renders changes.
    const { isCorrect: _omitIsCorrect, points: _omitPoints, ...safeResponse } = savedResponse
    res.status(201).json({
      success: true,
      response: safeResponse,
      rank: rankInfo.rank ?? null,
      totalParticipants: rankInfo.totalParticipants ?? null
    })
  } catch (error) {
    console.error('Error saving response:', error)
    res.status(500).json({ success: false, error: 'Failed to save response' })
  }
})

// GET /api/responses?roomId=xxx&studentId=yyy - Get responses for a room/student
router.get('/', async (req, res) => {
  try {
    const Response = (await import('../models/Response.js')).default
    const Room = (await import('../models/Room.js')).default
    const RoomMember = (await import('../models/RoomMember.js')).default
    const { roomId, studentId, page = 1, limit = 50 } = req.query
    const currentUser = req.user

    // Must provide at least roomId
    if (!roomId) {
      return res.status(400).json({ error: 'roomId is required' })
    }

    // Verify room exists
    const room = await Room.findById(roomId)
    if (!room) {
      return res.status(404).json({ error: 'Room not found' })
    }

    // Check access: teacher owns room OR student is a member
    const isTeacher = room.teacher.toString() === currentUser._id.toString()
    const isStudentMember = await RoomMember.findOne({ roomId, studentId: currentUser._id })
    
    // If student is querying a different student's data, deny
    if (currentUser.role === 'student' && studentId && studentId !== currentUser._id.toString()) {
      return res.status(403).json({ error: 'Not authorized to view other students\' responses' })
    }

    if (!isTeacher && !isStudentMember) {
      return res.status(403).json({ error: 'Not authorized to access responses for this room' })
    }

    // A student may only ever read their OWN responses; only the room-owning teacher may read all
    // responses for the room (or narrow to one student). Without this, a student who omitted the
    // studentId query param bypassed the line-above guard and got every student's responses —
    // including isCorrect/points — a BOLA that also leaked correct answers mid-poll.
    const filter = { roomId }
    if (isTeacher) {
      if (studentId) filter.studentId = studentId
    } else {
      filter.studentId = currentUser._id
    }

    const pageNum = Math.max(1, parseInt(page, 10) || 1)
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 50))
    const skip = (pageNum - 1) * limitNum

    const [responses, total] = await Promise.all([
      Response.find(filter).populate('questionId').skip(skip).limit(limitNum).sort({ createdAt: -1 }).lean(),
      Response.countDocuments(filter)
    ])

    res.json({
      success: true,
      responses,
      pagination: {
        page: pageNum,
        limit: limitNum,
        total,
        pages: Math.ceil(total / limitNum)
      }
    })
  } catch (error) {
    console.error('Error fetching responses:', error)
    res.status(500).json({ success: false, error: 'Failed to fetch responses' })
  }
})

// GET /api/responses/stats/student/:studentId - Get student stats
router.get('/stats/student/:studentId', async (req, res) => {
  try {
    const Response = (await import('../models/Response.js')).default
    const Question = (await import('../models/Question.js')).default
    const Room = (await import('../models/Room.js')).default
    const RoomMember = (await import('../models/RoomMember.js')).default
    
    const { studentId } = req.params
    const currentUser = req.user

    // Students can only view their own stats
    // Teachers can view stats for students in their rooms
    const isSelf = currentUser._id.toString() === studentId
    
    if (currentUser.role === 'student' && !isSelf) {
      return res.status(403).json({ error: 'Not authorized to view other students\' stats' })
    }
    
    if (currentUser.role === 'teacher') {
      // Verify the student is in one of the teacher's rooms
      const studentRoomMember = await RoomMember.find({ studentId })
      const teacherRooms = await Room.find({ teacher: currentUser._id })
      const teacherRoomIds = teacherRooms.map(r => r._id.toString())
      const hasAccess = studentRoomMember.some(m => teacherRoomIds.includes(m.roomId.toString()))
      
      if (!hasAccess) {
        return res.status(403).json({ error: 'Not authorized to view this student\'s stats' })
      }
    }

    // Total rooms student has joined (from RoomMember) OR answered (from Response)
    const roomMemberships = await RoomMember.find({ studentId })
    const roomIdsMember = roomMemberships.map(m => m.roomId)
    const uniqueRoomIdsFromResponse = await Response.distinct('roomId', { studentId })
    const allRoomIds = [...new Set([...roomIdsMember.map(id => id.toString()), ...uniqueRoomIdsFromResponse.map(id => id.toString())])]
    // Count only rooms that still exist. A deleted room leaves orphaned membership/response
    // records whose roomId would otherwise inflate totalRooms (and the launched-poll count below),
    // making the dashboard "Total Rooms" disagree with the existence-checked Room History list.
    const existingRoomIds = (await Room.distinct('_id', { _id: { $in: allRoomIds } })).map(id => id.toString())
    const totalRooms = existingRoomIds.length
    const roomIds = roomMemberships.map(m => m.roomId)
    
    // Total responses (polls taken)
    const pollsTaken = await Response.countDocuments({ studentId, isRemediation: { $ne: true } })

    // Get all responses for average calculation
    const responses = await Response.find({ studentId, isRemediation: { $ne: true } })
    const totalPoints = responses.reduce((sum, r) => sum + r.points, 0)
    const average = pollsTaken > 0 ? Math.round((totalPoints / (pollsTaken * 100)) * 100) : 0

    // Count launched polls: questions with 'approved' status (approved & launched to students)
    // Use existingRoomIds (rooms that still exist) to count polls across the student's rooms.
    const launchedCount = await Question.countDocuments({
      roomId: { $in: existingRoomIds },
      status: 'approved',
      isRemediation: { $ne: true }
    })
    const pollsMissed = Math.max(0, launchedCount - pollsTaken)

    res.json({
      success: true,
      stats: {
        totalRooms,
        pollsTaken,
        pollsMissed,
        average
      }
    })
  } catch (error) {
    console.error('Error fetching student stats:', error)
    res.status(500).json({ success: false, error: 'Failed to fetch stats' })
  }
})

// GET /api/responses/stats/room/:roomId - Get room stats for teacher
router.get('/stats/room/:roomId', async (req, res) => {
  try {
    const Response = (await import('../models/Response.js')).default
    const Question = (await import('../models/Question.js')).default
    const Room = (await import('../models/Room.js')).default
    const RoomMember = (await import('../models/RoomMember.js')).default

    const { roomId } = req.params
    const currentUser = req.user

    // Get room and verify teacher ownership
    const room = await Room.findById(roomId)
    if (!room) {
      return res.status(404).json({ error: 'Room not found' })
    }

    // Only the room owner (teacher) can view detailed stats
    if (room.teacher.toString() !== currentUser._id.toString()) {
      return res.status(403).json({ error: 'Not authorized to view this room\'s stats' })
    }

    // Ended rooms serve stats from the shared snapshot (built once at room end). A miss (live room,
    // Redis off, cache error) falls through to a direct compute that uses ONE grouped aggregation
    // for the per-question counts — no per-question N+1 find loop.
    const ended = !!room?.endedAt
    const cachedStats = await resultsSnapshot.getStats(roomId, { ended })
    if (cachedStats) {
      return res.json({ success: true, stats: cachedStats })
    }

    const mongoose = (await import('mongoose')).default
    const roomObjId = new mongoose.Types.ObjectId(roomId)

    // One grouped aggregation for the per-question counts plus the light room-wide totals, all in
    // parallel (no per-question N+1). Per question: total, graded-correct (isCorrect) and how many
    // ticked each option — every ticked option, so MSQ is counted right (services/questionStats.js).
    const [totalResponses, uniqueStudents, totalJoined, questions, grouped] = await Promise.all([
      Response.countDocuments({ roomId, isRemediation: { $ne: true } }),
      Response.distinct('studentId', { roomId, isRemediation: { $ne: true } }),
      RoomMember.countDocuments({ roomId }),
      Question.find({ roomId }).lean(),
      Response.aggregate([
        { $match: { roomId: roomObjId } },
        { $group: {
          _id: '$questionId',
          total: { $sum: 1 },
          correct: { $sum: { $cond: ['$isCorrect', 1, 0] } },
          picks: { $push: PICKS_EXPR }
        } }
      ])
    ])

    const tallies = new Map()
    for (const g of grouped) {
      if (!g._id) continue
      const opts = new Map()
      for (const picks of g.picks) for (const p of picks) if (Number.isInteger(p)) opts.set(p, (opts.get(p) || 0) + 1)
      tallies.set(g._id.toString(), { total: g.total, correct: g.correct, opts })
    }
    // Shared stat builder from upstream, plus the isRemediation flag the follow-up feature needs
    // so the frontend can keep follow-up questions out of the main analysis list.
    const remediationById = new Map(questions.map((q) => [q._id.toString(), !!q.isRemediation]))
    const questionStats = buildQuestionStats(questions, tallies).map((s) => ({
      ...s,
      isRemediation: remediationById.get(String(s.questionId)) ?? false
    })).filter((s) => ended || !s.isRemediation) // keep pre-generated follow-ups hidden until the room ends
    // Remediation questions are personalized/generated after the fact — exclude them from the
    // headline count so this matches what the teacher actually configured (see resultsSnapshot.js,
    // which applies the same filter on the cached/ended-room path).
    const mainQuestionCount = questions.filter((q) => !q.isRemediation).length

    res.json({
      success: true,
      stats: {
        totalResponses,
        totalStudents: uniqueStudents.length,
        totalJoined,
        totalQuestions: mainQuestionCount,
        questionStats
      }
    })
  } catch (error) {
    console.error('Error fetching room stats:', error)
    res.status(500).json({ success: false, error: 'Failed to fetch stats' })
  }
})

// GET /api/responses/room/:roomId/student/:studentId - Get all questions with student's responses
router.get('/room/:roomId/student/:studentId', async (req, res) => {
  try {
    const Response = (await import('../models/Response.js')).default
    const Question = (await import('../models/Question.js')).default
    const mongoose = (await import('mongoose')).default
    const Room = (await import('../models/Room.js')).default
    const RoomMember = (await import('../models/RoomMember.js')).default
    
    const { roomId, studentId } = req.params
    const currentUser = req.user

    // Teachers can view any student's responses for their own room
    // Students can only view their own responses
    const room = await Room.findById(roomId)
    if (!room) {
      return res.status(404).json({ error: 'Room not found' })
    }
    
    const isTeacher = room.teacher.toString() === currentUser._id.toString()
    const isSelf = currentUser._id.toString() === studentId
    
    // Allow if teacher owns room OR if student is viewing their own data
    if (!isTeacher && !isSelf) {
      return res.status(403).json({ error: 'Not authorized to view this student\'s responses' })
    }
    
    // If student, verify they are a member of this room
    if (!isTeacher && isSelf) {
      const isMember = await RoomMember.findOne({ roomId, studentId: currentUser._id })
      if (!isMember) {
        return res.status(403).json({ error: 'Not a member of this room' })
      }
    }

    // Ended rooms serve this student's per-question breakdown from the shared snapshot — an O(1)
    // hash lookup instead of re-reading their responses + all questions on every results-page load.
    // A miss (live room, Redis off, or a non-responder not stored in the snapshot) falls through to
    // the direct compute below, which yields the identical payload.
    const ended = !!room?.endedAt
    const snap = await resultsSnapshot.getStudent(roomId, studentId, { ended })
    if (snap.hit) {
      return res.json({ success: true, questions: snap.questions })
    }

    // Convert to ObjectId if valid format
    const toObjectId = (id) => {
      if (mongoose.Types.ObjectId.isValid(id)) {
        return new mongoose.Types.ObjectId(id)
      }
      return id
    }

    const roomObjectId = toObjectId(roomId)
    const studentObjectId = toObjectId(studentId)

    // Get all responses for this student in this room
    const responses = await Response.find({ 
      roomId: roomObjectId, 
      studentId: studentObjectId 
    }).lean()
    
    // Debug log
    debug(`[responses] Fetched ${responses.length} responses for student ${studentId} in room ${roomId}`)
    
    // Create a map of questionId -> response for quick lookup
    // Use a helper to safely convert any ID to string
    const toIdString = (id) => {
      if (!id) return String(id)
      if (typeof id === 'string') return id
      if (id.toHexString) return id.toHexString()
      if (id._bsontype === 'ObjectId') return id.toString()
      return String(id)
    }
    
    const responseMap = {}
    responses.forEach(r => {
      const qId = toIdString(r.questionId)
      debug(`[responses] Response for questionId: ${qId}, selectedOption: ${r.selectedOption}, isCorrect: ${r.isCorrect}`)
      responseMap[qId] = r
    })

    // Get all approved questions for this room (launched to students). Cached per-room (short TTL)
    // because this list is identical for every student and the whole room hits this endpoint at once
    // when a poll ends — see getRoomQuestionsCached. Sorted newest-first (latest asked on top).
    const questions = await getRoomQuestionsCached(Question, roomObjectId)

    debug(`[responses] Found ${questions.length} questions for room ${roomId}`)

    // While the room is LIVE, the currently-active poll (room.currentQuestion) must not reveal its
    // correct answer to ANYONE — not even a student who already answered (else a dummy / second
    // account could answer randomly, read isCorrect/points, and relay it). We still return the
    // question with the student's marked answer (the frontend renders it neutrally), but strip which
    // option is correct and withhold the student's own isCorrect + pointsEarned until the poll is no
    // longer current (next launch / room end → revealed via the normal path / results snapshot).
    const activeQid = (!ended && room?.currentQuestion) ? String(room.currentQuestion) : null

    // Merge questions with response data. A remediation doc is created as a '(generating…)'
    // placeholder (status: 'approved') the instant generation starts, then flips to
    // generationStatus 'ready' once the LLM call succeeds — or 'failed'/stuck 'pending' if it
    // doesn't. ensureRemediationQuestion() already treats anything short of 'ready' as "no
    // remediation question for this one", so skip those placeholder rows here too rather than
    // leaking the literal "(generating…)" text and an empty option list to the student.
    //
    // Remediation questions are cached/shared PER PARENT QUESTION across the whole room (see
    // ensureRemediationQuestion) — one doc can serve every student who missed that question, so it
    // is NOT specific to any one student. Without the parentResp check below, every student in the
    // room would see every follow-up ever generated for anyone, including questions they answered
    // correctly (or never saw) — matches the filter resultsSnapshot.js applies for ended rooms, so
    // a student sees the same set of remediation questions whether the room is live or over.
    const questionsWithResponses = questions
      // Follow-ups are pre-generated during the session but must stay hidden until the room ends.
      .filter(q => !q.isRemediation || (ended && q.generationStatus === 'ready'))
      .map(q => {
      const qIdStr = toIdString(q._id)
      const studentResponse = responseMap[qIdStr]
      if (q.isRemediation) {
        const parentResponse = responseMap[toIdString(q.parentQuestionId)]
        if (!parentResponse || parentResponse.isCorrect) return null
      }
      const isActive = !!activeQid && qIdStr === activeQid
      // Strip which option is correct for the still-live poll, and for a remediation (follow-up)
      // question the student hasn't answered yet (e.g. remediation page closed early on a glitch)
      // — otherwise an unanswered follow-up's correct option ships in the JSON regardless of how
      // the results page renders it. Map to NEW objects — the question list is a shared cache and
      // must never be mutated (see the cache's read-only invariant).
      const hideCorrectness = isActive || (q.isRemediation && !studentResponse)
      const options = hideCorrectness
        ? q.options.map(o => (o && typeof o === 'object') ? (({ isCorrect, ...opt }) => opt)(o) : o)
        : q.options
      
      if (studentResponse) {
        debug(`[responses] Matched question ${qIdStr} with response, selectedOption: ${studentResponse.selectedOption}`)
      }
      
      return {
        _id: qIdStr,
        question: q.question,
        type: q.type,
        options,
        segmentIndex: q.segmentIndex,
        maxPoints: q.points,
        timeToAnswer: q.timeToAnswer,
        isRemediation: !!q.isRemediation,
        parentQuestionId: q.parentQuestionId ? toIdString(q.parentQuestionId) : null,
        answered: !!studentResponse,
        // Tells the frontend to render this still-live question neutrally: marked answer in blue, or
        // a "missed" tag if unanswered — no correct/incorrect until it is revealed.
        ...(isActive ? { resultPending: true } : {}),
        ...(studentResponse && {
          selectedOption: studentResponse.selectedOption,
          selectedOptions: studentResponse.selectedOptions || [studentResponse.selectedOption],
          responseTime: studentResponse.responseTime,
          // isCorrect + pointsEarned both reveal correctness → withhold for the live poll, send once past.
          ...(isActive ? {} : { isCorrect: studentResponse.isCorrect, pointsEarned: studentResponse.points })
        }),
        // Follow-up explanation: only once the student has answered it (same gate as the correct option
        // above) — the results page shows it under the follow-up. Never sent for unanswered follow-ups.
        ...(q.isRemediation && studentResponse && q.explanation ? { explanation: q.explanation } : {}),
        createdAt: q.createdAt
      }
    }).filter(Boolean)

    res.json({
      success: true,
      questions: questionsWithResponses
    })
  } catch (error) {
    console.error('Error fetching student room responses:', error)
    res.status(500).json({ success: false, error: 'Failed to fetch responses' })
  }
})

// GET /api/responses/counts/:roomId - Get per-question answer counts
router.get('/counts/:roomId', async (req, res) => {
  try {
    const mongoose = (await import('mongoose')).default
    const Response = (await import('../models/Response.js')).default
    const Room = (await import('../models/Room.js')).default
    const { roomId } = req.params

    // Authorization: only the room's OWNING teacher may read per-question counts. This endpoint is
    // used only by the teacher's room view; students receive live counts over the socket instead.
    const room = await Room.findById(roomId)
    const ownership = checkRoomOwnership(room, req.user._id)
    if (!ownership.ok) {
      return res.status(ownership.status).json({ error: ownership.error })
    }

    const toObjectId = (id) => {
      if (!id) return null
      if (typeof id === 'object' && id._bsontype === 'ObjectId') return id
      return new mongoose.Types.ObjectId(id)
    }

    // Get count per question
    const counts = await Response.aggregate([
      { $match: { roomId: toObjectId(roomId) } },
      { $group: { _id: '$questionId', count: { $sum: 1 } } }
    ])


    const countMap = {}
    counts.forEach(c => {
      countMap[c._id.toHexString()] = c.count
    })

    res.json({ success: true, counts: countMap })
  } catch (error) {
    console.error('Error fetching answer counts:', error)
    res.status(500).json({ error: 'Failed to fetch counts' })
  }
})

// POST /api/responses/leaderboard/:roomId/segment-done — the teacher's frontend calls this when a
// question pop-up closes (that segment's questions are all answered). It schedules the coalesced
// per-segment leaderboard fold (see index.js scheduleSegmentFold): after LEADERBOARD_SEGMENT_DELAY_MS
// the server folds that segment into the shared running total and broadcasts once. Owner-only.
router.post('/leaderboard/:roomId/segment-done', async (req, res) => {
  try {
    const Room = (await import('../models/Room.js')).default
    const { roomId } = req.params
    const room = await Room.findById(roomId)
    const ownership = checkRoomOwnership(room, req.user._id)
    if (!ownership.ok) return res.status(ownership.status).json({ error: ownership.error })
    req.app.get('liveUpdates')?.scheduleSegmentFold(roomId)
    res.status(202).json({ success: true })
  } catch (error) {
    console.error('segment-done error:', error)
    res.status(500).json({ error: 'Failed to schedule leaderboard update' })
  }
})

// GET /api/responses/insights/:roomId - session insights for the results page (one aggregated payload:
// totals, timeline, join curve, per-question item analysis, score distribution, segments; teachers also
// get the student×question heatmap and names). Teacher = room owner (full); student = room member (class
// aggregates only); anyone else 403.
router.get('/insights/:roomId', async (req, res) => {
  try {
    const mongoose = (await import('mongoose')).default
    const Room = (await import('../models/Room.js')).default
    const Question = (await import('../models/Question.js')).default
    const Response = (await import('../models/Response.js')).default
    const RoomMember = (await import('../models/RoomMember.js')).default
    const Transcript = (await import('../models/Transcript.js')).default
    const User = (await import('../models/User.js')).default
    const { roomId } = req.params
    if (!mongoose.Types.ObjectId.isValid(roomId)) return res.status(400).json({ error: 'Invalid room id' })
    const room = await Room.findById(roomId).lean()
    if (!room) return res.status(404).json({ error: 'Room not found' })
    // Access, same rules as the other results reads: the OWNING teacher (checkRoomOwnership) gets the
    // full payload at any time; a student only if they are a member of this room AND the room has
    // ended (the payload carries every correct option and explanation, so it must never be readable
    // while a poll could still be live). Anyone else → 403. authenticate() already runs for every
    // /api/responses route (mounted in index.js) and rejects unapproved teachers.
    const isTeacher = req.user.role === 'teacher' && checkRoomOwnership(room, req.user._id).ok
    if (!isTeacher) {
      if (req.user.role !== 'student') return res.status(403).json({ error: 'Not authorized to view this room' })
      const member = await RoomMember.findOne({ roomId, studentId: req.user._id }).lean()
      if (!member) return res.status(403).json({ error: 'Not authorized to view this room' })
      if (!room.endedAt) return res.status(403).json({ error: 'Results are available once the room has ended' })
    }

    // Ended rooms: served from the once-per-room insights cache (memory, plus Redis when connected),
    // so the end-of-session rush doesn't re-read and recompute the whole room per viewer. A miss
    // (live room, Redis down AND build failed, or a student not in the cached build) falls through
    // to the direct compute below.
    const cached = await getInsightsBody(roomId, { ended: !!room.endedAt, role: isTeacher ? 'teacher' : 'student', studentId: req.user._id, version: roomVersion(room) })
    if (cached) return res.type('json').send(cached)

    const [questions, responses, members, transcripts] = await Promise.all([
      Question.find({ roomId, isRemediation: { $ne: true } }).lean(),
      Response.find({ roomId, isRemediation: { $ne: true } }).select('questionId studentId selectedOption selectedOptions isCorrect responseTime points createdAt').lean(),
      RoomMember.find({ roomId }).select('studentId joinedAt').lean(),
      Transcript.find({ roomId }).select('segmentIndex wordCount duration').lean()
    ])
    let usersById = new Map()
    if (isTeacher) {
      const ids = [...new Set([...responses.map((r) => String(r.studentId)), ...members.map((m) => String(m.studentId))])]
      const users = await User.find({ _id: { $in: ids } }).select('name email').lean()
      usersById = new Map(users.map((u) => [String(u._id), u]))
    }
    const insights = computeInsights({ room, questions, responses, members, transcripts, usersById, forTeacher: isTeacher, studentId: isTeacher ? null : req.user._id })
    res.json({ success: true, role: isTeacher ? 'teacher' : 'student', ...insights })
  } catch (error) {
    console.error('Error computing insights:', error)
    res.status(500).json({ success: false, error: 'Failed to compute insights' })
  }
})

// GET /api/responses/leaderboard/:roomId - Get ranked leaderboard for a room
// Authorization: teacher (owner's room) sees full, students (joined room) see top 3 only
router.get('/leaderboard/:roomId', async (req, res) => {
  try {
    const Room = (await import('../models/Room.js')).default
    const RoomMember = (await import('../models/RoomMember.js')).default
    const { roomId } = req.params
    const currentUser = req.user

    // Check if teacher owns the room
    const room = await Room.findById(roomId)
    const isTeacher = room && room.teacher.toString() === currentUser._id.toString()
    
    // Check if student is a member of the room
    const isStudentMember = await RoomMember.findOne({ roomId, studentId: currentUser._id })
    
    // Deny access if neither
    if (!isTeacher && !isStudentMember) {
      return res.status(403).json({ error: 'Not authorized to view this leaderboard' })
    }

    // Ended rooms serve the ranked board from the shared results snapshot, so a stampede of
    // results-page loads all read one cached board instead of each running this full-room
    // aggregation. On any miss (live room, Redis off, cache error) this is null and we compute
    // directly below — identical result, just not cached.
    const ended = !!room?.endedAt
    let leaderboard = await resultsSnapshot.getLeaderboard(roomId, { ended })

    if (!leaderboard) {
      // Live room: serve the CACHED per-segment board (read-only, NO fold), so the board is stable
      // within a segment and changes only when a segment fold runs. The cache advances via the
      // per-segment trigger POST /leaderboard/:roomId/segment-done — not on this read. (Ended rooms
      // are served from the snapshot above; room end does a full recompute.)
      leaderboard = (await computeRankedIncremental(roomId, { fold: false })).full
    }

    // Anonymous-leaderboard settings (see anonymizeLeaderboard.js for the rule). Read from the room
    // doc so a mid-session toggle takes effect on the next read.
    const anonymous = !!room?.settings?.anonymousLeaderboard
    const anonPct = room?.settings?.anonymityPercent ?? 0
    // Only meaningful while anonymous is on: also show students the bottom-slice real names.
    const revealBottom = anonymous && !!room?.settings?.revealBottomToStudents
    const total = leaderboard.length

    // Students: top N + their own row (with ellipsis) — never the full board. Teachers: full board.
    let visibleLeaderboard = leaderboard
    let userRank = null

    if (isTeacher) {
      // Teacher sees the full board; when anonymous is ON, only the bottom anonPct% keep real names.
      visibleLeaderboard = anonymous
        ? anonymizeBoard(leaderboard, { anonymous, pct: anonPct, total, viewer: 'teacher' })
        : leaderboard
    } else if (anonymous) {
      // Anonymous mode: masked top-N (no own-row, no self-identification). When the teacher enabled
      // revealBottomToStudents, the bottom-slice real names are appended too.
      visibleLeaderboard = buildStudentBoard(leaderboard, {
        pct: anonPct, total, topN: LEADERBOARD_TOP_N, revealBottom
      })
      userRank = null
    } else {
      // Normal mode: top N + the user's own row appended if they're below the cutoff.
      const userEntry = leaderboard.find(e => e.studentId === currentUser._id.toString())
      userRank = userEntry?.rank || null

      visibleLeaderboard = leaderboard.slice(0, LEADERBOARD_TOP_N)

      // If user is beyond the top N, append their own row (the client renders it after a ••• gap)
      if (userEntry && userEntry.rank > LEADERBOARD_TOP_N) {
        // Check if user is already in the top N (shouldn't be, but safety check)
        const alreadyInTopN = visibleLeaderboard.some(e => e.studentId === userEntry.studentId)
        if (!alreadyInTopN) {
          visibleLeaderboard.push({ ...userEntry, isCurrentUser: true })
          visibleLeaderboard.sort((a, b) => a.rank - b.rank)
        }
      }
    }

    res.json({
      success: true,
      leaderboard: visibleLeaderboard,
      isTeacher,
      anonymous,
      userRank,
      totalParticipants: leaderboard.length,
      topN: LEADERBOARD_TOP_N
    })
  } catch (error) {
    console.error('Error fetching leaderboard:', error)
    res.status(500).json({ error: 'Failed to fetch leaderboard' })
  }
})

// Teacher CSV export of a room's complete results — a gradebook matrix
// (one row per student, one column per question). Reuses buildSnapshot (a single
// aggregation pass = the exact data the results page renders), so it adds no new heavy
// queries; a one-off download does not need the stampede cache. Rows are streamed.
router.get('/room/:roomId/export', async (req, res) => {
  try {
    const Room = (await import('../models/Room.js')).default
    const User = (await import('../models/User.js')).default
    const { roomId } = req.params
    const currentUser = req.user

    const room = await Room.findById(roomId).lean()
    if (!room) return res.status(404).json({ error: 'Room not found' })
    if (room.teacher.toString() !== currentUser._id.toString()) {
      return res.status(403).json({ error: 'Not authorized to export this room' })
    }

    const { leaderboard, byStudent, stats } = await resultsSnapshot.buildSnapshot(roomId)

    // Question columns in chronological order (Q1 = first asked). Every byStudent array holds the
    // same approved-question set in newest-first order, so take one and reverse.
    const anySid = Object.keys(byStudent)[0]
    const qCols = anySid ? [...byStudent[anySid]].filter((q) => !q.isRemediation).reverse() : []
    const statsByQid = new Map((stats.questionStats || []).map((q) => [q.questionId, q]))

    // Emails for the participant set — one query.
    const sids = leaderboard.map((e) => String(e.studentId))
    const users = await User.find({ _id: { $in: sids } }).select('email').lean()
    const emailById = new Map(users.map((u) => [u._id.toString(), u.email || '']))

    const esc = (v) => {
      const s = v == null ? '' : String(v)
      return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s
    }
    const row = (arr) => arr.map(esc).join(',') + '\n'

    const safeName = (room.name || 'room').replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 60)
    const date = room.endedAt ? new Date(room.endedAt).toISOString().slice(0, 10) : 'session'
    res.setHeader('Content-Type', 'text/csv; charset=utf-8')
    res.setHeader('Content-Disposition', `attachment; filename="Spandan_${safeName}_${date}.csv"`)
    res.write('\uFEFF') // UTF-8 BOM so Excel renders names, emails and the check marks correctly

    const qHeaders = qCols.map((_, i) => `Q${i + 1}`)
    res.write(row(['student', 'email', 'points', 'rank', 'correct', 'accuracy', ...qHeaders]))

    for (const e of leaderboard) {
      const byQid = new Map((byStudent[String(e.studentId)] || []).map((q) => [q._id, q]))
      const acc = e.totalAnswered ? (e.correctCount / e.totalAnswered).toFixed(2) : ''
      const cells = qCols.map((qc) => {
        const q = byQid.get(qc._id)
        return !q || !q.answered ? '' : (q.isCorrect ? '✓' : '✗')
      })
      res.write(row([
        e.studentName || '', emailById.get(String(e.studentId)) || '',
        e.totalPoints, e.rank, `${e.correctCount}/${e.totalAnswered}`, acc, ...cells
      ]))
    }

    // Question legend so Q1..Qn are identifiable.
    res.write('\n')
    res.write(row(['Question', 'Text', 'Type', 'Responses', 'Correct %']))
    qCols.forEach((qc, i) => {
      const s = statsByQid.get(qc._id)
      const pct = s && s.totalResponses ? Math.round((s.correctCount / s.totalResponses) * 100) + '%' : ''
      res.write(row([`Q${i + 1}`, qc.question, qc.type, s ? s.totalResponses : '', pct]))
    })
    res.end()
  } catch (error) {
    console.error('CSV export error:', error)
    if (!res.headersSent) res.status(500).json({ error: 'Failed to export results' })
    else res.end()
  }
})

export default router
