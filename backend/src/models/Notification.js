import mongoose from 'mongoose'

// In-app notifications (the bell in the top bar), for any user. Kept 30 days, then removed by Mongo (TTL).
// Types so far (co-hosts): 'cohost:invite' (to a teacher, with a Join link), 'cohost:joined' (to the owner),
// 'cohost:removed' (to the co-host). `link` is an in-app path opened when the item is clicked.
export const NOTIFICATION_TTL_DAYS = 30

const notificationSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  type: { type: String, required: true, maxlength: 50 },
  title: { type: String, required: true, maxlength: 300 },
  body: { type: String, default: '', maxlength: 1000 },
  link: { type: String, default: null, maxlength: 300 },
  data: { type: mongoose.Schema.Types.Mixed, default: {} }, // small, type-specific (e.g. { roomId })
  readAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now }
})

notificationSchema.index({ userId: 1, createdAt: -1 })
notificationSchema.index({ createdAt: 1 }, { expireAfterSeconds: NOTIFICATION_TTL_DAYS * 24 * 60 * 60 })

const Notification = mongoose.model('Notification', notificationSchema)

export default Notification
