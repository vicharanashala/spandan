import express from 'express'
import Transcript from '../models/Transcript.js'
import Room from '../models/Room.js'
import RoomMember from '../models/RoomMember.js'
import { authenticate } from '../middleware/auth.js'
import { isObjectIdString } from '../middleware/noOperators.js'
import { isRedisReady } from '../config/redis.js'
import {
  SUBTITLE_LANGUAGES,
  isValidSubtitleLanguage,
  langRoomName,
  translateChunkForLanguages
} from '../services/translationService.js'
import { getRoomVideoCaptions } from '../services/youtubeCaptionService.js'
import { scheduleTopicExtraction, listTopicsByRoom } from '../services/topicService.js'

const router = express.Router()

async function getActiveSubtitleLanguages(io, roomId) {
  if (!io) return []
  const active = []
  const useFetch = isRedisReady() && typeof io.in === 'function'
  for (const { code } of SUBTITLE_LANGUAGES) {
    const channel = langRoomName(roomId, code)
    if (useFetch) {
      const sockets = await io.in(channel).fetchSockets()
      if (sockets.length > 0) active.push(code)
    } else {
      const members = io.sockets?.adapter?.rooms?.get(channel)
      if (members && members.size > 0) active.push(code)
    }
  }
  return active
}

// Set or clear a student's live subtitle language channel (display-only, not persisted to DB)
router.post('/subtitle-language', authenticate, async (req, res) => {
  try {
    const { roomId, language } = req.body || {}
    if (!roomId || !isObjectIdString(roomId)) {
      return res.status(400).json({ error: 'Invalid roomId' })
    }
    if (!isValidSubtitleLanguage(language)) {
      return res.status(400).json({ error: 'Unsupported subtitle language' })
    }

    const room = await Room.findById(roomId)
    if (!room) {
      return res.status(404).json({ error: 'Room not found' })
    }

    const isTeacher = room.teacher.toString() === req.user._id.toString()
    const isStudentMember = isTeacher ? null : await RoomMember.findOne({ roomId, studentId: req.user._id })
    if (!isTeacher && !isStudentMember) {
      return res.status(403).json({ error: 'Not authorized to access subtitles for this room' })
    }

    const io = req.app.get('io')
    if (io) {
      const userChannel = `user:${req.user._id}`
      for (const { code } of SUBTITLE_LANGUAGES) {
        io.in(userChannel).socketsLeave(langRoomName(roomId, code))
      }
      if (language !== 'off') {
        io.in(userChannel).socketsJoin(langRoomName(roomId, language))
      }
    }

    res.json({ success: true, language })
  } catch (error) {
    console.error('Failed to update subtitle language:', error)
    res.status(500).json({ error: 'Failed to update subtitle language' })
  }
})

// Translate and broadcast a live transcript chunk to subscribed language channels (display-only)
router.post('/live-chunk', authenticate, async (req, res) => {
  try {
    const { roomId, sequence, text } = req.body || {}
    if (!roomId || !isObjectIdString(roomId)) {
      return res.status(400).json({ error: 'Invalid roomId' })
    }
    if (typeof text !== 'string' || text.trim().length === 0) {
      return res.status(400).json({ error: 'text is required' })
    }

    const room = await Room.findById(roomId)
    if (!room) {
      return res.status(404).json({ error: 'Room not found' })
    }
    if (room.teacher.toString() !== req.user._id.toString()) {
      return res.status(403).json({ error: 'Not authorized to broadcast captions to this room' })
    }

    const io = req.app.get('io')
    if (!io) {
      return res.json({ success: true, skipped: true, languages: [] })
    }

    const activeLangs = await getActiveSubtitleLanguages(io, roomId)
    if (activeLangs.length === 0) {
      return res.json({ success: true, skipped: true, languages: [] })
    }

    const translations = await translateChunkForLanguages({
      roomId,
      text,
      languages: activeLangs,
      provider: room.settings?.aiProvider
    })

    const seq = Number.isInteger(sequence) ? sequence : null
    const now = Date.now()
    for (const [lang, caption] of translations.entries()) {
      console.log(`[captions] produced source=live-audio room=${roomId} lang=${lang} seq=${seq ?? 'none'} fallback=${caption.fallback}`)
      io.to(langRoomName(roomId, lang)).emit('caption:chunk', {
        sequence: seq,
        lang,
        text: caption.text,
        originalText: caption.originalText,
        fallback: caption.fallback,
        at: now
      })
    }

    res.json({ success: true, languages: activeLangs })
  } catch (error) {
    console.error('Failed to broadcast live caption chunk:', error)
    res.status(500).json({ error: 'Failed to process live caption' })
  }
})

// Fetch display-only translated YouTube caption cues for a Video Mode room (fallback: audio-fallback / unavailable)
router.get('/video-captions/:roomId', authenticate, async (req, res) => {
  try {
    const { roomId } = req.params
    const lang = typeof req.query.lang === 'string' ? req.query.lang : 'off'

    if (!isObjectIdString(roomId)) {
      return res.status(400).json({ error: 'Invalid roomId' })
    }
    if (!isValidSubtitleLanguage(lang)) {
      return res.status(400).json({ error: 'Unsupported subtitle language' })
    }
    if (lang === 'off') {
      return res.json({ success: true, source: 'off', cues: [] })
    }

    const room = await Room.findById(roomId)
    if (!room) {
      return res.status(404).json({ error: 'Room not found' })
    }

    const isTeacher = room.teacher.toString() === req.user._id.toString()
    const isStudentMember = isTeacher ? null : await RoomMember.findOne({ roomId, studentId: req.user._id })
    if (!isTeacher && !isStudentMember) {
      return res.status(403).json({ error: 'Not authorized to access captions for this room' })
    }

    if (room.settings?.mode !== 'video') {
      return res.json({ success: true, source: 'audio-fallback', cues: [] })
    }

    const rawPlayhead = Number(req.query.playheadMs)
    const playheadMs = Number.isFinite(rawPlayhead) && rawPlayhead > 0 ? rawPlayhead : 0
    const io = req.app.get('io')
    const hasViewers = io?.sockets?.adapter?.rooms
      ? () => {
        const members = io.sockets.adapter.rooms.get(langRoomName(roomId, lang))
        return Boolean(members && members.size > 0)
      }
      : null
    const result = await getRoomVideoCaptions({ room, language: lang, playheadMs, hasViewers, io })
    res.json({ success: true, ...result })
  } catch (error) {
    console.error('Failed to load video captions:', error)
    res.status(500).json({ error: 'Failed to load video captions' })
  }
})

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