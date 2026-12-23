import express from 'express'
import { createRoom, getRoomById, getRoomByCode, getRoomsByTeacher, getRoomsByStudent, getActiveRoomsByStudent, getTeacherSummary, updateRoom, deleteRoom } from '../services/roomService.js'
import { authenticate } from '../middleware/auth.js'
import { authorize, requireApprovedTeacher } from '../middleware/auth.js'
import { validate, createRoomSchema, roomUpdateSchema } from '../middleware/validation.js'
import { rebuildSnapshot } from '../services/resultsSnapshot.js'
import { prewarmInsights } from '../services/insightsCache.js'
import { getRoomAttendanceSummary } from '../services/attendanceService.js'

const router = express.Router()

// Create new room
router.post('/', authenticate, authorize('teacher'), requireApprovedTeacher, validate(createRoomSchema), async (req, res) => {
  try {
    const { name, settings } = req.validatedBody
    const room = await createRoom(name, req.user._id, settings)

    res.status(201).json({
      message: 'Room created successfully',
      room
    })
  } catch (error) {
    res.status(500).json({ error: error.message })
  }
})

// Get rooms for current teacher
router.get('/', authenticate, async (req, res) => {
  try {
    const { page = 1, limit = 20 } = req.query
    const pageNum = Math.max(1, parseInt(page, 10) || 1)
    const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 20))
    const skip = (pageNum - 1) * limitNum

    if (req.user.role === 'teacher') {
      const [rooms, total] = await Promise.all([
        getRoomsByTeacher(req.user._id, { skip, limit: limitNum }),
        req.user.model || Promise.resolve(null)
      ])
      // Count total rooms for teacher
      const Room = (await import('../models/Room.js')).default
      const totalCount = await Room.countDocuments({ teacher: req.user._id })
      res.json({ 
        rooms,
        pagination: {
          page: pageNum,
          limit: limitNum,
          total: totalCount,
          pages: Math.ceil(totalCount / limitNum)
        }
      })
    } else {
      res.status(403).json({ error: 'Only teachers can view room list' })
    }
  } catch (error) {
    res.status(500).json({ error: error.message })
  }
})

// Dashboard summary cards for the current teacher (registered before /:id so it isn't read as an id)
router.get('/stats/summary', authenticate, authorize('teacher'), async (req, res) => {
  try {
    const stats = await getTeacherSummary(req.user._id)
    res.json({ success: true, stats })
  } catch (error) {
    res.status(500).json({ error: error.message })
  }
})

// Get room by ID
router.get('/:id', authenticate, async (req, res) => {
  try {
    const room = await getRoomById(req.params.id)
    const RoomMember = (await import('../models/RoomMember.js')).default
    
    // Check if user is the room teacher (owner) or a student member
    const isOwner = room.teacher._id.toString() === req.user._id.toString()
    const isStudentMember = await RoomMember.findOne({ roomId: req.params.id, studentId: req.user._id })
    
    // Only the room owner OR room members can access
    if (!isOwner && !isStudentMember) {
      return res.status(403).json({ error: 'Access denied' })
    }

    // Seed the live participant count so a teacher opening/refreshing the room sees the current
    // number immediately (the room:joined/room:left socket events keep it updated after load).
    const participants = await RoomMember.countDocuments({ roomId: req.params.id })

    res.json({ room, participants })
  } catch (error) {
    const status = error.message === 'Room not found' ? 404 : 500
    res.status(status).json({ error: error.message })
  }
})

// Join room by code (for students)
router.get('/join/:code', authenticate, authorize('student'), async (req, res) => {
  try {
    const RoomMember = (await import('../models/RoomMember.js')).default
    const room = await getRoomByCode(req.params.code)
    
    // Check if room has ended
    if (room.endedAt) {
      return res.status(400).json({ error: 'This room has ended and can no longer be joined' })
    }
    
    // Ensure student is added to RoomMember (idempotent - safe to call multiple times)
    await RoomMember.findOneAndUpdate(
      { roomId: room._id, studentId: req.user._id },
      { roomId: room._id, studentId: req.user._id, joinedAt: new Date() },
      { upsert: true, new: true }
    )
    
    res.json({ room })
  } catch (error) {
    const status = error.message === 'Room not found' ? 404 : 500
    res.status(status).json({ error: error.message })
  }
})

// Get rooms student has attended (for room history)
router.get('/student/room-history', authenticate, authorize('student'), async (req, res) => {
  try {
    const rooms = await getRoomsByStudent(req.user._id)
    res.json({ rooms })
  } catch (error) {
    res.status(500).json({ error: error.message })
  }
})

