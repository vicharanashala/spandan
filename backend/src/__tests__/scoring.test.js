// Correctness / speed points split (services/scoring.js) and the matching settings validation.
import { computePoints, normaliseCorrectnessPercent, DEFAULT_CORRECTNESS_PERCENT } from '../services/scoring.js'
import { roomUpdateSchema } from '../middleware/validation.js'

const pts = (over) => computePoints({ isCorrect: true, maxPoints: 100, timeToAnswer: 30, responseTime: 0, ...over })

describe('computePoints', () => {
  it('80 / 20: instant = 100, last second = 80, half-way = 90', () => {
    expect(pts({ correctnessPercent: 80, responseTime: 0 })).toBe(100)
    expect(pts({ correctnessPercent: 80, responseTime: 30 })).toBe(80)
    expect(pts({ correctnessPercent: 80, responseTime: 15 })).toBe(90)
  })

  it('50 / 50: instant = 100, last second = 50', () => {
    expect(pts({ correctnessPercent: 50, responseTime: 0 })).toBe(100)
    expect(pts({ correctnessPercent: 50, responseTime: 30 })).toBe(50)
    expect(pts({ correctnessPercent: 50, responseTime: 6 })).toBe(90)
  })

  it('100 / 0: every correct answer gets the full points, whatever the time', () => {
    expect(pts({ correctnessPercent: 100, responseTime: 0 })).toBe(100)
    expect(pts({ correctnessPercent: 100, responseTime: 29 })).toBe(100)
  })

  it('a wrong answer is 0, however fast', () => {
    expect(pts({ isCorrect: false, correctnessPercent: 50, responseTime: 0 })).toBe(0)
    expect(pts({ isCorrect: false, correctnessPercent: 80, responseTime: 30 })).toBe(0)
  })

  it('no 10 % floor: the slowest correct answer gets exactly the correctness share', () => {
    expect(pts({ correctnessPercent: 50, responseTime: 30 })).toBe(50)
  })

  it('any whole-number split works: 62 / 38 -> slowest 62, half-way 81, instant 100', () => {
    expect(pts({ correctnessPercent: 62, responseTime: 30 })).toBe(62)
    expect(pts({ correctnessPercent: 62, responseTime: 15 })).toBe(81)
    expect(pts({ correctnessPercent: 62, responseTime: 0 })).toBe(100)
  })

  it('scales with the question max points (points 200, 80 / 20)', () => {
    expect(pts({ maxPoints: 200, correctnessPercent: 80, responseTime: 30 })).toBe(160)
    expect(pts({ maxPoints: 200, correctnessPercent: 80, responseTime: 0 })).toBe(200)
  })

  it('a missing setting (rooms saved before it existed) scores with 80 / 20', () => {
    expect(DEFAULT_CORRECTNESS_PERCENT).toBe(80)
    expect(pts({ correctnessPercent: undefined, responseTime: 30 })).toBe(80)
    expect(pts({ correctnessPercent: null, responseTime: 0 })).toBe(100)
  })

  it('an out-of-range stored split falls back to 80 / 20 (never below 50 % correctness)', () => {
    for (const bad of [0, 45, 49, 101, 105, 'x', 77.5]) {
      expect(normaliseCorrectnessPercent(bad)).toBe(80)
    }
    expect(pts({ correctnessPercent: 0, responseTime: 30 })).toBe(80)
  })

  it('a forged or out-of-range response time counts as the slowest answer (no speed share)', () => {
    for (const bad of [-5, -1000, 31, 9999, NaN, 'abc', undefined]) {
      expect(pts({ correctnessPercent: 80, responseTime: bad })).toBe(80)
    }
  })

  it('never exceeds max points nor goes below 0', () => {
    for (let c = 50; c <= 100; c += 5) {
      for (let t = 0; t <= 30; t += 3) {
        const p = pts({ correctnessPercent: c, responseTime: t })
        expect(p).toBeGreaterThanOrEqual(0)
        expect(p).toBeLessThanOrEqual(100)
      }
    }
  })
})

describe('scoringCorrectnessPercent validation', () => {
  const ok = (v) => roomUpdateSchema.safeParse({ settings: { scoringCorrectnessPercent: v } }).success

  it('accepts every whole number from 50 to 100', () => {
    for (let c = 50; c <= 100; c++) expect(ok(c)).toBe(true)
  })

  it('rejects below 50, above 100, decimals and strings', () => {
    for (const bad of [0, 45, 49, 101, 105, 77.5, '80']) expect(ok(bad)).toBe(false)
  })

  it('is optional (older clients may leave it out)', () => {
    expect(roomUpdateSchema.safeParse({ settings: {} }).success).toBe(true)
  })
})

describe('getRoomLive carries the split (Mongo fallback, Redis off in tests)', () => {
  const fakeRoom = (doc) => ({ findById: () => ({ select: (fields) => ({ lean: async () => { fakeRoom.fields = fields; return doc } }) }) })

  it('reads settings.scoringCorrectnessPercent with the live state', async () => {
    const { getRoomLive } = await import('../services/roomLiveCache.js')
    const Room = fakeRoom({ currentQuestion: 'q1', endedAt: null, settings: { scoringCorrectnessPercent: 65 } })
    const live = await getRoomLive(Room, 'r1')
    expect(fakeRoom.fields).toContain('settings.scoringCorrectnessPercent')
    expect(live).toEqual({ currentQuestion: 'q1', launchedAt: null, endedAt: null, scoringCorrectnessPercent: 65 })
  })

  it('an old room without the setting gives null (scored as 80 / 20)', async () => {
    const { getRoomLive } = await import('../services/roomLiveCache.js')
    const live = await getRoomLive(fakeRoom({ currentQuestion: 'q1', endedAt: null, settings: {} }), 'r1')
    expect(live.scoringCorrectnessPercent).toBeNull()
    expect(pts({ correctnessPercent: live.scoringCorrectnessPercent, responseTime: 30 })).toBe(80)
  })
})
