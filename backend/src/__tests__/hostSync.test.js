// Co-hosts, live coordination (Phase 2): capture lock with takeover, mirrored transcript, shared review
// popups and server-side "first launch wins". Redis is off in tests, so the in-memory store is used.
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
const QuestionDraft = require('../models/QuestionDraft.js').default

// ---- fake socket.io: records every emit by channel
const sent = []
const fakeIo = { to: (ch) => ({ emit: (ev, payload) => sent.push({ ch, ev, payload }) }) }
const fakeSocket = (id, userId, name) => {
  const handlers = {}
  return {
    id, data: { userId, role: 'teacher', userName: name },
    rooms: new Set([id, 'ROOM01', 'hosts:ROOM01']), // a host that joined the room (room:join adds the hosts channel)
    on: (ev, fn) => { handlers[ev] = fn },
    to: (ch) => ({ emit: (ev, payload) => sent.push({ ch, ev, payload, from: id }) }),
    // events with an ack resolve on the reply; the others when their handler finishes
    fire: (ev, data) => new Promise((resolve) => { const r = handlers[ev](data, resolve); if (!/^capture:(claim|heartbeat|release)$/.test(ev)) Promise.resolve(r).then(resolve) })
  }
}
const ROOM = { _id: 'aaaaaaaaaaaaaaaaaaaaaaaa', code: 'ROOM01' }
const verifyRoomHost = async (s, code) => (code === ROOM.code && s.data.userId !== 'outsider' ? ROOM : null)
const nameOf = async (s) => s.data.userName

beforeAll(async () => { await mongoose.connect(process.env.MONGO_URL, { dbName: 'hostSyncTest' }) })
afterAll(async () => { await mongoose.connection.dropDatabase(); await mongoose.disconnect() })

