import crypto from 'crypto'
import PasswordResetToken from '../models/PasswordResetToken.js'

const TOKEN_EXPIRY_MS = 3600000 // 1 hour
const RESET_TOKEN_RE = /^[a-f0-9]{64}$/ // crypto.randomBytes(32).toString('hex')

// Anything that is not a 64-character hex string (notably a query object from a JSON body) must
// never reach a Mongo filter.
export const isWellFormedResetToken = (token) => typeof token === 'string' && RESET_TOKEN_RE.test(token)

export const generateResetToken = async (email) => {
  const token = crypto.randomBytes(32).toString('hex')
  const expires = new Date(Date.now() + TOKEN_EXPIRY_MS)
  
  await PasswordResetToken.findOneAndDelete({ email: email.toLowerCase() })
  
  const resetToken = new PasswordResetToken({
    email: email.toLowerCase(),
    token,
    expires
  })
  
  await resetToken.save()
  
  // Clean up all expired tokens
  await PasswordResetToken.deleteMany({ expires: { $lt: new Date() } })
  
  return token
}

export const verifyResetToken = async (token) => {
  if (!isWellFormedResetToken(token)) {
    return { valid: false, message: 'Invalid or expired token' }
  }
  const resetToken = await PasswordResetToken.findOne({ token })
  
  if (!resetToken) {
    return { valid: false, message: 'Invalid or expired token' }
  }
  
  if (resetToken.expires < new Date()) {
    await PasswordResetToken.findByIdAndDelete(resetToken._id)
    return { valid: false, message: 'Token has expired' }
  }
  
  if (resetToken.used) {
    return { valid: false, message: 'Token has already been used' }
  }
  
  return { valid: true, email: resetToken.email }
}

export const resetPassword = async (token, newPassword) => {
  if (!isWellFormedResetToken(token)) {
    throw new Error('Invalid or expired token')
  }

  // Claim the token in one atomic step (unused and not expired), so two concurrent requests can never
  // both use the same link. If it can't be claimed, report why (invalid / expired / already used).
  const claimed = await PasswordResetToken.findOneAndUpdate(
    { token, used: { $ne: true }, expires: { $gt: new Date() } },
    { $set: { used: true } },
    { new: true }
  )
  if (!claimed) {
    const { message } = await verifyResetToken(token)
    throw new Error(message || 'Invalid or expired token')
  }

  const release = () => PasswordResetToken.updateOne({ _id: claimed._id }, { $set: { used: false } })
  const User = (await import('../models/User.js')).default

  const user = await User.findOne({ email: claimed.email })

  if (!user) {
    await release()
    throw new Error('User not found')
  }

  try {
    user.password = newPassword
    await user.save()
  } catch (error) {
    await release() // the link stays usable if saving the new password failed
    throw error
  }

  return true
}

// Periodic cleanup for expired tokens (call this periodically)
export const cleanupExpiredTokens = async () => {
  const result = await PasswordResetToken.deleteMany({ expires: { $lt: new Date() } })
  return result.deletedCount
}