// Real integration tests for /api/admin routes (teacher request listing, approval, rejection)
// mounted against in-memory MongoDB.
import express from 'express'
import mongoose from 'mongoose'
import request from 'supertest'

process.env.SPANDAN_ADMIN_EMAILS = process.env.SPANDAN_ADMIN_EMAILS || 'boot@example.com'

const User = require('../models/User.js').default
const adminRoutes = require('../routes/admin.js').default
const { generateToken, clearUserCache } = require('../middleware/auth.js')
const { TERMS_VERSION } = require('../config/terms.js')

const app = express()
app.use(express.json())
app.use('/api/admin', adminRoutes)

const makeUser = (overrides = {}) => User.create({
  name: 'User',
  email: `u${Math.random().toString(36).slice(2)}@example.com`,
  password: 'Password1!',
  role: 'student',
  teacherApprovalStatus: 'approved',
  termsVersion: TERMS_VERSION,
  termsAcceptedAt: new Date(),
  ...overrides
})

const auth = (u) => ({ Authorization: `Bearer ${generateToken(u._id)}` })

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URL, { dbName: 'adminRoutesRealTest' })
})

afterAll(async () => {
  await mongoose.disconnect()
})

beforeEach(async () => {
  clearUserCache()
  await User.deleteMany({})
})

describe('/api/admin authorization & role gates', () => {
  it('blocks unauthenticated (401), students (403), and non-admin teachers (403)', async () => {
    expect((await request(app).get('/api/admin/teacher-requests')).status).toBe(401)

    const student = await makeUser({ role: 'student', isAdmin: false })
    const teacher = await makeUser({ role: 'teacher', isAdmin: false })

    expect((await request(app).get('/api/admin/teacher-requests').set(auth(student))).status).toBe(403)
    expect((await request(app).get('/api/admin/teacher-requests').set(auth(teacher))).status).toBe(403)
    expect((await request(app).post(`/api/admin/teacher-requests/${new mongoose.Types.ObjectId()}/approve`).set(auth(teacher))).status).toBe(403)
  })

  it('allows DB admins and SPANDAN_ADMIN_EMAILS bootstrap admins', async () => {
    const dbAdmin = await makeUser({ role: 'teacher', isAdmin: true })
    expect((await request(app).get('/api/admin/teacher-requests').set(auth(dbAdmin))).status).toBe(200)

    const boot = await makeUser({ email: 'boot@example.com', role: 'teacher', isAdmin: false })
    expect((await request(app).get('/api/admin/teacher-requests').set(auth(boot))).status).toBe(200)
  })
})

describe('GET /api/admin/teacher-requests', () => {
  it('filters by status, reports accurate counts, rejects invalid status, and hides sensitive fields', async () => {
    const admin = await makeUser({ role: 'teacher', isAdmin: true })
    await makeUser({ role: 'teacher', teacherApprovalStatus: 'pending', researchOptOut: true })
    await makeUser({ role: 'teacher', teacherApprovalStatus: 'approved' })
    await makeUser({ role: 'teacher', teacherApprovalStatus: 'rejected', rejectionReason: 'Not staff' })
    await makeUser({ role: 'student' }) // must never appear in teacher counts

    const allRes = await request(app).get('/api/admin/teacher-requests?status=all').set(auth(admin))
    expect(allRes.status).toBe(200)
    expect(allRes.body.counts).toEqual({ pending: 1, approved: 2, rejected: 1 })
    expect(allRes.body.requests).toHaveLength(4)
    for (const r of allRes.body.requests) {
      expect(r).not.toHaveProperty('password')
      expect(r).not.toHaveProperty('researchOptOut')
    }

    const pendRes = await request(app).get('/api/admin/teacher-requests?status=pending').set(auth(admin))
    expect(pendRes.status).toBe(200)
    expect(pendRes.body.requests).toHaveLength(1)

    const badRes = await request(app).get('/api/admin/teacher-requests?status=unknown').set(auth(admin))
    expect(badRes.status).toBe(400)
  })
})

describe('POST /api/admin/teacher-requests/:id/approve & /reject', () => {
  it('approves and rejects valid teachers, handles missing/null reasons, and returns 404 for non-teachers', async () => {
    const admin = await makeUser({ role: 'teacher', isAdmin: true })
    const pending = await makeUser({ role: 'teacher', teacherApprovalStatus: 'pending' })
    const student = await makeUser({ role: 'student' })

    const appRes = await request(app).post(`/api/admin/teacher-requests/${pending._id}/approve`).set(auth(admin))
    expect(appRes.status).toBe(200)
    expect(appRes.body.user.teacherApprovalStatus).toBe('approved')

    const rejNull = await request(app).post(`/api/admin/teacher-requests/${pending._id}/reject`).set(auth(admin)).send({ reason: null })
    expect(rejNull.status).toBe(200)
    expect(rejNull.body.user.teacherApprovalStatus).toBe('rejected')
    expect(rejNull.body.user.rejectionReason).toBe('')

    const longReason = 'x'.repeat(700)
    const rejLong = await request(app).post(`/api/admin/teacher-requests/${pending._id}/reject`).set(auth(admin)).send({ reason: longReason })
    expect(rejLong.status).toBe(200)
    expect(rejLong.body.user.rejectionReason.length).toBeLessThanOrEqual(500)

    expect((await request(app).post(`/api/admin/teacher-requests/${student._id}/approve`).set(auth(admin))).status).toBe(404)
    expect((await request(app).post(`/api/admin/teacher-requests/${new mongoose.Types.ObjectId()}/reject`).set(auth(admin))).status).toBe(404)
  })

  it('returns 400 (never 500 CastError) on invalid ObjectId params', async () => {
    const admin = await makeUser({ role: 'teacher', isAdmin: true })
    const res1 = await request(app).post('/api/admin/teacher-requests/not-an-id/approve').set(auth(admin))
    const res2 = await request(app).post('/api/admin/teacher-requests/not-an-id/reject').set(auth(admin)).send({ reason: 'x' })
    expect(res1.status).toBe(400)
    expect(res2.status).toBe(400)
  })
})
