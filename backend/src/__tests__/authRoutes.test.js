// Real integration tests for /api/auth routes (Express router + auth middleware + Mongoose
// models against in-memory MongoDB). Outbound emails are mocked via emailService so OTP and
// password-reset flows execute end-to-end without network I/O.
import express from 'express'
import mongoose from 'mongoose'
import request from 'supertest'

process.env.SPANDAN_ADMIN_EMAILS = process.env.SPANDAN_ADMIN_EMAILS || 'bootadmin@example.com'

jest.mock('../services/emailService.js', () => ({
  sendRegistrationOtp: jest.fn().mockResolvedValue(true),
  sendResetPasswordEmail: jest.fn().mockResolvedValue(true),
  sendWelcomeEmail: jest.fn().mockResolvedValue(true)
}))

const User = require('../models/User.js').default
const EmailOtp = require('../models/EmailOtp.js').default
const PasswordResetToken = require('../models/PasswordResetToken.js').default
const authRoutes = require('../routes/auth.js').default
const { generateToken, clearUserCache } = require('../middleware/auth.js')
const { TERMS_VERSION } = require('../config/terms.js')
const { sendRegistrationOtp, sendResetPasswordEmail } = require('../services/emailService.js')

const app = express()
app.use(express.json())
app.use('/api/auth', authRoutes)

const makeUser = (overrides = {}) => User.create({
  name: 'Test User',
  email: `u${Math.random().toString(36).slice(2)}@example.com`,
  password: 'Password1!',
  role: 'student',
  teacherApprovalStatus: 'approved',
  termsVersion: TERMS_VERSION,
  termsAcceptedAt: new Date(),
  ...overrides
})

// Extract OTP by querying a deterministic hash check isn't directly reversible; for /register/verify
// tests we seed EmailOtp using the service or match the argument passed to sendRegistrationOtp.
beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URL, { dbName: 'authRoutesRealTest' })
})

afterAll(async () => {
  await mongoose.disconnect()
})

beforeEach(async () => {
  clearUserCache()
  jest.clearAllMocks()
  await Promise.all([
    User.deleteMany({}),
    EmailOtp.deleteMany({}),
    PasswordResetToken.deleteMany({})
  ])
})

