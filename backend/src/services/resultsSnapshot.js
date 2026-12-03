// Results snapshot — kills the end-of-session "results stampede".
//
// When a big room ends, all ~N students navigate to the results page at once and each fires the
// same expensive reads: the ranked leaderboard (full-room aggregation), their own per-question
// breakdown, and (for the teacher) the per-question stats. Computed per-request that is ~3N
// full-room reads landing in one ~1s window — enough to spike a 2-core box (observed load 7.61 at
// 587 students). But once a room has ENDED its data is IMMUTABLE, and every student's payload is
// just their slice of the SAME room-wide scan. So we compute the whole room's results ONCE and
// serve everyone from a shared cache.
//
// Design:
//   - Only ENDED rooms are snapshotted (that's when the stampede happens; live single-student
//     peeks stay on the direct-compute path — we never scan the whole room for one live viewer).
//   - Gated purely on redis.enabled (REDIS_URL). No Redis (local/single-instance) => every helper
//     no-ops and callers fall back to direct compute = today's exact behavior. No feature flag.
//   - Transparent cache-with-fallback: any miss/error returns null and the caller computes
//     directly. The worst case is "cache didn't help", never a wrong or broken result.
//   - Single source of truth for the ranked board: computeRanked() (shared with the live socket
//     broadcaster) so the cached board can't diverge from the live one.
//
// Cache keys (per roomId), TTL = SNAPSHOT_TTL_MS, rebuilt on miss:
//   results:lb:<roomId>       STRING  JSON ranked leaderboard[]          -> GET /leaderboard
//   results:students:<roomId> HASH    field=studentId -> JSON questions  -> GET /room/:id/student/:sid
//   results:stats:<roomId>    STRING  JSON { ...room stats, questionStats } -> GET /stats/room
// The results-page insights (GET /insights) have their own once-per-room cache: services/insightsCache.js.

import mongoose from 'mongoose'
import { isRedisReady, getRedisClient } from '../config/redis.js'
import { computeRanked } from './leaderboardAgg.js'
import { invalidateInsights } from './insightsCache.js'
import { tallyResponse, buildQuestionStats } from './questionStats.js'

const SNAPSHOT_TTL_MS = 600000 // 10 min — an ended room's results never change; rebuilt on miss.
const LOCK_MS = 10000          // single-flight build lock
const WAIT_STEP_MS = 50        // poll interval while another instance builds
const WAIT_MAX_STEPS = 20      // ~1s max wait before giving up and falling back to direct compute

let ResponseModel = null
let QuestionModel = null
let RoomMemberModel = null

async function models() {
  if (!ResponseModel) ResponseModel = (await import('../models/Response.js')).default
  if (!QuestionModel) QuestionModel = (await import('../models/Question.js')).default
  if (!RoomMemberModel) RoomMemberModel = (await import('../models/RoomMember.js')).default
  return { Response: ResponseModel, Question: QuestionModel, RoomMember: RoomMemberModel }
}

