import Room from '../models/Room.js'
import Question from '../models/Question.js'
import RoomMember from '../models/RoomMember.js'
import Response from '../models/Response.js'
import Transcript from '../models/Transcript.js'
import QuestionReview from '../models/QuestionReview.js'
import QuestionDraft from '../models/QuestionDraft.js'
import LaunchClaim from '../models/LaunchClaim.js'
import Notification from '../models/Notification.js'
import { markUnused } from './questionBankService.js'
import { invalidateRoomLive } from './roomLiveCache.js'
import { clearInvitesOnEnd } from './cohostService.js'

// What a student may see of a room: never the co-host list (teacher account ids) or the invite.
export const forStudent = (room) => {
  if (!room) return room
  const { coHosts, coHostInvite, ...rest } = typeof room.toObject === 'function' ? room.toObject() : room
  return rest
}

export const createRoom = async (name, teacherId, settings = {}) => {
  const room = new Room({
    name,
    teacher: teacherId,
    settings
  })

  await room.save()
  return room
}

export const getRoomById = async (id) => {
  const room = await Room.findById(id).populate('teacher', 'name').populate('coHosts', 'name')
  if (!room) {
    throw new Error('Room not found')
  }
  return room
}

export const getRoomByCode = async (code) => {
  const room = await Room.findOne({ code: code.toUpperCase() }).populate('teacher', 'name')
  if (!room) {
    throw new Error('Room not found')
  }
  return room
}

// Rooms a teacher hosts: owned and co-hosted (each with role 'owner' | 'cohost').
const hostedBy = (teacherId) => ({ $or: [{ teacher: teacherId }, { coHosts: teacherId }] })

export const getRoomsByTeacher = async (teacherId, options = {}) => {
  const { skip = 0, limit = 100 } = options
  const rooms = await Room.find(hostedBy(teacherId))
    .sort({ createdAt: -1 })
    .skip(skip)
    .limit(limit)
    
  // Get question counts for each room
  const roomIds = rooms.map(r => r._id)
  const questionCounts = await Question.aggregate([
    { $match: { roomId: { $in: roomIds }, status: 'approved' } },
    { $group: { _id: '$roomId', count: { $sum: 1 } } }
  ])
  
  const countMap = new Map(questionCounts.map(q => [q._id.toString(), q.count]))
  
  // Attach questionCount and the teacher's role to each room
  return rooms.map(room => ({
    ...room.toObject(),
    questionCount: countMap.get(room._id.toString()) || 0,
    role: String(room.teacher) === String(teacherId) ? 'owner' : 'cohost'
  }))
}

// Settings are written key by key ($set 'settings.<key>'), never as one replaced object: a console tab
// holding an older copy of the settings (another device, a disconnected co-host, a tab opened before a
// deploy) only overwrites the keys it actually sends, so it can't silently reset the others (e.g. the
// scoring split). Keys are the validated roomSettingsSchema keys (unknown keys are dropped upstream).
export const toSettingsSet = (updates) => {
  if (!updates || !updates.settings || typeof updates.settings !== 'object') return updates
  const { settings, ...rest } = updates
  const flat = { ...rest }
  for (const [k, v] of Object.entries(settings)) flat['settings.' + k] = v
  return flat
}

export const updateRoom = async (roomId, updates) => {
  const room = await Room.findByIdAndUpdate(
    roomId,
    { $set: toSettingsSet(updates) },
    { new: true, runValidators: true }
  )

  if (!room) {
    throw new Error('Room not found')
  }

  // If this update ends the room, drop the room-live cache so POST /responses re-reads Mongo, sees
  // endedAt, and refuses further submits (Phase 3). This is the real end path (PUT /rooms/:id with
  // isActive:false / endedAt). Non-fatal if Redis is unavailable.
  if (updates && (updates.isActive === false || updates.endedAt)) {
    await invalidateRoomLive(roomId)
    markUnused(roomId) // Question Bank: questions still waiting become 'unused' (never throws, not awaited)
    clearInvitesOnEnd(roomId).catch(() => {}) // co-host invites, personal invites and requests end with the room
  }

  return room
}

// Teacher dashboard cards in one round trip: room counts plus question and response totals across ALL
// the teacher's rooms. Replaces the dashboard's per-room loop (two requests per room, one after the
// other), which was slow for teachers with many rooms and counted at most 50 questions per room.
// Polls count every question in the room, whatever its status, as the old loop did.
export const getTeacherSummary = async (teacherId) => {
  const rooms = await Room.find(hostedBy(teacherId), { _id: 1, endedAt: 1 }).lean()
  const roomIds = rooms.map(r => r._id)
  const [totalPolls, totalResponses] = roomIds.length
    ? await Promise.all([
      Question.countDocuments({ roomId: { $in: roomIds } }),
      Response.countDocuments({ roomId: { $in: roomIds } })
    ])
    : [0, 0]
  return {
    totalRooms: rooms.length,
    activeRooms: rooms.filter(r => !r.endedAt).length,
    totalPolls,
    totalResponses
  }
}

