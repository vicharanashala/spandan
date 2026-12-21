// Authorization & DB verification for teacher-triggered socket poll events (new_question,
// question:start, question:end). Never trust client-supplied question objects or unvalidated IDs:
// verify the room is still live and fetch the authoritative approved Question belonging to room._id.
import mongoose from 'mongoose'

export function normalizeObjectId(value) {
  if (value instanceof mongoose.Types.ObjectId) return value.toString()
  if (typeof value === 'string' && /^[a-f0-9]{24}$/i.test(value) && mongoose.Types.ObjectId.isValid(value)) {
    return value
  }
  return null
}

// Verify that a teacher socket can launch/control `rawQuestionId` inside `room`:
// the room must still be active and the question must exist in MongoDB under room._id with status 'approved'.
export async function resolveApprovedRoomQuestion({ room, rawQuestionId, Question }) {
  if (!room || room.endedAt || room.isActive === false) return null
  const qId = normalizeObjectId(rawQuestionId)
  if (!qId) return null

  const QuestionModel = Question || (await import('../models/Question.js')).default
  const question = await QuestionModel.findOne({
    _id: qId,
    roomId: room._id,
    status: 'approved'
  }).lean()

  return question || null
}

// Mirror HTTP authenticate(): reject missing, deactivated, or unapproved/rejected teacher accounts
// so a revoked teacher cannot keep invoking verifyRoomOwner over an open or re-authenticated socket.
export function isSocketAccountAllowed(user) {
  if (!user || user.isActive === false) return false
  if (user.role === 'teacher' && user.teacherApprovalStatus !== 'approved') return false
  return true
}
