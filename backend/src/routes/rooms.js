import express from 'express'
import { createRoom, getRoomById, getRoomByCode, getRoomsByTeacher, getRoomsByStudent, getActiveRoomsByStudent, getTeacherSummary, updateRoom, deleteRoom, forStudent } from '../services/roomService.js'
import { authenticate } from '../middleware/auth.js'
import { authorize, requireApprovedTeacher } from '../middleware/auth.js'
import { validate, createRoomSchema, roomUpdateSchema } from '../middleware/validation.js'
import { rebuildSnapshot } from '../services/resultsSnapshot.js'
import { roomForStudent } from '../services/pollWindow.js'
import { prewarmInsights, invalidateInsights } from '../services/insightsCache.js'
import { setRoomScoring } from '../services/roomLiveCache.js'
import { roomRole, checkRoomOwnership, checkRoomHost } from '../utils/roomOwnership.js'
import { isObjectIdString } from '../middleware/noOperators.js'
import { getInvite, createInvite, revokeInvite, removeCohost, inviteByEmail, approveRequest, declineRequest, CohostError } from '../services/cohostService.js'
import { releaseUserCapture } from '../services/hostSync.js'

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
      // Count total rooms for teacher (owned + co-hosted)
      const Room = (await import('../models/Room.js')).default
      const totalCount = await Room.countDocuments({ $or: [{ teacher: req.user._id }, { coHosts: req.user._id }] })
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
    
    // Check if user hosts the room (owner or co-host) or is a student member
    const role = roomRole(room, req.user._id)
    const isStudentMember = role ? null : await RoomMember.findOne({ roomId: req.params.id, studentId: req.user._id })

    // Only the room's hosts OR room members can access
    if (!role && !isStudentMember) {
      return res.status(403).json({ error: 'Access denied' })
    }

    // Seed the live participant count so a teacher opening/refreshing the room sees the current
    // number immediately (the room:joined/room:left socket events keep it updated after load).
    const participants = await RoomMember.countDocuments({ roomId: req.params.id })

    res.json({ room: role ? room : forStudent(room), participants, role: role || 'student' })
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
    
    res.json({ room: roomForStudent(forStudent(room)) })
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
    
    // Hosts may save settings; only the owner may end the room. A co-host cannot change an ended room.
    const access = checkRoomHost(room, req.user._id, { write: true })
    if (!access.ok) {
      return res.status(access.status).json({ error: access.status === 403 && !roomRole(room, req.user._id) ? 'Only the room owner can update the room' : access.error })
    }
    if (access.role === 'cohost' && (req.validatedBody.isActive === false || req.validatedBody.endedAt !== undefined)) {
      return res.status(403).json({ error: 'Only the room owner can end the room' })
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

    // A settings save may flip the class-wide chime switch: tell everyone in the room so student bells
    // lock / unlock at once (late joiners get it on room:join).
    if (updates.settings && updatedRoom?.settings) {
      req.app.get('io')?.to(room.code).emit('room:chime', { enabled: updatedRoom.settings.classChime !== false })
      // Hosts: every host console — co-hosts and the saver's own other tabs/devices — takes the saved
      // settings at once; only the saving tab (X-Spandan-Tab) ignores its own echo.
      const byTab = /^[A-Za-z0-9-]{1,64}$/.test(req.get('X-Spandan-Tab') || '') ? req.get('X-Spandan-Tab') : null
      req.app.get('io')?.to('hosts:' + room.code).emit('room:settings', { roomCode: room.code, settings: updatedRoom.settings, by: String(req.user._id), byTab })
      // Leaderboard privacy settings shape the results insights ("Your rank"): drop any cached copy
      if (['anonymousLeaderboard', 'anonymityPercent', 'revealBottomToStudents', 'showOwnPositionToStudents'].some((k) => k in updates.settings)) {
        invalidateInsights(room._id).catch(() => {})
      }
      // A new scoring split must reach the next answer: write it into the shared split cache (its own key,
      // so a launch racing this save can't put the old value back). Awaited so the next answer sees it.
      if ((room.settings?.scoringCorrectnessPercent ?? null) !== (updatedRoom.settings.scoringCorrectnessPercent ?? null)) {
        await setRoomScoring(room._id, updatedRoom.settings.scoringCorrectnessPercent).catch(() => {})
      }
    }
    
    // If room is being ended, emit socket event to notify all participants
    if (updates.isActive === false && updatedRoom.endedAt) {
      const io = req.app.get('io')
      io.to(room.code).emit('room:ended', { roomId: room._id, endedAt: updatedRoom.endedAt })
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

// ---- Co-hosts (owner only). The invite is a link token + code, reusable until the room ends or it is
// revoked/regenerated; see services/cohostService.js. The joining side is routes/cohost.js.
const ownerRoom = async (req, res) => {
  if (!isObjectIdString(req.params.id)) { res.status(400).json({ error: 'Invalid room id' }); return null }
  const Room = (await import('../models/Room.js')).default
  const room = await Room.findById(req.params.id)
  const own = checkRoomOwnership(room, req.user._id)
  if (!own.ok) { res.status(own.status).json({ error: own.status === 403 ? 'Only the room owner can manage co-hosts' : own.error }); return null }
  return room
}
const cohostFail = (res, error) => {
  if (error instanceof CohostError) return res.status(error.status).json({ error: error.message })
  console.error('[cohost]', error)
  res.status(500).json({ error: 'Co-host request failed' })
}

// Current invite + co-host list
router.get('/:id/cohost-invite', authenticate, authorize('teacher'), requireApprovedTeacher, async (req, res) => {
  try {
    const room = await ownerRoom(req, res); if (!room) return
    res.json(await getInvite(room._id))
  } catch (error) { cohostFail(res, error) }
})

// Create or regenerate the invite (old link and code stop working)
router.post('/:id/cohost-invite', authenticate, authorize('teacher'), requireApprovedTeacher, async (req, res) => {
  try {
    const room = await ownerRoom(req, res); if (!room) return
    res.status(201).json({ invite: await createInvite(room) })
  } catch (error) { cohostFail(res, error) }
})

// Invite a teacher by email: they get a bell notification with a Join link. Same answer whether or not the
// email belongs to a teacher. Rate-limited like co-host code lookups.
router.post('/:id/cohost-invite/email', authenticate, authorize('teacher'), requireApprovedTeacher, (req, res, next) => {
  const limiter = req.app.get('cohostLimiter')
  return limiter ? limiter(req, res, next) : next()
}, async (req, res) => {
  try {
    const room = await ownerRoom(req, res); if (!room) return
    const { message } = await inviteByEmail(room, req.user, req.body?.email, { io: req.app.get('io') })
    res.json({ message })
  } catch (error) { cohostFail(res, error) }
})

// Revoke the invite (existing co-hosts stay)
router.delete('/:id/cohost-invite', authenticate, authorize('teacher'), requireApprovedTeacher, async (req, res) => {
  try {
    const room = await ownerRoom(req, res); if (!room) return
    await revokeInvite(room)
    res.json({ success: true })
  } catch (error) { cohostFail(res, error) }
})

// Approve / decline a teacher who asked to co-host with the room link or code
router.post('/:id/cohost-requests/:userId/approve', authenticate, authorize('teacher'), requireApprovedTeacher, async (req, res) => {
  try {
    if (!isObjectIdString(req.params.userId)) return res.status(400).json({ error: 'Invalid user id' })
    const room = await ownerRoom(req, res); if (!room) return
    if (!(await approveRequest(room, req.params.userId, { io: req.app.get('io') }))) return res.status(404).json({ error: 'No such request' })
    res.json({ success: true })
  } catch (error) { cohostFail(res, error) }
})
router.post('/:id/cohost-requests/:userId/decline', authenticate, authorize('teacher'), requireApprovedTeacher, async (req, res) => {
  try {
    if (!isObjectIdString(req.params.userId)) return res.status(400).json({ error: 'Invalid user id' })
    const room = await ownerRoom(req, res); if (!room) return
    if (!(await declineRequest(room, req.params.userId, { io: req.app.get('io') }))) return res.status(404).json({ error: 'No such request' })
    res.json({ success: true })
  } catch (error) { cohostFail(res, error) }
})

// Remove a co-host (also after the room has ended); their open console is told to leave
router.delete('/:id/cohosts/:userId', authenticate, authorize('teacher'), requireApprovedTeacher, async (req, res) => {
  try {
    if (!isObjectIdString(req.params.userId)) return res.status(400).json({ error: 'Invalid user id' })
    const room = await ownerRoom(req, res); if (!room) return
    const removed = await removeCohost(room, req.params.userId, { io: req.app.get('io') })
    if (!removed) return res.status(404).json({ error: 'Not a co-host of this room' })
    const io = req.app.get('io')
    io?.to('user:' + req.params.userId).emit('cohost:removed', { roomId: String(room._id), roomCode: room.code })
    io?.in?.('user:' + req.params.userId).socketsLeave?.([room.code, 'hosts:' + room.code]) // stop their live updates
    await releaseUserCapture(io, room, req.params.userId).catch(() => {}) // and free capture if they held it
    res.json({ success: true })
  } catch (error) { cohostFail(res, error) }
})

export default router