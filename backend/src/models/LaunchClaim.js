import mongoose from 'mongoose'

// Co-hosts: every host sees the same review popup, so each generated question (batch + position) may be decided
// only once: launched OR rejected, by whichever host is first. A unique index makes the claim atomic across both
// backend instances (no Redis needed); claims expire after 6 hours (a class never lasts longer).
const launchClaimSchema = new mongoose.Schema({
  roomId: { type: mongoose.Schema.Types.ObjectId, ref: 'Room', required: true },
  batchId: { type: String, required: true, maxlength: 100 },
  position: { type: Number, required: true },
  decision: { type: String, enum: ['launched', 'rejected'], required: true },
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  createdAt: { type: Date, default: Date.now }
})

launchClaimSchema.index({ roomId: 1, batchId: 1, position: 1 }, { unique: true })
launchClaimSchema.index({ createdAt: 1 }, { expireAfterSeconds: 6 * 60 * 60 })

const LaunchClaim = mongoose.model('LaunchClaim', launchClaimSchema)

export default LaunchClaim
