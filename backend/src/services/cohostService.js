import crypto from 'crypto'
import Room from '../models/Room.js'
import { roomRole } from '../utils/roomOwnership.js'
import User from '../models/User.js'
import Notification from '../models/Notification.js'
import { notify, hasUnread } from './notificationService.js'

// Co-hosts: teachers who run a live room together with its owner.
//  - Room invite: one link token + one 8-character code (unlike the 6-letter student code), reusable until the
//    room ends, the owner turns it off / makes a new one, or it is 24 hours old. Joining with it is a REQUEST the
//    owner approves or declines (so a forwarded / projected code, or a removed teacher, cannot just walk in).
//  - Personal invite: the owner types a teacher's email; that teacher (and only they) gets a token in their
//    notifications and joins directly. Nothing about it is visible to the owner, so it reveals nothing about
//    whether an account exists.

export const MAX_COHOSTS = 5
export const MAX_REQUESTS = 20                       // pending link/code requests per room
export const INVITE_MAX_AGE_MS = 24 * 60 * 60 * 1000      // room link/code and personal invites: 1 day (user, 29 Dec)
export const MAX_INVITES_PER_PAIR_PER_DAY = 3        // email invites from one owner to one teacher per 24 h
export const MAX_INVITES_PER_DAY = 30                // email invites one teacher can receive per 24 h (all owners)
export const DECLINE_COOLDOWN_MS = 60 * 60 * 1000     // after a decline, the same teacher can ask that room again in 1 h
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' // no 0/O, 1/I
const CODE_LEN = 8
export const NOT_VALID = 'This co-host link or code is not valid, or the room has ended'

const newCode = () => Array.from({ length: CODE_LEN }, () => CODE_CHARS[crypto.randomInt(CODE_CHARS.length)]).join('')
const newToken = () => crypto.randomBytes(24).toString('base64url')
const hashToken = (t) => crypto.createHash('sha256').update(t).digest('hex') // personal tokens are stored hashed

// A token (32 url-safe chars) or a typed code (8 chars, any case, spaces/dashes ignored).
const normaliseKey = (key) => {
  if (typeof key !== 'string' || key.length > 64) return null
  const k = key.trim()
  if (/^[A-Za-z0-9_-]{32}$/.test(k)) return { token: k }
  const code = k.toUpperCase().replace(/[\s-]/g, '')
  return code.length === CODE_LEN && [...code].every((c) => CODE_CHARS.includes(c)) ? { code } : null
}

const isLive = (room) => !room.endedAt && room.isActive !== false
const fresh = (createdAt) => !!createdAt && Date.now() - new Date(createdAt).getTime() < INVITE_MAX_AGE_MS
const idOf = (x) => String(x?._id ?? x)

export class CohostError extends Error {
  constructor(status, message) { super(message); this.status = status }
}

const publicInvite = (invite) => (invite && fresh(invite.createdAt)
  ? { code: invite.code, token: invite.token, createdAt: invite.createdAt, expiresAt: new Date(new Date(invite.createdAt).getTime() + INVITE_MAX_AGE_MS) }
  : null)

// Owner's view: the current room invite (or null), the co-hosts and the pending requests.
export const getInvite = async (roomId) => {
  const room = await Room.findById(roomId).select('+coHostInvite +coHostRequests')
    .populate('coHosts', 'name email').populate('coHostRequests.user', 'name email')
  return {
    invite: publicInvite(room?.coHostInvite),
    coHosts: (room?.coHosts || []).map((u) => ({ id: String(u._id), name: u.name, email: u.email })),
    requests: (room?.coHostRequests || []).filter((r) => r.user).map((r) => ({ id: String(r.user._id), name: r.user.name, email: r.user.email, at: r.at }))
  }
}

// Create or regenerate the room invite (a new link and code; the old ones stop working).
export const createInvite = async (room) => {
  if (!isLive(room)) throw new CohostError(400, 'This room has ended')
  for (let attempt = 0; attempt < 5; attempt++) {
    const invite = { token: newToken(), code: newCode(), createdAt: new Date() }
    try {
      await Room.updateOne({ _id: room._id }, { $set: { coHostInvite: invite } })
      return publicInvite(invite)
    } catch (err) {
      if (err?.code !== 11000) throw err // collision with another room's invite: draw again
    }
  }
  throw new CohostError(500, 'Could not create an invite, please try again')
}

