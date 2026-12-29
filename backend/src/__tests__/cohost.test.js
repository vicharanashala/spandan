// Co-hosts (Phase 1: access + invites). The owner shares a co-host link/code; approved teachers who accept
// run the room with the owner. Only the owner may end or delete the room or manage co-hosts; co-hosts keep
// read-only access once the room has ended.
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-key'

import express from 'express'
import request from 'supertest'
import mongoose from 'mongoose'
import jwt from 'jsonwebtoken'
import rateLimit from 'express-rate-limit'

jest.mock('../services/questionService.js', () => ({ generateQuestions: jest.fn(), AI_PROVIDERS: {} }))
jest.mock('../services/generationQueue.js', () => ({
  getGenerationQueue: () => null, getBankQueue: () => null, BANK_QUEUE: 'question-bank', BANK_JOB: 'bank-generate', makeBullConnection: () => null
}))

const { TERMS_VERSION } = require('../config/terms.js')
const User = require('../models/User.js').default
const Room = require('../models/Room.js').default
const Transcript = require('../models/Transcript.js').default
const { roomRole, checkRoomHost, checkRoomOwnership } = require('../utils/roomOwnership.js')
const { canJoinRoom } = require('../services/roomJoinAuthz.js')
const { notifyHosts } = require('../services/questionBankService.js')
const { MAX_COHOSTS } = require('../services/cohostService.js')

const emitted = []
const makeApp = (limiter) => {
  const app = express()
  app.use(express.json())
  app.set('io', { to: (ch) => ({ emit: (ev, payload) => emitted.push({ ch, ev, payload }) }) })
  if (limiter) app.set('cohostLimiter', limiter)
  app.use('/api/rooms/:id/bank', require('../routes/questionBank.js').default)
  app.use('/api/rooms', require('../routes/rooms.js').default)
  app.use('/api/cohost', require('../routes/cohost.js').default)
  app.use('/api/questions', require('../routes/questions.js').default)
  app.use('/api/transcripts', require('../routes/transcripts.js').default)
  app.use('/api/responses', require('../middleware/auth.js').authenticate, require('../routes/responses.js').default)
  return app
}
const app = makeApp()

const base = { authProvider: 'local', teacherApprovalStatus: 'approved', termsVersion: TERMS_VERSION, termsAcceptedAt: new Date() }
const tokenFor = (u) => jwt.sign({ userId: String(u._id) }, process.env.JWT_SECRET, { expiresIn: '1h' })
const as = (u) => ({
  get: (p) => request(app).get(p).set('Authorization', 'Bearer ' + tokenFor(u)),
  post: (p, b) => request(app).post(p).set('Authorization', 'Bearer ' + tokenFor(u)).send(b),
  put: (p, b) => request(app).put(p).set('Authorization', 'Bearer ' + tokenFor(u)).send(b),
  patch: (p, b) => request(app).patch(p).set('Authorization', 'Bearer ' + tokenFor(u)).send(b),
  del: (p) => request(app).delete(p).set('Authorization', 'Bearer ' + tokenFor(u))
})

let owner, co, co2, outsider, pending, student, extra = [], n = 0
const mkRoom = (more = {}) => Room.create({ name: 'Room ' + (++n), code: `COH${String(n).padStart(3, '0')}`, teacher: owner._id, ...more })
const invite = async (room) => (await as(owner).post(`/api/rooms/${room._id}/cohost-invite`)).body.invite
const preview = (u, key) => as(u).post('/api/cohost/preview', { key })
const accept = (u, key) => as(u).post('/api/cohost/accept', { key })
// Link/code = a request the owner approves
const join = async (room, u) => {
  const inv = await invite(room)
  await accept(u, inv.code)
  return as(owner).post(`/api/rooms/${room._id}/cohost-requests/${u._id}/approve`)
}

