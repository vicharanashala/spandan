// Co-hosts, live coordination: several hosts (owner + co-hosts) run one room at the same time.
//
//  - One audio driver at a time: a capture lock per room. With Redis it is shared by both backend instances and
//    changed atomically (Lua compare-and-set); without Redis (single instance, tests) it lives in this process.
//    If Redis is configured but down, a NEW claim is refused (fail closed) rather than splitting the lock between
//    instances; an existing driver keeps capturing. Whoever starts capture claims it; the others see who is
//    capturing and may take over (confirmed in the console). The driver's console keeps it alive with a
//    heartbeat; it is released on Stop, on disconnect, on removal / sign-out, or when the heartbeat stops (TTL).
//  - Only the current driver's transcript is mirrored to the other hosts.
//  - A generated batch that opens a host's review popup opens the same popup for every host (drafts:ready). The
//    server normalises the questions and keeps the batch, so the review log records what was really shared.
//  - Each question of a shared batch is decided once (LaunchClaim, a unique Mongo index): the first launch or
//    rejection wins; launches are announced by the server (batch:launched), rejections relayed (batch:decision).
//  - Host events are rate-limited per user and room (shared through Redis); stored batches are size- and count-capped.
//
// Every host of a live room joins the private channel `hosts:<roomCode>` (see index.js room:join).
import { isRedisEnabled, isRedisReady, getRedisClient } from '../config/redis.js'
import LaunchClaim from '../models/LaunchClaim.js'
import { toSnapshot } from './questionReviewService.js'

export const CAPTURE_TTL_MS = 45000          // heartbeat every ~15 s keeps it; a dead console frees it in 45 s
export const BATCH_TTL_MS = 6 * 60 * 60 * 1000
export const hostsChannel = (roomCode) => 'hosts:' + roomCode

const MAX_MIRROR_CHARS = 20000
const MAX_BATCH_QUESTIONS = 20
const MAX_BATCH_BYTES = 64 * 1024              // one stored batch (normalised), at most
const MAX_BATCHES_PER_HOST = 120              // stored per host per room per 6 h (one every 3 minutes on average)
const Q_TEXT = 1000, OPT_TEXT = 300, EXPL_TEXT = 2000, MAX_OPTIONS = 8
const MEM_MAX_ENTRIES = 5000                  // hard cap on the in-process store
// Per USER and ROOM (shared by both instances through Redis), so reconnecting or opening more sockets does not
// reset or multiply them: [events, window ms]
const LIMITS = {
  'transcript:mirror': [4, 1000],
  'drafts:ready': [6, 60000],
  'batch:decision': [60, 60000],
  'capture:claim': [10, 60000],
  'capture:handoff': [5, 60000]
}
const HANDOFF_TTL_MS = 60 * 1000              // the replaced driver has this long to hand its segment over

// ---- where shared state lives: 'redis' | 'down' (configured but not connected) | 'memory' (no Redis)
const mode = () => (isRedisReady() ? 'redis' : isRedisEnabled() ? 'down' : 'memory')

// Process memory (no Redis, or a Redis outage for the non-critical batch store). Swept every minute.
const memory = new Map() // key -> { value, expires }
const memGet = (k) => {
  const e = memory.get(k)
  if (!e) return null
  if (e.expires < Date.now()) { memory.delete(k); return null }
  return e.value
}
const memSet = (k, v, ms) => {
  if (!memory.has(k) && memory.size >= MEM_MAX_ENTRIES) {
    const now = Date.now()
    for (const [key, e] of memory) if (e.expires < now) memory.delete(key)
    while (memory.size >= MEM_MAX_ENTRIES) memory.delete(memory.keys().next().value) // oldest first
  }
  memory.set(k, { value: v, expires: Date.now() + ms })
}
const sweep = setInterval(() => {
  const now = Date.now()
  for (const [k, e] of memory) if (e.expires < now) memory.delete(k)
}, 60000)
sweep.unref?.()
export const _resetMemoryStore = () => memory.clear() // tests