describe('POST /api/auth/register/send-otp & /register/verify', () => {
  it('rejects null, missing, invalid, and non-string emails on send-otp with 400', async () => {
    for (const payload of [
      {},
      { email: null },
      { email: '' },
      { email: '   ' },
      { email: 'not-an-email' },
      { email: 12345 },
      { email: { $ne: null } },
      { email: ['a@example.com'] }
    ]) {
      const res = await request(app).post('/api/auth/register/send-otp').send(payload)
      expect(res.status).toBe(400)
    }
    expect(sendRegistrationOtp).not.toHaveBeenCalled()
  })

  it('rejects already-registered email on send-otp with 400', async () => {
    await makeUser({ email: 'taken@example.com' })
    const res = await request(app).post('/api/auth/register/send-otp').send({ email: 'taken@example.com' })
    expect(res.status).toBe(400)
    expect(sendRegistrationOtp).not.toHaveBeenCalled()
  })

  it('completes full student OTP signup, issues JWT, strips password, and blocks OTP replay', async () => {
    const email = 'newstudent@example.com'
    const otpRes = await request(app).post('/api/auth/register/send-otp').send({ email, name: 'New Student' })
    expect(otpRes.status).toBe(200)
    expect(sendRegistrationOtp).toHaveBeenCalledTimes(1)
    const otpCode = sendRegistrationOtp.mock.calls[0][2]
    expect(otpCode).toMatch(/^\d{6}$/)

    // Enforces resend cooldown immediately after
    const cooldownRes = await request(app).post('/api/auth/register/send-otp').send({ email })
    expect(cooldownRes.status).toBe(429)

    // Wrong OTP fails with 400
    const badOtp = await request(app).post('/api/auth/register/verify').send({
      name: 'New Student', email, password: 'Password1!', role: 'student', otp: '000000' === otpCode ? '111111' : '000000', acceptTerms: true
    })
    expect(badOtp.status).toBe(400)

    // Valid OTP creates student & logs in
    const okRes = await request(app).post('/api/auth/register/verify').send({
      name: 'New Student', email, password: 'Password1!', role: 'student', otp: otpCode, acceptTerms: true
    })
    expect(okRes.status).toBe(201)
    expect(okRes.body.token).toBeTruthy()
    expect(okRes.body.user.role).toBe('student')
    expect(okRes.body.user).not.toHaveProperty('password')

    // Replaying the same OTP fails
    const replayRes = await request(app).post('/api/auth/register/verify').send({
      name: 'New Student', email, password: 'Password1!', role: 'student', otp: otpCode, acceptTerms: true
    })
    expect(replayRes.status).toBe(400)
  })

  it('creates pending teacher on verify without issuing a token (202 pendingApproval)', async () => {
    const email = 'newteacher@example.com'
    await request(app).post('/api/auth/register/send-otp').send({ email, name: 'Prof' })
    const otpCode = sendRegistrationOtp.mock.calls[0][2]

    const res = await request(app).post('/api/auth/register/verify').send({
      name: 'Prof', email, password: 'Password1!', role: 'teacher', otp: otpCode, acceptTerms: true
    })
    expect(res.status).toBe(202)
    expect(res.body.pendingApproval).toBe(true)
    expect(res.body.token).toBeUndefined()

    const saved = await User.findOne({ email }).lean()
    expect(saved.role).toBe('teacher')
    expect(saved.teacherApprovalStatus).toBe('pending')
  })

  it('rejects null/missing/invalid role or invalid OTP format on register/verify', async () => {
    for (const payload of [
      {},
      { name: null, email: null, password: null, role: 'student', otp: '123456', acceptTerms: true },
      { name: 'A', email: 'x@example.com', password: 'Password1!', role: 'admin', otp: '123456', acceptTerms: true },
      { name: 'A', email: 'x@example.com', password: 'weak', role: 'student', otp: '123456', acceptTerms: true },
      { name: 'A', email: 'x@example.com', password: 'Password1!', role: 'student', otp: 'abc', acceptTerms: true }
    ]) {
      const res = await request(app).post('/api/auth/register/verify').send(payload)
      expect(res.status).toBe(400)
    }
  })
})

describe('POST /api/auth/login', () => {
  it('logs in approved student/teacher and blocks pending/rejected teacher with 403', async () => {
    await makeUser({ email: 's@example.com', password: 'Password1!', role: 'student' })
    await makeUser({ email: 'tpending@example.com', password: 'Password1!', role: 'teacher', teacherApprovalStatus: 'pending' })
    await makeUser({ email: 'trejected@example.com', password: 'Password1!', role: 'teacher', teacherApprovalStatus: 'rejected' })

    const ok = await request(app).post('/api/auth/login').send({ email: 'S@example.com', password: 'Password1!' })
    expect(ok.status).toBe(200)
    expect(ok.body.token).toBeTruthy()
    expect(ok.body.user).not.toHaveProperty('password')

    const pending = await request(app).post('/api/auth/login').send({ email: 'tpending@example.com', password: 'Password1!' })
    expect(pending.status).toBe(403)
    expect(pending.body.code).toBe('TEACHER_NOT_APPROVED')
    expect(pending.body.token).toBeUndefined()

    const rejected = await request(app).post('/api/auth/login').send({ email: 'trejected@example.com', password: 'Password1!' })
    expect(rejected.status).toBe(403)
    expect(rejected.body.code).toBe('TEACHER_NOT_APPROVED')
  })

  it('rejects null, missing, empty, or object (NoSQLi) login credentials cleanly', async () => {
    await makeUser({ email: 'victim@example.com', password: 'Password1!' })
    for (const payload of [
      {},
      { email: null, password: null },
      { email: '', password: '' },
      { email: { $ne: '' }, password: { $ne: '' } },
      { email: 'victim@example.com', password: null }
    ]) {
      const res = await request(app).post('/api/auth/login').send(payload)
      expect(res.status).toBe(400)
    }

    const wrong = await request(app).post('/api/auth/login').send({ email: 'victim@example.com', password: 'WrongPassword1!' })
    expect(wrong.status).toBe(401)
  })
})

