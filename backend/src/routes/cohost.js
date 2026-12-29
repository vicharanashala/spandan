import express from 'express'
import { authenticate, authorize, requireApprovedTeacher } from '../middleware/auth.js'
import { previewInvite, acceptInvite, CohostError } from '../services/cohostService.js'

// /api/cohost — the joining side of co-hosting: an approved teacher opens a co-host link, types a co-host code,
// or opens a personal invite from their notifications. Students can never become co-hosts. The key travels in
// the request BODY (never in a URL, so it stays out of access logs). Rate-limited per user (cohostLimiter, set
// in index.js) so codes cannot be guessed by brute force.
const router = express.Router()

router.use(authenticate, authorize('teacher'), requireApprovedTeacher, (req, res, next) => {
  const limiter = req.app.get('cohostLimiter')
  return limiter ? limiter(req, res, next) : next()
})

const fail = (res, error) => {
  if (error instanceof CohostError) return res.status(error.status).json({ error: error.message })
  console.error('[cohost]', error)
  res.status(500).json({ error: 'Co-host request failed' })
}
const keyOf = (req) => (typeof req.body?.key === 'string' ? req.body.key : '')

// Preview: "Join <room> by <owner>?" (personal invite) or "Ask to co-host?" (room link / code)
router.post('/preview', async (req, res) => {
  try { res.json(await previewInvite(keyOf(req), req.user)) } catch (error) { fail(res, error) }
})

// Accept: join (personal invite) or send a request the owner approves (room link / code)
router.post('/accept', async (req, res) => {
  try { res.json(await acceptInvite(keyOf(req), req.user, { io: req.app.get('io') })) } catch (error) { fail(res, error) }
})

export default router
