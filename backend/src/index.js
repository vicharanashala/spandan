import express from 'express'
import cors from 'cors'
import helmet from 'helmet'
import rateLimit from 'express-rate-limit'
import { createServer } from 'http'
import { Server } from 'socket.io'
import jwt from 'jsonwebtoken'
import dotenv from 'dotenv'
import mongoose from 'mongoose'
import { createAdapter } from '@socket.io/redis-adapter'
import { FailoverStore } from './middleware/rateLimitStore.js'
// isRedisReady (configured AND connected) guards the per-request Redis calls below: a disconnected
// client queues commands, which would hang an answer submit until Redis returns.
import { initRedis, isRedisReady } from './config/redis.js'
import { canJoinRoom } from './services/roomJoinAuthz.js'
import { checkRoomHost } from './utils/roomOwnership.js'
import { registerHostSync, sendCaptureState, hostsChannel, dropIdentity } from './services/hostSync.js'
import { getJwtSecret, assertJwtSecret } from './config/jwtSecret.js'
import { rejectOperatorKeys } from './middleware/noOperators.js'
import { computeRanked } from './services/leaderboardAgg.js'
import { computeRankedIncremental, invalidateLeaderboardCache } from './services/leaderboardCache.js'
import { buildStudentBoard } from './services/anonymizeLeaderboard.js'

// Import routes
import authRoutes from './routes/auth.js'
import roomRoutes from './routes/rooms.js'
import questionBankRoutes from './routes/questionBank.js'
import cohostRoutes from './routes/cohost.js'
import notificationRoutes from './routes/notifications.js'
import { startBankEvents } from './services/questionBankService.js'
import questionRoutes from './routes/questions.js'
import transcriptionRoutes from './routes/transcription.js'
import transcriptRoutes from './routes/transcripts.js'
import responseRoutes from './routes/responses.js'
import researchRoutes from './routes/research.js'
import adminRoutes from './routes/admin.js'

// Import models for reference
import './models/index.js'

dotenv.config()
// Refuse to start without a real login-token secret (see config/jwtSecret.js).
assertJwtSecret()

const BASE_PATH = process.env.BASE_PATH || ''
const CORS_ORIGINS = (process.env.CORS_ORIGINS || 'http://localhost:5173,http://localhost:3001').split(',').map(s => s.trim())

// Request timeout middleware - defined BEFORE use due to hoisting
const requestTimeout = (req, res, next) => {
  // Question generation calls an LLM synchronously; for long transcripts (e.g. a
  // 10- or 30-minute session) that can take minutes, so those routes get a much
  // longer timeout. Everything else keeps the tight 30s cap.
  const isGeneration = req.path.startsWith('/api/questions/generate')
  const timeoutMs = isGeneration ? 300000 : 30000 // 5 min for generation, 30s otherwise

  req.setTimeout(timeoutMs, () => {
    if (!res.headersSent) {
      res.status(504).json({ error: 'Request timeout', message: 'The request took too long to process' })
    }
  })

  // Also set server-side timeout for the response
  res.setTimeout(timeoutMs, () => {
    if (!res.headersSent) {
      res.status(504).json({ error: 'Response timeout', message: 'The response took too long to generate' })
    }
  })

  next()
}

const app = express()
const httpServer = createServer(app)

// A rejected promise nobody awaits (e.g. a socket handler hit with a malformed payload) must not take
// the whole API down; Node's default is to exit the process. Log it and keep serving.
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection:', reason)
})
const io = new Server(httpServer, {
  cors: {
    origin: (origin, callback) => {
      // Allow requests with no origin (mobile apps, curl, Socket.IO polling)
      if (!origin) return callback(null, true)
      // Allow if origin is in the explicit CORS_ORIGINS list
      if (CORS_ORIGINS.includes(origin)) return callback(null, true)
      // Allow any localhost origin (covers localhost:5173, :8080, :3001, etc.)
      if (origin.startsWith('http://localhost:') || origin.startsWith('http://127.0.0.1:')) {
        return callback(null, true)
      }
      callback(new Error('Not allowed by CORS'))
    },
    methods: ['GET', 'POST'],
    credentials: true
  }
})

// Phase 2A — connect Redis (optional). When enabled, the socket.io adapter makes
// io.to(room).emit() reach clients on ALL instances, so the app can run behind a load
// balancer. Top-level await (ESM entry module) so setup below can branch on redis.enabled.
const redis = await initRedis()
const INSTANCE_ID = String(process.pid)
if (redis.enabled) {
  io.adapter(createAdapter(redis.pubClient, redis.subClient))
  console.log('[socket.io] Redis adapter attached (instance ' + INSTANCE_ID + ')')
}

// Make io accessible to routes
app.set('io', io)

// --- Live answer-counts + DEFERRED (quiet-debounce) leaderboard broadcasts (Phase 1 + 2A) ---
// A live question can draw ~1000 answers in seconds. We split the room's live signal in two so
// the expensive part stays OUT of the answer burst (which otherwise saturates the event loop and
// starves the next question's broadcast — the root cause of the missed-poll incident):
//  (1) Answer COUNTS — the teacher needs the live "X answered / total" badge to decide when to
//      close a poll. Cheap (one count-only aggregation), so it stays LIVE on a short throttle,
//      coalesced across a burst (multi-instance: SET-NX so only one instance emits per window).
//  (2) Ranked LEADERBOARD — expensive (per-student aggregation + name resolution) and nobody
//      studies it mid-burst, so it is recomputed once per SEGMENT: the teacher's frontend calls
//      POST /responses/leaderboard/:roomId/segment-done when a question pop-up closes (that segment's
//      questions are all answered), and after a short coalesced delay (LEADERBOARD_SEGMENT_DELAY_MS,
//      to absorb late stragglers) we fold ONLY that segment's answers into a shared running total
//      (computeRankedIncremental) and broadcast once — never re-summing the whole room. The REST GET
//      /leaderboard read serves that same cached board (fold:false), so the board is stable within a
//      segment. A forced FULL recompute at room end produces the authoritative final board.
//      Scoring is UNAFFECTED — points are computed + saved per-response; Mongo stays authoritative.
const LIVE_THROTTLE_MS = Number(process.env.LIVE_UPDATE_THROTTLE_MS) || 1500
const LEADERBOARD_SEGMENT_DELAY_MS = Number(process.env.LEADERBOARD_SEGMENT_DELAY_MS) || 15000
// How many ranks are broadcast PUBLICLY to every student. Students below this cutoff receive only
// their own row privately (see broadcastLeaderboard). Configurable; defaults to the classic top 10.
const LEADERBOARD_TOP_N = Number(process.env.LEADERBOARD_TOP_N) || 10
// Rank cache ("rank on submit") must outlive a whole segment window (answering + review + delay).
const RANK_CACHE_TTL_S = Number(process.env.LEADERBOARD_RANK_TTL_S) || 1800
const roomLive = new Map() // roomId(str) -> { countsTimer, segmentFoldTimer, roomCode, rankByStudent, total }

