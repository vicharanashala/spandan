// Integration tests for POST /api/auth/reset-password and passwordService.js: verifies strict
// string/hex token validation against NoSQL operator injection and atomic single-use claiming.
import express from 'express'
import mongoose from 'mongoose'
import request from 'supertest'
import authRoutes from '../routes/auth.js'
import User from '../models/User.js'
import PasswordResetToken from '../models/PasswordResetToken.js'
import { generateResetToken, verifyResetToken, resetPassword } from '../services/passwordService.js'

const app = express()
app.use(express.json())
app.use('/api/auth', authRoutes)

const OLD_PASSWORD = 'OldPassword1!'
const NEW_PASSWORD = 'NewPassword1!'

const createVictimUser = (email = 'victim@example.com') => User.create({
  name: 'Victim User',
  email,
  password: OLD_PASSWORD,
  role: 'student',
  teacherApprovalStatus: 'approved'
})

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URL, { dbName: 'passwordResetSecurityTest' })
})

afterAll(async () => {
  await mongoose.disconnect()
})

beforeEach(async () => {
  await Promise.all([
    User.deleteMany({}),
    PasswordResetToken.deleteMany({})
  ])
})

describe('Password reset security — NoSQLi & atomic token claim', () => {
  describe('NoSQL injection & type validation', () => {
    it('blocks {$ne: ""} operator object on POST /api/auth/reset-password and leaves password unchanged', async () => {
      const victim = await createVictimUser()
      const realToken = await generateResetToken(victim.email)

      const res = await request(app)
        .post('/api/auth/reset-password')
        .send({ token: { $ne: '' }, password: NEW_PASSWORD })

      expect(res.status).toBe(400)
      expect(res.body.error).toMatch(/strings/i)

      const unchangedUser = await User.findById(victim._id)
      expect(await unchangedUser.comparePassword(OLD_PASSWORD)).toBe(true)
      expect(await unchangedUser.comparePassword(NEW_PASSWORD)).toBe(false)

      const tokenDoc = await PasswordResetToken.findOne({ token: realToken })
      expect(tokenDoc.used).toBe(false)
    })

    it('blocks {$gt: ""}, {$regex: ".*"}, non-string passwords, and malformed hex strings', async () => {
      const victim = await createVictimUser()
      await generateResetToken(victim.email)

      for (const body of [
        { token: { $gt: '' }, password: NEW_PASSWORD },
        { token: { $regex: '.*' }, password: NEW_PASSWORD },
        { token: ['not-a-string'], password: NEW_PASSWORD },
        { token: 'a'.repeat(64), password: [NEW_PASSWORD] },
        { token: 'short-token', password: NEW_PASSWORD },
        {}
      ]) {
        const res = await request(app).post('/api/auth/reset-password').send(body)
        expect(res.status).toBe(400)
      }

      const unchangedUser = await User.findById(victim._id)
      expect(await unchangedUser.comparePassword(OLD_PASSWORD)).toBe(true)
    })

    it('rejects non-string / operator payloads directly in verifyResetToken and resetPassword', async () => {
      const victim = await createVictimUser()
      await generateResetToken(victim.email)

      expect(await verifyResetToken({ $ne: '' })).toEqual({ valid: false, message: 'Invalid or expired token' })
      await expect(resetPassword({ $ne: '' }, NEW_PASSWORD)).rejects.toThrow(/Invalid or expired token/i)

      const unchangedUser = await User.findById(victim._id)
      expect(await unchangedUser.comparePassword(OLD_PASSWORD)).toBe(true)
    })
  })

  describe('Atomic single-use token claim', () => {
    it('allows only one request to succeed when multiple concurrent reset requests race with the same valid token', async () => {
      const victim = await createVictimUser()
      const token = await generateResetToken(victim.email)

      const attempts = Array.from({ length: 8 }, (_, idx) =>
        request(app)
          .post('/api/auth/reset-password')
          .send({ token, password: `NewPassword${idx + 1}!` })
      )

      const results = await Promise.all(attempts)
      const successes = results.filter((r) => r.status === 200)
      const failures = results.filter((r) => r.status === 400)

      expect(successes).toHaveLength(1)
      expect(failures).toHaveLength(7)
      failures.forEach((f) => {
        expect(f.body.error).toMatch(/already been used/i)
      })

      const tokenDoc = await PasswordResetToken.findOne({ token })
      expect(tokenDoc.used).toBe(true)
    })

    it('resets password cleanly with a valid 64-char token and rejects subsequent reuse', async () => {
      const victim = await createVictimUser()
      const token = await generateResetToken(victim.email)

      const first = await request(app)
        .post('/api/auth/reset-password')
        .send({ token, password: NEW_PASSWORD })
      expect(first.status).toBe(200)

      const updatedUser = await User.findById(victim._id)
      expect(await updatedUser.comparePassword(NEW_PASSWORD)).toBe(true)
      expect(await updatedUser.comparePassword(OLD_PASSWORD)).toBe(false)

      const replay = await request(app)
        .post('/api/auth/reset-password')
        .send({ token, password: 'AnotherPassword1!' })
      expect(replay.status).toBe(400)
      expect(replay.body.error).toMatch(/already been used/i)
    })

    it('rejects and deletes an expired reset token atomically', async () => {
      const victim = await createVictimUser()
      const token = await generateResetToken(victim.email)
      await PasswordResetToken.updateOne({ token }, { $set: { expires: new Date(Date.now() - 1000) } })

      const res = await request(app)
        .post('/api/auth/reset-password')
        .send({ token, password: NEW_PASSWORD })

      expect(res.status).toBe(400)
      expect(res.body.error).toMatch(/expired/i)
      expect(await PasswordResetToken.findOne({ token })).toBeNull()
    })
  })
})