// INCR and its expiry in one atomic step (a counter can never be left without an expiry)
const LUA_INCR = `
local n = redis.call('INCR', KEYS[1])
if redis.call('PTTL', KEYS[1]) < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
return n`

const LUA_TAKE = `
local v = redis.call('GET', KEYS[1])
if v then redis.call('DEL', KEYS[1]) end
return v`

// Batch store: Redis when connected, else memory (losing it only means the review log keeps the client's copy).
const kv = {
  async get(k) {
    if (mode() === 'redis') { try { return await getRedisClient().get(k) } catch { /* memory */ } }
    return memGet(k)
  },
  async getCount(k) {
    if (mode() === 'redis') { try { return Number(await getRedisClient().get(k)) || 0 } catch { /* memory */ } }
    return Number(memGet(k)) || 0
  },
  // Read and delete in one step (a one-time value): the value, or null
  async take(k) {
    if (mode() === 'redis') { try { return await getRedisClient().eval(LUA_TAKE, { keys: [k], arguments: [] }) } catch { /* memory */ } }
    const v = memGet(k)
    memory.delete(k)
    return v
  },
  // Set only if absent (atomic across instances with Redis): true when this call stored it.
  async setNX(k, v, ms) {
    if (mode() === 'redis') { try { return (await getRedisClient().set(k, v, { NX: true, PX: ms })) === 'OK' } catch { /* memory */ } }
    if (memGet(k) !== null) return false
    memSet(k, v, ms)
    return true
  },
  // Count events in a window: returns the count after this one (atomic with Redis).
  async incr(k, ms) {
    if (mode() === 'redis') {
      try { return Number(await getRedisClient().eval(LUA_INCR, { keys: [k], arguments: [String(ms)] })) } catch { /* memory */ }
    }
    const n = (Number(memGet(k)) || 0) + 1
    const e = memory.get(k)
    memSet(k, String(n), e && e.expires > Date.now() ? e.expires - Date.now() : ms)
    return n
  }
}

// ---- each question of a shared batch is decided once (launched or rejected), atomically across instances
const validBatch = (batchId, position) =>
  typeof batchId === 'string' && batchId.length > 0 && batchId.length <= 100 && Number.isInteger(position) && position >= 0 && position < 1000
// The unique index must exist before the first claim (Mongoose builds indexes in the background; without it two
// claims could both succeed right after a fresh deploy).
let claimIndexReady = null
const claim = async (roomId, batchId, position, userId, decision) => {
  if (!validBatch(batchId, position)) return true // Create Q and other un-batched launches are not restricted
  await (claimIndexReady ||= LaunchClaim.init().catch((e) => { claimIndexReady = null; throw e }))
  try {
    await LaunchClaim.create({ roomId, batchId, position, decision, userId })
    return true
  } catch (err) {
    if (err?.code !== 11000) throw err
    // A rejection already claimed by the same host (socket and review log both claim it) still counts as theirs;
    // a launch never does (a second launch of the same question is always refused).
    if (decision !== 'rejected') return false
    return (await LaunchClaim.exists({ roomId, batchId, position, decision: 'rejected', userId })) ? 'same' : false
  }
}
// true = this caller may launch; false = another host already launched or rejected it. claimRejection also
// returns 'same' when this host had already rejected it (a repeat: log it once more, but do not announce it again).
export const claimLaunch = (roomId, batchId, position, userId) => claim(roomId, batchId, position, userId, 'launched')
export const claimRejection = (roomId, batchId, position, userId) => claim(roomId, batchId, position, userId, 'rejected')
export const releaseLaunch = (roomId, batchId, position) =>
  validBatch(batchId, position) ? LaunchClaim.deleteOne({ roomId, batchId, position, decision: 'launched' }) : Promise.resolve()

