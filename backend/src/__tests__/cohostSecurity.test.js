// Co-hosts: data-leak and cross-session checks. Nothing about the invite or the co-host list may reach
// students; a socket that signs out, switches account or loses co-host rights stops receiving and sending
// host traffic; hosts of one room get nothing of another; email invites never reveal whether an account exists.
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-key'

import express from 'express'
import request from 'supertest'
import mongoose from 'mongoose'
import jwt from 'jsonwebtoken'

jest.mock('../services/questionService.js', () => ({ generateQuestions: jest.fn(), AI_PROVIDERS: {} }))
jest.mock('../services/generationQueue.js', () => ({
  getGenerationQueue: () => null, getBankQueue: () => null, BANK_QUEUE: 'question-bank', BANK_JOB: 'bank-generate', makeBullConnection: () => null
}))

const sync = require('../services/hostSync.js')
const { TERMS_VERSION } = require('../config/terms.js')
const User = require('../models/User.js').default
const Room = require('../models/Room.js').default
const RoomMember = require('../models/RoomMember.js').default
const Notification = require('../models/Notification.js').default

const emitted = []
const app = express()
app.use(express.json())
app.set('io', { to: (ch) => ({ emit: (ev, payload) => emitted.push({ ch, ev, payload }) }), in: (ch) => ({ socketsLeave: (r) => emitted.push({ ch, ev: 'socketsLeave', payload: r }) }) })
app.use('/api/rooms/:id/bank', require('../routes/questionBank.js').default)
app.use('/api/rooms', require('../routes/rooms.js').default)
app.use('/api/cohost', require('../routes/cohost.js').default)
app.use('/api/questions', require('../routes/questions.js').default)
app.use('/api/transcripts', require('../routes/transcripts.js').default)
app.use('/api/responses', require('../middleware/auth.js').authenticate, require('../routes/responses.js').default)

const base = { authProvider: 'local', teacherApprovalStatus: 'approved', termsVersion: TERMS_VERSION, termsAcceptedAt: new Date() }
const as = (u) => {
  const auth = 'Bearer ' + jwt.sign({ userId: String(u._id) }, process.env.JWT_SECRET, { expiresIn: '1h' })
  return {
    get: (p) => request(app).get(p).set('Authorization', auth),
    post: (p, b) => request(app).post(p).set('Authorization', auth).send(b),
    put: (p, b) => request(app).put(p).set('Authorization', auth).send(b),
    patch: (p, b) => request(app).patch(p).set('Authorization', auth).send(b)
  }
}
const SECRET_KEYS = /coHostInvite|"token"|"code":"[A-Z2-9]{8}"/ // the invite's token / 8-char code
let owner, co, outsider, student, room, other, invite