function getRoomState(id) {
  let s = roomLive.get(id)
  if (!s) { s = { countsTimer: null, segmentFoldTimer: null, roomCode: null, rankByStudent: new Map(), total: 0 }; roomLive.set(id, s) }
  return s
}

async function resolveRoomCode(roomId) {
  const s = getRoomState(String(roomId))
  if (s.roomCode) return s.roomCode
  const Room = (await import('./models/Room.js')).default
  const room = await Room.findById(roomId).select('code').lean()
  s.roomCode = room?.code || null
  return s.roomCode
}

// (1) Live answer counts — cheap count-only aggregation, throttled/coalesced per window.
async function broadcastCounts(roomId) {
  try {
    const Response = (await import('./models/Response.js')).default
    const roomObjId = new mongoose.Types.ObjectId(roomId)
    const countAgg = await Response.aggregate([
      { $match: { roomId: roomObjId } },
      { $group: { _id: '$questionId', count: { $sum: 1 } } }
    ])
    const counts = {}
    countAgg.forEach(c => { counts[c._id.toString()] = c.count })
    const roomCode = await resolveRoomCode(roomId)
    if (roomCode) io.to(roomCode).emit('counts:updated', { counts })
  } catch (err) {
    console.error('broadcastCounts error:', err.message)
  }
}

async function scheduleCountsBroadcast(roomId) {
  const id = String(roomId)
  if (isRedisReady()) {
    try {
      const won = await redis.client.set(`live:cnt:sched:${id}`, INSTANCE_ID, { NX: true, PX: LIVE_THROTTLE_MS })
      if (won === 'OK') setTimeout(() => broadcastCounts(id), LIVE_THROTTLE_MS)
    } catch (e) {
      setTimeout(() => broadcastCounts(id), LIVE_THROTTLE_MS)
    }
    return
  }
  const s = getRoomState(id)
  if (s.countsTimer) return // already scheduled; the trailing run picks up the latest DB state
  s.countsTimer = setTimeout(() => { const st = roomLive.get(id); if (st) st.countsTimer = null; broadcastCounts(id) }, LIVE_THROTTLE_MS)
}

// (2) Ranked leaderboard — name resolution + rank cache + emit. `incremental` selects the shared
// running-total fold (per-segment, cheap); the default full recompute is used at room end.
async function broadcastLeaderboard(roomId, { incremental = false } = {}) {
  try {
    const Response = (await import('./models/Response.js')).default
    const roomObjId = new mongoose.Types.ObjectId(roomId)

    // Ranked board comes from the shared helper (single source of truth); the per-question answer
    // counts stay here (live-only concern). Both run in one round-trip via Promise.all.
    const compute = incremental ? computeRankedIncremental : computeRanked
    const [{ full, rankByStudent }, countAgg] = await Promise.all([
      compute(roomId),
      Response.aggregate([
        { $match: { roomId: roomObjId } },
        { $group: { _id: '$questionId', count: { $sum: 1 } } }
      ])
    ])

    const counts = {}
    countAgg.forEach(c => { counts[c._id.toString()] = c.count })

    const roomCode = await resolveRoomCode(roomId)

    // Anonymous-leaderboard settings, read fresh each fold so a mid-session toggle takes effect on the
    // next per-segment broadcast. See anonymizeLeaderboard.js for the rule.
    const RoomModel = (await import('./models/Room.js')).default
    const anonDoc = await RoomModel.findById(roomId)
      .select('settings.anonymousLeaderboard settings.anonymityPercent settings.revealBottomToStudents settings.showOwnPositionToStudents').lean()
    const anonymous = !!anonDoc?.settings?.anonymousLeaderboard
    const anonPct = anonDoc?.settings?.anonymityPercent ?? 0
    const revealBottom = anonymous && !!anonDoc?.settings?.revealBottomToStudents
    // Anonymous board, but each student may see their own position (teacher setting)
    const showOwn = anonymous && !!anonDoc?.settings?.showOwnPositionToStudents
    const hideSelf = anonymous && !showOwn

    // Cache ranks for "rank on submit" (refreshed only when the board settles — Option A). We also
    // stash the anonymous flag (as of this fold) so "rank on submit" can withhold a student's own rank
    // in anonymous mode — otherwise a student could read their position from the POST /responses reply
    // even though the leaderboard hides it. Same refresh cadence as the board, so it tracks a
    // mid-session toggle at the next fold, consistently across instances (shared Redis hash).
    if (isRedisReady()) {
      try {
        const flat = { _total: String(full.length), _anon: hideSelf ? '1' : '0' }
        rankByStudent.forEach((rank, sid) => { flat[sid] = String(rank) })
        const key = `live:ranks:${roomId}`
        await redis.client.del(key)
        await redis.client.hSet(key, flat)
        await redis.client.expire(key, RANK_CACHE_TTL_S)
      } catch (e) { /* non-fatal: rank-on-submit just returns null */ }
    } else {
      const s = getRoomState(String(roomId))
      s.rankByStudent = rankByStudent
      s.total = full.length
      s.anon = hideSelf
    }

    if (roomCode) {
      // Private push, sent BEFORE the public board (so a page that places the own row inside the board never
      // pairs the new board with last segment's row): each student ranked BELOW the public cutoff gets ONLY
      // their own row, on their personal channel — so no student's browser ever receives the full ranking. Students inside
      // the top N are already in the public payload, so they need no personal push. Runs once per
      // segment; an emit to an offline user-room is a cheap no-op.
      // Anonymous mode: SKIPPED (a student must not be able to locate their own rank), unless the teacher
      // lets students see their own position: then EVERY student gets their own row (the public rows are
      // masked, so a top-N student also needs it to find themselves).
      if (!hideSelf) {
        for (const e of full) {
          if (e.rank > LEADERBOARD_TOP_N || showOwn) {
            io.to('user:' + e.studentId).emit('leaderboard:you', {
              rank: e.rank,
              studentId: e.studentId,
              studentName: e.studentName,
              totalPoints: e.totalPoints,
              correctCount: e.correctCount,
              totalAnswered: e.totalAnswered,
              totalParticipants: full.length,
              roomId: String(roomId) // the student's page ignores another room's row
            })
          }
        }
      }
      // Public room push: the top N only (safe for every student to see) + the aggregate count. When
      // anonymous is ON, every public row is masked to 'Anonymous #<rank>' (student viewer) BEFORE it
      // leaves the server. anonymizeBoard returns NEW objects, so the shared cached `full` is untouched.
      const publicBoard = full.slice(0, LEADERBOARD_TOP_N)
      io.to(roomCode).emit('leaderboard:updated', {
        leaderboard: anonymous
          ? buildStudentBoard(full, { pct: anonPct, total: full.length, topN: LEADERBOARD_TOP_N, revealBottom })
          : publicBoard,
        totalParticipants: full.length,
        topN: LEADERBOARD_TOP_N,
        anonymous,
        showOwn,
        counts
      })
    }
  } catch (err) {
    console.error('broadcastLeaderboard error:', err.message)
  }
}