// Invite links in notifications stop working once used, cancelled or the room ends: clear them so a stale link
// does not sit in the bell (the token itself is already unusable on the server).
const expireInviteLinks = (roomId, userId = null) => Notification.updateMany(
  { type: 'cohost:invite', 'data.roomId': String(roomId), link: { $ne: null }, ...(userId ? { userId } : {}) },
  { $set: { link: null, body: 'This invite is no longer valid.' } }
).catch(() => {})

// "Turn off invite": the room link/code AND every pending personal (email) invite stop working. Pending email
// invites are cancelled without being listed, so the owner still learns nothing about which emails have accounts.
export const revokeInvite = async (room) => {
  await Room.updateOne({ _id: room._id }, { $set: { coHostInvite: null }, $unset: { coHostPersonal: '' } })
  await expireInviteLinks(room._id)
}

// The room ended: no invite, personal invite or request outlives it.
export const clearInvitesOnEnd = async (roomId) => {
  await Room.updateOne({ _id: roomId }, { $set: { coHostInvite: null }, $unset: { coHostPersonal: '', coHostRequests: '' } })
  await expireInviteLinks(roomId)
}

// What a key opens: { room, kind: 'room' | 'personal' }. Unknown, revoked, expired, someone else's personal
// invite, or an ended room all give the same 404, so a key never tells more than "usable or not".
const resolveKey = async (key, user) => {
  const k = normaliseKey(key)
  if (!k) throw new CohostError(404, NOT_VALID)
  let room = await Room.findOne(k.token ? { 'coHostInvite.token': k.token } : { 'coHostInvite.code': k.code })
    .select('+coHostInvite').populate('teacher', 'name')
  let kind = 'room'
  if (room && !fresh(room.coHostInvite?.createdAt)) room = null
  if (!room && k.token) {
    const h = hashToken(k.token)
    room = await Room.findOne({ 'coHostPersonal.tokenHash': h }).select('+coHostPersonal').populate('teacher', 'name')
    const mine = room?.coHostPersonal?.find((p) => p.tokenHash === h)
    if (!mine || idOf(mine.user) !== String(user._id) || !fresh(mine.createdAt)) room = null
    kind = 'personal'
  }
  if (!room || !isLive(room)) throw new CohostError(404, NOT_VALID)
  return { room, kind }
}

// What the teacher sees first: "Join <room> by <owner> as co-host?" (personal) or "Ask to co-host?" (link/code).
export const previewInvite = async (key, user) => {
  const { room, kind } = await resolveKey(key, user)
  const pending = kind === 'room' && !!(await Room.exists({ _id: room._id, 'coHostRequests.user': user._id }))
  return {
    roomId: String(room._id),
    roomName: room.name,
    ownerName: room.teacher?.name || '',
    role: roomRole(room, user._id), // 'owner' | 'cohost' | null
    needsApproval: kind === 'room',
    pending,
    full: (room.coHosts || []).length >= MAX_COHOSTS
  }
}

// Add a teacher to the co-hosts: atomic cap, live room only; clears their request and personal invite.
const addCohost = async (room, userId) => {
  const res = await Room.updateOne(
    { _id: room._id, endedAt: null, isActive: { $ne: false }, coHosts: { $ne: userId }, [`coHosts.${MAX_COHOSTS - 1}`]: { $exists: false } },
    { $addToSet: { coHosts: userId }, $pull: { coHostRequests: { user: userId }, coHostPersonal: { user: userId } } }
  )
  if (res.matchedCount === 1) return true
  const now = await Room.findById(room._id)
  if (roomRole(now, userId) === 'cohost') return true
  if (!now || !isLive(now)) throw new CohostError(404, NOT_VALID)
  throw new CohostError(409, `This room already has ${MAX_COHOSTS} co-hosts`)
}