describe('capture lock', () => {
  beforeEach(() => { sync._resetMemoryStore(); sent.length = 0 })

  it('one driver at a time; others see who it is; takeover moves it and tells the old driver', async () => {
    const a = fakeSocket('sA', 'uA', 'Asha'); const b = fakeSocket('sB', 'uB', 'Bala')
    sync.registerHostSync(fakeIo, a, { verifyRoomHost, nameOf }); sync.registerHostSync(fakeIo, b, { verifyRoomHost, nameOf })
    expect(await a.fire('capture:claim', { roomCode: 'ROOM01' })).toMatchObject({ ok: true, holder: { userId: 'uA', name: 'Asha' } })
    expect(sent).toContainEqual(expect.objectContaining({ ch: 'hosts:ROOM01', ev: 'capture:state', payload: expect.objectContaining({ holder: expect.objectContaining({ name: 'Asha' }) }) }))
    expect(await b.fire('capture:claim', { roomCode: 'ROOM01' })).toMatchObject({ ok: false, holder: { name: 'Asha' } })
    sent.length = 0
    expect(await b.fire('capture:claim', { roomCode: 'ROOM01', takeover: true })).toMatchObject({ ok: true, holder: { name: 'Bala' } })
    expect(sent).toContainEqual({ ch: 'sA', ev: 'capture:taken', payload: { roomCode: 'ROOM01', by: 'Bala' } })
    expect(await a.fire('capture:heartbeat', { roomCode: 'ROOM01' })).toEqual({ ok: false }) // A lost it
    expect(await b.fire('capture:heartbeat', { roomCode: 'ROOM01' })).toEqual({ ok: true })
  })

  it('release and disconnect free the lock for everyone; non-hosts cannot claim', async () => {
    const a = fakeSocket('sA', 'uA', 'Asha'); const x = fakeSocket('sX', 'outsider', 'X')
    sync.registerHostSync(fakeIo, a, { verifyRoomHost, nameOf }); sync.registerHostSync(fakeIo, x, { verifyRoomHost, nameOf })
    expect(await x.fire('capture:claim', { roomCode: 'ROOM01' })).toMatchObject({ ok: false, error: 'Not allowed' })
    await a.fire('capture:claim', { roomCode: 'ROOM01' })
    await a.fire('capture:release', { roomCode: 'ROOM01' })
    expect(await sync.getCaptureHolder(ROOM._id)).toBe(null)
    expect(sent.at(-1)).toEqual({ ch: 'hosts:ROOM01', ev: 'capture:state', payload: { roomCode: 'ROOM01', holder: null } })
    await a.fire('capture:claim', { roomCode: 'ROOM01' })
    await a.fire('disconnect')
    await new Promise((r) => setTimeout(r, 10))
    expect(await sync.getCaptureHolder(ROOM._id)).toBe(null)
  })

  it('the same teacher in a second tab takes it over without a prompt', async () => {
    expect((await sync.claimCapture('r2', { userId: 'u', name: 'U', socketId: 's1' })).ok).toBe(true)
    const again = await sync.claimCapture('r2', { userId: 'u', name: 'U', socketId: 's2' })
    expect(again.ok).toBe(true)
    expect(again.previous.socketId).toBe('s1')
  })

  it('only the driver can mirror the transcript; it reaches the other hosts', async () => {
    const a = fakeSocket('sA', 'uA', 'Asha'); const b = fakeSocket('sB', 'uB', 'Bala')
    sync.registerHostSync(fakeIo, a, { verifyRoomHost, nameOf }); sync.registerHostSync(fakeIo, b, { verifyRoomHost, nameOf })
    await a.fire('capture:claim', { roomCode: 'ROOM01' })
    sent.length = 0
    await b.fire('transcript:mirror', { roomCode: 'ROOM01', text: 'not the driver' })
    await a.fire('transcript:mirror', { roomCode: 'ROOM01', text: 'hello class', segment: 2, timeLeft: 300 })
    expect(sent).toEqual([{ ch: 'hosts:ROOM01', ev: 'transcript:mirror', from: 'sA', payload: { roomCode: 'ROOM01', text: 'hello class', segment: 2, timeLeft: 300, paused: false } }])
  })

  it('a review batch and its rejections are shared with the other hosts', async () => {
    const a = fakeSocket('sA', 'eeeeeeeeeeeeeeeeeeeeeeee', 'Asha') // decisions are stored, so a real user id
    sync.registerHostSync(fakeIo, a, { verifyRoomHost, nameOf })
    const q = [{ type: 'TF', question: 'Q1', options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }], timeToAnswer: 20 }]
    await a.fire('drafts:ready', { roomCode: 'ROOM01', kind: 'segment', batchId: 'b-1', questions: q })
    expect(sent.at(-1)).toMatchObject({ ch: 'hosts:ROOM01', ev: 'drafts:ready', from: 'sA', payload: { batchId: 'b-1', kind: 'segment', by: 'Asha',
      questions: [{ type: 'TF', question: 'Q1', options: q[0].options, explanation: '', timeToAnswer: 20, points: 100, segmentIndex: null }] } })
    await a.fire('batch:decision', { roomCode: 'ROOM01', batchId: 'b-1', position: 0, decision: 'rejected' })
    expect(sent.at(-1)).toMatchObject({ ev: 'batch:decision', payload: { batchId: 'b-1', position: 0, decision: 'rejected', by: 'Asha' } })
    sent.length = 0
    await a.fire('drafts:ready', { roomCode: 'ROOM01', batchId: 'b-2', questions: [] }) // empty: ignored
    await a.fire('batch:decision', { roomCode: 'ROOM01', batchId: 'b-1', position: 0, decision: 'approved' }) // launches come from the server
    await a.fire('batch:decision', { roomCode: 'ROOM01', batchId: 'b-1', position: 0, decision: 'rejected' }) // decided already
    await a.fire('drafts:ready', { roomCode: 'ROOM01', batchId: 'b-1', questions: q }) // a batch id is shared once
    expect(sent).toEqual([])
  })

  it('malformed relayed questions are dropped, text is plain and bounded (no objects reach other consoles)', async () => {
    const a = fakeSocket('sA', 'uA', 'Asha')
    sync.registerHostSync(fakeIo, a, { verifyRoomHost, nameOf })
    await a.fire('drafts:ready', { roomCode: 'ROOM01', batchId: 'evil', questions: [
      { type: 'TF', question: 'ok?', options: [{ text: { $evil: 1 }, isCorrect: true }, { text: '<b>False</b>', isCorrect: 'yes' }] },
      { type: 'HACK', question: 'x', options: [{ text: 'a' }, { text: 'b' }] },
      { type: 'MCQ', question: 'one option', options: [{ text: 'a', isCorrect: true }] },
      'not a question'
    ] })
    // one bad question: the WHOLE batch is refused, so positions can never shift between hosts
    expect(sent.filter((e) => e.ev === 'drafts:ready')).toEqual([])
    await a.fire('drafts:ready', { roomCode: 'ROOM01', batchId: 'good', questions: [
      { type: 'TF', question: 'x'.repeat(5000), options: [{ text: '<b>True</b>' + 'y'.repeat(900), isCorrect: 'yes' }, { text: 'False', isCorrect: true }] }
    ] })
    const [only] = sent.at(-1).payload.questions
    expect(only.question).toHaveLength(1000)                       // bounded text
    expect(only.options[0]).toEqual({ text: 'True' + 'y'.repeat(296), isCorrect: false }) // plain, bounded, strict boolean
  })

  it('a rejection over the socket must name a question of a batch that was really shared; non-teachers cannot touch the claim limit', async () => {
    const a = fakeSocket('sA', 'eeeeeeeeeeeeeeeeeeeeeeee', 'Asha')
    sync.registerHostSync(fakeIo, a, { verifyRoomHost, nameOf })
    expect(await a.fire('batch:decision', { roomCode: 'ROOM01', batchId: 'never-shared', position: 0, decision: 'rejected' })).toEqual({ ok: false })
    const stu = fakeSocket('sS', 'student1', 'Stu'); stu.data.role = 'student'
    sync.registerHostSync(fakeIo, stu, { verifyRoomHost, nameOf })
    expect(await stu.fire('capture:claim', { roomCode: 'ROOM01' })).toMatchObject({ ok: false, error: 'Not allowed' })
    expect(sent.filter((e) => e.ev === 'batch:decision')).toEqual([])
  })

  it('take-over handoff: only the replaced driver can hand over, once, and only to the new driver', async () => {
    const a = fakeSocket('sA', 'aaaaaaaaaaaaaaaaaaaaaaaa', 'Asha')
    const b = fakeSocket('sB', 'bbbbbbbbbbbbbbbbbbbbbbbb', 'Bala')
    const c = fakeSocket('sC', 'cccccccccccccccccccccccc', 'Chitra')
    for (const s of [a, b, c]) sync.registerHostSync(fakeIo, s, { verifyRoomHost, nameOf })
    expect(await a.fire('capture:claim', { roomCode: 'ROOM01' })).toMatchObject({ ok: true })
    expect(await b.fire('capture:claim', { roomCode: 'ROOM01', takeover: true })).toMatchObject({ ok: true })
    sent.length = 0
    expect(await c.fire('capture:handoff', { roomCode: 'ROOM01', text: 'forged', segment: 1, timeLeft: 300 })).toEqual({ ok: false }) // not the replaced driver
    expect(sent.filter((e) => e.ev === 'capture:handoff')).toEqual([])
    expect(await a.fire('capture:handoff', { roomCode: 'ROOM01', text: 'what Asha said', segment: 2, timeLeft: 312.4 })).toEqual({ ok: true })
    const got = sent.filter((e) => e.ev === 'capture:handoff')
    expect(got).toEqual([{ ch: 'sB', ev: 'capture:handoff', payload: { roomCode: 'ROOM01', text: 'what Asha said', segment: 2, timeLeft: 312, by: 'Asha' } }])
    expect(await a.fire('capture:handoff', { roomCode: 'ROOM01', text: 'again', segment: 2, timeLeft: 300 })).toEqual({ ok: false }) // once only
    expect(sent.filter((e) => e.ev === 'capture:handoff')).toHaveLength(1)
  })

  it('stored batches are size-capped (an oversized batch is refused)', async () => {
    const a = fakeSocket('sA', 'uA', 'Asha')
    sync.registerHostSync(fakeIo, a, { verifyRoomHost, nameOf })
    const fat = Array.from({ length: 20 }, () => ({ type: 'MCQ', question: 'q'.repeat(1000), explanation: 'e'.repeat(2000),
      options: Array.from({ length: 8 }, (_, i) => ({ text: 'o'.repeat(300), isCorrect: i === 0 })) }))
    await a.fire('drafts:ready', { roomCode: 'ROOM01', batchId: 'fat', questions: fat })
    expect(sent.filter((e) => e.ev === 'drafts:ready')).toEqual([])
    expect(await sync.getSharedBatch(ROOM._id, 'fat')).toBe(null)
  })

  it('limits are per user and room: a second socket of the same teacher shares them', async () => {
    const a = fakeSocket('sA', 'uA', 'Asha'); const a2 = fakeSocket('sA2', 'uA', 'Asha')
    sync.registerHostSync(fakeIo, a, { verifyRoomHost, nameOf }); sync.registerHostSync(fakeIo, a2, { verifyRoomHost, nameOf })
    const ok = []
    for (let i = 0; i < 12; i++) ok.push((await (i % 2 ? a2 : a).fire('capture:claim', { roomCode: 'ROOM01' })).ok)
    expect(ok.filter(Boolean)).toHaveLength(10) // 10 claims a minute per teacher+room, whichever socket
  })

  it('host events are rate-limited per socket', async () => {
    const a = fakeSocket('sA', 'uA', 'Asha')
    sync.registerHostSync(fakeIo, a, { verifyRoomHost, nameOf })
    await a.fire('capture:claim', { roomCode: 'ROOM01' })
    sent.length = 0
    for (let i = 0; i < 20; i++) await a.fire('transcript:mirror', { roomCode: 'ROOM01', text: 't' + i })
    expect(sent.filter((e) => e.ev === 'transcript:mirror').length).toBe(4)
  })
})