function keys(roomId) {
  const id = String(roomId)
  return {
    lb: `results:lb:${id}`,
    students: `results:students:${id}`,
    stats: `results:stats:${id}`,
    lock: `results:lock:${id}`
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const toIdStr = (id) => (id && id.toString ? id.toString() : String(id))

// Build the entire room's results in one pass. ~5 DB ops total for the whole room (vs ~3N per
// request today): computeRanked (1 agg + 1 name lookup), one Question.find, one Response.find,
// one RoomMember count. Returns the three artifacts ready to cache.
export async function buildSnapshot(roomId) {
  const { Response, Question, RoomMember } = await models()
  const roomObjId = new mongoose.Types.ObjectId(roomId)

  const [{ full: leaderboard }, allQuestions, responses, totalJoined] = await Promise.all([
    computeRanked(roomId),
    Question.find({ roomId: roomObjId }).lean(),
    Response.find({ roomId: roomObjId }).lean(),
    RoomMember.countDocuments({ roomId: roomObjId })
  ])

  // Group the single response scan two ways: per (student -> question) for the per-student
  // breakdown, and per question for the teacher stats. One iteration.
  const respByStudentQ = new Map() // sid -> Map(qid -> response)
  const respByQuestion = new Map() // qid -> response[]
  const studentSet = new Set()
  for (const r of responses) {
    const sid = toIdStr(r.studentId)
    const qid = toIdStr(r.questionId)
    studentSet.add(sid)
    let byQ = respByStudentQ.get(sid)
    if (!byQ) { byQ = new Map(); respByStudentQ.set(sid, byQ) }
    byQ.set(qid, r)
    let list = respByQuestion.get(qid)
    if (!list) { list = []; respByQuestion.set(qid, list) }
    list.push(r)
  }

  // Approved questions, newest-first — the exact set + order the per-student endpoint renders.
  // Remediation questions ARE included here (a student's remediation Q&A should still show up in
  // their results review) but each carries isRemediation/parentQuestionId so the frontend can
  // split them into their own section instead of mixing them into the main numbered quiz list.
  const approved = allQuestions
    .filter((q) => q.status === 'approved')
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))

  // A remediation doc is created as a '(generating…)' placeholder (status: 'approved') the
  // instant generation starts, then flips to 'ready' once the LLM call succeeds — or 'failed'/
  // stays stuck 'pending' if it doesn't. ensureRemediationQuestion() already treats anything
  // short of 'ready' as "no remediation question for this one" and returns null to its own
  // caller, but that placeholder ROW still exists in the DB with status 'approved' — so without
  // this filter it leaks into the results payload as a literal "(generating…)" question with no
  // options. Keep results consistent with what ensureRemediationQuestion() considers to exist.
  const visibleForResults = approved.filter((q) => !q.isRemediation || q.generationStatus === 'ready')

  // Per-student breakdown, byte-identical (key order included) to the payload built by
  // GET /responses/room/:roomId/student/:studentId, so cache and direct-compute are indistinguishable.
  const byStudent = {}
  for (const sid of studentSet) {
    const byQ = respByStudentQ.get(sid)
    byStudent[sid] = visibleForResults.map((q) => {
      const resp = byQ && byQ.get(toIdStr(q._id))
      if (q.isRemediation) {
        // Remediation questions are cached/shared PER PARENT QUESTION across the whole room (see
        // ensureRemediationQuestion) — one doc can serve every student who missed that question,
        // so it is NOT specific to any one student. Without this check every student in the room
        // would see every follow-up ever generated for anyone, including questions they answered
        // correctly (or never saw), each falsely flagged "didn't complete" on their own results.
        // Only show it to a student who actually got the parent question wrong.
        const parentResp = byQ && byQ.get(toIdStr(q.parentQuestionId))
        if (!parentResp || parentResp.isCorrect) return null
      }
      // Remediation (follow-up) questions must not reveal which option is correct until the
      // student has actually answered — if the remediation page closes early (glitch, back
      // button, timeout) before submission, the results payload itself must not leak isCorrect;
      // hiding it only in the UI isn't enough since the JSON is visible via devtools/API.
      const options = (q.isRemediation && !resp)
        ? q.options.map(o => (o && typeof o === 'object') ? (({ isCorrect, ...opt }) => opt)(o) : o)
        : q.options
      return {
        _id: toIdStr(q._id),
        question: q.question,
        type: q.type,
        options,
        segmentIndex: q.segmentIndex,
        maxPoints: q.points,
        timeToAnswer: q.timeToAnswer,
        isRemediation: !!q.isRemediation,
        parentQuestionId: q.parentQuestionId ? toIdStr(q.parentQuestionId) : null,
        answered: !!resp,
        ...(resp && {
          selectedOption: resp.selectedOption,
          selectedOptions: resp.selectedOptions || [resp.selectedOption],
          isCorrect: resp.isCorrect,
          responseTime: resp.responseTime,
          pointsEarned: resp.points
        }),
        // Follow-up explanation: only once answered (see GET /responses/room/:roomId/student/:studentId).
        ...(q.isRemediation && resp && q.explanation ? { explanation: q.explanation } : {}),
        createdAt: q.createdAt
      }
    }).filter(Boolean)
  }

  // Per-question stats over ALL questions (matches the stats/room endpoint, which does not filter by
  // status). Same implementation as the direct path (services/questionStats.js): isCorrect for
  // correctCount, every ticked option for answerCounts.
  const tallies = new Map()
  for (const [qid, list] of respByQuestion) for (const r of list) tallyResponse(tallies, qid, r)
  const remediationById = new Map(allQuestions.map((q) => [toIdStr(q._id), !!q.isRemediation]))
  const questionStats = buildQuestionStats(allQuestions, tallies, (q) => toIdStr(q._id))
  .map((s) => ({ ...s, isRemediation: remediationById.get(String(s.questionId)) ?? false }))

  // totalQuestions reflects the quiz the teacher actually built — remediation questions are
  // personalized, generated after the fact, and would otherwise inflate this count (and the
  // dashboard card that reads it) beyond what the teacher configured.
  const mainQuestionCount = allQuestions.filter((q) => !q.isRemediation).length

  // Headline numbers cover the class's questions only — follow-up (remediation) answers are practice
  // and are left out (they still appear per student in byStudent and in questionStats, flagged).
  const remediationIds = new Set(allQuestions.filter((q) => q.isRemediation).map((q) => toIdStr(q._id)))
  const mainResponses = responses.filter((r) => !remediationIds.has(toIdStr(r.questionId)))
  const mainStudentSet = new Set(mainResponses.map((r) => toIdStr(r.studentId)))

  const stats = {
    totalResponses: mainResponses.length,
    totalStudents: mainStudentSet.size,
    totalJoined,
    totalQuestions: mainQuestionCount,
    questionStats
  }

  return { leaderboard, byStudent, stats }
}

