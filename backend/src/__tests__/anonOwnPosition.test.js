// Anonymous leaderboard + "Show each student their own position": a student sees their OWN row (real name,
// rank) highlighted, also below the top 10; every other row stays masked; nobody sees another student's name.
// Off (default): unchanged, a student cannot locate themselves (no own row, rank withheld).
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-key'

import express from 'express'
import request from 'supertest'
import mongoose from 'mongoose'
import jwt from 'jsonwebtoken'

const { TERMS_VERSION } = require('../config/terms.js')
const User = require('../models/User.js').default
const Room = require('../models/Room.js').default
const Question = require('../models/Question.js').default
const Response = require('../models/Response.js').default
const RoomMember = require('../models/RoomMember.js').default
const { computeRankedIncremental } = require('../services/leaderboardCache.js')

const app = express()
app.use(express.json())
app.set('io', { to: () => ({ emit: () => {} }) })
app.use('/api/responses', require('../middleware/auth.js').authenticate, require('../routes/responses.js').default)

const base = { authProvider: 'local', teacherApprovalStatus: 'approved', termsVersion: TERMS_VERSION, termsAcceptedAt: new Date() }
const board = (u, roomId) => request(app).get(`/api/responses/leaderboard/${roomId}`)
  .set('Authorization', 'Bearer ' + jwt.sign({ userId: String(u._id) }, process.env.JWT_SECRET, { expiresIn: '1h' }))

let teacher, students, room
const NAMES = Array.from({ length: 12 }, (_, i) => `Student ${String.fromCharCode(65 + i)}`) // A (best) .. L (lowest)

describe('anonymous leaderboard: show each student their own position', () => {
  beforeAll(async () => {
    await mongoose.connect(process.env.MONGO_URL, { dbName: 'anonOwnPositionTest' })
    teacher = await User.create({ ...base, name: 'Teacher', email: 't@own.test', password: 'Teacher1!x', role: 'teacher' })
    students = []
    for (const [i, name] of NAMES.entries()) {
      students.push(await User.create({ ...base, name, email: `s${i}@own.test`, password: 'Student1!x', role: 'student' }))
    }
    room = await Room.create({ name: 'Anon', code: 'OWN001', teacher: teacher._id, settings: { anonymousLeaderboard: true, anonymityPercent: 0 } })
    const q = await Question.create({ roomId: room._id, type: 'TF', question: 'Q?', options: [{ text: 'True', isCorrect: true }, { text: 'False', isCorrect: false }] })
    // distinct points: Student A = 1200 ... Student L = 100 -> ranks 1..12
    for (const [i, s] of students.entries()) {
      await Response.create({ roomId: room._id, questionId: q._id, studentId: s._id, selectedOption: 0, isCorrect: true, responseTime: 1000, points: 1200 - i * 100 })
    }
    for (const s of students) await RoomMember.create({ roomId: room._id, studentId: s._id })
    await computeRankedIncremental(String(room._id))
  })
  afterAll(async () => { await mongoose.connection.dropDatabase(); await mongoose.disconnect() })

  const otherNames = (rows, me) => rows.filter((r) => NAMES.includes(r.studentName) && r.studentName !== me.name)

  it('setting OFF (default): every row masked, no own row, rank withheld', async () => {
    const r = await board(students[11], room._id).expect(200)
    expect(r.body.showOwn).toBe(false)
    expect(r.body.userRank).toBe(null)
    expect(r.body.leaderboard.every((e) => /^Anonymous #\d+$/.test(e.studentName))).toBe(true)
    expect(JSON.stringify(r.body)).not.toContain(String(students[11]._id))
  })

  describe('setting ON', () => {
    beforeAll(async () => { await Room.updateOne({ _id: room._id }, { $set: { 'settings.showOwnPositionToStudents': true } }) })

    it('a top-10 student sees their own row in place of its masked row; all others masked', async () => {
      const me = students[2] // rank 3
      const r = await board(me, room._id).expect(200)
      expect(r.body.showOwn).toBe(true)
      expect(r.body.userRank).toBe(3)
      const rows = r.body.leaderboard
      expect(rows).toHaveLength(10)
      expect(rows.find((e) => e.rank === 3)).toMatchObject({ studentName: 'Student C', studentId: String(me._id) })
      expect(rows.filter((e) => e.rank === 3)).toHaveLength(1)
      expect(otherNames(rows, me)).toEqual([])
    })

    it('a student below the top 10 sees the masked top 10 plus their own row', async () => {
      const me = students[11] // rank 12
      const r = await board(me, room._id).expect(200)
      expect(r.body.userRank).toBe(12)
      const rows = r.body.leaderboard
      expect(rows).toHaveLength(11)
      expect(rows.at(-1)).toMatchObject({ rank: 12, studentName: 'Student L', studentId: String(me._id) })
      expect(otherNames(rows, me)).toEqual([])
    })

    it("no student's payload carries another student's id", async () => {
      for (const me of [students[0], students[5], students[10]]) {
        const body = JSON.stringify((await board(me, room._id).expect(200)).body)
        for (const s of students) if (String(s._id) !== String(me._id)) expect(body).not.toContain(String(s._id))
      }
    })

    it('the teacher board is unchanged by the setting (masked except the bottom slice)', async () => {
      const r = await board(teacher, room._id).expect(200)
      expect(r.body.leaderboard).toHaveLength(12)
      expect(r.body.leaderboard.every((e) => /^Anonymous #\d+$/.test(e.studentName))).toBe(true) // anonymityPercent 0
    })
  })
})
