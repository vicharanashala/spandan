// Scoring split persistence: settings saves are key by key (an out-of-date tab can't reset the split), and
// the split's own Redis key can't be put back to an old value by a launch racing a save.
import mongoose from 'mongoose'

const mockRedis = { enabled: false, client: null }
jest.mock('../config/redis.js', () => ({
  isRedisEnabled: () => mockRedis.enabled,
  isRedisReady: () => mockRedis.enabled && !!mockRedis.client?.isReady,
  getRedisClient: () => mockRedis.client
}))

function fakeRedisClient() {
  const store = new Map()
  const client = {
    store,
    isReady: true,
    failSet: false,
    get: async (k) => store.get(k) ?? null,
    mGet: async (keys) => keys.map((k) => store.get(k) ?? null),
    set: async (k, v, opts = {}) => {
      if (client.failSet) throw new Error('redis write failed')
      if (opts.NX && store.has(k)) return null
      store.set(k, v); return 'OK'
    },
    del: async (k) => { for (const x of [].concat(k)) store.delete(x); return 1 },
    expire: async () => 1
  }
  return client
}

const Room = require('../models/Room.js').default
const { updateRoom, toSettingsSet } = require('../services/roomService.js')
const live = require('../services/roomLiveCache.js')

beforeAll(async () => { await mongoose.connect(process.env.MONGO_URL, { dbName: 'scoringCacheTest' }) })
afterAll(async () => { await mongoose.connection.dropDatabase(); await mongoose.disconnect() })
beforeEach(() => { mockRedis.enabled = true; mockRedis.client = fakeRedisClient() })

const makeRoom = (settings = {}) => Room.create({ name: 'Scoring cache', code: 'SC' + Math.random().toString(36).slice(2, 6).toUpperCase(), teacher: new mongoose.Types.ObjectId(), settings })

describe('toSettingsSet', () => {
  it('flattens settings into per-key paths and keeps other fields', () => {
    expect(toSettingsSet({ settings: { classChime: false, questionTypeMix: { MCQ: 0, TF: 100, MSQ: 0 } } }))
      .toEqual({ 'settings.classChime': false, 'settings.questionTypeMix': { MCQ: 0, TF: 100, MSQ: 0 } })
    const end = new Date()
    expect(toSettingsSet({ isActive: false, endedAt: end })).toEqual({ isActive: false, endedAt: end })
  })
})

describe('updateRoom saves settings key by key', () => {
  it('a save of one key keeps the scoring split', async () => {
    const room = await makeRoom({ scoringCorrectnessPercent: 60, classChime: true, points: 150 })
    await updateRoom(room._id, { settings: { classChime: false } })
    const after = await Room.findById(room._id).lean()
    expect(after.settings.scoringCorrectnessPercent).toBe(60)
    expect(after.settings.classChime).toBe(false)
    expect(after.settings.points).toBe(150)
  })

  it('a stale full-settings save without the split (tab opened before the deploy) keeps it', async () => {
    const room = await makeRoom({ scoringCorrectnessPercent: 65 })
    const { scoringCorrectnessPercent, ...oldTabCopy } = (await Room.findById(room._id).lean()).settings
    await updateRoom(room._id, { settings: { ...oldTabCopy, timeToAnswer: 45 } })
    const after = await Room.findById(room._id).lean()
    expect(after.settings.scoringCorrectnessPercent).toBe(65)
    expect(after.settings.timeToAnswer).toBe(45)
  })

  it('a save that sends the split changes it; the model rejects out-of-range values', async () => {
    const room = await makeRoom({ scoringCorrectnessPercent: 65 })
    await updateRoom(room._id, { settings: { scoringCorrectnessPercent: 72 } })
    expect((await Room.findById(room._id).lean()).settings.scoringCorrectnessPercent).toBe(72)
    await expect(updateRoom(room._id, { settings: { scoringCorrectnessPercent: 40 } })).rejects.toThrow()
  })
})

const LAUNCHED_AT = '2026-12-31T10:00:00.000Z' // the launch time is cached next to the split

describe('split cache (live:scoring:<room>)', () => {
  it('a launch seeds the split; answers read it from Redis', async () => {
    const room = await makeRoom({ scoringCorrectnessPercent: 60 })
    await live.setRoomLive(room._id, 'q1', LAUNCHED_AT, 60)
    const state = await live.getRoomLive(Room, room._id)
    expect(state).toEqual({ currentQuestion: 'q1', launchedAt: LAUNCHED_AT, endedAt: null, scoringCorrectnessPercent: 60 })
  })

  it('race: a launch that read the old split AFTER a save cannot put the old value back', async () => {
    const room = await makeRoom({ scoringCorrectnessPercent: 60 })
    await live.setRoomLive(room._id, 'q1', LAUNCHED_AT, 60)
    await live.setRoomScoring(room._id, 75) // save lands
    await live.setRoomLive(room._id, 'q2', LAUNCHED_AT, 60) // a launch that had read 60 before the save finishes now
    expect((await live.getRoomLive(Room, room._id)).scoringCorrectnessPercent).toBe(75)
  })

  it('save before the first launch: the launch seed does not override it', async () => {
    const room = await makeRoom({ scoringCorrectnessPercent: 60 })
    await live.setRoomScoring(room._id, 90)
    await live.setRoomLive(room._id, 'q1', LAUNCHED_AT, 60)
    expect((await live.getRoomLive(Room, room._id)).scoringCorrectnessPercent).toBe(90)
  })

  it('a failed write drops the key, so answers read the fresh split from Mongo', async () => {
    const room = await makeRoom({ scoringCorrectnessPercent: 60 })
    await live.setRoomLive(room._id, 'q1', LAUNCHED_AT, 60)
    await Room.updateOne({ _id: room._id }, { $set: { 'settings.scoringCorrectnessPercent': 85 } })
    mockRedis.client.failSet = true
    await live.setRoomScoring(room._id, 85)
    mockRedis.client.failSet = false
    expect(mockRedis.client.store.has(`live:scoring:${room._id}`)).toBe(false)
    const state = await live.getRoomLive(Room, room._id)
    expect(state.currentQuestion).toBe('q1')
    expect(state.scoringCorrectnessPercent).toBe(85)
  })

  it('room end drops both keys; Redis off reads Mongo', async () => {
    const room = await makeRoom({ scoringCorrectnessPercent: 55 })
    await live.setRoomLive(room._id, 'q1', LAUNCHED_AT, 55)
    await live.invalidateRoomLive(room._id)
    expect(mockRedis.client.store.size).toBe(0)
    mockRedis.enabled = false
    expect((await live.getRoomLive(Room, room._id)).scoringCorrectnessPercent).toBe(55)
  })
})
