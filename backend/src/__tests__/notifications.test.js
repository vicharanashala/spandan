// Notifications (the bell) and their first uses from co-hosting: owner told when a co-host joins, co-host told
// when removed, and invite-by-email (in-app only, same answer whether or not the email has an account).
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-key'

import express from 'express'
import request from 'supertest'
import mongoose from 'mongoose'
import jwt from 'jsonwebtoken'

jest.mock('../services/questionService.js', () => ({ generateQuestions: jest.fn(), AI_PROVIDERS: {} }))
jest.mock('../services/generationQueue.js', () => ({
  getGenerationQueue: () => null, getBankQueue: () => null, BANK_QUEUE: 'question-bank', BANK_JOB: 'bank-generate', makeBullConnection: () => null
}))

const { TERMS_VERSION } = require('../config/terms.js')
const User = require('../models/User.js').default
const Room = require('../models/Room.js').default
const Notification = require('../models/Notification.js').default
const { INVITE_SENT_MESSAGE } = require('../services/cohostService.js')

const emitted = []
const app = express()
app.use(express.json())
app.set('io', {
  to: (ch) => ({ emit: (ev, payload) => emitted.push({ ch, ev, payload }) }),
  in: () => ({ socketsLeave: () => {} })
})
app.use('/api/rooms', require('../routes/rooms.js').default)
app.use('/api/cohost', require('../routes/cohost.js').default)
app.use('/api/notifications', require('../routes/notifications.js').default)

const base = { authProvider: 'local', teacherApprovalStatus: 'approved', termsVersion: TERMS_VERSION, termsAcceptedAt: new Date() }
const as = (u) => {
  const auth = 'Bearer ' + jwt.sign({ userId: String(u._id) }, process.env.JWT_SECRET, { expiresIn: '1h' })
  return {
    get: (p) => request(app).get(p).set('Authorization', auth),
    post: (p, b) => request(app).post(p).set('Authorization', auth).send(b),
    put: (p, b) => request(app).put(p).set('Authorization', auth).send(b),
    patch: (p, b) => request(app).patch(p).set('Authorization', auth).send(b),
    del: (p) => request(app).delete(p).set('Authorization', auth)
  }
}
let owner, teacher, other, pendingT, student, n = 0
const mkRoom = (more = {}) => Room.create({ name: 'Room ' + (++n), code: `NTF${String(n).padStart(3, '0')}`, teacher: owner._id, ...more })
const listOf = async (u) => (await as(u).get('/api/notifications')).body
// Email invites are delivered just after the reply (so its timing reveals nothing): wait for them
const settle = () => new Promise((r) => setTimeout(r, 300))
const waitForCount = async (filter, n) => { for (let i = 0; i < 250; i++) { if (await Notification.countDocuments(filter) >= n) return; await new Promise((r) => setTimeout(r, 20)) } }

