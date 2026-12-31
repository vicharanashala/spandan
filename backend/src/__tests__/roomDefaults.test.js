// Default settings a new room gets (no DB needed: Mongoose applies schema defaults on construction).
import mongoose from 'mongoose'
import Room from '../models/Room.js'

describe('Room settings defaults', () => {
  it('starts with 10-minute segments, 5 questions per segment and an all True/False mix', () => {
    const room = new Room({ name: 'Defaults', teacher: new mongoose.Types.ObjectId(), code: 'DEF123' })
    expect(room.settings.segmentTime).toBe(10)
    expect(room.settings.questionsPerSegment).toBe(5)
    expect(room.settings.questionTypeMix.toObject()).toEqual({ MCQ: 0, TF: 100, MSQ: 0 })
    expect(room.settings.classChime).toBe(true)
  })
})
