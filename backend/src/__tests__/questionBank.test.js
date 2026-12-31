// Question Bank (Session Mode "Question Bank"): each segment's text is saved and generated into drafts in the
// background; the teacher launches drafts from the bank popup. The model is faked: nothing reaches a provider.
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-key'
process.env.BANK_RETRY_DELAY_MS = '5' // inline retries wait ~30 s in real use

import express from 'express'
import request from 'supertest'
import mongoose from 'mongoose'
import jwt from 'jsonwebtoken'

const mockGenerate = jest.fn()
const mockTopUp = jest.fn(async () => [])
jest.mock('../services/questionService.js', () => ({
  generateQuestions: (...args) => mockGenerate(...args),
  topUpQuestions: (...args) => mockTopUp(...args),
  AI_PROVIDERS: {}
}))
let mockQueue = null
jest.mock('../services/generationQueue.js', () => ({
  getGenerationQueue: () => null,
  getBankQueue: () => mockQueue,
  BANK_QUEUE: 'question-bank',
  BANK_JOB: 'bank-generate',
  makeBullConnection: () => null
}))

const { TERMS_VERSION } = require('../config/terms.js')
const User = require('../models/User.js').default
const Room = require('../models/Room.js').default
const Transcript = require('../models/Transcript.js').default
const QuestionDraft = require('../models/QuestionDraft.js').default
const QuestionReview = require('../models/QuestionReview.js').default
const Question = require('../models/Question.js').default
const bankRoutes = require('../routes/questionBank.js').default
const questionRoutes = require('../routes/questions.js').default
const roomRoutes = require('../routes/rooms.js').default
const { roomSettingsSchema } = require('../middleware/validation.js')

const emitted = []
const app = express()
app.use(express.json())
app.set('io', { to: (ch) => ({ emit: (ev, payload) => emitted.push({ ch, ev, payload }) }) })
app.use('/api/rooms/:id/bank', bankRoutes)
app.use('/api/rooms', roomRoutes)
app.use('/api/questions', questionRoutes)

const base = { authProvider: 'local', teacherApprovalStatus: 'approved', termsVersion: TERMS_VERSION, termsAcceptedAt: new Date() }
const tokenFor = (u) => jwt.sign({ userId: String(u._id) }, process.env.JWT_SECRET, { expiresIn: '1h' })
const TEXT = 'Today we discuss database transactions, atomicity and isolation levels in detail for the class.'
const generated = (n = 2) => Array.from({ length: n }, (_, i) => ({
  type: 'TF', question: `Statement ${i + 1}`, options: [{ text: 'True', isCorrect: i % 2 === 0 }, { text: 'False', isCorrect: i % 2 === 1 }], explanation: 'because'
}))
const waitFor = async (fn, ms = 2000) => {
  const end = Date.now() + ms
  while (Date.now() < end) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 20)) }
  return false
}

let owner, other, student, tok, tokOther, tokStudent, n = 0
const bankRoom = (extra = {}) => Room.create({ name: 'Bank', code: `BANK${String(++n).padStart(2, '0')}`, teacher: owner._id, settings: { questionFlow: 'bank', questionsPerSegment: 3, questionTypeMix: { MCQ: 0, TF: 100, MSQ: 0 } }, ...extra })
const post = (path, body, t = tok) => request(app).post(path).set('Authorization', 'Bearer ' + t).send(body)