// Segment-triggered leaderboard. The teacher's frontend calls POST /responses/leaderboard/:roomId/
// segment-done when a question pop-up closes (that segment's questions are all answered); that route
// calls this. We coalesce a short delay so a second segment closing quickly folds together and to
// absorb late stragglers, then fold ONLY that segment's answers into the shared running total and
// broadcast once (the per-segment socket push students consume). The 15s timer is per-instance.
// If the popup closes while a poll is still running (possible in Question Bank mode, where the teacher
// closes the bank popup when they choose), the fold also waits for that poll's timer to end, so its
// answers are not left out of the board until room end.
function scheduleSegmentFold(roomId) {
  const id = String(roomId)
  const s = getRoomState(id)
  if (s.segmentFoldTimer) clearTimeout(s.segmentFoldTimer) // coalesce — a new segment resets the window
  s.segmentFoldTimer = null
  const token = (s.segmentFoldToken || 0) + 1
  s.segmentFoldToken = token
  pollRemainingMs(id).then((remaining) => {
    if (s.segmentFoldToken !== token) return // a newer call (or the room-end refresh) took over
    s.segmentFoldTimer = setTimeout(() => {
      const st = roomLive.get(id); if (st) st.segmentFoldTimer = null
      broadcastLeaderboard(id, { incremental: true })
    }, remaining + LEADERBOARD_SEGMENT_DELAY_MS)
  })
}

// When the room's live poll stops taking answers: set on every launch (new_question) from the question's
// own timer. Shared through Redis because the launch socket and the segment-done request can reach
// different backend instances.
const pollEndsAtLocal = new Map() // roomId -> ms epoch (no-Redis fallback)
async function recordPollEnd(roomId, timeToAnswerSec) {
  const id = String(roomId)
  const secs = Number(timeToAnswerSec)
  const endsAt = Date.now() + (Number.isFinite(secs) && secs > 0 ? Math.min(secs, 600) * 1000 : 0)
  pollEndsAtLocal.set(id, endsAt)
  if (isRedisReady()) {
    try { await redis.client.set(`live:pollEnds:${id}`, String(endsAt), { PX: 15 * 60 * 1000 }) } catch { /* local value stands */ }
  }
}
async function pollRemainingMs(id) {
  let endsAt = pollEndsAtLocal.get(id) || 0
  if (isRedisReady()) {
    try { endsAt = Math.max(endsAt, Number(await redis.client.get(`live:pollEnds:${id}`)) || 0) } catch { /* use local */ }
  }
  return Math.max(0, endsAt - Date.now())
}

// Force a FULL (non-incremental) recompute + broadcast and drop the incremental cache, so the board
// at room end is authoritative and reconciles any straggler that landed after a segment fold.
async function refreshLeaderboardNow(roomId) {
  const id = String(roomId)
  const s = roomLive.get(id)
  if (s) s.segmentFoldToken = (s.segmentFoldToken || 0) + 1 // cancels a fold still waiting for its poll to end
  if (s?.segmentFoldTimer) { clearTimeout(s.segmentFoldTimer); s.segmentFoldTimer = null }
  try { await invalidateLeaderboardCache(id) } catch (e) { /* non-fatal */ }
  await broadcastLeaderboard(id) // full recompute
}

// Last-computed rank for a student ("rank on submit"); refreshed when the board settles, so it
// may lag during an active burst (Option A — the student still gets their points immediately).
async function getCachedStudentRank(roomId, studentId) {
  const id = String(roomId)
  if (isRedisReady()) {
    try {
      const [rank, total, anon] = await redis.client.hmGet(`live:ranks:${id}`, [String(studentId), '_total', '_anon'])
      const totalParticipants = total != null ? Number(total) : null
      // Anonymous mode: withhold the student's own position (they must not be able to locate themselves).
      if (anon === '1') return { rank: null, totalParticipants }
      return { rank: rank != null ? Number(rank) : null, totalParticipants }
    } catch (e) {
      return { rank: null, totalParticipants: null }
    }
  }
  const state = roomLive.get(id)
  if (!state) return { rank: null, totalParticipants: null }
  if (state.anon) return { rank: null, totalParticipants: state.total ?? null }
  return { rank: state.rankByStudent?.get(String(studentId)) ?? null, totalParticipants: state.total ?? null }
}