export const deleteRoom = async (roomId) => {
  const room = await Room.findByIdAndDelete(roomId)
  if (!room) {
    throw new Error('Room not found')
  }
  // Cascade-delete everything tied to this room so no orphaned records are left behind.
  // Orphans (e.g. a Response whose room is gone) otherwise break student room-history and
  // skew per-room queries. The room doc is removed first (fail-fast on not-found); if a
  // cascade delete were to partially fail, the null-guards in the read paths still cope.
  const [responses, members, questions, transcripts, reviews, drafts, claims, notes] = await Promise.all([
    Response.deleteMany({ roomId }),
    RoomMember.deleteMany({ roomId }),
    Question.deleteMany({ roomId }),
    Transcript.deleteMany({ roomId }),
    QuestionReview.deleteMany({ roomId }),
    QuestionDraft.deleteMany({ roomId }),
    LaunchClaim.deleteMany({ roomId }),
    Notification.deleteMany({ 'data.roomId': String(roomId) }) // co-host invites / requests about this room
  ])
  console.log(
    `[rooms] deleted room ${roomId} + cascade: ` +
    `${responses.deletedCount} responses, ${members.deletedCount} members, ` +
    `${questions.deletedCount} questions, ${transcripts.deletedCount} transcripts, ` +
    `${reviews.deletedCount} question reviews, ${drafts.deletedCount} question bank drafts, ` +
    `${claims.deletedCount} launch claims, ${notes.deletedCount} notifications`
  )
  return room
}

export const setCurrentQuestion = async (roomId, questionId) => {
  const room = await Room.findByIdAndUpdate(
    roomId,
    { $set: { currentQuestion: questionId } },
    { new: true }
  )
  
  if (!room) {
    throw new Error('Room not found')
  }
  
  return room
}

export const setRoomDifficulty = async (roomId, difficulty, adaptedFromQuestionId) => {
  const room = await Room.findByIdAndUpdate(
    roomId,
    { $set: { 'settings.difficulty': difficulty, adaptedFromQuestionId } },
    { new: true, runValidators: true }
  )

  if (!room) {
    throw new Error('Room not found')
  }

  return room
}

export const deactivateRoom = async (roomId) => {
  const room = await Room.findByIdAndUpdate(
    roomId,
    { $set: { isActive: false, endedAt: new Date() } },
    { new: true, runValidators: true }
  )

  if (!room) {
    throw new Error('Room not found')
  }

  // Drop the room-live cache so POST /responses re-reads Mongo and sees endedAt → refuses further
  // submits (Phase 3 response-window). Non-fatal if Redis is unavailable.
  await invalidateRoomLive(roomId)
  markUnused(roomId) // Question Bank: questions still waiting become 'unused' (never throws, not awaited)
  clearInvitesOnEnd(roomId).catch(() => {})

  return room
}

export const getRoomsByStudent = async (studentId) => {
  // Get rooms from RoomMember (where student joined)
  const memberships = await RoomMember.find({ studentId }).populate('roomId')
  const memberRooms = memberships.filter(m => m.roomId).map(m => m.roomId)
  
  // Also get rooms from Response (where student answered) - includes rooms student left.
  // Guard against orphan responses whose room was deleted (roomId populates to null) —
  // otherwise a single orphan throws and the student's whole room history 500s.
  const responseRooms = await Response.find({ studentId }).populate('roomId')
  const uniqueResponseRoomIds = [...new Set(responseRooms.filter(r => r.roomId).map(r => r.roomId._id.toString()))]
  
  // Get full room objects for Response rooms that aren't in RoomMember
  const responseRoomIds = uniqueResponseRoomIds.filter(id => !memberRooms.some(r => r._id.toString() === id))
  const additionalRooms = responseRoomIds.length > 0 
    ? await Room.find({ _id: { $in: responseRoomIds } })
    : []
  
  // Combine RoomMember rooms + Response-only rooms
  const allRooms = [...memberRooms, ...additionalRooms]
  
  if (allRooms.length === 0) {
    return []
  }
  
  const roomIds = allRooms.map(r => r._id)
  
  const questionCounts = await Question.aggregate([
    { $match: { roomId: { $in: roomIds } } },
    { $group: { _id: '$roomId', count: { $sum: 1 } } }
  ])
  
  const countMap = new Map(questionCounts.map(q => [q._id.toString(), q.count]))
  
  // Attach questionCount to each room and sort by most recent
  return allRooms.map(room => ({
    ...forStudent(room),
    questionCount: countMap.get(room._id.toString()) || 0
  })).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
}

export const getActiveRoomsByStudent = async (studentId) => {
  // Find rooms from RoomMember (where student joined) - all rooms student has joined
  const memberships = await RoomMember.find({ studentId }).populate({
    path: 'roomId',
    match: { isActive: true, endedAt: null } // Only active rooms
  })
  
  // Also find rooms from Response (where student answered questions) - for completeness
  const responses = await Response.find({ studentId }).populate({
    path: 'roomId',
    match: { isActive: true, endedAt: null }
  })
  
  // Extract rooms from RoomMember (filtered to active rooms by populate)
  const memberRooms = memberships
    .filter(m => m.roomId)
    .map(m => m.roomId)
  
  // Extract rooms from Response (filtered to active rooms by populate)
  const responseRooms = responses
    .filter(r => r.roomId)
    .map(r => r.roomId)
  
  // Combine and deduplicate by roomId
  const roomMap = new Map()
  memberRooms.forEach(room => roomMap.set(room._id.toString(), room))
  responseRooms.forEach(room => roomMap.set(room._id.toString(), room))
  
  const rooms = Array.from(roomMap.values())
  
  // Get question counts for each room (only approved questions)
  const roomIds = rooms.map(r => r._id)
  
  if (roomIds.length === 0) {
    return []
  }
  
  const questionCounts = await Question.aggregate([
    { $match: { roomId: { $in: roomIds }, status: 'approved' } },
    { $group: { _id: '$roomId', count: { $sum: 1 } } }
  ])
  
  const countMap = new Map(questionCounts.map(q => [q._id.toString(), q.count]))
  
  // Attach questionCount to each room and sort by most recent (from joinedAt if available)
  return rooms.map(room => ({
    ...forStudent(room),
    questionCount: countMap.get(room._id.toString()) || 0
  })).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
}