describe('Question Bank', () => {
  beforeAll(async () => {
    await mongoose.connect(process.env.MONGO_URL, { dbName: 'questionBankTest' })
    await QuestionDraft.init() // unique index (batchId, position)
    owner = await User.create({ ...base, name: 'Owner', email: 'owner@example.com', password: 'Teacher1!x', role: 'teacher' })
    other = await User.create({ ...base, name: 'Other', email: 'other@example.com', password: 'Teacher1!x', role: 'teacher' })
    student = await User.create({ ...base, name: 'Stu', email: 'stu@example.com', password: 'Student1!x', role: 'student' })
    tok = tokenFor(owner); tokOther = tokenFor(other); tokStudent = tokenFor(student)
  })
  afterAll(async () => {
    await mongoose.connection.dropDatabase()
    await mongoose.disconnect()
  })
  beforeEach(() => { mockGenerate.mockReset(); mockTopUp.mockReset(); mockTopUp.mockResolvedValue([]); mockQueue = null; emitted.length = 0 })

  describe('POST /bank/batches', () => {
    it('only the owning teacher of a live Question Bank room may post', async () => {
      const room = await bankRoom()
      const segRoom = await Room.create({ name: 'Seg', code: 'SEGM01', teacher: owner._id })
      const ended = await bankRoom({ isActive: false, endedAt: new Date() })
      const body = { segmentIndex: 0, text: TEXT, duration: 60 }
      expect((await post(`/api/rooms/${room._id}/bank/batches`, body, tokOther)).status).toBe(403)
      expect((await post(`/api/rooms/${room._id}/bank/batches`, body, tokStudent)).status).toBe(403)
      expect((await post(`/api/rooms/${segRoom._id}/bank/batches`, body)).status).toBe(400)
      expect((await post(`/api/rooms/${ended._id}/bank/batches`, body)).status).toBe(400)
      expect((await post('/api/rooms/not-an-id/bank/batches', body)).status).toBe(400)
      expect(mockGenerate).not.toHaveBeenCalled()
    })

    it('rejects a bad segmentIndex or non-string text', async () => {
      const room = await bankRoom()
      for (const body of [{ segmentIndex: -1, text: TEXT }, { segmentIndex: 1.5, text: TEXT }, { segmentIndex: '2', text: TEXT }, { segmentIndex: 0, text: { $gt: '' } }, { segmentIndex: 0, text: 5 }]) {
        expect((await post(`/api/rooms/${room._id}/bank/batches`, body)).status).toBe(400)
      }
    })

    it('saves the transcript and generates drafts with the ROOM settings (inline, no Redis)', async () => {
      const room = await bankRoom()
      mockGenerate.mockResolvedValue(generated(3))
      const res = await post(`/api/rooms/${room._id}/bank/batches`, { segmentIndex: 0, text: TEXT, duration: 120, config: { numQuestions: 10 } })
      expect(res.status).toBe(202)
      expect(res.body.generation).toBe('pending')
      expect(await waitFor(async () => (await QuestionDraft.countDocuments({ roomId: room._id })) === 3)).toBe(true)
      expect(mockGenerate).toHaveBeenCalledTimes(1)
      const [text, cfg] = mockGenerate.mock.calls[0]
      expect(text).toBe(TEXT)
      expect(cfg).toEqual({ numQuestions: 3, difficulty: 'medium', provider: 'minimax', questionTypeMix: { MCQ: 0, TF: 100, MSQ: 0 }, topUp: false, extra: 0 })
      expect(mockTopUp).not.toHaveBeenCalled() // a full batch is never topped up
      const t = await Transcript.findOne({ roomId: room._id }).lean()
      expect(t.generation).toBe('done')
      expect(t.duration).toBe(120)
      expect(await waitFor(() => emitted.some((e) => e.ev === 'bank:updated'))).toBe(true)
      const ev = emitted.find((e) => e.ev === 'bank:updated')
      expect(ev.ch).toBe('user:' + String(owner._id)) // the teacher only, never the room
      expect(ev.payload).toEqual({ segmentIndex: 0, status: 'done', count: 3 })
    })

    it('posting the same segment twice keeps the first batch and generates once', async () => {
      const room = await bankRoom()
      mockGenerate.mockResolvedValue(generated(2))
      const a = await post(`/api/rooms/${room._id}/bank/batches`, { segmentIndex: 4, text: TEXT })
      const b = await post(`/api/rooms/${room._id}/bank/batches`, { segmentIndex: 4, text: TEXT + ' again' })
      expect(a.status).toBe(202)
      expect(b.status).toBe(200)
      expect(b.body.batchId).toBe(a.body.batchId)
      await waitFor(async () => (await QuestionDraft.countDocuments({ roomId: room._id })) === 2)
      expect(mockGenerate).toHaveBeenCalledTimes(1)
      expect(await Transcript.countDocuments({ roomId: room._id })).toBe(1)
    })

    it('a short batch is saved at once, then topped up once for only the missing questions', async () => {
      const room = await bankRoom() // 3 questions per segment
      mockGenerate.mockResolvedValue(generated(1))
      let firstSaveSeen = false
      mockTopUp.mockImplementation(async (text, cfg, have) => {
        firstSaveSeen = (await QuestionDraft.countDocuments({ roomId: room._id })) === 1 // the good one is already saved
        expect(text).toBe(TEXT)
        expect(have).toHaveLength(1)
        return [{ ...generated(1)[0], question: 'Top-up A' }, { ...generated(1)[0], question: 'Top-up B' }]
      })
      await post(`/api/rooms/${room._id}/bank/batches`, { segmentIndex: 1, text: TEXT })
      expect(await waitFor(async () => (await QuestionDraft.countDocuments({ roomId: room._id })) === 3)).toBe(true)
      expect(firstSaveSeen).toBe(true)
      expect(mockTopUp).toHaveBeenCalledTimes(1)
      const drafts = await QuestionDraft.find({ roomId: room._id }).sort({ position: 1 }).lean()
      expect(drafts.map((d) => [d.position, d.question])).toEqual([[0, 'Statement 1'], [1, 'Top-up A'], [2, 'Top-up B']])
      expect(emitted.find((e) => e.ev === 'bank:updated')?.payload).toEqual({ segmentIndex: 1, status: 'done', count: 3 })
    })

    it('a top-up that brings nothing keeps the questions already saved', async () => {
      const room = await bankRoom()
      mockGenerate.mockResolvedValue(generated(2))
      await post(`/api/rooms/${room._id}/bank/batches`, { segmentIndex: 1, text: TEXT })
      expect(await waitFor(async () => (await Transcript.findOne({ roomId: room._id }).lean())?.generation === 'done')).toBe(true)
      expect(mockTopUp).toHaveBeenCalledTimes(1)
      expect(await QuestionDraft.countDocuments({ roomId: room._id })).toBe(2)
    })

    it('an empty or failed batch is retried by itself (no teacher action) and then succeeds', async () => {
      const room = await bankRoom()
      mockGenerate.mockRejectedValueOnce(Object.assign(new Error('Generation produced 0 usable questions'), { name: 'GenerationEmptyError' })).mockResolvedValueOnce(generated(3))
      await post(`/api/rooms/${room._id}/bank/batches`, { segmentIndex: 2, text: TEXT })
      expect(await waitFor(async () => (await QuestionDraft.countDocuments({ roomId: room._id })) === 3)).toBe(true)
      expect(mockGenerate).toHaveBeenCalledTimes(2)
      expect((await Transcript.findOne({ roomId: room._id }).lean()).generation).toBe('done')
      expect(emitted.filter((e) => e.ev === 'bank:updated').map((e) => e.payload.status)).toEqual(['done']) // the teacher never saw a failure
    })

    it('short text is saved but never sent to the model', async () => {
      const room = await bankRoom()
      const res = await post(`/api/rooms/${room._id}/bank/batches`, { segmentIndex: 1, text: 'too short' })
      expect(res.status).toBe(202)
      expect(res.body.generation).toBe('skipped')
      await new Promise((r) => setTimeout(r, 50))
      expect(mockGenerate).not.toHaveBeenCalled()
      expect((await Transcript.findOne({ roomId: room._id }).lean()).generation).toBe('skipped')
    })

    it('a failed generation is marked failed and can be retried', async () => {
      const room = await bankRoom()
      // all 3 attempts fail (inline retries after a short wait in tests)
      mockGenerate.mockRejectedValueOnce(new Error('MiniMax 529')).mockRejectedValueOnce(new Error('MiniMax 529')).mockRejectedValueOnce(new Error('MiniMax 529'))
      await post(`/api/rooms/${room._id}/bank/batches`, { segmentIndex: 2, text: TEXT })
      expect(await waitFor(async () => (await Transcript.findOne({ roomId: room._id }).lean()).generation === 'failed')).toBe(true)
      expect(emitted.find((e) => e.ev === 'bank:updated')?.payload).toEqual({ segmentIndex: 2, status: 'failed' })
      mockGenerate.mockResolvedValueOnce(generated(2))
      expect((await post(`/api/rooms/${room._id}/bank/batches/2/retry`, {})).status).toBe(202)
      expect(await waitFor(async () => (await QuestionDraft.countDocuments({ roomId: room._id })) === 2)).toBe(true)
      expect((await Transcript.findOne({ roomId: room._id }).lean()).generation).toBe('done')
      // only a failed segment can be retried
      expect((await post(`/api/rooms/${room._id}/bank/batches/2/retry`, {})).status).toBe(409)
    })

    it('with Redis it enqueues a bank job instead of generating inline', async () => {
      const room = await bankRoom()
      const add = jest.fn(async () => ({ id: 'j1' }))
      mockQueue = { add }
      const res = await post(`/api/rooms/${room._id}/bank/batches`, { segmentIndex: 0, text: TEXT })
      expect(res.status).toBe(202)
      expect(add).toHaveBeenCalledTimes(1)
      const [name, data, opts] = add.mock.calls[0]
      expect(name).toBe('bank-generate')
      const t = await Transcript.findOne({ roomId: room._id }).lean()
      expect(data).toEqual({ transcriptId: String(t._id), config: { numQuestions: 3, difficulty: 'medium', provider: 'minimax', questionTypeMix: { MCQ: 0, TF: 100, MSQ: 0 } } })
      expect(opts.attempts).toBe(3)
      expect(mockGenerate).not.toHaveBeenCalled()
    })
  })

  describe('GET / PATCH / launch / room end', () => {
    let room
    beforeAll(async () => {
      mockQueue = null // the outer beforeEach runs only after this beforeAll
      mockGenerate.mockReset()
      room = await bankRoom()
      mockGenerate.mockResolvedValueOnce(generated(2)).mockResolvedValueOnce(generated(3))
      await post(`/api/rooms/${room._id}/bank/batches`, { segmentIndex: 0, text: TEXT })
      await waitFor(async () => (await QuestionDraft.countDocuments({ roomId: room._id })) === 2)
      await post(`/api/rooms/${room._id}/bank/batches`, { segmentIndex: 1, text: TEXT })
      await waitFor(async () => (await QuestionDraft.countDocuments({ roomId: room._id })) === 5)
    })
    const list = async (t = tok) => request(app).get(`/api/rooms/${room._id}/bank`).set('Authorization', 'Bearer ' + t)

    it('lists all questions grouped by segment, latest segment first; owner only', async () => {
      const res = await list()
      expect(res.status).toBe(200)
      expect(res.body.segments.map((s) => s.segmentIndex)).toEqual([1, 0])
      expect(res.body.segments[0].questions.map((q) => q.position)).toEqual([0, 1, 2])
      expect(res.body.segments[0].transcript).toBe(TEXT)
      expect(res.body.segments[1].questions).toHaveLength(2)
      expect(res.body.segments[0].questions.every((q) => q.status === 'new')).toBe(true)
      expect((await list(tokOther)).status).toBe(403)
    })

    it('reject marks the question and logs it; it cannot be rejected twice', async () => {
      const d = await QuestionDraft.findOne({ roomId: room._id, segmentIndex: 0, position: 1 })
      const res = await request(app).patch(`/api/rooms/${room._id}/bank/${d._id}`).set('Authorization', 'Bearer ' + tok).send({ status: 'rejected' })
      expect(res.status).toBe(200)
      expect((await QuestionDraft.findById(d._id)).status).toBe('rejected')
      expect(await waitFor(() => QuestionReview.exists({ roomId: room._id, decision: 'rejected', source: 'bank', batchId: d.batchId, position: 1 }))).toBe(true)
      const again = await request(app).patch(`/api/rooms/${room._id}/bank/${d._id}`).set('Authorization', 'Bearer ' + tok).send({ status: 'rejected' })
      expect(again.status).toBe(409)
      const bad = await request(app).patch(`/api/rooms/${room._id}/bank/${d._id}`).set('Authorization', 'Bearer ' + tok).send({ status: 'launched' })
      expect(bad.status).toBe(400)
    })

    const launch = (d, extra = {}) => post('/api/questions', {
      roomId: String(room._id), type: d.type, question: d.question, options: d.options, timeToAnswer: 30, points: 100,
      status: 'approved', segmentIndex: d.segmentIndex, draftId: String(d._id),
      review: { source: 'bank', batchId: d.batchId, position: d.position, segmentIndex: d.segmentIndex, generated: { type: d.type, question: d.question, options: d.options, explanation: d.explanation } },
      ...extra
    })

    it('launch marks the draft launched, links the question and logs approval; never twice', async () => {
      const d = await QuestionDraft.findOne({ roomId: room._id, segmentIndex: 1, position: 0 }).lean()
      const res = await launch(d)
      expect(res.status).toBe(201)
      expect(await waitFor(async () => String((await QuestionDraft.findById(d._id)).questionId) === String(res.body.question._id))).toBe(true)
      expect((await QuestionDraft.findById(d._id)).status).toBe('launched')
      expect(await waitFor(() => QuestionReview.exists({ roomId: room._id, decision: 'approved', source: 'bank', batchId: d.batchId, position: 0 }))).toBe(true)
      const again = await launch(d)
      expect(again.status).toBe(409)
      expect(await Question.countDocuments({ roomId: room._id })).toBe(1)
    })

    it('a rejected draft cannot be launched; a bad draftId is refused', async () => {
      const rejected = await QuestionDraft.findOne({ roomId: room._id, status: 'rejected' }).lean()
      expect((await launch(rejected)).status).toBe(409)
      const d = await QuestionDraft.findOne({ roomId: room._id, status: 'new' }).lean()
      expect((await launch(d, { draftId: { $ne: null } })).status).toBe(400)
      expect((await launch(d, { draftId: 'nope' })).status).toBe(400)
      // another teacher's room id with this draft: ownership refuses first
      const otherRoom = await Room.create({ name: 'O', code: 'OTHR01', teacher: other._id, settings: { questionFlow: 'bank' } })
      const res = await post('/api/questions', { roomId: String(otherRoom._id), type: d.type, question: d.question, options: d.options, draftId: String(d._id) })
      expect(res.status).toBe(403)
      expect((await QuestionDraft.findById(d._id)).status).toBe('new')
    })

    it('a launch without draftId is unchanged (review mode / Create Q)', async () => {
      const res = await post('/api/questions', { roomId: String(room._id), type: 'TF', question: 'Manual', options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }] })
      expect(res.status).toBe(201)
    })

    it('a question without a valid answer key is refused (400) and a bank draft stays waiting', async () => {
      const bad = await post('/api/questions', { roomId: String(room._id), type: 'TF', question: 'Unmarked', options: [{ text: 'True', isCorrect: false }, { text: 'False', isCorrect: false }] })
      expect(bad.status).toBe(400)
      expect(bad.body.code).toBe('ANSWER_KEY')
      expect(bad.body.error).toMatch(/no correct answer marked/)
      const msq = await post('/api/questions', { roomId: String(room._id), type: 'MSQ', question: 'One tick', options: [{ text: 'A', isCorrect: true }, { text: 'B', isCorrect: false }, { text: 'C', isCorrect: false }] })
      expect(msq.status).toBe(400)
      const d = await QuestionDraft.findOne({ roomId: room._id, status: 'new' }).lean()
      const unmarked = d.options.map((o) => ({ text: o.text, isCorrect: false }))
      expect((await launch(d, { options: unmarked })).status).toBe(400)
      expect((await QuestionDraft.findById(d._id)).status).toBe('new') // not claimed, can still be fixed and launched
    })

    it('ending the room marks waiting questions unused and logs them', async () => {
      const waiting = await QuestionDraft.countDocuments({ roomId: room._id, status: 'new' })
      expect(waiting).toBeGreaterThan(0)
      const res = await request(app).put(`/api/rooms/${room._id}`).set('Authorization', 'Bearer ' + tok).send({ isActive: false, endedAt: new Date().toISOString() })
      expect(res.status).toBe(200)
      expect(await waitFor(async () => (await QuestionDraft.countDocuments({ roomId: room._id, status: 'unused' })) === waiting)).toBe(true)
      expect(await QuestionDraft.countDocuments({ roomId: room._id, status: 'new' })).toBe(0)
      expect(await waitFor(async () => (await QuestionReview.countDocuments({ roomId: room._id, decision: 'unused', source: 'bank' })) === waiting)).toBe(true)
      // launched / rejected keep their status; the ended room's bank is still readable
      expect(await QuestionDraft.countDocuments({ roomId: room._id, status: 'launched' })).toBe(1)
      expect(await QuestionDraft.countDocuments({ roomId: room._id, status: 'rejected' })).toBe(1)
      expect((await list()).status).toBe(200)
      expect((await post(`/api/rooms/${room._id}/bank/batches`, { segmentIndex: 9, text: TEXT })).status).toBe(400)
    })

    it('deleting the room removes its bank drafts', async () => {
      const res = await request(app).delete(`/api/rooms/${room._id}`).set('Authorization', 'Bearer ' + tok)
      expect(res.status).toBe(200)
      expect(await QuestionDraft.countDocuments({ roomId: room._id })).toBe(0)
    })
  })

  it('Session Mode setting: segment and bank are valid, anything else is not; default is segment', async () => {
    expect(roomSettingsSchema.safeParse({ questionFlow: 'bank' }).success).toBe(true)
    expect(roomSettingsSchema.safeParse({ questionFlow: 'segment' }).success).toBe(true)
    expect(roomSettingsSchema.safeParse({ questionFlow: 'other' }).success).toBe(false)
    const r = await Room.create({ name: 'D', code: 'DEFL01', teacher: owner._id })
    expect(r.settings.questionFlow).toBe('segment')
  })
})
