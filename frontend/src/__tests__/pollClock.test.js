import { deadlineOffset, secondsRemaining } from '../lib/pollClock'

describe('frontend poll clock', () => {
  it('counts down from the server deadline, correcting a skewed client clock', () => {
    const serverNow = '2026-01-01T00:00:00.000Z'
    const clientNow = new Date(serverNow).getTime() + 5000
    const offset = deadlineOffset(serverNow, clientNow)
    expect(offset).toBe(5000)
    const endsAt = '2026-01-01T00:00:30.000Z'
    expect(secondsRemaining(endsAt, offset, clientNow)).toBe(30)
    expect(secondsRemaining(endsAt, offset, clientNow + 29_100)).toBe(1)
    expect(secondsRemaining(endsAt, offset, clientNow + 31_000)).toBe(0)
    expect(secondsRemaining(null, offset, clientNow)).toBeNull()
  })
})