describe('co-host data leaks and cross-session', () => {
  beforeAll(async () => {
    await mongoose.connect(process.env.MONGO_URL, { dbName: 'cohostSecurityTest' })
    await Room.init()
    owner = await User.create({ ...base, name: 'Owner', email: 'o@sec.test', password: 'Teacher1!x', role: 'teacher' })
    co = await User.create({ ...base, name: 'Co', email: 'c@sec.test', password: 'Teacher1!x', role: 'teacher' })
    outsider = await User.create({ ...base, name: 'Out', email: 'x@sec.test', password: 'Teacher1!x', role: 'teacher' })
    student = await User.create({ ...base, name: 'Stu', email: 's@sec.test', password: 'Student1!x', role: 'student' })
    room = await Room.create({ name: 'Secure', code: 'SEC001', teacher: owner._id, coHosts: [co._id], settings: { questionFlow: 'bank' } })
    other = await Room.create({ name: 'Other room', code: 'SEC002', teacher: outsider._id })
    invite = (await as(owner).post(`/api/rooms/${room._id}/cohost-invite`)).body.invite
    await as(student).get(`/api/rooms/join/${room.code}`) // student becomes a member
  })
  afterAll(async () => { await mongoose.connection.dropDatabase(); await mongoose.disconnect() })
  beforeEach(() => { emitted.length = 0; sync._resetMemoryStore() })

  describe('the invite and the co-host list never reach the wrong people', () => {
    it('no room payload carries the invite token or code (owner, co-host, student; every route)', async () => {
      const payloads = [
        await as(owner).get(`/api/rooms/${room._id}`), await as(co).get(`/api/rooms/${room._id}`),
        await as(student).get(`/api/rooms/${room._id}`), await as(student).get(`/api/rooms/join/${room.code}`),
        await as(student).get('/api/rooms/student/room-history'), await as(student).get('/api/rooms/student/active'),
        await as(owner).get('/api/rooms?limit=100'), await as(co).get('/api/rooms?limit=100'),
        await as(co).put(`/api/rooms/${room._id}`, { settings: { timeToAnswer: 31 } })
      ]
      for (const r of payloads) {
        expect(r.status).toBe(200)
        const json = JSON.stringify(r.body)
        expect(json).not.toMatch(SECRET_KEYS)
        expect(json).not.toContain(invite.token)
        expect(json).not.toContain(invite.code)
      }
    })
    it('students never get the co-host list (teacher account ids)', async () => {
      for (const r of [await as(student).get(`/api/rooms/${room._id}`), await as(student).get(`/api/rooms/join/${room.code}`),
        await as(student).get('/api/rooms/student/room-history'), await as(student).get('/api/rooms/student/active')]) {
        expect(JSON.stringify(r.body)).not.toContain(String(co._id))
        expect(JSON.stringify(r.body)).not.toContain('coHosts')
      }
    })
    it('the invite and co-host emails are owner-only', async () => {
      for (const u of [co, outsider, student]) expect((await as(u).get(`/api/rooms/${room._id}/cohost-invite`)).status).toBe(403)
      const mine = await as(owner).get(`/api/rooms/${room._id}/cohost-invite`)
      expect(mine.body.coHosts[0]).toMatchObject({ name: 'Co', email: 'c@sec.test' })
    })
    it('students cannot preview or accept co-host invites', async () => {
      expect((await as(student).post('/api/cohost/preview', { key: invite.code })).status).toBe(403)
      expect((await as(student).post('/api/cohost/accept', { key: invite.token })).status).toBe(403)
    })
  })

  describe('owner controls', () => {
    it('the owner can remove a co-host after the room has ended, and access ends', async () => {
      const ended = await Room.create({ name: 'Ended', code: 'SEC009', teacher: owner._id, coHosts: [co._id], isActive: false, endedAt: new Date() })
      expect((await as(co).get(`/api/rooms/${ended._id}`)).status).toBe(200) // read access after the end
      await request(app).delete(`/api/rooms/${ended._id}/cohosts/${co._id}`).set('Authorization', 'Bearer ' + jwt.sign({ userId: String(owner._id) }, process.env.JWT_SECRET)).expect(200)
      expect((await as(co).get(`/api/rooms/${ended._id}`)).status).toBe(403)
    })
    it("a settings broadcast names its room (consoles of other rooms ignore it)", async () => {
      emitted.length = 0
      await as(co).put(`/api/rooms/${room._id}`, { settings: { timeToAnswer: 33 } }).expect(200)
      expect(emitted.find((e) => e.ev === 'room:settings').payload.roomCode).toBe('SEC001')
    })
    it('pending requests and personal invites never appear in room payloads', async () => {
      await request(app).post('/api/cohost/accept').set('Authorization', 'Bearer ' + jwt.sign({ userId: String(outsider._id) }, process.env.JWT_SECRET)).send({ key: invite.code }).expect(200)
      for (const r of [await as(co).get(`/api/rooms/${room._id}`), await as(student).get(`/api/rooms/${room._id}`), await as(owner).get(`/api/rooms/${room._id}`)]) {
        expect(JSON.stringify(r.body)).not.toMatch(/coHostRequests|coHostPersonal|tokenHash/)
      }
    })
  })

  describe('rooms stay separate', () => {
    it("a co-host of one room gets nothing of another teacher's room", async () => {
      const probes = [
        as(co).get(`/api/rooms/${other._id}`), as(co).put(`/api/rooms/${other._id}`, { settings: { timeToAnswer: 20 } }),
        as(co).get(`/api/rooms/${other._id}/cohost-invite`), as(co).get(`/api/rooms/${other._id}/bank`),
        as(co).get(`/api/responses/leaderboard/${other._id}`), as(co).get(`/api/responses/room/${other._id}/export`),
        as(co).get(`/api/responses/stats/room/${other._id}`), as(co).get(`/api/questions?roomId=${other._id}`),
        as(co).post('/api/transcripts', { roomId: String(other._id), segmentIndex: 0, text: 'x' })
      ]
      for (const r of await Promise.all(probes)) expect(r.status).toBe(403)
    })
    it('socket host events are checked per room code', async () => {
      const handlers = {}
      const s = { id: 'sC', data: { userId: String(co._id), role: 'teacher', userName: 'Co' }, rooms: new Set(['sC']), on: (e, f) => { handlers[e] = f }, to: (ch) => ({ emit: (ev, p) => emitted.push({ ch, ev, p }) }) }
      const verifyRoomHost = async (sock, code) => (code === 'SEC001' ? room : null) // co hosts SEC001 only
      sync.registerHostSync({ to: (ch) => ({ emit: (ev, p) => emitted.push({ ch, ev, p }) }) }, s, { verifyRoomHost, nameOf: async () => 'Co' })
      const ack = await new Promise((r) => handlers['capture:claim']({ roomCode: 'SEC002' }, r))
      expect(ack.ok).toBe(false)
      await handlers['drafts:ready']({ roomCode: 'SEC002', batchId: 'b', questions: [{ q: 1 }] })
      expect(emitted.filter((e) => String(e.ch).includes('SEC002'))).toEqual([])
    })
  })

  describe('sockets that sign out, switch account or lose rights', () => {
    const fakeSocket = (userId, rooms) => {
      const handlers = {}
      const s = {
        id: 's-' + userId, data: { userId, role: 'teacher', userName: 'N' }, rooms: new Set(['s-' + userId, ...rooms]),
        on: (e, f) => { handlers[e] = f }, to: (ch) => ({ emit: (ev, p) => emitted.push({ ch, ev, p, from: s.id }) }),
        leave: (r) => s.rooms.delete(r), handlers
      }
      return s
    }
    const io = { to: (ch) => ({ emit: (ev, p) => emitted.push({ ch, ev, p }) }) }
    const verifyRoomHost = async () => room

    it('a removed co-host (out of the hosts channel) can no longer mirror text or keep the lock', async () => {
      const s = fakeSocket('cohost', ['SEC001', 'hosts:SEC001', 'user:cohost'])
      sync.registerHostSync(io, s, { verifyRoomHost, nameOf: async () => 'Co' })
      expect((await new Promise((r) => s.handlers['capture:claim']({ roomCode: 'SEC001' }, r))).ok).toBe(true)
      s.rooms.delete('hosts:SEC001') // what socketsLeave does on removal
      emitted.length = 0
      s.handlers['transcript:mirror']({ roomCode: 'SEC001', text: 'injected after removal' })
      expect(emitted.filter((e) => e.ev === 'transcript:mirror')).toEqual([])
      expect(await new Promise((r) => s.handlers['capture:heartbeat']({ roomCode: 'SEC001' }, r))).toEqual({ ok: false })
    })
    it('removing a co-host who is capturing frees the lock for the other hosts', async () => {
      await sync.claimCapture(String(room._id), { userId: String(co._id), name: 'Co', socketId: 'sX' })
      const r2 = await Room.create({ name: 'R2', code: 'SEC003', teacher: owner._id, coHosts: [co._id] })
      await sync.claimCapture(String(r2._id), { userId: String(co._id), name: 'Co', socketId: 'sX' })
      await as(owner).post(`/api/rooms/${r2._id}/cohost-invite`)
      await request(app).delete(`/api/rooms/${r2._id}/cohosts/${co._id}`).set('Authorization', 'Bearer ' + jwt.sign({ userId: String(owner._id) }, process.env.JWT_SECRET)).expect(200)
      expect(await sync.getCaptureHolder(String(r2._id))).toBe(null)
      expect(emitted).toContainEqual({ ch: 'hosts:SEC003', ev: 'capture:state', payload: { roomCode: 'SEC003', holder: null } })
      expect(await sync.getCaptureHolder(String(room._id))).not.toBe(null) // other rooms untouched
    })
    it('signing out / token expiry: leaves private + hosts channels, frees the lock, stops mirroring', async () => {
      const s = fakeSocket('u1', ['SEC001', 'hosts:SEC001', 'user:u1'])
      sync.registerHostSync(io, s, { verifyRoomHost, nameOf: async () => 'U1' })
      await new Promise((r) => s.handlers['capture:claim']({ roomCode: 'SEC001' }, r))
      sync.dropIdentity(io, s)
      s.data.userId = null
      await new Promise((r) => setTimeout(r, 10))
      expect([...s.rooms].sort()).toEqual(['SEC001', 's-u1'].sort()) // room channel kept, private + hosts gone
      expect(await sync.getCaptureHolder(String(room._id))).toBe(null)
      emitted.length = 0
      s.handlers['transcript:mirror']({ roomCode: 'SEC001', text: 'after sign-out' })
      expect(emitted.filter((e) => e.ev === 'transcript:mirror')).toEqual([])
    })
    it('switching account on the same connection leaves every channel of the previous user', () => {
      const s = fakeSocket('userA', ['SEC001', 'hosts:SEC001', 'user:userA'])
      sync.dropIdentity(io, s, { allRooms: true })
      expect([...s.rooms]).toEqual(['s-userA'])
    })
  })

  describe('email invites reveal nothing', () => {
    it('the reply is sent before any account lookup (same timing for real and unknown emails)', async () => {
      const spy = jest.spyOn(User, 'findOne').mockImplementation(() => ({ select: () => ({ lean: () => new Promise(() => {}) }) })) // lookup never finishes
      const res = await as(owner).post(`/api/rooms/${room._id}/cohost-invite/email`, { email: 'x@sec.test' })
      spy.mockRestore()
      expect(res.status).toBe(200)
      expect(res.body).toEqual({ message: "If this is an approved Spandan teacher, they'll get the invite in their notifications." })
    })
    it('notifications are private to their owner', async () => {
      await Notification.create({ userId: co._id, type: 't', title: 'for co only' })
      const notifRoutes = express(); notifRoutes.use(express.json()); notifRoutes.use('/n', require('../routes/notifications.js').default)
      const tok = (u) => 'Bearer ' + jwt.sign({ userId: String(u._id) }, process.env.JWT_SECRET)
      const theirs = await request(notifRoutes).get('/n').set('Authorization', tok(outsider))
      expect(JSON.stringify(theirs.body)).not.toContain('for co only')
      const n = await Notification.findOne({ title: 'for co only' })
      await request(notifRoutes).patch(`/n/${n._id}/read`).set('Authorization', tok(outsider)).expect(200)
      expect((await Notification.findById(n._id)).readAt).toBe(null) // someone else's: untouched
    })
  })
})