describe('first decision wins (launch or reject, atomic in Mongo)', () => {
  const R = 'bbbbbbbbbbbbbbbbbbbbbbbb', U1 = 'cccccccccccccccccccccccc', U2 = 'dddddddddddddddddddddddd'
  it('a batch position can be claimed once; release frees a launch; a rejection blocks a launch; un-batched launches are free', async () => {
    expect(await sync.claimLaunch(R, 'b', 0, U1)).toBe(true)
    expect(await sync.claimLaunch(R, 'b', 0, U2)).toBe(false)
    expect(await sync.claimLaunch(R, 'b', 1, U2)).toBe(true)
    await sync.releaseLaunch(R, 'b', 0)
    expect(await sync.claimLaunch(R, 'b', 0, U2)).toBe(true)
    expect(await sync.claimRejection(R, 'b', 5, U1)).toBe(true)
    expect(await sync.claimLaunch(R, 'b', 5, U2)).toBe(false)
    expect(await sync.claimLaunch(R, undefined, undefined, U1)).toBe(true)
    expect(await sync.claimLaunch(R, undefined, undefined, U1)).toBe(true)
  })
  it('concurrent launches of the same question: exactly one wins', async () => {
    const res = await Promise.all(Array.from({ length: 8 }, () => sync.claimLaunch(R, 'race', 0, U1)))
    expect(res.filter(Boolean)).toHaveLength(1)
  })
})