describe('GET /api/auth/me, PUT /api/auth/role, PUT /api/auth/profile', () => {
  it('requires valid JWT on /me and /role, and keeps /role disabled (403)', async () => {
    expect((await request(app).get('/api/auth/me')).status).toBe(401)
    expect((await request(app).get('/api/auth/me').set('Authorization', 'Bearer bad.jwt.token')).status).toBe(401)

    const user = await makeUser()
    const auth = { Authorization: `Bearer ${generateToken(user._id)}` }

    const me = await request(app).get('/api/auth/me').set(auth)
    expect(me.status).toBe(200)
    expect(me.body.user.email).toBe(user.email)
    expect(me.body.user).not.toHaveProperty('password')

    const roleRes = await request(app).put('/api/auth/role').set(auth).send({ role: 'teacher' })
    expect(roleRes.status).toBe(403)
  })

  it('exposes isAdmin: true in /me for SPANDAN_ADMIN_EMAILS bootstrap admins', async () => {
    const boot = await makeUser({ email: 'bootadmin@example.com', role: 'teacher', isAdmin: false })
    const res = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${generateToken(boot._id)}`)
    expect(res.status).toBe(200)
    expect(res.body.user.isAdmin).toBe(true)
  })

  it('updates allowed profile fields while ignoring privilege-escalation fields', async () => {
    const user = await makeUser({ name: 'Original', role: 'student' })
    const auth = { Authorization: `Bearer ${generateToken(user._id)}` }

    const res = await request(app).put('/api/auth/profile').set(auth).send({
      name: 'Updated Name',
      bio: 'Hello world',
      role: 'teacher',
      isAdmin: true,
      teacherApprovalStatus: 'approved'
    })
    expect(res.status).toBe(200)
    expect(res.body.user.name).toBe('Updated Name')
    expect(res.body.user.role).toBe('student')
    expect(res.body.user.isAdmin).toBe(false)
  })
})

describe('PUT /api/auth/password', () => {
  it('requires authentication and rejects null/missing/wrong/weak/reused passwords', async () => {
    expect((await request(app).put('/api/auth/password').send({})).status).toBe(401)

    const user = await makeUser({ email: 'pwchange@example.com', password: 'OldPassword1!' })
    const auth = { Authorization: `Bearer ${generateToken(user._id)}` }

    for (const body of [
      {},
      { oldPassword: null, newPassword: 'NewPassword1!', confirmPassword: 'NewPassword1!' },
      { oldPassword: 'OldPassword1!', newPassword: null, confirmPassword: null },
      { oldPassword: 'WrongPassword1!', newPassword: 'NewPassword1!', confirmPassword: 'NewPassword1!' },
      { oldPassword: 'OldPassword1!', newPassword: 'weak', confirmPassword: 'weak' },
      { oldPassword: 'OldPassword1!', newPassword: 'OldPassword1!', confirmPassword: 'OldPassword1!' }
    ]) {
      const res = await request(app).put('/api/auth/password').set(auth).send(body)
      expect(res.status).toBe(400)
    }
  })

  it('rejects mismatched newPassword and confirmPassword with 400 and does NOT change password', async () => {
    const user = await makeUser({ email: 'mismatch@example.com', password: 'OldPassword1!' })
    const auth = { Authorization: `Bearer ${generateToken(user._id)}` }

    const res = await request(app).put('/api/auth/password').set(auth).send({
      oldPassword: 'OldPassword1!',
      newPassword: 'NewPassword1!',
      confirmPassword: 'DifferentPassword1!'
    })
    expect(res.status).toBe(400)

    // Old password must still work
    const loginOld = await request(app).post('/api/auth/login').send({
      email: 'mismatch@example.com',
      password: 'OldPassword1!'
    })
    expect(loginOld.status).toBe(200)
  })

  it('changes password when all validations pass and allows login with the new password', async () => {
    const user = await makeUser({ email: 'pwok@example.com', password: 'OldPassword1!' })
    const auth = { Authorization: `Bearer ${generateToken(user._id)}` }

    const res = await request(app).put('/api/auth/password').set(auth).send({
      oldPassword: 'OldPassword1!',
      newPassword: 'NewPassword1!',
      confirmPassword: 'NewPassword1!'
    })
    expect(res.status).toBe(200)

    expect((await request(app).post('/api/auth/login').send({ email: 'pwok@example.com', password: 'OldPassword1!' })).status).toBe(401)
    expect((await request(app).post('/api/auth/login').send({ email: 'pwok@example.com', password: 'NewPassword1!' })).status).toBe(200)
  })
})

describe('POST /api/auth/forgot-password & /reset-password', () => {
  it('handles missing/null/non-string email on forgot-password and avoids leaking user existence', async () => {
    for (const body of [{}, { email: null }, { email: '' }, { email: { $ne: '' } }, { email: 123 }]) {
      const res = await request(app).post('/api/auth/forgot-password').send(body)
      expect(res.status).toBe(400)
    }

    const unknown = await request(app).post('/api/auth/forgot-password').send({ email: 'nobody@example.com' })
    expect(unknown.status).toBe(200)
    expect(sendResetPasswordEmail).not.toHaveBeenCalled()
    expect(await PasswordResetToken.countDocuments({})).toBe(0)

    const user = await makeUser({ email: 'resetme@example.com', password: 'OldPassword1!' })
    const known = await request(app).post('/api/auth/forgot-password').send({ email: user.email })
    expect(known.status).toBe(200)
    expect(sendResetPasswordEmail).toHaveBeenCalledTimes(1)
    const token = sendResetPasswordEmail.mock.calls[0][1]
    expect(token).toMatch(/^[a-f0-9]{64}$/)
  })

  it('rejects null/empty/non-string/NoSQLi operator tokens on /reset-password and protects other users', async () => {
    const victim = await makeUser({ email: 'victimreset@example.com', password: 'VictimPassword1!' })
    await PasswordResetToken.create({
      email: victim.email,
      token: 'b'.repeat(64),
      expires: new Date(Date.now() + 3600000),
      used: false
    })

    for (const body of [
      {},
      { token: null, password: 'NewPassword1!' },
      { token: '', password: 'NewPassword1!' },
      { token: '   ', password: 'NewPassword1!' },
      { token: 123456, password: 'NewPassword1!' },
      { token: ['b'.repeat(64)], password: 'NewPassword1!' },
      { token: { $ne: '' }, password: 'HackedPassword1!' },
      { token: { $gt: '' }, password: 'HackedPassword1!' },
      { token: { $regex: '.*' }, password: 'HackedPassword1!' }
    ]) {
      const res = await request(app).post('/api/auth/reset-password').send(body)
      expect(res.status).toBe(400)
    }

    // Victim's original password must still log in
    const stillWorks = await request(app).post('/api/auth/login').send({
      email: victim.email,
      password: 'VictimPassword1!'
    })
    expect(stillWorks.status).toBe(200)
  })

  it('rejects expired tokens, resets once for a valid token, and rejects reuse', async () => {
    const user = await makeUser({ email: 'tokuser@example.com', password: 'OldPassword1!' })

    await PasswordResetToken.create({
      email: user.email,
      token: 'e'.repeat(64),
      expires: new Date(Date.now() - 1000),
      used: false
    })
    const expired = await request(app).post('/api/auth/reset-password').send({
      token: 'e'.repeat(64),
      password: 'NewPassword1!'
    })
    expect(expired.status).toBe(400)

    const validToken = 'c'.repeat(64)
    await PasswordResetToken.create({
      email: user.email,
      token: validToken,
      expires: new Date(Date.now() + 3600000),
      used: false
    })

    const weak = await request(app).post('/api/auth/reset-password').send({ token: validToken, password: 'weak' })
    expect(weak.status).toBe(400)

    const ok = await request(app).post('/api/auth/reset-password').send({ token: validToken, password: 'NewPassword1!' })
    expect(ok.status).toBe(200)

    const reuse = await request(app).post('/api/auth/reset-password').send({ token: validToken, password: 'AnotherPassword1!' })
    expect(reuse.status).toBe(400)

    const loginNew = await request(app).post('/api/auth/login').send({ email: user.email, password: 'NewPassword1!' })
    expect(loginNew.status).toBe(200)
  })
})
