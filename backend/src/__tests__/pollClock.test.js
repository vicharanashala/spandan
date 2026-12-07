import {
  timingForLaunch,
  submissionDecision,
  buildDistribution,
  distributionIsSafe,
  mayReceiveDistribution,
  teacherChannelForJoin,
  teacherChannel,
  createTimerRegistry,
  stripAnswerKey,
  sanitizePollState,
  roomCountsPayload,
  pollGraceMs
} from '../services/pollClock.js'

const room = { _id: 'room1', teacher: 'teacher1' }

describe('poll clock', () => {
  const prevGrace = process.env.POLL_RESPONSE_GRACE_MS
  afterEach(() => {
    if (prevGrace === undefined) delete process.env.POLL_RESPONSE_GRACE_MS
    else process.env.POLL_RESPONSE_GRACE_MS = prevGrace
  })

  it('uses the question duration, and treats 0 as no deadline', () => {
    const now = 1_000_000
    expect(timingForLaunch(undefined, now).timeToAnswer).toBe(30)
    expect(timingForLaunch(undefined, now).endsAt.getTime()).toBe(now + 30_000)
    expect(timingForLaunch(45.9, now)).toMatchObject({ timeToAnswer: 45 })
    const open = timingForLaunch(0, now)
    expect(open.endsAt).toBeNull()
    expect(open.timeToAnswer).toBe(0)
    expect(timingForLaunch(-5, now).timeToAnswer).toBe(30)
  })

  it('uses grace only for a vote locked in before the stop', () => {
    process.env.POLL_RESPONSE_GRACE_MS = '0'
    const endsAt = new Date(5_000)
    expect(submissionDecision({ roomEnded: false, isCurrent: true, endsAt, now: 5_000 }).accept).toBe(false)
    // A back-dated initiatedAt does not reopen an ended room. The flag is
    // checked before initiatedAt is read.
    expect(submissionDecision({
      roomEnded: true, isCurrent: true, endsAt: new Date(9_000), initiatedAt: 0, now: 1
    }).accept).toBe(false)

    process.env.POLL_RESPONSE_GRACE_MS = '1000'
    // Still open: a new vote needs no initiatedAt.
    expect(submissionDecision({ roomEnded: false, isCurrent: true, endsAt, now: 4_999 }).accept).toBe(true)
    // After the deadline, a POST that never claims a pre-close click is rejected.
    expect(submissionDecision({ roomEnded: false, isCurrent: true, endsAt, now: 5_500 }).accept).toBe(false)
    // In-flight: click at 4.9s, POST arrives at 5.5s.
    expect(submissionDecision({
      roomEnded: false, isCurrent: true, endsAt, initiatedAt: 4_900, now: 5_500
    }).accept).toBe(true)
    // New vote started after the deadline, still inside grace.
    expect(submissionDecision({
      roomEnded: false, isCurrent: true, endsAt, initiatedAt: 5_200, now: 5_500
    }).accept).toBe(false)
    // Even a pre-close click is too late once grace has elapsed.
    expect(submissionDecision({
      roomEnded: false, isCurrent: true, endsAt, initiatedAt: 4_000, now: 6_000
    }).accept).toBe(false)

    // Teacher launched the next question at t=5s, before the 9s deadline.
    const closedAt = new Date(5_000)
    expect(submissionDecision({
      roomEnded: false, isCurrent: false, endsAt: new Date(9_000), closedAt,
      initiatedAt: 4_800, now: 5_500
    }).accept).toBe(true)
    expect(submissionDecision({
      roomEnded: false, isCurrent: false, endsAt: new Date(9_000), closedAt,
      initiatedAt: 5_100, now: 5_500
    }).accept).toBe(false)
    expect(submissionDecision({
      roomEnded: false, isCurrent: false, endsAt: null, closedAt: null, closeAt: null, now: 1
    }).accept).toBe(false)
    // Legacy closeAt is the end of grace (stop = 7s when grace is 1s).
    expect(submissionDecision({
      roomEnded: false, isCurrent: false, closeAt: new Date(8_000), initiatedAt: 6_900, now: 7_500
    }).accept).toBe(true)
    expect(submissionDecision({
      roomEnded: false, isCurrent: false, closeAt: new Date(8_000), initiatedAt: 7_200, now: 7_500
    }).accept).toBe(false)
    expect(pollGraceMs()).toBe(1000)
  })

  it('counts options from submitted answers and ignores duplicates, invalid picks, and identities', () => {
    const responses = [
      { studentId: 's1', selectedOption: 0 },
      { studentId: 's1', selectedOption: 1 },
      { studentId: 's2', selectedOptions: [0, 0, 1] },
      { studentId: 's3', selectedOption: 2 },
      { studentId: 's4', selectedOption: 9 },
      { studentId: '', selectedOption: 0 }
    ]
    const payload = buildDistribution({
      questionId: 'q1', optionCount: 4, responses, joined: 10, open: true, timeToAnswer: 30
    })
    expect(payload.answered).toBe(4)
    expect(payload.unanswered).toBe(6)
    expect(payload.options.map(o => o.count)).toEqual([2, 1, 1, 0])
    expect(payload.options.map(o => o.percentage)).toEqual([50, 25, 25, 0])
    expect(distributionIsSafe(payload)).toBe(true)
    expect(JSON.stringify(payload)).not.toMatch(/isCorrect|studentId|explanation|studentName/)

    const empty = buildDistribution({ questionId: 'q1', optionCount: 4, responses: [], joined: 3, open: true })
    expect(empty.answered).toBe(0)
    expect(empty.options.every(o => o.count === 0 && o.percentage === 0)).toBe(true)
    expect(empty.unanswered).toBe(3)
    expect(distributionIsSafe(empty)).toBe(true)
    expect(distributionIsSafe({ ...empty, studentId: 's1' })).toBe(false)
  })

  it('only the owning teacher is offered the private channel', () => {
    expect(mayReceiveDistribution({ role: 'teacher', userId: 'teacher1', room })).toBe(true)
    expect(mayReceiveDistribution({ role: 'teacher', userId: 'teacher1', room: { teacher: { _id: 'teacher1' } } })).toBe(true)
    expect(teacherChannelForJoin({ role: 'teacher', userId: 'teacher1', room })).toBe(teacherChannel('room1'))
    expect(mayReceiveDistribution({ role: 'student', userId: 'teacher1', room })).toBe(false)
    expect(mayReceiveDistribution({ role: 'teacher', userId: 'other', room })).toBe(false)
    expect(mayReceiveDistribution({ role: 'teacher', userId: '', room })).toBe(false)
    expect(teacherChannelForJoin({ role: 'student', userId: 's1', room })).toBeNull()
    expect(teacherChannelForJoin({ role: null, userId: null, room })).toBeNull()
  })

  it('strips the answer key from poll state and keeps counts off the room payload', () => {
    const question = {
      question: 'Which?',
      explanation: 'because',
      options: [{ text: 'A', isCorrect: true }, { text: 'B', isCorrect: false }]
    }
    const stripped = stripAnswerKey(question)
    expect(stripped.explanation).toBeUndefined()
    expect(stripped.options[0].isCorrect).toBeUndefined()
    expect(question.options[0].isCorrect).toBe(true)
    const state = sanitizePollState({
      roomId: 'r', questionId: 'q', open: true, endsAt: '2026-01-01T00:00:00.000Z',
      question, sanitize: stripAnswerKey
    })
    expect(state.question.options[0].isCorrect).toBeUndefined()
    expect(state.counts).toBeUndefined()
    expect(roomCountsPayload({ q1: 4 }).counts.q1).toBe(4)
    expect(() => roomCountsPayload({ q1: { count: 1, percentage: 50 } })).toThrow(/totals/)
  })

  it('a timer fires only for the question it was armed with', () => {
    jest.useFakeTimers()
    const fired = []
    const reg = createTimerRegistry((id) => fired.push(id))
    const start = Date.now()
    reg.arm('old', start + 1000, start)
    reg.arm('newer', start + 5000, start)
    reg.arm('old', start + 9000, start)
    jest.advanceTimersByTime(1000)
    expect(fired).toEqual([])
    jest.advanceTimersByTime(4000)
    expect(fired).toEqual(['newer'])
    jest.advanceTimersByTime(4000)
    expect(fired).toEqual(['newer', 'old'])
    reg.dispose()
    jest.useRealTimers()
  })
})
