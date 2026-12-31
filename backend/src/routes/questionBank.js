import express from 'express'
import { authenticate, authorize, requireApprovedTeacher } from '../middleware/auth.js'
import { checkRoomHost } from '../utils/roomOwnership.js'
import { isObjectIdString } from '../middleware/noOperators.js'
import { submitBatch, retryBatch, listBank, rejectDraft, notifyHosts } from '../services/questionBankService.js'

// /api/rooms/:id/bank — the Question Bank of a room (Session Mode "Question Bank"). Room hosts only (owner or co-host).
const router = express.Router({ mergeParams: true })

router.use(authenticate, authorize('teacher'), requireApprovedTeacher)

// Host check for every bank route (co-hosts read-only once the room has ended); writes also need a live room
// in Question Bank mode.
const loadRoom = ({ write }) => async (req, res, next) => {
  try {
    if (!isObjectIdString(req.params.id)) return res.status(400).json({ error: 'Invalid room id' })
    const Room = (await import('../models/Room.js')).default
    const room = await Room.findById(req.params.id)
    const ownership = checkRoomHost(room, req.user._id, { write: write || req.method !== 'GET' })
    if (!ownership.ok) return res.status(ownership.status).json({ error: ownership.error })
    if (write) {
      if (room.endedAt || room.isActive === false) return res.status(400).json({ error: 'This room has ended' })
      if (room.settings?.questionFlow !== 'bank') return res.status(400).json({ error: 'This room is not in Question Bank mode' })
    }
    req.room = room
    next()
  } catch (err) {
    console.error('[bank] room lookup failed:', err.message)
    res.status(500).json({ error: 'Failed to load room' })
  }
}

// A segment number: a whole number in the JSON body, digits in the URL path.
const segmentIndexOf = (v, { path = false } = {}) => {
  const n = path && typeof v === 'string' && /^\d+$/.test(v) ? Number(v) : v
  return Number.isInteger(n) && n >= 0 && n < 100000 ? n : null
}

// Generation per batch counts toward the teacher's hourly Generate Q cap (one paid model call each).
const generationLimit = (req, res, next) => {
  const limiter = req.app.get('generateLimiter')
  return limiter ? limiter(req, res, next) : next()
}

// POST /batches { segmentIndex, text, duration } — one segment's transcript; questions follow in the background.
router.post('/batches', loadRoom({ write: true }), generationLimit, async (req, res) => {
  try {
    const { segmentIndex, text, duration } = req.body || {}
    const seg = segmentIndexOf(segmentIndex)
    if (seg === null) return res.status(400).json({ error: 'Invalid segmentIndex' })
    if (typeof text !== 'string') return res.status(400).json({ error: 'text must be a string' })
    const result = await submitBatch({ room: req.room, teacherId: req.user._id, segmentIndex: seg, text, duration: Number(duration), io: req.app.get('io') })
    res.status(result.duplicate ? 200 : 202).json({ success: true, ...result })
  } catch (err) {
    console.error('[bank] batch failed:', err.message)
    res.status(500).json({ error: 'Failed to save the segment' })
  }
})

// POST /batches/:segmentIndex/retry — generate a failed segment again from its saved transcript.
router.post('/batches/:segmentIndex/retry', loadRoom({ write: true }), generationLimit, async (req, res) => {
  try {
    const seg = segmentIndexOf(req.params.segmentIndex, { path: true })
    if (seg === null) return res.status(400).json({ error: 'Invalid segmentIndex' })
    const result = await retryBatch({ room: req.room, segmentIndex: seg, io: req.app.get('io') })
    if (!result) return res.status(409).json({ error: 'Only a segment that failed to generate can be retried' })
    res.status(202).json({ success: true, ...result })
  } catch (err) {
    console.error('[bank] retry failed:', err.message)
    res.status(500).json({ error: 'Failed to retry the segment' })
  }
})

// GET / — all bank questions of the room, latest segment first (also after the room ended).
router.get('/', loadRoom({ write: false }), async (req, res) => {
  try {
    res.json({ success: true, segments: await listBank(req.room._id) })
  } catch (err) {
    console.error('[bank] list failed:', err.message)
    res.status(500).json({ error: 'Failed to load the question bank' })
  }
})

// PATCH /:draftId { status: 'rejected' } — reject a waiting question.
router.patch('/:draftId', loadRoom({ write: false }), async (req, res) => {
  try {
    if (!isObjectIdString(req.params.draftId)) return res.status(400).json({ error: 'Invalid question id' })
    if (req.body?.status !== 'rejected') return res.status(400).json({ error: "Only status 'rejected' can be set" })
    const draft = await rejectDraft(req.room._id, req.params.draftId)
    if (!draft) return res.status(409).json({ error: 'This question was already launched or rejected' })
    notifyHosts(req.app.get('io'), req.room, { draftId: String(draft._id), status: 'rejected' }) // co-hosts' banks stay in step
    res.json({ success: true, status: draft.status })
  } catch (err) {
    console.error('[bank] reject failed:', err.message)
    res.status(500).json({ error: 'Failed to reject the question' })
  }
})

export default router
