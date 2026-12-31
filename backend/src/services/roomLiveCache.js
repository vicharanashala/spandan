// Shared per-room "live state" cache — { currentQuestion, launchedAt, endedAt, scoringCorrectnessPercent } — used
// by POST /responses to decide whether a poll is still answerable (Phase 3 response-window enforcement)
// and how to split its points (services/scoring.js) WITHOUT a Mongo read on every submit. The values live
// in Redis (shared across both prod instances), so they stay consistent without any in-process
// cache-coherence dance.
//
// Correctness by design — the LAUNCH writes the live-poll value, the SETTINGS SAVE writes the split, and
// the ROOM-END deletes both:
//   * setRoomLive(roomId, questionId, launchedAt, split) — on every poll launch: SET {currentQuestion, launchedAt, endedAt:null};
//                                        seed the split key only if absent (SET NX)
//   * setRoomScoring(roomId, split)    — on a scoring-split save: SET the split key (newest value wins)
//   * invalidateRoomLive(roomId)       — on room end: DEL both (next read falls back to fresh Mongo)
//   * getRoomLive(Room, roomId)        — on POST: Redis GET (hit → use); miss / Redis-off → Mongo
//                                        read, returned WITHOUT populating.
// Because reads never write the key, there is no read-populate race that could resurrect a stale
// value after a launch overwrote it. If Redis is down, every step degrades to the plain Mongo path
// (identical behaviour to Phase 3 without this cache), so it is a pure optimisation, never a
// correctness dependency. The TTL is only a backstop for a missed DEL; it is refreshed on each launch
// and comfortably exceeds a session, so the key does not expire mid-session under normal use.
import { getRedisClient, isRedisReady } from '../config/redis.js'

const KEY = (roomId) => `live:room:${roomId}`
// The scoring split lives in its OWN key, written by the settings save (the authoritative new value) and
// only seeded by a launch (SET NX). A launch that read the split just before a save can therefore never
// overwrite the newer value, and a save never has to delete the live-poll key.
const SCORE_KEY = (roomId) => `live:scoring:${roomId}`
const TTL_SEC = Number(process.env.ROOM_LIVE_CACHE_TTL_SEC) || 7200 // 2h backstop; refreshed each launch

// Poll launched → room is live and this is the current question. The split is seeded only if no save has
// written one (NX); its TTL is refreshed either way.
export async function setRoomLive(roomId, questionId, launchedAt, scoringCorrectnessPercent) {
  if (!isRedisReady()) return
  try {
    const client = getRedisClient()
    await client.set(
      KEY(roomId),
      JSON.stringify({ currentQuestion: String(questionId), launchedAt: launchedAt || null, endedAt: null }),
      { EX: TTL_SEC }
    )
    if (scoringCorrectnessPercent != null) {
      await client.set(SCORE_KEY(roomId), String(scoringCorrectnessPercent), { EX: TTL_SEC, NX: true })
    }
    await client.expire(SCORE_KEY(roomId), TTL_SEC)
  } catch { /* non-fatal — POST /responses falls back to a fresh Mongo read */ }
}

// Teacher saved a new split: overwrite the cached value so the next answer uses it. If the write fails,
// try to drop the key (the next answer then reads the fresh value from Mongo); if Redis can't do either,
// say so in the log.
export async function setRoomScoring(roomId, scoringCorrectnessPercent) {
  if (!isRedisReady()) return
  const client = getRedisClient()
  try {
    await client.set(SCORE_KEY(roomId), String(scoringCorrectnessPercent), { EX: TTL_SEC })
  } catch (err) {
    try { await client.del(SCORE_KEY(roomId)) } catch {
      console.error('[roomLiveCache] could not update the cached scoring split for room', String(roomId), err?.message)
    }
  }
}

// Room ended (or any time we want reads to re-read Mongo). DEL so the next getRoomLive misses and
// reads the fresh endedAt (and split) from Mongo.
export async function invalidateRoomLive(roomId) {
  if (!isRedisReady()) return
  try { await getRedisClient().del([KEY(roomId), SCORE_KEY(roomId)]) } catch { /* non-fatal */ }
}

// Read the room's live state for the POST guard. Redis hit → no Mongo. Miss / Redis-off → fresh Mongo
// read, NOT written back (launch / save are the only writers → no read-populate race).
export async function getRoomLive(Room, roomId) {
  if (isRedisReady()) {
    try {
      const [v, score] = await getRedisClient().mGet([KEY(roomId), SCORE_KEY(roomId)])
      if (v) {
        const o = JSON.parse(v)
        let split = score != null ? Number(score) : null
        if (score == null) { // split not cached (e.g. its key was dropped): read just the split
          const r = await Room.findById(roomId).select('settings.scoringCorrectnessPercent').lean()
          split = r?.settings?.scoringCorrectnessPercent ?? null
        }
        return { currentQuestion: o.currentQuestion || null, launchedAt: o.launchedAt || null, endedAt: o.endedAt || null, scoringCorrectnessPercent: split }
      }
    } catch { /* fall through to Mongo */ }
  }
  const room = await Room.findById(roomId).select('currentQuestion currentQuestionLaunchedAt endedAt settings.scoringCorrectnessPercent').lean()
  if (!room) return null
  return {
    currentQuestion: room.currentQuestion ? String(room.currentQuestion) : null,
    launchedAt: room.currentQuestionLaunchedAt || null,
    endedAt: room.endedAt || null,
    scoringCorrectnessPercent: room.settings?.scoringCorrectnessPercent ?? null
  }
}