// ---- shared batches, as the server received them (for an honest review log)
const batchKey = (roomId, batchId) => `live:batch:${roomId}:${batchId}`
const clampInt = (v, min, max, dflt) => (Number.isFinite(v) ? Math.min(max, Math.max(min, Math.round(v))) : dflt)
// Questions relayed between hosts: only well-formed questions with plain, bounded text (never raw objects). All or
// nothing: if any question is unusable the whole batch is refused, so positions never shift between hosts (a
// position names the same question on every console, for claims and for the review log).
export const normaliseQuestions = (questions) => {
  if (!Array.isArray(questions) || !questions.length || questions.length > MAX_BATCH_QUESTIONS) return []
  const out = []
  for (const q of questions) {
    const snap = toSnapshot(q)
    if (!snap || !snap.question.trim() || snap.options.length < 2 || snap.options.length > MAX_OPTIONS) return []
    out.push({
      type: snap.type,
      question: snap.question.slice(0, Q_TEXT),
      options: snap.options.map((o) => ({ text: o.text.slice(0, OPT_TEXT), isCorrect: o.isCorrect })),
      explanation: snap.explanation.slice(0, EXPL_TEXT),
      timeToAnswer: clampInt(q.timeToAnswer, 5, 600, 30),
      points: clampInt(q.points, 0, 10000, 100),
      segmentIndex: Number.isInteger(q.segmentIndex) ? q.segmentIndex : null
    })
  }
  return out
}
export const getSharedBatch = async (roomId, batchId) => {
  if (typeof batchId !== 'string' || !batchId || batchId.length > 100) return null
  try { const v = await kv.get(batchKey(roomId, batchId)); return v ? JSON.parse(v) : null } catch { return null }
}

// ---- capture lock (atomic)
const captureKey = (roomId) => `live:capture:${roomId}`
const LUA_CLAIM = `
local cur = redis.call('GET', KEYS[1])
if cur then
  local h = cjson.decode(cur)
  if h.socketId ~= ARGV[2] and h.userId ~= ARGV[3] and ARGV[4] ~= '1' then return {0, cur} end
end
redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[5])
return {1, cur or ''}`
const LUA_IF_HOLDER = (action) => `
local cur = redis.call('GET', KEYS[1])
if not cur then return 0 end
local h = cjson.decode(cur)
if h[ARGV[1]] ~= ARGV[2] then return 0 end
${action}
return 1`
const LUA_HEARTBEAT = LUA_IF_HOLDER("redis.call('PEXPIRE', KEYS[1], ARGV[3])")
const LUA_RELEASE = LUA_IF_HOLDER("redis.call('DEL', KEYS[1])")
const parse = (v) => { try { return v ? JSON.parse(v) : null } catch { return null } }

export const getCaptureHolder = async (roomId) => {
  const m = mode()
  if (m === 'redis') { try { return parse(await getRedisClient().get(captureKey(roomId))) } catch { return null } }
  if (m === 'down') return null
  return parse(memGet(captureKey(roomId)))
}

// { ok, holder, previous } | { ok: false, holder } (someone else, no takeover) | { ok: false, error }
export const claimCapture = async (roomId, me, { takeover = false } = {}) => {
  const mine = { userId: me.userId, name: me.name, socketId: me.socketId, since: Date.now() }
  const json = JSON.stringify(mine)
  const m = mode()
  if (m === 'down') return { ok: false, error: 'Live sync is reconnecting. Try again in a moment.' }
  if (m === 'redis') {
    const [ok, prev] = await getRedisClient().eval(LUA_CLAIM, {
      keys: [captureKey(roomId)], arguments: [json, me.socketId, me.userId, takeover ? '1' : '0', String(CAPTURE_TTL_MS)]
    })
    const previous = parse(prev)
    if (!ok) return { ok: false, holder: previous }
    return { ok: true, holder: mine, previous: previous && previous.socketId !== me.socketId ? previous : null }
  }
  const holder = parse(memGet(captureKey(roomId))) // memory: synchronous, so atomic within this process
  if (holder && holder.socketId !== me.socketId && holder.userId !== me.userId && !takeover) return { ok: false, holder }
  memSet(captureKey(roomId), json, CAPTURE_TTL_MS)
  return { ok: true, holder: mine, previous: holder && holder.socketId !== me.socketId ? holder : null }
}