app.set('liveUpdates', {
  scheduleCounts: scheduleCountsBroadcast,
  scheduleSegmentFold, // triggered by the REST POST /responses/leaderboard/:roomId/segment-done
  refreshLeaderboardNow,
  getRank: getCachedStudentRank
})

// Trust proxy (for rate limiting behind nginx)
app.set('trust proxy', 1)

// Rate limiting — shared across instances via Redis when enabled, else per-process memory.
// A shared store is required for multi-instance so limits are global, not N-times looser.
// FailoverStore counts in memory while Redis is down, so a Redis outage can't hang every request.
const rlStore = (prefix) => redis.enabled
  ? new FailoverStore({ prefix, client: redis.client })
  : undefined

const apiLimiter = rateLimit({
  store: rlStore('rl:api:'),
  windowMs: 15 * 60 * 1000, // 15 minutes
  // Note: hundreds of students at a live event usually share ONE public IP (venue/campus NAT),
  // so this per-IP limit is effectively shared across the whole room. Sized for that.
  max: 50000, // limit each IP to 50000 requests per windowMs (shared across a NATed classroom)
  message: { error: 'Too many requests, please try again later' }
})

const authLimiter = rateLimit({
  store: rlStore('rl:auth:'),
  windowMs: 60 * 60 * 1000, // 1 hour
  // Only count FAILED auth attempts: 700 students behind one NAT share this bucket, so counting
  // successful logins would trip a 429 mid-event (seen at ~250 logins). Failures still throttle brute-force.
  skipSuccessfulRequests: true,
  max: 5000, // limit each IP to 5000 FAILED auth attempts per hour (brute-force backstop)
  message: { error: 'Too many authentication attempts, please try again later' }
})

const responseLimiter = rateLimit({
  store: rlStore('rl:resp:'),
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 5000, // limit each IP to 5000 response submissions per windowMs (high limit for live quizzes)
  message: { error: 'Too many response submissions, please try again later' }
})

// AI question generation: per TEACHER (not per IP), so one account can't run up the LLM bill or flood
// the 2-slot generation queue that every live room shares. In real sessions a teacher has generated at
// most ~10 batches in an hour (Dec 2026), so 60/hour leaves wide headroom. Applied inside
// routes/questions.js after authentication (needs req.user).
const generateLimiter = rateLimit({
  store: rlStore('rl:gen:'),
  windowMs: 60 * 60 * 1000, // 1 hour
  max: 60,
  keyGenerator: (req) => 'user:' + String(req.user?._id || req.ip),
  message: { success: false, error: 'Too many question generations in the last hour, please try again later' }
})
app.set('generateLimiter', generateLimiter)

// Co-host link/code lookups: per TEACHER, so an 8-character code cannot be brute-forced (32^8 codes, at most
// 30 tries per 15 minutes per account). A real teacher opens a link or types a code a handful of times.
const cohostLimiter = rateLimit({
  store: rlStore('rl:cohost:'),
  windowMs: 15 * 60 * 1000,
  max: 30,
  keyGenerator: (req) => 'user:' + String(req.user?._id || req.ip),
  message: { error: 'Too many co-host attempts, please try again later' }
})
app.set('cohostLimiter', cohostLimiter)

const leaderboardLimiter = rateLimit({
  store: rlStore('rl:lb:'),
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 10000, // very high limit for leaderboard reads (refreshes on every points update during live sessions)
  message: { error: 'Too many requests, please try again later' }
})

const otpLimiter = rateLimit({
  store: rlStore('rl:otp:'),
  windowMs: 60 * 60 * 1000, // 1 hour
  // Registration-code sends trigger real emails, so this endpoint gets a tighter per-IP cap than the
  // general auth limiter to prevent email-bombing. Legit sign-ups are rare per IP; the finer control
  // (60s resend cooldown + 5-send cap) is per-email in otpService. Sized to still tolerate a shared NAT
  // (a campus behind one IP), so the default is well above 100. Override via OTP_LIMIT_PER_HOUR in .env.
  max: Number(process.env.OTP_LIMIT_PER_HOUR) || 500, // sends per IP per hour
  message: { error: 'Too many verification requests, please try again later' }
})

// Middleware
app.use(helmet())
app.use(cors({
  origin: process.env.FRONTEND_URL || 'http://localhost:5173',
  credentials: true
}))
app.use(express.json({ limit: '10mb' }))
app.use('/api/', rejectOperatorKeys) // no $-keys in body/query (NoSQL operator injection)
app.use('/api/', apiLimiter)           // general /api/ routes
app.use('/api/auth/', authLimiter)     // auth routes
app.use('/api/auth/register/send-otp', otpLimiter)  // stricter cap on the email-sending step
app.use('/api/responses/', responseLimiter)  // response submission routes
app.use('/api/responses/leaderboard/', leaderboardLimiter)  // leaderboard routes (high limit for live sessions)

// Apply timeout middleware before routes
app.use(requestTimeout)

// API Routes
app.use('/api/auth', authRoutes)
app.use('/api/rooms/:id/bank', questionBankRoutes)
app.use('/api/cohost', cohostRoutes)
app.use('/api/notifications', notificationRoutes)
app.use('/api/rooms', roomRoutes)
app.use('/api/questions', questionRoutes)
app.use('/api/transcription', transcriptionRoutes)
app.use('/api/transcripts', transcriptRoutes)
app.use('/api/responses', responseRoutes)
app.use('/api/research', researchRoutes)
app.use('/api/admin', adminRoutes)

