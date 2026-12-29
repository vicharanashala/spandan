// Shared room access guards for teacher routes and socket events.
//
// A room has one OWNER (room.teacher, who created it) and up to five CO-HOSTS (room.coHosts, teachers the
// owner invited). Hosts (owner or co-host) run the room together; only the owner may end or delete it or
// manage co-hosts. `room.teacher` / `room.coHosts` entries may be raw ObjectIds or populated docs; both
// sides are string-compared.
//
// Guards return { ok: true, ... } or { ok: false, status, error }.

const idOf = (x) => String(x?._id ?? x)

// 'owner' | 'cohost' | null
export function roomRole(room, userId) {
  if (!room || userId == null) return null
  if (idOf(room.teacher) === String(userId)) return 'owner'
  if ((room.coHosts || []).some((c) => idOf(c) === String(userId))) return 'cohost'
  return null
}

// Owner only: ending or deleting the room, invites, removing co-hosts.
export function checkRoomOwnership(room, userId) {
  if (!room) return { ok: false, status: 404, error: 'Room not found' }
  if (roomRole(room, userId) !== 'owner') {
    return { ok: false, status: 403, error: 'Not authorized for this room' }
  }
  return { ok: true, status: 200 }
}

// Owner or co-host. With write: true a co-host is refused once the room has ended (co-hosts keep read-only
// access to an ended room's results); the owner's rights are unchanged.
export function checkRoomHost(room, userId, { write = false } = {}) {
  if (!room) return { ok: false, status: 404, error: 'Room not found' }
  const role = roomRole(room, userId)
  if (!role) return { ok: false, status: 403, error: 'Not authorized for this room' }
  if (write && role === 'cohost' && (room.endedAt || room.isActive === false)) {
    return { ok: false, status: 403, error: 'This room has ended' }
  }
  return { ok: true, status: 200, role }
}