const notifyJoined = (io, room, user) => notify(io, room.teacher?._id ?? room.teacher, {
  type: 'cohost:joined', title: `${user.name || 'A teacher'} joined ${room.name} as co-host`,
  link: `/teacher/room/${room._id}`, data: { roomId: String(room._id), userId: String(user._id) }
})

// Accept a key. Personal invite: join now. Room link/code: ask the owner (request), unless already a host.
export const acceptInvite = async (key, user, { io } = {}) => {
  const { room, kind } = await resolveKey(key, user)
  const role = roomRole(room, user._id)
  if (role === 'owner') throw new CohostError(400, 'You own this room')
  if (role === 'cohost') return { roomId: String(room._id), already: true }
  if (kind === 'personal') {
    await addCohost(room, user._id)
    expireInviteLinks(room._id, user._id)
    notifyJoined(io, room, user)
    return { roomId: String(room._id), already: false }
  }
  // Declined in the last hour: no new request yet (no notification spam, no filling the request list)
  if (await Notification.exists({ userId: user._id, type: 'cohost:declined', 'data.roomId': String(room._id), createdAt: { $gt: new Date(Date.now() - DECLINE_COOLDOWN_MS) } })) {
    throw new CohostError(429, 'The owner declined your request recently. You can ask again in an hour.')
  }
  // Request (idempotent). Capped, so one room cannot collect an unbounded list.
  const res = await Room.updateOne(
    { _id: room._id, endedAt: null, isActive: { $ne: false }, 'coHostRequests.user': { $ne: user._id }, [`coHostRequests.${MAX_REQUESTS - 1}`]: { $exists: false } },
    { $push: { coHostRequests: { user: user._id, at: new Date() } } }
  )
  if (res.matchedCount === 1) {
    notify(io, room.teacher?._id ?? room.teacher, {
      type: 'cohost:request', title: `${user.name || 'A teacher'} asks to co-host ${room.name}`,
      body: 'Open Co-hosts in the room console to approve or decline.',
      link: `/teacher/room/${room._id}`, data: { roomId: String(room._id), userId: String(user._id) }
    })
  } else if (!(await Room.exists({ _id: room._id, 'coHostRequests.user': user._id }))) {
    throw new CohostError(429, 'This room has too many pending requests. Ask the owner to invite you by email.')
  }
  return { roomId: String(room._id), pending: true }
}

// Owner approves / declines a request.
export const approveRequest = async (room, userId, { io } = {}) => {
  if (!(await Room.exists({ _id: room._id, 'coHostRequests.user': userId }))) return false
  // Still an approved teacher? (approval may have been revoked while the request waited)
  if (!(await User.exists({ _id: userId, role: 'teacher', teacherApprovalStatus: 'approved' }))) {
    await Room.updateOne({ _id: room._id }, { $pull: { coHostRequests: { user: userId } } })
    throw new CohostError(409, 'This teacher can no longer be a co-host')
  }
  await addCohost(room, userId)
  notify(io, userId, {
    type: 'cohost:approved', title: `You can now co-host ${room.name}`,
    link: `/teacher/room/${room._id}`, data: { roomId: String(room._id) }
  })
  return true
}
export const declineRequest = async (room, userId, { io } = {}) => {
  const res = await Room.updateOne({ _id: room._id, 'coHostRequests.user': userId }, { $pull: { coHostRequests: { user: userId } } })
  if (res.matchedCount !== 1) return false
  notify(io, userId, { type: 'cohost:declined', title: `Your request to co-host ${room.name} was declined`, data: { roomId: String(room._id) } })
  return true
}

// Invite a teacher by email: a PERSONAL invite in their notifications (no email is sent). The reply is the same
// whatever the email, it goes out before any lookup, and nothing the owner can see changes, so it never reveals
// whether an account exists.
export const INVITE_SENT_MESSAGE = "If this is an approved Spandan teacher, they'll get the invite in their notifications."
export const inviteByEmail = async (room, owner, email, { io } = {}) => {
  if (!isLive(room)) throw new CohostError(400, 'This room has ended')
  const address = typeof email === 'string' ? email.trim().toLowerCase() : ''
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address) || address.length > 254) throw new CohostError(400, 'Enter a valid email address')
  const delivered = deliverEmailInvite(room, owner, address, io)
    .catch((err) => { console.error('[cohost] email invite failed:', err.message); return false })
  return { message: INVITE_SENT_MESSAGE, delivered } // delivered: resolves true when a notification was sent (tests)
}

