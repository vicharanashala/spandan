import express from 'express'
import Transcript from '../models/Transcript.js'
import Room from '../models/Room.js'
import RoomMember from '../models/RoomMember.js'
import { authenticate } from '../middleware/auth.js'
import { isObjectIdString } from '../middleware/noOperators.js'
import { scheduleTopicExtraction, listTopicsByRoom } from '../services/topicService.js'

const router = express.Router()

// Get extracted key topics for a room grouped by segment, newest first (owner teacher or joined student only)
router.get('/topics/room/:roomId', authenticate, async (req, res) => {
  try {
    const { roomId } = req.params
    if (!isObjectIdString(roomId)) {
      return res.status(400).json({ error: 'Invalid roomId' })
    }

    const room = await Room.findById(roomId)
    if (!room) {
      return res.status(404).json({ error: 'Room not found' })
    }

    const isTeacher = room.teacher.toString() === req.user._id.toString()
    const isStudentMember = isTeacher ? null : await RoomMember.findOne({ roomId, studentId: req.user._id })
    if (!isTeacher && !isStudentMember) {
      return res.status(403).json({ error: 'Not authorized to access topics for this room' })
    }

    const topics = await listTopicsByRoom(roomId)
    res.json({ success: true, topics })
  } catch (error) {
    console.error('Failed to fetch topics:', error)
    res.status(500).json({ error: 'Failed to fetch topics' })
  }
})

// Create a new transcript entry
router.post('/', authenticate, async (req, res) => {
  try {
    const { roomId, segmentIndex, text, duration, wordCount, source } = req.body

    if (!roomId || segmentIndex === undefined || !text) {
      return res.status(400).json({ error: 'roomId, segmentIndex, and text are required' })
    }
    if (!isObjectIdString(roomId)) {
      return res.status(400).json({ error: 'Invalid roomId' })
    }

    // Authorization: only the room's OWNING teacher may write a transcript for it. Without this,
    // any authenticated user could POST a transcript against any roomId they knew.
    const room = await Room.findById(roomId)
    if (!room) {
      return res.status(404).json({ error: 'Room not found' })
    }
    if (room.teacher.toString() !== req.user._id.toString()) {
      return res.status(403).json({ error: 'Not authorized to add transcripts to this room' })
    }

    const transcript = new Transcript({
      roomId,
      segmentIndex,
      source: source === 'paste' ? 'paste' : 'audio',
      teacherId: req.user._id,
      text,
      duration: duration || 0,
      wordCount: wordCount || text.split(/\s+/).length
    })

    await transcript.save()

    // Extract keywords & topics off the request path (never blocks or breaks transcript saving)
    scheduleTopicExtraction({
      roomId: room._id,
      roomCode: room.code,
      segmentNumber: transcript.segmentIndex,
      text: transcript.text,
      provider: room.settings?.questionProvider,
      io: req.app.get('io')
    })

    res.status(201).json({
      success: true,
      transcript
    })
  } catch (error) {
    console.error('Failed to save transcript:', error)
    res.status(500).json({ error: 'Failed to save transcript' })
  }
})

// Get all transcripts for a room
router.get('/room/:roomId', authenticate, async (req, res) => {
  try {
    const { roomId } = req.params
    const currentUser = req.user

    // Verify room exists and user has access
    const room = await Room.findById(roomId)
    if (!room) {
      return res.status(404).json({ error: 'Room not found' })
    }

    // Check access: teacher owns room OR student is a member
    const isTeacher = room.teacher.toString() === currentUser._id.toString()
    const isStudentMember = await RoomMember.findOne({ roomId, studentId: currentUser._id })

    if (!isTeacher && !isStudentMember) {
      return res.status(403).json({ error: 'Not authorized to access transcripts for this room' })
    }

    const transcripts = await Transcript.find({ 
      roomId: req.params.roomId 
    }).sort({ segmentIndex: 1 })

    res.json({
      success: true,
      transcripts
    })
  } catch (error) {
    console.error('Failed to fetch transcripts:', error)
    res.status(500).json({ error: 'Failed to fetch transcripts' })
  }
})

// Get transcript by room and segment
router.get('/:roomId/:segmentIndex', authenticate, async (req, res) => {
  try {
    const { roomId, segmentIndex } = req.params
    const currentUser = req.user

    // Verify room exists and user has access
    const room = await Room.findById(roomId)
    if (!room) {
      return res.status(404).json({ error: 'Room not found' })
    }

    // Check access: teacher owns room OR student is a member
    const isTeacher = room.teacher.toString() === currentUser._id.toString()
    const isStudentMember = await RoomMember.findOne({ roomId, studentId: currentUser._id })

    if (!isTeacher && !isStudentMember) {
      return res.status(403).json({ error: 'Not authorized to access this transcript' })
    }

    const transcript = await Transcript.findOne({ 
      roomId: roomId,
      segmentIndex: parseInt(segmentIndex)
    })

    if (!transcript) {
      return res.status(404).json({ error: 'Transcript not found' })
    }

    if (!transcript) {
      return res.status(404).json({ error: 'Transcript not found' })
    }

    res.json({
      success: true,
      transcript
    })
  } catch (error) {
    console.error('Failed to fetch transcript:', error)
    res.status(500).json({ error: 'Failed to fetch transcript' })
  }
})

export default router