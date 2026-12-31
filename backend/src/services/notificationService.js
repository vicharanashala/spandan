import Notification from '../models/Notification.js'

// In-app notifications: saved per user and pushed live to that user's private socket channel
// ('user:<id>', joined by every signed-in socket), so an open bell updates at once on any page.
const LIST_LIMIT = 30

export const toPublic = (n) => ({
  id: String(n._id), type: n.type, title: n.title, body: n.body || '', link: n.link || null,
  data: n.data || {}, read: !!n.readAt, createdAt: n.createdAt
})

// Never throws: a notification must not break the action that caused it.
export const notify = async (io, userId, { type, title, body = '', link = null, data = {} }) => {
  try {
    const n = await Notification.create({ userId, type, title, body, link, data })
    io?.to('user:' + String(userId)).emit('notification:new', toPublic(n))
    return n
  } catch (err) {
    console.error('[notifications] could not create:', err.message)
    return null
  }
}

export const listFor = async (userId) => {
  const [items, unread] = await Promise.all([
    Notification.find({ userId }).sort({ createdAt: -1 }).limit(LIST_LIMIT).lean(),
    Notification.countDocuments({ userId, readAt: null })
  ])
  return { notifications: items.map(toPublic), unread }
}

export const markRead = async (userId, id) => {
  const res = await Notification.updateOne({ _id: id, userId, readAt: null }, { $set: { readAt: new Date() } })
  return res.matchedCount === 1
}

export const markAllRead = async (userId) => {
  const res = await Notification.updateMany({ userId, readAt: null }, { $set: { readAt: new Date() } })
  return res.modifiedCount
}

// An unread notification of this type about the same room already exists (no duplicate invites). With maxAgeMs /
// needLink only one that is still usable counts (a dead invite must not block a new one).
export const hasUnread = (userId, type, roomId, { maxAgeMs = null, needLink = false } = {}) =>
  Notification.exists({
    userId, type, readAt: null, 'data.roomId': String(roomId),
    ...(needLink ? { link: { $ne: null } } : {}),
    ...(maxAgeMs ? { createdAt: { $gt: new Date(Date.now() - maxAgeMs) } } : {})
  })