// Health check
app.get('/api/health', (req, res) => {
  res.json({ 
    status: 'ok', 
    version: '0.5.0',
    timestamp: new Date().toISOString(),
    mongodb: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected'
  })
})

// Socket.IO connection handling
const connectedUsers = new Map() // socket.id -> userId


// Phase 2B — resolve identity for a socket from a JWT and attach it to socket.data, so every
// handler trusts SERVER-derived identity (userId/role) instead of client-supplied fields.
// Throws on an invalid/expired token.
async function authenticateSocket(socket, token) {
  const decoded = jwt.verify(token, getJwtSecret())
  const User = (await import('./models/User.js')).default
  const u = await User.findById(decoded.userId).select('role termsVersion name teacherApprovalStatus').lean()
  // Same Terms of Use gate as HTTP authenticate(): an account that has not accepted the current terms
  // stays unauthenticated (cannot join rooms or receive polls) until it accepts and re-authenticates.
  const { hasAcceptedCurrentTerms } = await import('./config/terms.js')
  // Same connection, different account (another account signed in in this browser): start clean, so the
  // previous user's private, hosts and room channels never deliver to the new one.
  const prevUserId = socket.data?.userId
  if (prevUserId && String(prevUserId) !== String(decoded.userId)) dropIdentity(io, socket, { allRooms: true })
  if (u && !hasAcceptedCurrentTerms(u)) {
    if (prevUserId) dropIdentity(io, socket)
    socket.data.userId = null
    socket.data.role = null
    connectedUsers.delete(socket.id)
    const e = new Error('Terms not accepted')
    e.code = 'TERMS_REQUIRED'
    throw e
  }
  socket.data.userId = decoded.userId
  socket.data.role = u?.role || null
  // Teachers act as hosts only while approved (an admin revoking approval also disconnects their sockets)
  socket.data.approved = u?.role !== 'teacher' || u?.teacherApprovalStatus === 'approved'
  if (!socket.data.approved && prevUserId) dropIdentity(io, socket) // same account re-authenticated without approval
  socket.data.userName = u?.name || '' // shown to the other hosts ("Capturing: <name>")
  socket.data.tokenExp = decoded.exp || null // seconds since epoch; used to enforce freshness below
  connectedUsers.set(socket.id, decoded.userId)
  // Private per-user channel from sign-in on (notifications reach the bell on any page, not only in a room)
  socket.join('user:' + decoded.userId)
  return socket.data
}

// jwt.verify only runs at (re)connect, so a long-lived socket can outlive its token: its cached
// socket.data.userId then becomes stale. These helpers enforce token freshness on the socket anyway.
// room:join refuses an expired socket, and a timer proactively de-authenticates it AT expiry so a
// student who is only PASSIVELY receiving polls is still told to re-login (the client turns the
// `expired` signal into a graceful sign-out) instead of lingering "in the room but unable to answer".
function socketTokenExpired(socket) {
  const exp = socket.data?.tokenExp
  return typeof exp === 'number' && exp * 1000 <= Date.now()
}

function deauthenticateSocket(socket) {
  dropIdentity(io, socket) // leave the private + hosts channels, free a held capture
  socket.data.userId = null
  socket.data.role = null
  connectedUsers.delete(socket.id)
  socket.emit('authenticated', { success: false, error: 'Token expired', expired: true })
}

function scheduleSocketExpiry(socket) {
  if (socket.data?._expiryTimer) { clearTimeout(socket.data._expiryTimer); socket.data._expiryTimer = null }
  const exp = socket.data?.tokenExp
  if (typeof exp !== 'number') return
  const ms = exp * 1000 - Date.now()
  if (ms <= 0) { deauthenticateSocket(socket); return }
  // setTimeout overflows past ~24.8 days; clamp and, if we hit the clamp before the real expiry,
  // reschedule for the remainder (harmless — real sockets never live that long anyway).
  socket.data._expiryTimer = setTimeout(() => {
    if (socketTokenExpired(socket)) deauthenticateSocket(socket)
    else scheduleSocketExpiry(socket)
  }, Math.min(ms, 2_147_000_000))
}

// Teacher-only + room-ownership guard for privileged events (question:start/end, new_question).
// Returns the room doc when the socket is the room's teacher-owner, else null. Returning the room
// (not just a bool) lets callers use room._id (e.g. to mark the current question) without re-looking
// it up; truthiness of the result is still a valid owner check.
// Ring class (Question Bank) rate limit: one ring per room per RING_COOLDOWN_MS, across instances.
const RING_COOLDOWN_MS = 10000
const lastRingLocal = new Map() // roomId -> ms epoch (no-Redis fallback)
async function claimRing(roomId) {
  if (isRedisReady()) {
    try { return (await redis.client.set(`live:ring:${roomId}`, '1', { NX: true, PX: RING_COOLDOWN_MS })) === 'OK' } catch { /* fall back */ }
  }
  const last = lastRingLocal.get(roomId) || 0
  if (Date.now() - last < RING_COOLDOWN_MS) return false
  lastRingLocal.set(roomId, Date.now())
  return true
}

// The room, if this socket's teacher hosts it (owner, or a co-host while the room is live); else null.
// Teacher approval, re-read at most every 10 s per user on this instance (an admin can revoke it at any time;
// the revoke also disconnects the user's sockets cluster-wide, this covers a missed disconnect).
const approvalCache = new Map() // userId -> { ok, at }
async function stillApproved(userId) {
  const hit = approvalCache.get(String(userId))
  if (hit && Date.now() - hit.at < 10000) return hit.ok
  const User = (await import('./models/User.js')).default
  const u = await User.findById(userId).select('role teacherApprovalStatus').lean()
  const ok = !!u && u.role === 'teacher' && u.teacherApprovalStatus === 'approved'
  if (approvalCache.size > 5000) approvalCache.clear()
  approvalCache.set(String(userId), { ok, at: Date.now() })
  return ok
}