const ifHolder = async (roomId, field, value, script, memAction) => {
  const m = mode()
  if (m === 'redis') {
    return (await getRedisClient().eval(script, { keys: [captureKey(roomId)], arguments: [field, String(value), String(CAPTURE_TTL_MS)] })) === 1
  }
  if (m === 'down') return null // unknown
  const holder = parse(memGet(captureKey(roomId)))
  if (!holder || holder[field] !== String(value)) return false
  memAction(holder)
  return true
}
// Keep the lock alive. A Redis outage does not stop a driver who is already capturing.
export const heartbeatCapture = async (roomId, socketId) =>
  (await ifHolder(roomId, 'socketId', socketId, LUA_HEARTBEAT, (h) => memSet(captureKey(roomId), JSON.stringify(h), CAPTURE_TTL_MS))) !== false
export const releaseCapture = async (roomId, socketId) =>
  (await ifHolder(roomId, 'socketId', socketId, LUA_RELEASE, () => memory.delete(captureKey(roomId)))) === true
const releaseIfUser = async (roomId, userId) =>
  (await ifHolder(roomId, 'userId', userId, LUA_RELEASE, () => memory.delete(captureKey(roomId)))) === true
const publicHolder = (h) => (h ? { userId: h.userId, name: h.name, since: h.since } : null)

// ---- rate limits for host events, per user and room (shared by both instances through Redis)
const allow = async (socket, ev, roomCode) => {
  const [max, windowMs] = LIMITS[ev]
  const n = await kv.incr(`rl:host:${ev}:${socket.data?.userId}:${String(roomCode).slice(0, 20)}`, windowMs).catch(() => max + 1)
  return n <= max
}

