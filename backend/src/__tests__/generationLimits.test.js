// POST /api/questions/generate input limits and the per-teacher hourly cap. One request used to be able to
// enqueue numQuestions: 1e9 (the worker built a billion-entry array and crash-looped) or a 10 MB
// transcript for the paid LLM. The generation queue is faked: nothing reaches a real model.
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-key'

import express from 'express'
import request from 'supertest'
import mongoose from 'mongoose'
import jwt from 'jsonwebtoken'
import rateLimit from 'express-rate-limit'

const mockAdd = jest.fn(async () => ({ id: 'job-1' }))
jest.mock('../services/generationQueue.js', () => ({ getGenerationQueue: () => ({ add: mockAdd }) }))

const { TERMS_VERSION } = require('../config/terms.js')
const User = require('../models/User.js').default
const questionRoutes = require('../routes/questions.js').default

const makeApp = (limiter) => {
  const app = express()
  app.use(express.json({ limit: '10mb' }))
  if (limiter) app.set('generateLimiter', limiter)
  app.use('/api/questions', questionRoutes)
  return app
}
const base = { authProvider: 'local', teacherApprovalStatus: 'approved', termsVersion: TERMS_VERSION, termsAcceptedAt: new Date() }
const tokenFor = (u) => jwt.sign({ userId: String(u._id) }, process.env.JWT_SECRET, { expiresIn: '1h' })
const good = { transcript: 'x'.repeat(200), config: { numQuestions: 5, difficulty: 'medium', provider: 'minimax', questionTypeMix: { MCQ: 0, TF: 100, MSQ: 0 } } }
let teacher, teacher2, tok, tok2

describe('POST /api/questions/generate limits', () => {
  beforeAll(async () => {
    await mongoose.connect(process.env.MONGO_URL, { dbName: 'generationLimitsTest' })
    teacher = await User.create({ ...base, name: 'T1', email: 't1@example.com', password: 'Teacher1!x', role: 'teacher' })
    teacher2 = await User.create({ ...base, name: 'T2', email: 't2@example.com', password: 'Teacher1!x', role: 'teacher' })
    tok = tokenFor(teacher); tok2 = tokenFor(teacher2)
  })
  afterAll(async () => {
    await mongoose.connection.dropDatabase()
    await mongoose.disconnect()
  })
  beforeEach(() => mockAdd.mockClear())

  const app = makeApp()
  const gen = (body, t = tok, a = app) => request(a).post('/api/questions/generate').set('Authorization', 'Bearer ' + t).send(body)
  const withConfig = (patch) => ({ ...good, config: { ...good.config, ...patch } })

  it.each([
    ['1e9 questions', withConfig({ numQuestions: 1e9 })],
    ['0 questions', withConfig({ numQuestions: 0 })],
    ['11 questions', withConfig({ numQuestions: 11 })],
    ['fractional', withConfig({ numQuestions: 2.5 })],
    ['string count', withConfig({ numQuestions: '5' })],
    ['unknown difficulty', withConfig({ difficulty: 'brutal' })],
    ['unknown provider', withConfig({ provider: 'llama' })],
    ['mix with a string value', withConfig({ questionTypeMix: { MCQ: '50', TF: 50, MSQ: 0 } })],
    ['mix with an unknown key', withConfig({ questionTypeMix: { MCQ: 0, TF: 100, XYZ: 5 } })],
    ['mix out of range', withConfig({ questionTypeMix: { MCQ: 0, TF: 1e9, MSQ: 0 } })],
    ['transcript as an object', { ...good, transcript: { a: 1 } }],
    ['transcript over 100,000 characters', { ...good, transcript: 'x'.repeat(100001) }]
  ])('refuses %s, nothing queued', async (_label, body) => {
    const res = await gen(body)
    expect(res.status).toBe(400)
    expect(mockAdd).not.toHaveBeenCalled()
  })

  it.each([
    ['the usual room settings', good],
    ['10 questions', withConfig({ numQuestions: 10 })],
    ['Paste & Generate TF-only', withConfig({ questionTypeMix: { MCQ: 0, TF: 100, MSQ: 0 } })],
    ['no mix (server default)', withConfig({ questionTypeMix: null })],
    ['the largest paste in a real session so far (57,259 chars)', { ...good, transcript: 'x'.repeat(57259) }],
    ['exactly the 100,000-character cap', { ...good, transcript: 'x'.repeat(100000) }],
    ['all four providers', withConfig({ provider: 'google' })]
  ])('accepts %s', async (_label, body) => {
    const res = await gen(body)
    expect(res.status).toBe(202)
    expect(mockAdd).toHaveBeenCalledTimes(1)
  })

  it('per-teacher hourly cap: the 4th request in the window is refused, another teacher is unaffected', async () => {
    const limited = makeApp(rateLimit({ windowMs: 60 * 60 * 1000, max: 3, keyGenerator: (req) => 'user:' + String(req.user?._id || req.ip) }))
    for (let i = 0; i < 3; i++) expect((await gen(good, tok, limited)).status).toBe(202)
    const fourth = await gen(good, tok, limited)
    expect(fourth.status).toBe(429)
    expect((await gen(good, tok2, limited)).status).toBe(202)
    expect(mockAdd).toHaveBeenCalledTimes(4)
  })
})