async function verifyRoomHost(socket, roomCode) {
  if (socket.data?.role !== 'teacher' || !roomCode) return null
  try {
    if (!socket.data.approved || !(await stillApproved(socket.data.userId))) {
      if (socket.data.approved) { socket.data.approved = false; dropIdentity(io, socket, { allRooms: true }) } // revoked: leave every channel
      return null
    }
    const Room = (await import('./models/Room.js')).default
    const room = await Room.findByCode(roomCode)
    return (room && checkRoomHost(room, socket.data.userId, { write: true }).ok) ? room : null
  } catch {
    return null
  }
}

// Video mode: the teacher periodically broadcasts their current playback position. Students use it as
// the forward-seek ceiling so a late-joiner / page reload can catch up to where the class is (instead
// of being stuck at 0), while still never seeking past the teacher. Cached so a fresh join gets it
// immediately without waiting for the next broadcast tick.
const videoProgress = new Map() // roomCode -> { time }
const videoPaused = new Map() // roomCode -> true while the teacher's question popup is open (students hold their video paused)

// Mark which question is CURRENTLY LIVE for a room. Set on every launch and NEVER cleared: the read
// endpoints withhold the correct answer of `currentQuestion` from students while it is live, and it
// stays the current one until the NEXT launch overwrites it (or the room ends). This is the only
// desync-safe "poll is live" signal — a per-student/teacher timer can't be, since each student runs
// their own answering window. Fire-and-forget.
async function setLiveQuestion(roomId, questionId) {
  try {
    const Room = (await import('./models/Room.js')).default
    const Question = (await import('./models/Question.js')).default
    const GRACE = Number(process.env.POLL_RESPONSE_GRACE_MS) || 10000
    // Close the OUTGOING poll (the one leaving the live slot) to new responses, GRACE ms from now.
    // The grace covers in-flight/late submits; once it passes, POST /responses refuses that poll, so
    // a bot can no longer back-fill answers to polls that have already moved on. (The last poll of a
    // session is never superseded, so it stays open until the room ends — see the POST guard.)
    const room = await Room.findById(roomId).select('currentQuestion settings.scoringCorrectnessPercent')
    const outgoing = room?.currentQuestion
    if (outgoing && String(outgoing) !== String(questionId)) {
      await Question.updateOne({ _id: outgoing }, { $set: { closeAt: new Date(Date.now() + GRACE) } })
    }
    // The incoming poll is now live — clear any stale closeAt (e.g. if it is being re-launched).
    await Question.updateOne({ _id: questionId }, { $set: { closeAt: null } })
    await Room.updateOne({ _id: roomId }, { currentQuestion: questionId })
    // Refresh the shared room-live cache so POST /responses can check the live poll without a Mongo
    // read per submit (see services/roomLiveCache.js). Launch is the sole writer of this value.
    const { setRoomLive } = await import('./services/roomLiveCache.js')
    await setRoomLive(roomId, questionId, room?.settings?.scoringCorrectnessPercent)
  } catch { /* non-fatal */ }
}

// Remove answer-revealing fields (which option is correct, and the explanation) from a question
// before it is broadcast to STUDENTS on launch. Students receive this over the socket, so leaving
// the answer in it lets them read `isCorrect` straight from the browser's WS frames. Removing it
// breaks nothing: the teacher renders from its own local copy, scoring is computed server-side from
// the submitted option index, and the answer is revealed afterwards through the results path. Option
// order/count are preserved (students submit answers by index).
function sanitizeQuestionForStudents(q) {
  if (!q || typeof q !== 'object') return q
  const { explanation, ...rest } = q
  if (Array.isArray(rest.options)) {
    rest.options = rest.options.map(o =>
      (o && typeof o === 'object') ? (({ isCorrect, ...opt }) => opt)(o) : o
    )
  }
  return rest
}

// Authenticate at connection time from the handshake token (client already sends auth:{token}),
// so socket.data is populated BEFORE any event fires (no race). Unauthenticated sockets may still
// connect, but privileged handlers reject them.
io.use(async (socket, next) => {
  const token = socket.handshake?.auth?.token
  if (token) {
    try { await authenticateSocket(socket, token) } catch { /* leave unauthenticated */ }
  }
  next()
})

