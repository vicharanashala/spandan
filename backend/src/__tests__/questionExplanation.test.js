// A launched question keeps its explanation: POST /api/questions stores it for the teacher's insights
// and export (the createQuestion service stores it too), while GET /api/questions still withholds it
// (and the correct option) from students.
// Runs the real routes + middleware against the in-memory MongoDB from the jest-mongodb preset.
import express from 'express'
import mongoose from 'mongoose'
import request from 'supertest'
import User from '../models/User.js'
import Room from '../models/Room.js'
import RoomMember from '../models/RoomMember.js'
import Question from '../models/Question.js'
import questionRoutes from '../routes/questions.js'
import { createQuestion } from '../services/questionService.js'
import { generateToken, clearUserCache } from '../middleware/auth.js'
import { TERMS_VERSION } from '../config/terms.js'

const app = express()
app.use(express.json())
app.use('/api/questions', questionRoutes)

const makeUser = (role) => User.create({
  name: `Test ${role}`,
  email: `${role}${Math.random().toString(36).slice(2)}@example.com`,
  password: 'Passw0rd!',
  role,
  teacherApprovalStatus: 'approved',
  termsVersion: TERMS_VERSION,
  termsAcceptedAt: new Date()
})

const auth = (user) => ({ Authorization: `Bearer ${generateToken(user._id)}` })

beforeAll(async () => {
  await mongoose.connect(process.env.MONGO_URL, { dbName: 'questionExplanationTest' })
})

afterAll(async () => {
  await mongoose.disconnect()
})

beforeEach(async () => {
  clearUserCache()
  await Promise.all([User.deleteMany({}), Room.deleteMany({}), RoomMember.deleteMany({}), Question.deleteMany({})])
})

describe('question explanation', () => {
  const payload = (roomId) => ({
    roomId,
    type: 'MCQ',
    question: 'Which key uniquely identifies a row?',
    options: [{ text: 'Primary key', isCorrect: true }, { text: 'Foreign key', isCorrect: false }],
    explanation: 'A primary key is unique; a <b>foreign key</b> only references one.'
  })

  it('is stored on POST and returned to the owning teacher', async () => {
    const teacher = await makeUser('teacher')
    const room = await Room.create({ name: 'Explanation room', teacher: teacher._id, code: 'EXPL01' })

    const res = await request(app).post('/api/questions').set(auth(teacher)).send(payload(room._id))
    expect(res.status).toBe(201)
    // HTML is stripped like the rest of the question text.
    expect(res.body.question.explanation).toBe('A primary key is unique; a foreign key only references one.')

    const saved = await Question.findById(res.body.question._id).lean()
    expect(saved.explanation).toBe('A primary key is unique; a foreign key only references one.')

    const list = await request(app).get('/api/questions').query({ roomId: String(room._id) }).set(auth(teacher))
    expect(list.body.questions[0].explanation).toBe('A primary key is unique; a foreign key only references one.')
  })

  it('defaults to empty when the client sends none', async () => {
    const teacher = await makeUser('teacher')
    const room = await Room.create({ name: 'Explanation room', teacher: teacher._id, code: 'EXPL02' })
    const { explanation, ...body } = payload(room._id)

    const res = await request(app).post('/api/questions').set(auth(teacher)).send(body)
    expect(res.status).toBe(201)
    expect(res.body.question.explanation).toBe('')
  })

  it('is still withheld from students, with the correct option', async () => {
    const teacher = await makeUser('teacher')
    const student = await makeUser('student')
    const room = await Room.create({ name: 'Explanation room', teacher: teacher._id, code: 'EXPL03' })
    await RoomMember.create({ roomId: room._id, studentId: student._id })
    await request(app).post('/api/questions').set(auth(teacher)).send(payload(room._id))

    const res = await request(app).get('/api/questions').query({ roomId: String(room._id) }).set(auth(student))
    expect(res.status).toBe(200)
    expect(res.body.questions).toHaveLength(1)
    expect(res.body.questions[0]).not.toHaveProperty('explanation')
    expect(res.body.questions[0].options.every(o => !('isCorrect' in o))).toBe(true)
  })

  it('is stored by the createQuestion service too', async () => {
    const teacher = await makeUser('teacher')
    const room = await Room.create({ name: 'Explanation room', teacher: teacher._id, code: 'EXPL04' })

    const withExplanation = await createQuestion(payload(room._id), teacher._id)
    expect((await Question.findById(withExplanation._id).lean()).explanation)
      .toBe('A primary key is unique; a <b>foreign key</b> only references one.')

    const { explanation, ...body } = payload(room._id)
    const without = await createQuestion(body, teacher._id)
    expect((await Question.findById(without._id).lean()).explanation).toBe('')
  })
})
