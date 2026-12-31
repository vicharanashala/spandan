// Integration tests for atomic OTP verification (TOCTOU brute-force + single-use guarantees)
// against the in-memory MongoDB from jest-mongodb.
import crypto from 'crypto'
import mongoose from 'mongoose'
import EmailOtp from '../models/EmailOtp.js'
import { verifyRegistrationOtp } from '../services/otpService.js'

const hashOtp = (email, otp) =>
  crypto.createHash('sha256').update(`${email.trim().toLowerCase()}:${otp}`).digest('hex')

const seedOtp = (email, code, { expiresInMs = 600000, attempts = 0 } = {}) =>
  EmailOtp.create({
    email: email.trim().toLowerCase(),
    otpHash: hashOtp(email, code),
    expiresAt: new Date(Date.now() + expiresInMs),
    attempts,
    lastSentAt: new Date(),
    sendCount: 1
  })

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URL, { dbName: 'otpServiceAtomicTest' })
})

afterAll(async () => {
  await mongoose.disconnect()
})

beforeEach(async () => {
  await EmailOtp.deleteMany({})
})

describe('verifyRegistrationOtp (atomic)', () => {
  it('accepts a valid code once and deletes the OTP record', async () => {
    await seedOtp('alice@example.com', '123456')
    await expect(verifyRegistrationOtp('Alice@Example.com', '123456')).resolves.toBe(true)
    expect(await EmailOtp.findOne({ email: 'alice@example.com' })).toBeNull()

    await expect(verifyRegistrationOtp('alice@example.com', '123456')).rejects.toMatchObject({ code: 'INVALID' })
  })

  it('rejects an expired OTP with INVALID', async () => {
    await seedOtp('expired@example.com', '654321', { expiresInMs: -1000 })
    await expect(verifyRegistrationOtp('expired@example.com', '654321')).rejects.toMatchObject({ code: 'INVALID' })
  })

  it('decrements remaining attempts sequentially and deletes after the 5th mismatch', async () => {
    await seedOtp('bob@example.com', '111111')
    const msgs = []
    for (let i = 0; i < 5; i++) {
      try {
        await verifyRegistrationOtp('bob@example.com', '000000')
      } catch (err) {
        msgs.push({ code: err.code, message: err.message })
      }
    }
    expect(msgs.map(m => m.code)).toEqual(['MISMATCH', 'MISMATCH', 'MISMATCH', 'MISMATCH', 'MISMATCH'])
    expect(msgs[0].message).toContain('4 attempts left')
    expect(msgs[3].message).toContain('1 attempt left')
    expect(msgs[4].message).toBe('Incorrect code.')
    expect(await EmailOtp.findOne({ email: 'bob@example.com' })).toBeNull()
  })

  it('enforces the 5-attempt cap under 20 concurrent wrong guesses', async () => {
    await seedOtp('race@example.com', '999999')
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, (_, i) =>
        verifyRegistrationOtp('race@example.com', String(i).padStart(6, '0'))
      )
    )
    const codes = results.map(r => (r.status === 'rejected' ? r.reason.code : 'OK'))
    expect(codes.filter(c => c === 'OK')).toHaveLength(0)
    // Strictly at most 5 guesses ever reach hash comparison; the remaining 15 are blocked.
    expect(codes.filter(c => c === 'MISMATCH')).toHaveLength(5)
    expect(codes.filter(c => c === 'ATTEMPTS' || c === 'INVALID')).toHaveLength(15)
    expect(await EmailOtp.findOne({ email: 'race@example.com' })).toBeNull()
  })

  it('allows only one request to succeed when the valid code is submitted concurrently', async () => {
    await seedOtp('single@example.com', '246810')
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, () => verifyRegistrationOtp('single@example.com', '246810'))
    )
    const successes = results.filter(r => r.status === 'fulfilled')
    const failures = results.filter(r => r.status === 'rejected')
    expect(successes).toHaveLength(1)
    expect(failures).toHaveLength(9)
    expect(await EmailOtp.findOne({ email: 'single@example.com' })).toBeNull()
  })
})
