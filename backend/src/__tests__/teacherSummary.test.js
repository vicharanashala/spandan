// Teacher dashboard summary: one call gives room counts plus question and response totals across all
// the teacher's rooms (the dashboard used to loop over rooms, and counted at most 50 questions per room).
import mongoose from 'mongoose'
import { getTeacherSummary } from '../services/roomService.js'

const Room = require('../models/Room.js').default
const Question = require('../models/Question.js').default
const Response = require('../models/Response.js').default

const teacher = new mongoose.Types.ObjectId()
const otherTeacher = new mongoose.Types.ObjectId()
const liveRoom = { _id: new mongoose.Types.ObjectId(), name: 'Live', code: 'LIVE01', teacher }
const endedRoom = { _id: new mongoose.Types.ObjectId(), name: 'Ended', code: 'ENDED1', teacher, endedAt: new Date(), isActive: false }
const otherRoom = { _id: new mongoose.Types.ObjectId(), name: 'Other', code: 'OTHER1', teacher: otherTeacher }

const questionsFor = (roomId, n) => Array.from({ length: n }, (_, i) => ({ roomId, question: `Q${i}`, type: 'MCQ', status: i % 3 ? 'approved' : 'pending', options: [{ text: 'A', isCorrect: true }, { text: 'B' }] }))
const responsesFor = (roomId, n) => Array.from({ length: n }, () => ({ roomId, questionId: new mongoose.Types.ObjectId(), studentId: new mongoose.Types.ObjectId(), selectedOption: 0, isCorrect: true }))

describe('getTeacherSummary', () => {
  beforeAll(async () => {
    await mongoose.connect(process.env.MONGO_URL, { dbName: 'teacherSummaryTest' })
    // raw inserts: only the fields the summary reads matter here
    await Room.collection.insertMany([liveRoom, endedRoom, otherRoom])
    await Question.collection.insertMany([...questionsFor(liveRoom._id, 60), ...questionsFor(endedRoom._id, 4), ...questionsFor(otherRoom._id, 7)])
    await Response.collection.insertMany([...responsesFor(liveRoom._id, 5), ...responsesFor(endedRoom._id, 12), ...responsesFor(otherRoom._id, 9)])
  })
  afterAll(async () => {
    await mongoose.connection.dropDatabase()
    await mongoose.disconnect()
  })

  it('totals only the teacher\'s own rooms, with no 50-questions-per-room cap', async () => {
    expect(await getTeacherSummary(teacher)).toEqual({ totalRooms: 2, activeRooms: 1, totalPolls: 64, totalResponses: 17 })
  })

  it('accepts the id as a string', async () => {
    expect(await getTeacherSummary(String(otherTeacher))).toEqual({ totalRooms: 1, activeRooms: 1, totalPolls: 7, totalResponses: 9 })
  })

  it('gives zeros for a teacher with no rooms', async () => {
    expect(await getTeacherSummary(new mongoose.Types.ObjectId())).toEqual({ totalRooms: 0, activeRooms: 0, totalPolls: 0, totalResponses: 0 })
  })
})
