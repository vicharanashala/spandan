import express from 'express'
import { authenticate } from '../middleware/auth.js'
import { isObjectIdString } from '../middleware/noOperators.js'
import { listFor, markRead, markAllRead } from '../services/notificationService.js'

// /api/notifications — the signed-in user's own notifications (the bell). Any role.
const router = express.Router()
router.use(authenticate)

router.get('/', async (req, res) => {
  try { res.json(await listFor(req.user._id)) } catch (err) {
    console.error('[notifications] list failed:', err.message)
    res.status(500).json({ error: 'Failed to load notifications' })
  }
})

router.post('/read-all', async (req, res) => {
  try { res.json({ success: true, marked: await markAllRead(req.user._id) }) } catch (err) {
    console.error('[notifications] read-all failed:', err.message)
    res.status(500).json({ error: 'Failed to update notifications' })
  }
})

router.patch('/:id/read', async (req, res) => {
  try {
    if (!isObjectIdString(req.params.id)) return res.status(400).json({ error: 'Invalid notification id' })
    await markRead(req.user._id, req.params.id) // already read or not yours: same answer
    res.json({ success: true })
  } catch (err) {
    console.error('[notifications] read failed:', err.message)
    res.status(500).json({ error: 'Failed to update the notification' })
  }
})

export default router