const deliverEmailInvite = async (room, owner, address, io) => {
  const teacher = await User.findOne({ email: address, role: 'teacher', teacherApprovalStatus: 'approved' }).select('_id name').lean()
  if (!teacher || roomRole(room, teacher._id)) return false // unknown / owner / already co-host
  // invited already, and that invite still works (a turned-off / expired / used one does not block a new invite)
  if (await hasUnread(teacher._id, 'cohost:invite', room._id, { maxAgeMs: INVITE_MAX_AGE_MS, needLink: true })) return false
  // No flooding one teacher's bell: per owner (so one sender cannot use up the teacher's daily allowance) and overall
  const since = new Date(Date.now() - 86400000)
  const [fromOwner, overall] = await Promise.all([
    Notification.countDocuments({ userId: teacher._id, type: 'cohost:invite', 'data.ownerId': String(owner._id), createdAt: { $gt: since } }),
    Notification.countDocuments({ userId: teacher._id, type: 'cohost:invite', createdAt: { $gt: since } })
  ])
  if (fromOwner >= MAX_INVITES_PER_PAIR_PER_DAY || overall >= MAX_INVITES_PER_DAY) return false
  // One personal invite per teacher per room, written atomically (replace the token, or add the entry)
  const token = newToken()
  const entry = { tokenHash: hashToken(token), createdAt: new Date() }
  let res = await Room.updateOne({ _id: room._id, 'coHostPersonal.user': teacher._id },
    { $set: { 'coHostPersonal.$.tokenHash': entry.tokenHash, 'coHostPersonal.$.createdAt': entry.createdAt } })
  if (res.matchedCount !== 1) {
    res = await Room.updateOne({ _id: room._id, 'coHostPersonal.user': { $ne: teacher._id } },
      { $push: { coHostPersonal: { user: teacher._id, ...entry } } })
    if (res.matchedCount !== 1) return false // a concurrent invite won; theirs stands
  }
  const note = await notify(io, teacher._id, {
    type: 'cohost:invite', title: `${owner.name || 'A teacher'} invited you to co-host ${room.name}`,
    body: 'Open the invite to join the room as a co-host.', link: `/teacher/cohost#${token}`,
    data: { roomId: String(room._id), ownerId: String(owner._id) }
  })
  // Only the invite whose token is current keeps a link (two invites sent at once: the later token wins, and the
  // other notification stops showing a dead link)
  const now = await Room.findById(room._id).select('+coHostPersonal').lean()
  const current = now?.coHostPersonal?.find((p) => idOf(p.user) === String(teacher._id))?.tokenHash
  if (current === entry.tokenHash) {
    await Notification.updateMany({ userId: teacher._id, type: 'cohost:invite', 'data.roomId': String(room._id), link: { $ne: null }, _id: { $ne: note?._id } },
      { $set: { link: null, body: 'This invite is no longer valid.' } }).catch(() => {})
  } else if (note) {
    await Notification.updateOne({ _id: note._id }, { $set: { link: null, body: 'This invite is no longer valid.' } }).catch(() => {})
  }
  return true
}

// Owner removes a co-host (also after the room has ended). Their personal invite and any request go too, so
// they cannot come back without the owner. Returns true when someone was removed.
export const removeCohost = async (room, userId, { io } = {}) => {
  // Match on membership: with timestamps every update counts as "modified", so modifiedCount can't tell.
  const res = await Room.updateOne({ _id: room._id, coHosts: userId },
    { $pull: { coHosts: userId, coHostPersonal: { user: userId }, coHostRequests: { user: userId } } })
  if (res.matchedCount !== 1) return false
  expireInviteLinks(room._id, userId)
  notify(io, userId, { type: 'cohost:removed', title: `You were removed as co-host of ${room.name}`, data: { roomId: String(room._id) } })
  return true
}