describe('Co-hosts: access helpers', () => {
  const O = 'a'.repeat(24), C = 'b'.repeat(24), X = 'c'.repeat(24)
  const room = { teacher: O, coHosts: [C] }
  it('roomRole tells owner, co-host and outsider apart (raw ids or populated docs)', () => {
    expect(roomRole(room, O)).toBe('owner')
    expect(roomRole(room, C)).toBe('cohost')
    expect(roomRole(room, X)).toBe(null)
    expect(roomRole({ teacher: { _id: O }, coHosts: [{ _id: C }] }, C)).toBe('cohost')
    expect(roomRole({ teacher: O }, C)).toBe(null) // rooms created before co-hosting have no coHosts
    expect(roomRole(null, O)).toBe(null)
  })
  it('checkRoomHost: hosts allowed; co-host writes refused after the room ends; owner unchanged', () => {
    expect(checkRoomHost(room, C).ok).toBe(true)
    expect(checkRoomHost(room, X)).toMatchObject({ ok: false, status: 403 })
    expect(checkRoomHost(null, O)).toMatchObject({ ok: false, status: 404 })
    const ended = { ...room, endedAt: new Date() }
    expect(checkRoomHost(ended, C).ok).toBe(true)                         // read
    expect(checkRoomHost(ended, C, { write: true })).toMatchObject({ ok: false, status: 403 })
    expect(checkRoomHost(ended, O, { write: true }).ok).toBe(true)
  })
  it('checkRoomOwnership stays owner-only', () => {
    expect(checkRoomOwnership(room, O).ok).toBe(true)
    expect(checkRoomOwnership(room, C).ok).toBe(false)
  })
  it('socket join: co-hosts may join their room channel, other teachers may not', () => {
    expect(canJoinRoom({ role: 'teacher', userId: C, room }).ok).toBe(true)
    expect(canJoinRoom({ role: 'teacher', userId: X, room }).ok).toBe(false)
  })
  it('bank notifications go to every host', () => {
    const sent = []
    notifyHosts({ to: (ch) => ({ emit: (ev) => sent.push(ch + ' ' + ev) }) }, room, { status: 'done' })
    expect(sent).toEqual([`user:${O} bank:updated`, `user:${C} bank:updated`])
  })
})