// ---- socket handlers (one call per connection, from index.js)
// verifyRoomHost(socket, roomCode) -> room | null (approved host of a live room); nameOf(socket) -> display name.
let warmed = false
export const registerHostSync = (io, socket, { verifyRoomHost, nameOf }) => {
  if (!warmed) { warmed = true; claimIndexReady ||= LaunchClaim.init().catch(() => { claimIndexReady = null }) } // build the claim index early
  const reply = (ack) => (typeof ack === 'function' ? ack : () => {})
  const held = () => (socket.data.captureRooms ||= new Map()) // roomCode -> roomId this socket drives
  // Still a signed-in host of this room? Removal and sign-out take the socket out of the hosts channel.
  const stillHost = (roomCode) => !!socket.data?.userId && !!socket.rooms?.has?.(hostsChannel(roomCode))

  const broadcastState = async (room) => {
    io.to(hostsChannel(room.code)).emit('capture:state', { roomCode: room.code, holder: publicHolder(await getCaptureHolder(String(room._id))) })
  }

  socket.on('capture:claim', async (data, ack) => {
    const done = reply(ack)
    try {
      if (socket.data?.role !== 'teacher' || !socket.data?.userId) return done({ ok: false, error: 'Not allowed' })
      const room = await verifyRoomHost(socket, data?.roomCode)
      if (!room) return done({ ok: false, error: 'Not allowed' })
      if (!(await allow(socket, 'capture:claim', room.code))) return done({ ok: false, error: 'Too many attempts, wait a moment' })
      const me = { userId: String(socket.data.userId), name: await nameOf(socket), socketId: socket.id }
      const res = await claimCapture(String(room._id), me, { takeover: data?.takeover === true })
      if (!res.ok) return done({ ok: false, holder: publicHolder(res.holder), error: res.error })
      held().set(room.code, String(room._id))
      if (res.previous) {
        // Taken over: the previous driver's console stops capturing, and may hand its segment (text so far, segment,
        // time left) to the new driver once (only this previous socket, only to this new socket)
        await kv.setNX(`live:handoff:${room._id}:${res.previous.socketId}`, socket.id, HANDOFF_TTL_MS).catch(() => {})
        io.to(res.previous.socketId).emit('capture:taken', { roomCode: room.code, by: me.name })
      }
      await broadcastState(room)
      done({ ok: true, holder: publicHolder(res.holder) })
    } catch (err) {
      console.error('[hosts] capture:claim failed:', err.message)
      done({ ok: false, error: 'Could not start capture, try again' })
    }
  })

  socket.on('capture:heartbeat', async (data, ack) => {
    const done = reply(ack)
    const roomId = held().get(data?.roomCode)
    if (!roomId || !stillHost(data.roomCode)) return done({ ok: false })
    const ok = await heartbeatCapture(roomId, socket.id).catch(() => true)
    if (!ok) held().delete(data.roomCode)
    done({ ok })
  })

  socket.on('capture:release', async (data, ack) => {
    const done = reply(ack)
    const roomCode = data?.roomCode
    const roomId = held().get(roomCode)
    if (!roomId) return done({ ok: false })
    held().delete(roomCode)
    if (await releaseCapture(roomId, socket.id).catch(() => false)) {
      io.to(hostsChannel(roomCode)).emit('capture:state', { roomCode, holder: null })
    }
    done({ ok: true })
  })

  // The driver's transcript, throttled by the console; only the CURRENT driver of the room may send it.
  socket.on('transcript:mirror', async (data) => {
    const roomCode = data?.roomCode
    const roomId = held().get(roomCode)
    if (!roomId || !stillHost(roomCode) || typeof data?.text !== 'string') return
    if (mode() === 'down') return // the current driver cannot be verified: no mirroring until live sync is back
    if (!(await allow(socket, 'transcript:mirror', roomCode))) return
    const holder = await getCaptureHolder(roomId)
    if (!holder || holder.socketId !== socket.id) { held().delete(roomCode); return } // taken over / expired
    socket.to(hostsChannel(roomCode)).emit('transcript:mirror', {
      roomCode,
      text: data.text.slice(-MAX_MIRROR_CHARS),
      segment: Number.isInteger(data.segment) ? data.segment : null,
      timeLeft: Number.isFinite(data.timeLeft) ? data.timeLeft : null,
      paused: data.paused === true
    })
  })

  // The replaced driver hands over its segment: delivered once, to the driver that took over, while it still drives.
  // The ack says whether it was delivered (if not, a Question Bank console sends its partial segment itself).
  socket.on('capture:handoff', async (data, ack) => {
    const done = reply(ack)
    const roomCode = data?.roomCode
    if (typeof roomCode !== 'string' || typeof data?.text !== 'string' || !stillHost(roomCode)) return done({ ok: false })
    const room = await verifyRoomHost(socket, roomCode)
    if (!room || !(await allow(socket, 'capture:handoff', room.code))) return done({ ok: false })
    const to = await kv.take(`live:handoff:${room._id}:${socket.id}`).catch(() => null)
    if (!to) return done({ ok: false }) // not the driver that was just replaced, or handed over already
    const holder = await getCaptureHolder(String(room._id))
    if (!holder || holder.socketId !== to) return done({ ok: false }) // the new driver no longer drives
    io.to(to).emit('capture:handoff', {
      roomCode: room.code,
      text: data.text.slice(-MAX_MIRROR_CHARS),
      segment: Number.isInteger(data.segment) && data.segment > 0 ? data.segment : null,
      timeLeft: Number.isFinite(data.timeLeft) && data.timeLeft > 0 ? Math.round(data.timeLeft) : null,
      by: await nameOf(socket)
    })
    done({ ok: true })
  })

  // A generated batch opened the sender's review popup: open it for the other hosts too. Only well-formed
  // questions are relayed; the server keeps the batch for the review log.
  socket.on('drafts:ready', async (data) => {
    if (typeof data?.batchId !== 'string' || !data.batchId || data.batchId.length > 100) return
    const room = await verifyRoomHost(socket, data?.roomCode)
    if (!room || !(await allow(socket, 'drafts:ready', room.code))) return
    const questions = normaliseQuestions(data.questions)
    if (!questions.length) return
    const stored = JSON.stringify({ by: String(socket.data.userId), questions })
    if (Buffer.byteLength(stored) > MAX_BATCH_BYTES) return
    // Allowance per host (one co-host cannot use up the room's), counted only for batches really stored
    const countKey = `live:batchcount:${room._id}:${socket.data.userId}`
    if ((await kv.getCount(countKey)) >= MAX_BATCHES_PER_HOST) return
    // a batch id is shared once (no re-opening or replacing someone else's batch); atomic across instances
    if (!(await kv.setNX(batchKey(String(room._id), data.batchId), stored, BATCH_TTL_MS))) return
    await kv.incr(countKey, BATCH_TTL_MS)
    socket.to(hostsChannel(room.code)).emit('drafts:ready', {
      roomCode: room.code, kind: data.kind === 'paste' ? 'paste' : 'segment', batchId: data.batchId, questions, by: await nameOf(socket)
    })
  })

  // A host rejected a question of a shared batch: first decision wins, then the others are told.
  socket.on('batch:decision', async (data, ack) => {
    const done = reply(ack)
    if (!validBatch(data?.batchId, data?.position) || data?.decision !== 'rejected') return done({ ok: false })
    const room = await verifyRoomHost(socket, data?.roomCode)
    if (!room || !(await allow(socket, 'batch:decision', room.code))) return done({ ok: false })
    const shared = await getSharedBatch(String(room._id), data.batchId)
    if (!shared || data.position >= (shared.questions || []).length) return done({ ok: false }) // no such shared question
    const claimed = await claimRejection(String(room._id), data.batchId, data.position, socket.data.userId).catch(() => false)
    if (!claimed) return done({ ok: false, decided: true })
    // Announced once per question, whichever path reserved it first (the review log and this event both reserve)
    if (await kv.setNX(`live:announced:${room._id}:${data.batchId}:${data.position}`, '1', BATCH_TTL_MS)) {
      socket.to(hostsChannel(room.code)).emit('batch:decision', {
        roomCode: room.code, batchId: data.batchId, position: data.position, decision: 'rejected', by: await nameOf(socket)
      })
    }
    done({ ok: true })
  })

  socket.on('disconnect', () => {
    for (const [roomCode, roomId] of held()) {
      releaseCapture(roomId, socket.id)
        .then((released) => { if (released) io.to(hostsChannel(roomCode)).emit('capture:state', { roomCode, holder: null }) })
        .catch(() => {})
    }
    held().clear()
  })
}

