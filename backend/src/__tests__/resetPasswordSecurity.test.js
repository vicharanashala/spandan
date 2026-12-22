// Password reset must only accept a real reset token (a 64-character hex string). A query object in
// the JSON body ({"$ne": null}, {"$regex": "^a"}) used to reach findOne and match someone else's live
// token, letting anyone reset any account's password. Also: a link works exactly once, even when two
// requests race.
import express from 'express'
import request from 'supertest'
import mongoose from 'mongoose'
import crypto from 'crypto'

jest.mock('../services/emailService.js', () => ({
  sendResetPasswordEmail: jest.fn().mockResolvedValue(true),
  sendRegistrationOtp: jest.fn().mockResolvedValue(true),
  sendWelcomeEmail: jest.fn().mockResolvedValue(true)
}))

const User = require('../models/User.js').default
const PasswordResetToken = require('../models/PasswordResetToken.js').default
const authRoutes = require('../routes/auth.js').default

const app = express()
app.use(express.json())
app.use('/api/auth', authRoutes)

const NEW_PASSWORD = 'Attacker1!x'
const newToken = () => crypto.randomBytes(32).toString('hex')
const hashOf = async (email) => (await User.findOne({ email }).select('password').lean()).password

describe('password reset security', () => {
  beforeAll(async () => {
    await mongoose.connect(process.env.MONGO_URL, { dbName: 'resetPasswordSecurityTest' })
  })
  afterAll(async () => {
    await mongoose.connection.dropDatabase()
    await mongoose.disconnect()
  })
  beforeEach(async () => {
    await User.deleteMany({})
    await PasswordResetToken.deleteMany({})
    await User.create({ name: 'Victim Admin', email: 'victim@example.com', password: 'Original1!x', role: 'teacher', teacherApprovalStatus: 'approved' })
  })

  it.each([
    ['$ne null', { $ne: null }],
    ['$regex', { $regex: '^' }],
    ['$gt', { $gt: '' }],
    ['array', [newToken()]],
    ['short string', 'abc123'],
    ['uppercase hex', newToken().toUpperCase()]
  ])('rejects a non-token value (%s) and leaves the password unchanged', async (_label, token) => {
    // The victim has a live, unused token, as after "forgot password".
    await PasswordResetToken.create({ email: 'victim@example.com', token: newToken(), expires: new Date(Date.now() + 3600000) })
    const before = await hashOf('victim@example.com')

    const res = await request(app).post('/api/auth/reset-password').send({ token, password: NEW_PASSWORD })

    expect(res.status).toBe(400)
    expect(await hashOf('victim@example.com')).toBe(before)
    expect(await PasswordResetToken.countDocuments({ used: true })).toBe(0)
  })

  it('a real token resets the password once; reusing it is refused', async () => {
    const token = newToken()
    await PasswordResetToken.create({ email: 'victim@example.com', token, expires: new Date(Date.now() + 3600000) })
    const before = await hashOf('victim@example.com')

    const ok = await request(app).post('/api/auth/reset-password').send({ token, password: NEW_PASSWORD })
    expect(ok.status).toBe(200)
    expect(await hashOf('victim@example.com')).not.toBe(before)

    const again = await request(app).post('/api/auth/reset-password').send({ token, password: 'Another1!x' })
    expect(again.status).toBe(400)
    expect(again.body.error).toMatch(/already been used/)
  })

  it('two simultaneous requests with the same link: exactly one succeeds', async () => {
    const token = newToken()
    await PasswordResetToken.create({ email: 'victim@example.com', token, expires: new Date(Date.now() + 3600000) })
    const results = await Promise.all([1, 2, 3].map(() =>
      request(app).post('/api/auth/reset-password').send({ token, password: NEW_PASSWORD })))
    expect(results.filter(r => r.status === 200)).toHaveLength(1)
  })

  it('an expired token is refused', async () => {
    const token = newToken()
    // Raw insert: the TTL monitor would not have removed it yet in real life either.
    await PasswordResetToken.collection.insertOne({ email: 'victim@example.com', token, expires: new Date(Date.now() - 1000), used: false })
    const res = await request(app).post('/api/auth/reset-password').send({ token, password: NEW_PASSWORD })
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/expired/)
  })

  it('forgot-password refuses a non-string email (no token created)', async () => {
    const res = await request(app).post('/api/auth/forgot-password').send({ email: { $ne: null } })
    expect(res.status).toBe(400)
    expect(await PasswordResetToken.countDocuments({})).toBe(0)
  })

  it('forgot-password still works for a real address', async () => {
    const res = await request(app).post('/api/auth/forgot-password').send({ email: 'victim@example.com' })
    expect(res.status).toBe(200)
    expect(await PasswordResetToken.countDocuments({ email: 'victim@example.com' })).toBe(1)
  })
})