// Get active rooms for student (rooms that can be rejoined)
router.get('/student/active', authenticate, authorize('student'), async (req, res) => {
  try {
    const rooms = await getActiveRoomsByStudent(req.user._id)
    res.json({ rooms })
  } catch (error) {
    res.status(500).json({ error: error.message })
  }
})

// Update room
router.put('/:id', authenticate, authorize('teacher'), requireApprovedTeacher, validate(roomUpdateSchema), async (req, res) => {
  try {
    const room = await getRoomById(req.params.id)
    
    if (room.teacher._id.toString() !== req.user._id.toString()) {
      return res.status(403).json({ error: 'Only the room owner can update the room' })
    }

    // Only the validated fields (settings / isActive / endedAt) reach the database. The raw body used to
    // be $set as-is, so a teacher could change `teacher`, `code` or `currentQuestion`, or slip a dotted
    // key like "settings.difficulty" past the settings validation.
    const updates = req.validatedBody

    // Prevent reactivating an ended room (isActive: true, or clearing endedAt with endedAt: null)
    if (room.endedAt && (updates.isActive === true || updates.endedAt === null)) {
      return res.status(400).json({ error: 'Cannot reactivate an ended room' })
    }

    const updatedRoom = await updateRoom(req.params.id, updates)
    const io = req.app.get('io')

    // A settings save may flip the class-wide chime switch or Focus HUD settings: tell everyone in
    // the room so student bells lock / unlock and Focus HUD toggles at once (late joiners get it on room:join).
    if (io && updates.settings && updatedRoom?.settings) {
      io.to(room.code).emit('room:chime', { enabled: updatedRoom.settings.classChime !== false })
      io.to(room.code).emit('room:settings_updated', { settings: updatedRoom.settings })
    }

    // If room is being ended, emit socket event to notify all participants
    if (updates.isActive === false && updatedRoom.endedAt) {
      if (io) io.to(room.code).emit('room:ended', { roomId: room._id, endedAt: updatedRoom.endedAt })
      // Force a final leaderboard recompute+broadcast so the settled board is complete — the live
      // board is otherwise deferred to the quiet-debounce window and may not have fired yet.
      req.app.get('liveUpdates')?.refreshLeaderboardNow(room._id)
      // Pre-warm the results snapshot so the ~N students about to open the results page all read a
      // shared cache instead of each triggering full-room aggregations (the end-session stampede).
      // Fire-and-forget + no-op when Redis is off; never blocks or fails the room-end response.
      rebuildSnapshot(room._id).catch((e) => console.error('[rooms] snapshot pre-warm failed:', e.message))
      // Same for the results-page insights: computed once here (works with or without Redis).
      prewarmInsights(room._id).catch((e) => console.error('[rooms] insights pre-warm failed:', e.message))
    }
    
    res.json({ message: 'Room updated successfully', room: updatedRoom })
  } catch (error) {
    const status = error.message === 'Room not found' ? 404 : 500
    res.status(status).json({ error: error.message })
  }
})

// Teacher-only live attendance & focus summary for a room
router.get('/:id/attendance', authenticate, authorize('teacher'), requireApprovedTeacher, async (req, res) => {
  try {
    const room = await getRoomById(req.params.id)
    if (room.teacher._id.toString() !== req.user._id.toString()) {
      return res.status(403).json({ error: 'Only the room owner can view room attendance' })
    }

    const data = await getRoomAttendanceSummary(room._id)
    res.json({
      enabled: !!room.settings?.focusHudEnabled,
      classDurationMinutes: room.settings?.classDurationMinutes ?? 60,
      attendanceQualifyPercent: room.settings?.attendanceQualifyPercent ?? 75,
      ...data
    })
  } catch (error) {
    const status = error.message === 'Room not found' ? 404 : 500
    res.status(status).json({ error: error.message })
  }
})

// Delete room
router.delete('/:id', authenticate, authorize('teacher'), requireApprovedTeacher, async (req, res) => {
  try {
    const room = await getRoomById(req.params.id)
    
    if (room.teacher._id.toString() !== req.user._id.toString()) {
      return res.status(403).json({ error: 'Only the room owner can delete the room' })
    }

    await deleteRoom(req.params.id)
    res.json({ message: 'Room deleted successfully' })
  } catch (error) {
    const status = error.message === 'Room not found' ? 404 : 500
    res.status(status).json({ error: error.message })
  }
})

export default router