io.on('connection', (socket) => {
  console.log('Client connected:', socket.id)
  // Arm the proactive de-auth for a handshake-authenticated socket (io.use already ran authenticateSocket).
  scheduleSocketExpiry(socket)
  // Co-hosts: capture lock, mirrored transcript, shared review popups (services/hostSync.js).
  registerHostSync(io, socket, { verifyRoomHost, nameOf: async (s) => s.data?.userName || 'A host' })

  // Re-authenticate on demand (also covers clients that auth via this event, not the handshake).
  socket.on('authenticate', async (data) => {
    try {
      if (!data?.token) {
        socket.emit('authenticated', { success: false, error: 'No token provided' })
        return
      }
      await authenticateSocket(socket, data.token)
      scheduleSocketExpiry(socket) // re-arm for the new token's expiry
      socket.emit('authenticated', { success: true })
    } catch (error) {
      // A failed re-authentication must not keep the previous identity and its private / host channels
      if (socket.data?.userId) {
        dropIdentity(io, socket)
        socket.data.userId = null
        socket.data.role = null
        socket.data.approved = false
        connectedUsers.delete(socket.id)
      }
      if (error.name === 'TokenExpiredError') {
        socket.emit('authenticated', { success: false, error: 'Token expired', expired: true })
      } else if (error.code === 'TERMS_REQUIRED') {
        socket.emit('authenticated', { success: false, error: 'Terms not accepted', termsRequired: true })
      } else {
        socket.emit('authenticated', { success: false, error: 'Invalid token' })
      }
    }
  })

  // Join room — identity is taken from the AUTHENTICATED socket, not the client payload
  // (so a client can't join/register as another user).
  // Payloads come straight from the client: never destructure them in the parameter list (an empty
  // or null payload would throw) and only accept a string room code.
  socket.on('room:join', async (data) => {
    const roomCode = typeof data?.roomCode === 'string' ? data.roomCode : null
    const userId = socket.data?.userId
    const role = socket.data?.role
    if (!userId) { socket.emit('room:error', { error: 'Not authenticated' }); return }
    // Token this socket authenticated with has since lapsed — refuse the join and tell the client to
    // re-login rather than trusting the userId cached at connect time.
    if (socketTokenExpired(socket)) {
      deauthenticateSocket(socket)
      socket.emit('room:error', { error: 'Session expired' })
      return
    }
    if (!roomCode) return
    try {
      const Room = (await import('./models/Room.js')).default
      const RoomMember = (await import('./models/RoomMember.js')).default

      // Authorize BEFORE subscribing to the room channel: resolve the room and check that this
      // caller is allowed in (teacher must own it; student may join an active room by code).
      const room = await Room.findByCode(roomCode)
      const decision = role === 'teacher' && !socket.data?.approved
        ? { ok: false, error: 'Approval pending' }
        : canJoinRoom({ role, userId, room })
      if (!decision.ok) {
        // A student coming back to a room that ended while they were offline (their reconnect re-joins
        // automatically) missed the one-time 'room:ended'. Send it to this socket now, so their page moves
        // to the results like everyone else's. Only for students who were in the room.
        if (role === 'student' && room?.endedAt && await RoomMember.exists({ roomId: room._id, studentId: userId })) {
          socket.emit('room:ended', { roomId: room._id, endedAt: room.endedAt })
        }
        socket.emit('room:error', { error: decision.error })
        return
      }

      // Students are enrolled on join (join-by-code model); teachers are not added to RoomMember.
      if (role === 'student') {
        await RoomMember.findOneAndUpdate(
          { roomId: room._id, studentId: userId },
          { roomId: room._id, studentId: userId, joinedAt: new Date() },
          { upsert: true, new: true }
        )
      }

      // The socket may have switched account, expired or been de-authenticated while the lookups above ran:
      // never join (or re-join) channels for an identity the socket no longer has.
      const stillSame = () => String(socket.data?.userId) === String(userId) && socket.data?.role === role
      if (!stillSame()) return

      // Authorized → now join the socket room and announce. The room-wide event carries only the
      // aggregate count, never the joiner's userId (which would let any peer harvest participant IDs).
      socket.join(roomCode)
      // Private per-user channel: the leaderboard fold pushes each student ONLY their own row here
      // (privacy — a student never receives the full board, just the public top 10 + their own rank).
      socket.join('user:' + userId)
      // Hosts (owner / co-hosts) also join the room's private hosts channel and learn who is capturing.
      if (role === 'teacher') {
        socket.join(hostsChannel(roomCode))
        // A removal that happened while this join was being checked must not leave a stale member behind
        const now = await Room.findById(room._id).select('teacher coHosts').lean()
        if (!stillSame() || !now || !canJoinRoom({ role, userId, room: now }).ok) {
          socket.leave(hostsChannel(roomCode)); socket.leave(roomCode)
          if (!stillSame()) socket.leave('user:' + userId) // joined above for an identity that is gone now
          else socket.emit('room:error', { error: 'Not authorized for this room' })
          return
        }
        sendCaptureState(socket, room).catch(() => {})
      }
      const participantCount = await RoomMember.countDocuments({ roomId: room._id })

      io.to(roomCode).emit('room:joined', { roomCode, participants: participantCount })

      // Seed the joining socket with the teacher's last known video position (video mode) so a
      // reload/late-join can immediately seek forward up to where the class is.
      const vp = videoProgress.get(roomCode)
      if (vp) socket.emit('video:progress', { time: vp.time, playing: vp.playing })
      // If the teacher's question popup is currently open, a late-joining student must start paused.
      if (videoPaused.get(roomCode)) socket.emit('video:pause')
      // Current class-wide chime switch, so a (re)joining student's bell is locked or unlocked correctly.
      socket.emit('room:chime', { enabled: room.settings?.classChime !== false })
    } catch (error) {
      console.error('Error in room:join:', error)
      socket.emit('room:error', { error: 'Failed to join room' })
    }
  })

  // Leave room — identity from the authenticated socket.
  socket.on('room:leave', async (data) => {
    const roomCode = typeof data?.roomCode === 'string' ? data.roomCode : null
    const userId = socket.data?.userId
    const role = socket.data?.role
    if (!roomCode || !userId) return // only an authenticated socket can leave (and trigger the count broadcast)
    try {
      const Room = (await import('./models/Room.js')).default
      const RoomMember = (await import('./models/RoomMember.js')).default

      socket.leave(roomCode)
      socket.leave(hostsChannel(roomCode))
      const room = await Room.findByCode(roomCode)

      let participantCount = 0
      if (room) {
        if (role === 'student' && userId) {
          await RoomMember.deleteOne({ roomId: room._id, studentId: userId })
        }
        participantCount = await RoomMember.countDocuments({ roomId: room._id })
      }

      io.to(roomCode).emit('room:left', { roomCode, participants: participantCount })
    } catch (error) {
      console.error('Error in room:leave:', error)
      io.to(roomCode).emit('room:left', { roomCode, participants: 0 })
    }
  })

  // NOTE: the client-driven 'response:submit', 'points:update' and 'leaderboard:update'
  // handlers were removed in Phase 1. They let clients forge points/answers and caused a
  // ~N^2 leaderboard-refetch storm. Live answer-count updates (throttled) are emitted server-side
  // from the authenticated REST submit handler (scheduleCountsBroadcast(), see routes/responses.js),
  // and the ranked leaderboard is folded per-segment via POST /responses/leaderboard/:id/segment-done.

  // Question events — teacher-only and restricted to the room's HOSTS (owner or co-host, server-verified),
  // so a student can no longer forge question start/end or push a fake question to the room.
  socket.on('question:start', async (data) => {
    const room = await verifyRoomHost(socket, data?.roomCode)
    if (!room) return
    if (data.questionId) setLiveQuestion(room._id, data.questionId)
    io.to(data.roomCode).emit('question:started', {
      questionId: data.questionId,
      question: sanitizeQuestionForStudents(data.question),
      timer: data.timer,
      startTime: Date.now()
    })
  })

  socket.on('question:end', async (data) => {
    if (!(await verifyRoomHost(socket, data?.roomCode))) return
    io.to(data.roomCode).emit('question:ended', {
      questionId: data.questionId,
      results: data.results
    })
  })

  // New question pushed by the teacher (manually created)
  socket.on('new_question', async (data, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {}
    const room = await verifyRoomHost(socket, data?.roomCode)
    if (!room) {
      console.warn('new_question rejected — not a host of the room:', socket.id)
      reply({ ok: false, error: 'Not authorized as host of this room' })
      return
    }
    if (data.question) {
      const qId = data.question._id || data.question.id
      if (qId) setLiveQuestion(room._id, qId)
      recordPollEnd(room._id, data.question.timeToAnswer)
      io.to(data.roomCode).emit('new_question', sanitizeQuestionForStudents(data.question))
    }
    reply({ ok: true })
  })

  // Video mode: teacher broadcasts their current playback position (forward-seek ceiling for students).
  // Teacher-only; students receive it and cannot forge it.
  socket.on('video:progress', async (data) => {
    if (!(await verifyRoomHost(socket, data?.roomCode))) return
    const time = Number(data?.time)
    if (!Number.isFinite(time)) return
    const playing = !!data?.playing
    videoProgress.set(data.roomCode, { time, playing })
    socket.to(data.roomCode).emit('video:progress', { time, playing })
  })

  // Teacher's question popup opened → students hold their video paused for the whole popup window.
  socket.on('video:pause', async (data) => {
    if (!(await verifyRoomHost(socket, data?.roomCode))) return
    videoPaused.set(data.roomCode, true)
    socket.to(data.roomCode).emit('video:pause')
  })

  // Teacher's popup closed → students resume and jump to the live edge (handled client-side).
  socket.on('video:resume', async (data) => {
    if (!(await verifyRoomHost(socket, data?.roomCode))) return
    videoPaused.set(data.roomCode, false)
    socket.to(data.roomCode).emit('video:resume')
  })

  // A GENERATED batch reached the teacher's review popup (auto segment or Paste & Generate; Create Q
  // never sends this) → every student in the room gets a one-off "question time" cue. No payload, no
  // state: late joiners are not replayed this (they see the paused video / current question instead).
  socket.on('questions:ready', async (data) => {
    const room = await verifyRoomHost(socket, data?.roomCode)
    if (!room) return
    if (room.settings?.classChime === false) return // teacher turned the chime off for the whole class
    if (room.settings?.questionFlow === 'bank') return // Question Bank mode: only Ring class chimes (class:ring)
    socket.to(data.roomCode).emit('questions:ready')
  })

  // Question Bank: the teacher's "Ring class" button (about to launch) plays the chime on every student's
  // device, through the students' usual 'questions:ready' handler (their own mute still applies). Hosts
  // only, Question Bank rooms only, not while the class chime is off, at most once per 10 s per room.
  socket.on('class:ring', async (data, ack) => {
    const reply = typeof ack === 'function' ? ack : () => {}
    const room = await verifyRoomHost(socket, data?.roomCode)
    if (!room) return reply({ ok: false, error: 'Not allowed' })
    if (room.settings?.questionFlow !== 'bank') return reply({ ok: false, error: 'Only in Question Bank mode' })
    if (room.settings?.classChime === false) return reply({ ok: false, error: 'The class chime is off' })
    if (!(await claimRing(String(room._id)))) return reply({ ok: false, error: 'Rang a moment ago', cooldown: true })
    socket.to(data.roomCode).emit('questions:ready')
    reply({ ok: true, cooldownMs: RING_COOLDOWN_MS })
  })

  socket.on('disconnect', () => {
    if (socket.data?._expiryTimer) { clearTimeout(socket.data._expiryTimer); socket.data._expiryTimer = null }
    const userId = connectedUsers.get(socket.id)
    connectedUsers.delete(socket.id)
    console.log('Client disconnected:', socket.id, userId ? `(user: ${userId})` : '')
  })
})

