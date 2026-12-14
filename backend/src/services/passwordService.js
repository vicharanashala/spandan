import crypto from 'crypto'
import PasswordResetToken from '../models/PasswordResetToken.js'

const TOKEN_EXPIRY_MS = 3600000 // 1 hour
const RESET_TOKEN_RE = /^[a-f0-9]{64}$/i

// Validate both type and 64-char hex format so MongoDB query-operator objects (e.g. {$ne: ""})
// cannot slip past String-typed schema filters and match an active reset token.
export const isValidResetToken = (token) => typeof token === 'string' && RESET_TOKEN_RE.test(token)

export const generateResetToken = async (email) => {
  // Guard against missing/non-string emails before calling .trim()/.toLowerCase().
  if (typeof email !== 'string' || !email.trim()) {
    throw new Error('Valid email is required')
  }
  const normalizedEmail = email.trim().toLowerCase()
  const token = crypto.randomBytes(32).toString('hex')
  const expires = new Date(Date.now() + TOKEN_EXPIRY_MS)
  
  await PasswordResetToken.findOneAndDelete({ email: normalizedEmail })
  
  const resetToken = new PasswordResetToken({
    email: normalizedEmail,
    token,
    expires
  })
  
  await resetToken.save()
  
  // Clean up all expired tokens
  await PasswordResetToken.deleteMany({ expires: { $lt: new Date() } })
  
  return token
}

export const verifyResetToken = async (token) => {
  // Reject non-strings and malformed tokens before querying MongoDB (prevents NoSQL injection).
  if (!isValidResetToken(token)) {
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
  // Enforce string + hex format at the service boundary so internal callers are protected too.
  if (!isValidResetToken(token)) {
    throw new Error('Invalid or expired token')
  }
  if (typeof newPassword !== 'string' || !newPassword) {
    throw new Error('New password must be a valid string')
  }

  const now = new Date()
  // Atomically claim the token (check unused + unexpired and flip used=true in one DB round-trip)
  // so concurrent requests racing with the same reset link cannot reuse it or reset twice.
  const claimedToken = await PasswordResetToken.findOneAndUpdate(
    { token, used: false, expires: { $gt: now } },
    { $set: { used: true } },
    { new: false }
  )

  if (!claimedToken) {
    // Only reached when the atomic claim fails; preserve explicit error reasons for the client
    // and clean up expired records lazily.
    const existing = await PasswordResetToken.findOne({ token })
    if (!existing) {
      throw new Error('Invalid or expired token')
    }
    if (existing.expires <= now) {
      await PasswordResetToken.findByIdAndDelete(existing._id)
      throw new Error('Token has expired')
    }
    if (existing.used) {
      throw new Error('Token has already been used')
    }
    throw new Error('Invalid or expired token')
  }

  const User = (await import('../models/User.js')).default
  
  const user = await User.findOne({ email: claimedToken.email })
  
  if (!user) {
    throw new Error('User not found')
  }
  
  user.password = newPassword
  await user.save()
  
  return true
}

// Periodic cleanup for expired tokens (call this periodically)
export const cleanupExpiredTokens = async () => {
  const result = await PasswordResetToken.deleteMany({ expires: { $lt: new Date() } })
  return result.deletedCount
}