// The socket's identity ended (sign-out / expired token / approval revoked) or changed (another account signed in
// on the same connection): free any capture it held and leave the channels of the previous identity, so nothing
// meant for that user or for that room's hosts reaches whoever uses the socket next. allRooms also leaves the
// room channels (an account switch must not inherit the previous user's rooms).
export const dropIdentity = (io, socket, { allRooms = false } = {}) => {
  const held = socket.data?.captureRooms
  if (held) {
    for (const [roomCode, roomId] of held) {
      releaseCapture(roomId, socket.id)
        .then((released) => { if (released) io?.to(hostsChannel(roomCode)).emit('capture:state', { roomCode, holder: null }) })
        .catch(() => {})
    }
    held.clear()
  }
  for (const r of [...(socket.rooms || [])]) {
    if (r === socket.id) continue
    if (allRooms || r.startsWith('user:') || r.startsWith('hosts:')) socket.leave(r)
  }
}

// A co-host was removed: if they were capturing, free the lock and tell the remaining hosts.
export const releaseUserCapture = async (io, room, userId) => {
  if (!(await releaseIfUser(String(room._id), String(userId)))) return false
  io?.to(hostsChannel(room.code)).emit('capture:state', { roomCode: room.code, holder: null })
  return true
}

// A host (re)joined a live room: send them who is capturing right now.
export const sendCaptureState = async (socket, room) => {
  socket.emit('capture:state', { roomCode: room.code, holder: publicHolder(await getCaptureHolder(String(room._id))) })
}