describe('Co-hosts: invites and access (API)', () => {
  beforeAll(async () => {
    await mongoose.connect(process.env.MONGO_URL, { dbName: 'cohostTest' })
    await Room.init()
    owner = await User.create({ ...base, name: 'Owner', email: 'owner@example.com', password: 'Teacher1!x', role: 'teacher' })
    co = await User.create({ ...base, name: 'Co One', email: 'co1@example.com', password: 'Teacher1!x', role: 'teacher' })
    co2 = await User.create({ ...base, name: 'Co Two', email: 'co2@example.com', password: 'Teacher1!x', role: 'teacher' })
    outsider = await User.create({ ...base, name: 'Out', email: 'out@example.com', password: 'Teacher1!x', role: 'teacher' })
    pending = await User.create({ ...base, name: 'Pend', email: 'pend@example.com', password: 'Teacher1!x', role: 'teacher', teacherApprovalStatus: 'pending' })
    student = await User.create({ ...base, name: 'Stu', email: 'stu@example.com', password: 'Student1!x', role: 'student' })
    for (let i = 0; i < MAX_COHOSTS + 1; i++) {
      extra.push(await User.create({ ...base, name: 'T' + i, email: `t${i}@example.com`, password: 'Teacher1!x', role: 'teacher' }))
    }
  })
  afterAll(async () => {
    await mongoose.connection.dropDatabase()
    await mongoose.disconnect()
  })
  beforeEach(() => { emitted.length = 0 })

  describe('invite management (owner only)', () => {
    it('owner creates an invite: 8-character code + 32-character link token', async () => {
      const room = await mkRoom()
      const res = await as(owner).post(`/api/rooms/${room._id}/cohost-invite`)
      expect(res.status).toBe(201)
      expect(res.body.invite.code).toMatch(/^[A-HJ-NP-Z2-9]{8}$/)
      expect(res.body.invite.token).toMatch(/^[A-Za-z0-9_-]{32}$/)
      const got = await as(owner).get(`/api/rooms/${room._id}/cohost-invite`)
      expect(got.body.invite.code).toBe(res.body.invite.code)
      expect(got.body.coHosts).toEqual([])
    })
    it('co-hosts, other teachers and students cannot see or manage the invite', async () => {
      const room = await mkRoom()
      await join(room, co)
      for (const u of [co, outsider]) {
        expect((await as(u).get(`/api/rooms/${room._id}/cohost-invite`)).status).toBe(403)
        expect((await as(u).post(`/api/rooms/${room._id}/cohost-invite`)).status).toBe(403)
        expect((await as(u).del(`/api/rooms/${room._id}/cohost-invite`)).status).toBe(403)
      }
      expect((await as(student).post(`/api/rooms/${room._id}/cohost-invite`)).status).toBe(403)
    })
    it('no invite for an ended room', async () => {
      const room = await mkRoom({ isActive: false, endedAt: new Date() })
      expect((await as(owner).post(`/api/rooms/${room._id}/cohost-invite`)).status).toBe(400)
    })
    it('the invite never reaches students or co-hosts in room documents', async () => {
      const room = await mkRoom()
      await join(room, co)
      const asCo = await as(co).get(`/api/rooms/${room._id}`)
      expect(asCo.status).toBe(200)
      expect(asCo.body.room.coHostInvite).toBeUndefined()
      const asStu = await as(student).get(`/api/rooms/join/${room.code}`)
      expect(asStu.status).toBe(200)
      expect(asStu.body.room.coHostInvite).toBeUndefined()
      expect(JSON.stringify(asStu.body)).not.toMatch(/token/)
    })
    it('regenerate replaces the link and code; revoke stops both; existing co-hosts stay', async () => {
      const room = await mkRoom()
      const first = await invite(room)
      await accept(co, first.token).expect(200)
      await as(owner).post(`/api/rooms/${room._id}/cohost-requests/${co._id}/approve`).expect(200)
      const second = await invite(room)
      expect(second.code).not.toBe(first.code)
      expect((await preview(co2, first.code)).status).toBe(404)
      expect((await preview(co2, first.token)).status).toBe(404)
      expect((await preview(co2, second.code)).status).toBe(200)
      await as(owner).del(`/api/rooms/${room._id}/cohost-invite`).expect(200)
      expect((await preview(co2, second.code)).status).toBe(404)
      expect((await as(owner).get(`/api/rooms/${room._id}/cohost-invite`)).body.invite).toBe(null)
      expect(roomRole(await Room.findById(room._id), co._id)).toBe('cohost')
    })
  })

  describe('joining', () => {
    it('preview shows room and owner and that the owner must approve; code in any case with dashes; token works', async () => {
      const room = await mkRoom()
      const inv = await invite(room)
      const typed = inv.code.toLowerCase().slice(0, 4) + '-' + inv.code.toLowerCase().slice(4)
      const p = await preview(co, typed)
      expect(p.status).toBe(200)
      expect(p.body).toMatchObject({ roomId: String(room._id), roomName: room.name, ownerName: 'Owner', role: null, needsApproval: true, pending: false, full: false })
      expect((await preview(co, inv.token)).body.roomId).toBe(String(room._id))
    })
    it('unknown, malformed, revoked, expired keys and ended rooms all give the same 404', async () => {
      const msgs = new Set()
      for (const k of ['ZZZZZZZZ', 'abc', '', 'x'.repeat(200)]) { const r = await preview(co, k); expect(r.status).toBe(404); msgs.add(r.body.error) }
      const room = await mkRoom()
      const inv = await invite(room)
      await Room.updateOne({ _id: room._id }, { isActive: false, endedAt: new Date() })
      const ended = await preview(co, inv.code); expect(ended.status).toBe(404); msgs.add(ended.body.error)
      expect((await accept(co, inv.code)).status).toBe(404)
      const old = await mkRoom()
      const inv2 = await invite(old)
      await Room.updateOne({ _id: old._id }, { 'coHostInvite.createdAt': new Date(Date.now() - 25 * 3600000) }) // older than 24 hours
      const expired = await preview(co, inv2.code); expect(expired.status).toBe(404); msgs.add(expired.body.error)
      expect(msgs.size).toBe(1)
    })
    it('link/code: accepting sends a request; the owner approves (or declines); nobody joins without the owner', async () => {
      const room = await mkRoom()
      const inv = await invite(room)
      expect((await accept(co, inv.code)).body).toEqual({ roomId: String(room._id), pending: true })
      expect((await accept(co, inv.code)).body.pending).toBe(true) // idempotent
      expect(roomRole(await Room.findById(room._id), co._id)).toBe(null)
      expect((await preview(co, inv.code)).body.pending).toBe(true)
      expect((await as(co).get(`/api/rooms/${room._id}`)).status).toBe(403)
      const list = (await as(owner).get(`/api/rooms/${room._id}/cohost-invite`)).body
      expect(list.requests.map((r) => r.name)).toEqual(['Co One'])
      expect((await as(co).post(`/api/rooms/${room._id}/cohost-requests/${co._id}/approve`)).status).toBe(403) // not the owner
      await as(owner).post(`/api/rooms/${room._id}/cohost-requests/${co._id}/approve`).expect(200)
      expect(roomRole(await Room.findById(room._id), co._id)).toBe('cohost')
      expect((await accept(co, inv.code)).body.already).toBe(true)
      await accept(co2, inv.code)
      await as(owner).post(`/api/rooms/${room._id}/cohost-requests/${co2._id}/decline`).expect(200)
      expect(roomRole(await Room.findById(room._id), co2._id)).toBe(null)
      expect((await as(owner).post(`/api/rooms/${room._id}/cohost-requests/${co2._id}/approve`)).status).toBe(404) // declined: gone
      expect((await accept(owner, inv.code)).status).toBe(400)
    })
    it('approving re-checks the requester is still an approved teacher', async () => {
      const room = await mkRoom()
      const inv = await invite(room)
      const late = await User.create({ ...base, name: 'Late', email: 'late@example.com', password: 'Teacher1!x', role: 'teacher' })
      await accept(late, inv.code).expect(200)
      await User.updateOne({ _id: late._id }, { teacherApprovalStatus: 'rejected' })
      expect((await as(owner).post(`/api/rooms/${room._id}/cohost-requests/${late._id}/approve`)).status).toBe(409)
      expect(roomRole(await Room.findById(room._id), late._id)).toBe(null)
    })
    it('a removed co-host cannot come back with the old link or code: it is a new request', async () => {
      const room = await mkRoom()
      await join(room, co)
      await as(owner).del(`/api/rooms/${room._id}/cohosts/${co._id}`).expect(200)
      const inv = (await as(owner).get(`/api/rooms/${room._id}/cohost-invite`)).body.invite
      expect((await accept(co, inv.code)).body.pending).toBe(true)
      expect(roomRole(await Room.findById(room._id), co._id)).toBe(null)
    })
    it('students and teachers awaiting approval can never become co-hosts', async () => {
      const room = await mkRoom()
      const inv = await invite(room)
      expect((await accept(student, inv.code)).status).toBe(403)
      expect([401, 403]).toContain((await accept(pending, inv.code)).status) // refused at sign-in
      expect((await Room.findById(room._id).select('+coHostRequests')).coHostRequests || []).toHaveLength(0)
    })
    it(`at most ${MAX_COHOSTS} co-hosts, even when the owner approves several at the same moment`, async () => {
      const room = await mkRoom()
      const inv = await invite(room)
      for (const u of extra) await accept(u, inv.code)
      const results = await Promise.all(extra.map((u) => as(owner).post(`/api/rooms/${room._id}/cohost-requests/${u._id}/approve`)))
      expect(results.filter((r) => r.status === 200)).toHaveLength(MAX_COHOSTS)
      expect(results.filter((r) => r.status === 409)).toHaveLength(extra.length - MAX_COHOSTS)
      expect((await Room.findById(room._id)).coHosts).toHaveLength(MAX_COHOSTS)
      expect((await preview(co, inv.code)).body.full).toBe(true)
    })
    it('keys never travel in URLs (old GET routes are gone)', async () => {
      const room = await mkRoom()
      const inv = await invite(room)
      expect((await as(co).get(`/api/cohost/${inv.code}`)).status).toBe(404)
      expect((await as(co).post(`/api/cohost/${inv.code}/accept`)).status).toBe(404)
    })
    it('code lookups are rate-limited per teacher', async () => {
      const limited = makeApp(rateLimit({ windowMs: 60000, max: 3, keyGenerator: (req) => 'user:' + req.user._id }))
      const codes = []
      for (let i = 0; i < 4; i++) codes.push((await request(limited).post('/api/cohost/preview').set('Authorization', 'Bearer ' + tokenFor(outsider)).send({ key: 'ZZZZZZZZ' })).status)
      expect(codes).toEqual([404, 404, 404, 429])
    })
  })

  describe('what a co-host can do', () => {
    it('opens the room (role cohost) and sees it in their lists and dashboard counts', async () => {
      const room = await mkRoom()
      await join(room, co2)
      const r = await as(co2).get(`/api/rooms/${room._id}`)
      expect(r.status).toBe(200)
      expect(r.body.role).toBe('cohost')
      expect(r.body.room.coHosts.map((c) => c.name)).toContain('Co Two')
      expect((await as(owner).get(`/api/rooms/${room._id}`)).body.role).toBe('owner')
      const list = await as(co2).get('/api/rooms?limit=100')
      const mine = list.body.rooms.find((x) => x._id === String(room._id))
      expect(mine.role).toBe('cohost')
      expect(list.body.rooms.every((x) => x.role === 'cohost')).toBe(true) // co2 owns nothing
      expect(list.body.pagination.total).toBe(list.body.rooms.length)
      const stats = await as(co2).get('/api/rooms/stats/summary')
      expect(stats.body.stats.totalRooms).toBe(list.body.rooms.length)
      expect((await as(outsider).get(`/api/rooms/${room._id}`)).status).toBe(403)
    })
    it('saves settings, but cannot end or delete the room; the owner can', async () => {
      const room = await mkRoom()
      await join(room, co)
      expect((await as(co).put(`/api/rooms/${room._id}`, { settings: { timeToAnswer: 45 } })).status).toBe(200)
      expect((await Room.findById(room._id)).settings.timeToAnswer).toBe(45)
      expect(emitted.some((e) => e.ev === 'room:chime')).toBe(true)
      expect((await as(co).put(`/api/rooms/${room._id}`, { isActive: false })).status).toBe(403)
      expect((await as(co).put(`/api/rooms/${room._id}`, { endedAt: new Date().toISOString() })).status).toBe(403)
      expect((await as(co).del(`/api/rooms/${room._id}`)).status).toBe(403)
      expect((await Room.findById(room._id)).endedAt).toBe(null)
      expect((await as(outsider).put(`/api/rooms/${room._id}`, { settings: { timeToAnswer: 50 } })).status).toBe(403)
      expect((await as(owner).put(`/api/rooms/${room._id}`, { isActive: false })).status).toBe(200)
    })
    it('a room ended with isActive:false alone also counts as ended for co-host writes', async () => {
      const room = await mkRoom()
      await join(room, co)
      await Room.updateOne({ _id: room._id }, { isActive: false }) // no endedAt
      expect((await as(co).put(`/api/rooms/${room._id}`, { settings: { timeToAnswer: 20 } })).status).toBe(403)
    })
    it('after the room ends a co-host is read-only', async () => {
      const room = await mkRoom()
      await join(room, co)
      await as(owner).put(`/api/rooms/${room._id}`, { isActive: false }).expect(200)
      expect((await as(co).get(`/api/rooms/${room._id}`)).status).toBe(200)
      expect((await as(co).put(`/api/rooms/${room._id}`, { settings: { timeToAnswer: 20 } })).status).toBe(403)
      expect((await as(co).post('/api/transcripts', { roomId: String(room._id), segmentIndex: 0, text: 'late text' })).status).toBe(403)
      expect((await as(co).get(`/api/responses/leaderboard/${room._id}`)).status).toBe(200)
      expect((await as(co).get(`/api/responses/stats/room/${room._id}`)).status).toBe(200)
      expect((await as(co).get(`/api/responses/insights/${room._id}`)).status).toBe(200)
      expect((await as(co).get(`/api/responses/room/${room._id}/export`)).status).toBe(200)
      expect((await as(co).post(`/api/responses/leaderboard/${room._id}/segment-done`)).status).toBe(403)
    })
    it('runs the live room: transcripts, questions, review log, counts, bank', async () => {
      const room = await mkRoom({ settings: { questionFlow: 'bank' } })
      await join(room, co)
      expect((await as(co).post('/api/transcripts', { roomId: String(room._id), segmentIndex: 0, text: 'Co-host transcript text' })).status).toBe(201)
      expect((await Transcript.findOne({ roomId: room._id })).teacherId.toString()).toBe(String(co._id)) // who operated
      const q = await as(co).post('/api/questions', {
        roomId: String(room._id), question: 'Is a co-host allowed?', type: 'TF',
        options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }], timeToAnswer: 30, points: 100
      })
      expect(q.status).toBe(201)
      expect((await as(co).get(`/api/questions?roomId=${room._id}`)).status).toBe(200)
      expect((await as(co).get(`/api/responses/counts/${room._id}`)).status).toBe(200)
      expect((await as(co).get(`/api/rooms/${room._id}/bank`)).status).toBe(200)
      expect((await as(outsider).get(`/api/rooms/${room._id}/bank`)).status).toBe(403)
      expect((await as(outsider).post('/api/transcripts', { roomId: String(room._id), segmentIndex: 1, text: 'x' })).status).toBe(403)
    })
  })

  describe('removing a co-host', () => {
    it('owner removes a co-host: access ends at once and their console is told', async () => {
      const room = await mkRoom()
      await join(room, co)
      expect((await as(co).del(`/api/rooms/${room._id}/cohosts/${co._id}`)).status).toBe(403) // not even themselves
      const res = await as(owner).del(`/api/rooms/${room._id}/cohosts/${co._id}`)
      expect(res.status).toBe(200)
      expect(emitted).toContainEqual({ ch: 'user:' + co._id, ev: 'cohost:removed', payload: { roomId: String(room._id), roomCode: room.code } })
      expect((await as(co).get(`/api/rooms/${room._id}`)).status).toBe(403)
      expect((await as(owner).del(`/api/rooms/${room._id}/cohosts/${co._id}`)).status).toBe(404)
    })
  })
})