// Write the three artifacts to Redis with the snapshot TTL. Best-effort; throws are caught by
// callers so a cache-write failure never breaks a request.
async function writeSnapshot(roomId, snap) {
  const client = getRedisClient()
  const k = keys(roomId)
  const ttlSec = Math.ceil(SNAPSHOT_TTL_MS / 1000)

  await client.set(k.lb, JSON.stringify(snap.leaderboard), { EX: ttlSec })
  await client.set(k.stats, JSON.stringify(snap.stats), { EX: ttlSec })

  await client.del(k.students)
  const sids = Object.keys(snap.byStudent)
  if (sids.length) {
    const flat = {}
    for (const sid of sids) flat[sid] = JSON.stringify(snap.byStudent[sid])
    await client.hSet(k.students, flat)
  }
  await client.expire(k.students, ttlSec)
}

// Build + write, forcing a fresh snapshot regardless of any existing one. Used at room-end
// pre-warm so the cache is hot (and current) before students arrive. Single-flight so two
// instances handling the same room-end don't both build.
export async function rebuildSnapshot(roomId) {
  if (!isRedisReady()) return false
  const client = getRedisClient()
  const k = keys(roomId)
  try {
    const won = await client.set(k.lock, '1', { NX: true, PX: LOCK_MS })
    if (won !== 'OK') return false // another instance is (re)building — its write will win
    try {
      const snap = await buildSnapshot(roomId)
      await writeSnapshot(roomId, snap)
      return true
    } finally {
      await client.del(k.lock).catch(() => {})
    }
  } catch (e) {
    console.error('[resultsSnapshot] rebuild error:', e.message)
    return false
  }
}

// Ensure a snapshot exists (build it if missing), coordinating so only one instance builds while
// others wait briefly then read. Returns true if the cache is populated, false if unavailable
// (redis off / error / gave up waiting) — in which case the caller falls back to direct compute.
async function ensureBuilt(roomId) {
  if (!isRedisReady()) return false
  const client = getRedisClient()
  const k = keys(roomId)
  try {
    if (await client.exists(k.lb)) return true
    const won = await client.set(k.lock, '1', { NX: true, PX: LOCK_MS })
    if (won === 'OK') {
      try {
        const snap = await buildSnapshot(roomId)
        await writeSnapshot(roomId, snap)
        return true
      } finally {
        await client.del(k.lock).catch(() => {})
      }
    }
    // Someone else is building — wait briefly for their write rather than build a duplicate.
    for (let i = 0; i < WAIT_MAX_STEPS; i++) {
      await sleep(WAIT_STEP_MS)
      if (await client.exists(k.lb)) return true
    }
    return false
  } catch (e) {
    console.error('[resultsSnapshot] ensureBuilt error:', e.message)
    return false
  }
}

// ── Read helpers ─────────────────────────────────────────────────────────────
// Each returns the cached value, or null to signal the caller to compute directly. A room that is
// not yet ended is never snapshotted here (caller passes ended=false → we skip straight to null).

export async function getLeaderboard(roomId, { ended } = {}) {
  if (!ended || !isRedisReady()) return null
  try {
    if (!(await ensureBuilt(roomId))) return null
    const raw = await getRedisClient().get(keys(roomId).lb)
    return raw ? JSON.parse(raw) : null
  } catch (e) {
    return null
  }
}

export async function getStats(roomId, { ended } = {}) {
  if (!ended || !isRedisReady()) return null
  try {
    if (!(await ensureBuilt(roomId))) return null
    const raw = await getRedisClient().get(keys(roomId).stats)
    return raw ? JSON.parse(raw) : null
  } catch (e) {
    return null
  }
}

// Returns { hit: boolean, questions }. hit=false means "not in snapshot" — either the cache is
// unavailable OR this student is a non-responder (not stored); the caller computes just that one
// student directly. This keeps a non-responder's correct (all-unanswered) payload without bloating
// the cache with an entry per joined-but-silent student.
export async function getStudent(roomId, studentId, { ended } = {}) {
  if (!ended || !isRedisReady()) return { hit: false }
  try {
    if (!(await ensureBuilt(roomId))) return { hit: false }
    const raw = await getRedisClient().hGet(keys(roomId).students, String(studentId))
    if (!raw) return { hit: false }
    return { hit: true, questions: JSON.parse(raw) }
  } catch (e) {
    return { hit: false }
  }
}

// Drop a room's snapshot (e.g. if its questions/responses are edited after it ended).
export async function invalidate(roomId) {
  await invalidateInsights(roomId) // results-page insights cache (memory + Redis)
  if (!isRedisReady()) return
  const k = keys(roomId)
  try {
    await getRedisClient().del([k.lb, k.students, k.stats])
  } catch (e) {
    /* non-fatal */
  }
}