describe('notifications', () => {
  beforeAll(async () => {
    await mongoose.connect(process.env.MONGO_URL, { dbName: 'notificationsTest' })
    await Room.init()
    owner = await User.create({ ...base, name: 'Owner', email: 'owner@example.com', password: 'Teacher1!x', role: 'teacher' })
    teacher = await User.create({ ...base, name: 'Tara', email: 'tara@example.com', password: 'Teacher1!x', role: 'teacher' })
    other = await User.create({ ...base, name: 'Omar', email: 'omar@example.com', password: 'Teacher1!x', role: 'teacher' })
    pendingT = await User.create({ ...base, name: 'Pend', email: 'pend@example.com', password: 'Teacher1!x', role: 'teacher', teacherApprovalStatus: 'pending' })
    student = await User.create({ ...base, name: 'Stu', email: 'stu@example.com', password: 'Student1!x', role: 'student' })
  })
  afterAll(async () => { await mongoose.connection.dropDatabase(); await mongoose.disconnect() })
  beforeEach(async () => { emitted.length = 0; await Notification.deleteMany({}) })

  describe('the bell API', () => {
    it('lists only your own notifications, newest first, with the unread count; read and read-all', async () => {
      await Notification.create({ userId: teacher._id, type: 't', title: 'older', createdAt: new Date(Date.now() - 1000) })
      const newer = await Notification.create({ userId: teacher._id, type: 't', title: 'newer' })
      await Notification.create({ userId: other._id, type: 't', title: 'not yours' })
      let body = await listOf(teacher)
      expect(body.notifications.map((x) => x.title)).toEqual(['newer', 'older'])
      expect(body.unread).toBe(2)
      await as(teacher).patch(`/api/notifications/${newer._id}/read`).expect(200)
      expect((await listOf(teacher)).unread).toBe(1)
      await as(other).patch(`/api/notifications/${newer._id}/read`).expect(200) // not theirs: no effect, same answer
      await as(teacher).post('/api/notifications/read-all').expect(200)
      body = await listOf(teacher)
      expect(body.unread).toBe(0)
      expect(body.notifications.every((x) => x.read)).toBe(true)
      expect((await listOf(other)).unread).toBe(1)
    })
    it('students have a bell too; bad ids are 400; signed-out is 401', async () => {
      expect((await as(student).get('/api/notifications')).status).toBe(200)
      expect((await as(student).patch('/api/notifications/xyz/read')).status).toBe(400)
      expect((await request(app).get('/api/notifications')).status).toBe(401)
    })
  })

  describe('co-host uses', () => {
    it('link/code: the owner is told of the request (once); the teacher is told of the approval or decline', async () => {
      const room = await mkRoom()
      const inv = (await as(owner).post(`/api/rooms/${room._id}/cohost-invite`)).body.invite
      await as(teacher).post('/api/cohost/accept', { key: inv.code }).expect(200)
      await as(teacher).post('/api/cohost/accept', { key: inv.code }).expect(200)
      await waitForCount({ userId: owner._id, type: 'cohost:request' }, 1) // notify() is not awaited by the route
      await settle() // a second (duplicate) request note would land in this window
      const body = await listOf(owner)
      expect(body.notifications).toHaveLength(1)
      expect(body.notifications[0]).toMatchObject({ type: 'cohost:request', title: `Tara asks to co-host ${room.name}`, link: `/teacher/room/${room._id}`, read: false })
      expect(emitted).toContainEqual(expect.objectContaining({ ch: 'user:' + owner._id, ev: 'notification:new' }))
      await as(owner).post(`/api/rooms/${room._id}/cohost-requests/${teacher._id}/approve`).expect(200)
      await waitForCount({ userId: teacher._id, type: 'cohost:approved' }, 1)
      expect((await listOf(teacher)).notifications[0]).toMatchObject({ type: 'cohost:approved', title: `You can now co-host ${room.name}`, link: `/teacher/room/${room._id}` })
      await as(other).post('/api/cohost/accept', { key: inv.code }).expect(200)
      await as(owner).post(`/api/rooms/${room._id}/cohost-requests/${other._id}/decline`).expect(200)
      await waitForCount({ userId: other._id, type: 'cohost:declined' }, 1)
      expect((await listOf(other)).notifications[0]).toMatchObject({ type: 'cohost:declined' })
    })
    it('a removed co-host is notified', async () => {
      const room = await mkRoom({ coHosts: [teacher._id] })
      await as(owner).del(`/api/rooms/${room._id}/cohosts/${teacher._id}`).expect(200)
      await waitForCount({ userId: teacher._id, type: 'cohost:removed' }, 1)
      const body = await listOf(teacher)
      expect(body.notifications[0]).toMatchObject({ type: 'cohost:removed', title: `You were removed as co-host of ${room.name}` })
    })
  })

  describe('invite by email', () => {
    it('an approved teacher gets a PERSONAL invite: only they can use it, they join directly, the owner is told', async () => {
      const room = await mkRoom()
      const res = await as(owner).post(`/api/rooms/${room._id}/cohost-invite/email`, { email: '  TARA@example.com ' })
      expect(res.status).toBe(200)
      expect(res.body.message).toBe(INVITE_SENT_MESSAGE)
      await waitForCount({ userId: teacher._id, type: 'cohost:invite' }, 1)
      const [note] = (await listOf(teacher)).notifications
      expect(note).toMatchObject({ type: 'cohost:invite', title: `Owner invited you to co-host ${room.name}` })
      expect(note.link).toMatch(/^\/teacher\/cohost#[A-Za-z0-9_-]{32}$/) // token after '#': never sent to the server in a URL
      const key = note.link.split('#')[1]
      expect((await as(other).post('/api/cohost/preview', { key })).status).toBe(404) // someone else's invite
      expect((await as(other).post('/api/cohost/accept', { key })).status).toBe(404)
      expect((await as(teacher).post('/api/cohost/preview', { key })).body).toMatchObject({ needsApproval: false })
      expect((await as(teacher).post('/api/cohost/accept', { key })).body).toEqual({ roomId: String(room._id), already: false })
      expect((await Room.findById(room._id)).coHosts.map(String)).toContain(String(teacher._id))
      await waitForCount({ userId: owner._id, type: 'cohost:joined' }, 1)
      expect((await listOf(owner)).notifications[0]).toMatchObject({ type: 'cohost:joined', title: `Tara joined ${room.name} as co-host` })
      const stored = await Room.findById(room._id).select('+coHostPersonal').lean()
      expect(JSON.stringify(stored)).not.toContain(key) // stored hashed only (and used up on joining)
    })
    it('sending an email invite changes nothing the owner can see (no account-existence signal)', async () => {
      const room = await mkRoom()
      await as(owner).post(`/api/rooms/${room._id}/cohost-invite/email`, { email: 'tara@example.com' }).expect(200)
      await waitForCount({ userId: teacher._id, type: 'cohost:invite' }, 1)
      const after = (await as(owner).get(`/api/rooms/${room._id}/cohost-invite`)).body
      expect(after.invite).toBe(null)
      expect(after.requests).toEqual([])
      expect(after.coHosts).toEqual([])
    })
    it('one owner can send one teacher at most 3 email invites a day, and cannot use up their allowance for others', async () => {
      // The invite is written after the reply (so the reply never reveals an account). Wait until each of the first
      // 3 is really saved before the next one, so the cap check never races a slow write (flaky on a slow CI runner).
      for (let i = 0; i < 5; i++) {
        const r = await mkRoom()
        await as(owner).post(`/api/rooms/${r._id}/cohost-invite/email`, { email: 'omar@example.com' }).expect(200)
        if (i < 3) await waitForCount({ userId: other._id, type: 'cohost:invite' }, i + 1)
        else await settle()
      }
      expect(await Notification.countDocuments({ userId: other._id, type: 'cohost:invite' })).toBe(3)
      const r2 = await Room.create({ name: 'Taras room', code: 'NTF999', teacher: teacher._id })
      await as(teacher).post(`/api/rooms/${r2._id}/cohost-invite/email`, { email: 'omar@example.com' }).expect(200)
      await waitForCount({ userId: other._id, type: 'cohost:invite' }, 4) // wait for the background write, not a fixed pause
      expect(await Notification.countDocuments({ userId: other._id, type: 'cohost:invite' })).toBe(4) // another owner still gets through
    })
    it("deleting a room also deletes its co-host notifications and launch claims", async () => {
      const LaunchClaim = (await import('../models/LaunchClaim.js')).default
      const r = await mkRoom()
      await as(owner).post(`/api/rooms/${r._id}/cohost-invite/email`, { email: 'tara@example.com' }).expect(200)
      await waitForCount({ userId: teacher._id, type: 'cohost:invite', 'data.roomId': String(r._id) }, 1)
      await LaunchClaim.create({ roomId: r._id, batchId: 'b1', position: 0, userId: owner._id, decision: 'launched' })
      await as(owner).del(`/api/rooms/${r._id}`).expect(200)
      expect(await Notification.countDocuments({ 'data.roomId': String(r._id) })).toBe(0)
      expect(await LaunchClaim.countDocuments({ roomId: r._id })).toBe(0)
    })
    it('a dead unread invite (turned off) does not block a new email invite to that teacher', async () => {
      const r = await mkRoom()
      await as(owner).post(`/api/rooms/${r._id}/cohost-invite/email`, { email: 'tara@example.com' }).expect(200)
      await waitForCount({ userId: teacher._id, type: 'cohost:invite', 'data.roomId': String(r._id) }, 1)
      await as(owner).del(`/api/rooms/${r._id}/cohost-invite`).expect(200) // invite dead, still unread
      await as(owner).post(`/api/rooms/${r._id}/cohost-invite/email`, { email: 'tara@example.com' }).expect(200)
      await waitForCount({ userId: teacher._id, type: 'cohost:invite', 'data.roomId': String(r._id) }, 2)
      const live = await Notification.find({ userId: teacher._id, type: 'cohost:invite', 'data.roomId': String(r._id), link: { $ne: null } })
      expect(live).toHaveLength(1)
      expect((await as(teacher).post('/api/cohost/accept', { key: live[0].link.split('#')[1] })).status).toBe(200)
    })
    it('after a decline the same teacher must wait an hour before asking that room again', async () => {
      const r = await mkRoom()
      const inv = (await as(owner).post(`/api/rooms/${r._id}/cohost-invite`)).body.invite
      await as(other).post('/api/cohost/accept', { key: inv.code }).expect(200)
      await as(owner).post(`/api/rooms/${r._id}/cohost-requests/${other._id}/decline`).expect(200)
      const again = await as(other).post('/api/cohost/accept', { key: inv.code })
      expect(again.status).toBe(429)
    })
    it('turning off invites cancels unused email invites (their links disappear from the bell)', async () => {
      const r = await mkRoom()
      await as(owner).post(`/api/rooms/${r._id}/cohost-invite/email`, { email: 'tara@example.com' }).expect(200)
      await waitForCount({ userId: teacher._id, type: 'cohost:invite', 'data.roomId': String(r._id) }, 1)
      const note = await Notification.findOne({ userId: teacher._id, type: 'cohost:invite', 'data.roomId': String(r._id) })
      const key = note.link.split('#')[1]
      await as(owner).del(`/api/rooms/${r._id}/cohost-invite`).expect(200)
      expect((await as(teacher).post('/api/cohost/accept', { key })).status).toBe(404)
      expect((await Notification.findById(note._id)).link).toBe(null)
    })
    it('ending the room clears invites, email invites and requests', async () => {
      const r = await mkRoom()
      const inv = (await as(owner).post(`/api/rooms/${r._id}/cohost-invite`)).body.invite
      await as(other).post('/api/cohost/accept', { key: inv.code }).expect(200)
      await as(owner).post(`/api/rooms/${r._id}/cohost-invite/email`, { email: 'tara@example.com' }).expect(200)
      await waitForCount({ userId: teacher._id, type: 'cohost:invite', 'data.roomId': String(r._id) }, 1)
      await as(owner).put(`/api/rooms/${r._id}`, { isActive: false, endedAt: new Date().toISOString() }).expect(200)
      await settle()
      const after = await Room.findById(r._id).select('+coHostInvite +coHostPersonal +coHostRequests').lean()
      expect(after.coHostInvite).toBe(null)
      expect(after.coHostPersonal).toBeUndefined()
      expect(after.coHostRequests).toBeUndefined()
    })
    it('same answer for unknown emails, students, unapproved teachers, the owner, a co-host; nothing is sent', async () => {
      const room = await mkRoom({ coHosts: [other._id] })
      for (const email of ['nobody@example.com', 'stu@example.com', 'pend@example.com', 'owner@example.com', 'omar@example.com']) {
        const res = await as(owner).post(`/api/rooms/${room._id}/cohost-invite/email`, { email })
        expect(res.status).toBe(200)
        expect(res.body.message).toBe(INVITE_SENT_MESSAGE)
      }
      await settle()
      expect(await Notification.countDocuments({})).toBe(0)
    })
    it('no duplicate while an invite for the same room is unread', async () => {
      const room = await mkRoom()
      await as(owner).post(`/api/rooms/${room._id}/cohost-invite/email`, { email: 'tara@example.com' }).expect(200)
      await waitForCount({ userId: teacher._id, type: 'cohost:invite' }, 1)
      await as(owner).post(`/api/rooms/${room._id}/cohost-invite/email`, { email: 'tara@example.com' }).expect(200)
      await settle()
      expect(await Notification.countDocuments({ userId: teacher._id, type: 'cohost:invite' })).toBe(1)
    })
    it('owner only, live rooms only, valid emails only', async () => {
      const room = await mkRoom({ coHosts: [teacher._id] })
      expect((await as(teacher).post(`/api/rooms/${room._id}/cohost-invite/email`, { email: 'omar@example.com' })).status).toBe(403)
      expect((await as(owner).post(`/api/rooms/${room._id}/cohost-invite/email`, { email: 'not-an-email' })).status).toBe(400)
      const ended = await mkRoom({ isActive: false, endedAt: new Date() })
      expect((await as(owner).post(`/api/rooms/${ended._id}/cohost-invite/email`, { email: 'omar@example.com' })).status).toBe(400)
    })
  })
})