// Error handling middleware
app.use((err, req, res, next) => {
  console.error('Error:', err)
  res.status(500).json({ 
    error: 'Internal server error',
    message: process.env.NODE_ENV !== 'production' ? err.message : 'Something went wrong'
  })
})

// 404 handler
app.use((req, res) => {
  res.status(404).json({ error: 'Endpoint not found' })
})

// MongoDB connection
const connectDB = async () => {
  try {
    const mongoUri = process.env.MONGODB_URI || 'mongodb://localhost:27017/spandan'
    
    await mongoose.connect(mongoUri, {
      serverSelectionTimeoutMS: 5000,
      socketTimeoutMS: 45000,
      // Ceiling on concurrent in-flight queries. Default is 100; a live event with
      // hundreds of students bursting responses/leaderboard reads can exhaust it and
      // queue requests until they time out. Size to the Mongo server's capacity.
      maxPoolSize: Number(process.env.MONGO_MAX_POOL_SIZE) || 200,
      minPoolSize: Number(process.env.MONGO_MIN_POOL_SIZE) || 10
    })
    
    console.log('MongoDB connected successfully')
  } catch (error) {
    console.error('MongoDB connection error:', error.message)
    console.log('Server will continue without database connection')
  }
}

const PORT = process.env.PORT || 3001

// Start server
const startServer = async () => {
  await connectDB()
  
  // Question Bank: relay finished background batches to the teacher (no-op without Redis).
  startBankEvents(io).catch((err) => console.error('[bank] queue events failed to start:', err.message))

  httpServer.listen(PORT, () => {
    console.log(`Spandan backend v0.5 running on port ${PORT}`)
    console.log(`Environment: ${process.env.NODE_ENV || 'development'}`)
  })
}

startServer().catch(console.error)

export { app, io }