describe('API: launches, settings and bank stay in step across hosts', () => {
  const emitted = []
  const app = express()
  app.use(express.json())
  app.set('io', {
    to: (ch) => ({ emit: (ev, payload) => emitted.push({ ch, ev, payload }) }),
    in: (ch) => ({ socketsLeave: (rooms) => emitted.push({ ch, ev: 'socketsLeave', payload: rooms }) })
  })
  app.use('/api/rooms/:id/bank', require('../routes/questionBank.js').default)
  app.use('/api/rooms', require('../routes/rooms.js').default)
  app.use('/api/questions', require('../routes/questions.js').default)
  const base = { authProvider: 'local', teacherApprovalStatus: 'approved', termsVersion: TERMS_VERSION, termsAcceptedAt: new Date() }
  const tok = (u) => 'Bearer ' + jwt.sign({ userId: String(u._id) }, process.env.JWT_SECRET, { expiresIn: '1h' })
  let owner, co, room
  const q = (review) => ({
    roomId: String(room._id), type: 'TF', question: 'Shared question', status: 'approved',
    options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }], review
  })

  beforeAll(async () => {
    owner = await User.create({ ...base, name: 'Owner', email: 'o@example.com', password: 'Teacher1!x', role: 'teacher' })
    co = await User.create({ ...base, name: 'Co', email: 'c@example.com', password: 'Teacher1!x', role: 'teacher' })
    room = await Room.create({ name: 'Live', code: 'LIVE01', teacher: owner._id, coHosts: [co._id], settings: { questionFlow: 'bank' } })
  })
  beforeEach(() => { emitted.length = 0; sync._resetMemoryStore() })

  it('two hosts approve the same shared question: one launch, the other gets 409; hosts are told who launched', async () => {
    const review = { batchId: 'rb-42', position: 1, generated: { question: 'Shared question' }, source: 'segment' }
    const [r1, r2] = await Promise.all([
      request(app).post('/api/questions').set('Authorization', tok(owner)).send(q(review)),
      request(app).post('/api/questions').set('Authorization', tok(co)).send(q(review))
    ])
    expect([r1.status, r2.status].sort()).toEqual([201, 409])
    const loser = r1.status === 409 ? r1 : r2
    expect(loser.body.code).toBe('ALREADY_LAUNCHED')
    const launched = emitted.filter((e) => e.ev === 'batch:launched')
    expect(launched).toHaveLength(1)
    expect(launched[0]).toMatchObject({ ch: 'hosts:LIVE01', payload: { batchId: 'rb-42', position: 1 } })
    expect(['Owner', 'Co']).toContain(launched[0].payload.by)
  })

  it('the review log keeps the batch as the server received it, with who shared it (a client cannot forge it)', async () => {
    const QuestionReview = require('../models/QuestionReview.js').default
    const handlers = {}
    const s = { id: 'sO', data: { userId: String(owner._id), role: 'teacher', userName: 'Owner' }, rooms: new Set(['sO', 'hosts:LIVE01']), on: (e, f) => { handlers[e] = f }, to: () => ({ emit: () => {} }) }
    sync.registerHostSync({ to: () => ({ emit: () => {} }) }, s, { verifyRoomHost: async () => room, nameOf: async () => 'Owner' })
    await handlers['drafts:ready']({ roomCode: 'LIVE01', batchId: 'shared-9', questions: [{ type: 'TF', question: 'REAL generated', options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }] }] })
    const forged = { batchId: 'shared-9', position: 0, source: 'segment', sharedBy: String(co._id), generated: { type: 'TF', question: 'FORGED', options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }] } }
    await request(app).post('/api/questions').set('Authorization', tok(co)).send(q(forged)).expect(201)
    await new Promise((r) => setTimeout(r, 100))
    const entry = await QuestionReview.findOne({ batchId: 'shared-9' }).lean()
    expect(entry.generated.question).toBe('REAL generated')
    expect(String(entry.sharedBy)).toBe(String(owner._id))
    expect(String(entry.teacherId)).toBe(String(co._id))
  })

  it('the review log reserves rejections too: a rejection that lost to a launch is not logged', async () => {
    const QuestionReview = require('../models/QuestionReview.js').default
    const gen = { type: 'TF', question: 'G', options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }] }
    await request(app).post('/api/questions').set('Authorization', tok(owner)).send(q({ batchId: 'rv-1', position: 0, source: 'segment', generated: gen })).expect(201)
    const lost = await request(app).post('/api/questions/reviews').set('Authorization', tok(co))
      .send({ roomId: String(room._id), entries: [{ decision: 'rejected', batchId: 'rv-1', position: 0, source: 'segment', generated: gen }] })
    expect(lost.body.logged).toBe(0)
    const won = await request(app).post('/api/questions/reviews').set('Authorization', tok(co))
      .send({ roomId: String(room._id), entries: [{ decision: 'rejected', batchId: 'rv-1', position: 1, source: 'segment', generated: gen }] })
    expect(won.body.logged).toBe(1)
    const again = await request(app).post('/api/questions/reviews').set('Authorization', tok(co))  // same host, repeat: logged once only
      .send({ roomId: String(room._id), entries: [{ decision: 'rejected', batchId: 'rv-1', position: 1, source: 'segment', generated: gen }] })
    expect(again.body.logged).toBe(0)
    const skip = await request(app).post('/api/questions/reviews').set('Authorization', tok(owner))  // 'skipped' for a decided question
      .send({ roomId: String(room._id), entries: [{ decision: 'skipped', batchId: 'rv-1', position: 0, source: 'segment', generated: gen }] })
    expect(skip.body.logged).toBe(0)
    expect((await request(app).post('/api/questions').set('Authorization', tok(owner)).send(q({ batchId: 'rv-1', position: 1, source: 'segment', generated: gen }))).status).toBe(409)
    expect(await QuestionReview.countDocuments({ batchId: 'rv-1', decision: 'rejected', position: 0 })).toBe(0)
  })

  it("a host's OWN batch gets no sharedBy in the review log", async () => {
    const QuestionReview = require('../models/QuestionReview.js').default
    const handlers = {}
    const s = { id: 'sO2', data: { userId: String(owner._id), role: 'teacher', userName: 'Owner' }, rooms: new Set(['sO2', 'hosts:LIVE01']), on: (e, f) => { handlers[e] = f }, to: () => ({ emit: () => {} }) }
    sync.registerHostSync({ to: () => ({ emit: () => {} }) }, s, { verifyRoomHost: async () => room, nameOf: async () => 'Owner' })
    const gen = { type: 'TF', question: 'Own batch', options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }] }
    await handlers['drafts:ready']({ roomCode: 'LIVE01', batchId: 'own-1', questions: [gen] })
    await request(app).post('/api/questions').set('Authorization', tok(owner)).send(q({ batchId: 'own-1', position: 0, source: 'segment', generated: gen })).expect(201)
    await new Promise((r) => setTimeout(r, 100))
    expect((await QuestionReview.findOne({ batchId: 'own-1' }).lean()).sharedBy).toBe(null)
  })

  it('a claim error puts a Question Bank draft back (never stuck as launched)', async () => {
    const LaunchClaim = require('../models/LaunchClaim.js').default
    const d = await QuestionDraft.create({ roomId: room._id, teacherId: owner._id, segmentIndex: 0, batchId: 'bank-err', position: 0, status: 'new', type: 'TF', question: 'Bank err', options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }] })
    const spy = jest.spyOn(LaunchClaim, 'create').mockRejectedValueOnce(new Error('db down'))
    const r = await request(app).post('/api/questions').set('Authorization', tok(co)).send({ ...q({ batchId: 'bank-err-b', position: 0, source: 'bank', generated: { type: 'TF', question: 'x', options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }] } }), draftId: String(d._id) })
    spy.mockRestore()
    expect(r.status).toBe(500)
    expect((await QuestionDraft.findById(d._id)).status).toBe('new')
  })

  it('Create Q (no review batch) is never blocked', async () => {
    const a = await request(app).post('/api/questions').set('Authorization', tok(co)).send(q(null))
    const b = await request(app).post('/api/questions').set('Authorization', tok(co)).send(q(null))
    expect([a.status, b.status]).toEqual([201, 201])
    expect(emitted.some((e) => e.ev === 'batch:launched')).toBe(false)
  })

  it('a saved setting is pushed to every host console', async () => {
    await request(app).put(`/api/rooms/${room._id}`).set('Authorization', tok(co)).send({ settings: { timeToAnswer: 40 } }).expect(200)
    expect(emitted).toContainEqual(expect.objectContaining({ ch: 'hosts:LIVE01', ev: 'room:settings', payload: expect.objectContaining({ by: String(co._id) }) }))
    expect(emitted.find((e) => e.ev === 'room:settings').payload.settings.timeToAnswer).toBe(40)
  })

  it('bank launch and reject reload every host bank', async () => {
    const mk = (pos) => QuestionDraft.create({ roomId: room._id, teacherId: owner._id, segmentIndex: 0, batchId: 'bank-b', position: pos, status: 'new', type: 'TF', question: 'Bank Q' + pos, options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }] })
    const d1 = await mk(0); const d2 = await mk(1)
    await request(app).post('/api/questions').set('Authorization', tok(co)).send({ ...q(null), draftId: String(d1._id) }).expect(201)
    await request(app).patch(`/api/rooms/${room._id}/bank/${d2._id}`).set('Authorization', tok(owner)).send({ status: 'rejected' }).expect(200)
    const bank = emitted.filter((e) => e.ev === 'bank:updated').map((e) => e.ch + ' ' + e.payload.status)
    expect(bank).toEqual(expect.arrayContaining([`user:${owner._id} launched`, `user:${co._id} launched`, `user:${owner._id} rejected`, `user:${co._id} rejected`]))
  })

  it('a removed co-host leaves the room and hosts channels at once', async () => {
    const r = await Room.create({ name: 'Rm', code: 'LIVE02', teacher: owner._id, coHosts: [co._id] })
    await request(app).delete(`/api/rooms/${r._id}/cohosts/${co._id}`).set('Authorization', tok(owner)).expect(200)
    expect(emitted).toContainEqual({ ch: 'user:' + co._id, ev: 'socketsLeave', payload: ['LIVE02', 'hosts:LIVE02'] })
  })
})
