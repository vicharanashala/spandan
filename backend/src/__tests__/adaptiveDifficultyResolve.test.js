// resolveAdaptiveDifficulty must step difficulty at most once per batch. The step is relative to the
// room's saved difficulty, so judging the SAME batch again (client retry after a failed generate, or a
// new batch the teacher rejected entirely) would otherwise ratchet it: medium → hard → hard, or
// hard → medium → easy, off one set of answers.
import mongoose from 'mongoose'
import { resolveAdaptiveDifficulty } from '../services/adaptiveDifficultyService.js'

const Question = require('../models/Question.js').default
const Response = require('../models/Response.js').default

const roomId = new mongoose.Types.ObjectId()
const lastQ = { _id: new mongoose.Types.ObjectId(), segmentIndex: 2, roomId }
const prevQ = { _id: new mongoose.Types.ObjectId(), segmentIndex: 1, roomId }

function stubDb({ correct, total, studentCount }) {
  jest.spyOn(Question, 'find').mockReturnValue({
    sort: () => ({ select: () => Promise.resolve([lastQ, prevQ]) })
  })
  jest.spyOn(Response, 'aggregate').mockResolvedValue([{ correct, total, studentCount }])
}

afterEach(() => jest.restoreAllMocks())

describe('resolveAdaptiveDifficulty — one step per batch', () => {
  it('steps up off a new batch and reports which batch it judged', async () => {
    stubDb({ correct: 9, total: 10, studentCount: 5 })
    const r = await resolveAdaptiveDifficulty(roomId, 'medium', null)
    expect(r.difficulty).toBe('hard')
    expect(String(r.batchQuestionId)).toBe(String(lastQ._id))
  })

  it('does not step again when the newest batch is the one already applied', async () => {
    stubDb({ correct: 1, total: 10, studentCount: 5 })
    // Room already stepped hard → medium off lastQ's batch; a retry must not push it to easy.
    const r = await resolveAdaptiveDifficulty(roomId, 'medium', lastQ._id)
    expect(r.difficulty).toBe('medium')
    expect(r.correctnessPct).toBe(10) // stats still reported for the teacher's status line
  })

  it('steps again once a newer batch exists', async () => {
    stubDb({ correct: 1, total: 10, studentCount: 5 })
    const r = await resolveAdaptiveDifficulty(roomId, 'medium', prevQ._id)
    expect(r.difficulty).toBe('easy')
  })

  it('accepts the marker as a string id', async () => {
    stubDb({ correct: 9, total: 10, studentCount: 5 })
    const r = await resolveAdaptiveDifficulty(roomId, 'medium', String(lastQ._id))
    expect(r.difficulty).toBe('medium')
  })
})
