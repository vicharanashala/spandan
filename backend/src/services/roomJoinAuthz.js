import { roomRole } from '../utils/roomOwnership.js'

// Authorization decision for a socket `room:join`.
//
// The socket layer must decide whether a caller may SUBSCRIBE to a room's live
// channel (questions, counts, leaderboard, results) before doing socket.join.
// This is a pure function so it is unit-testable; it runs on the server-derived
// socket identity (role/userId), never on client-claimed fields.
//
// Model: rooms are joined by their short code (the intended UX, mirrored by the
// REST GET /rooms/join/:code). So a student with the code may join an active
// room, but a teacher may only join a room they host (owner or co-host), and nobody may subscribe to
// a room that does not exist or (for students) has ended.
//
// Returns { ok: true } or { ok: false, error: '<reason>' }.
export function canJoinRoom({ role, userId, room }) {
  if (!room) return { ok: false, error: 'Room not found' }

  // A teacher must host the room: its owner or one of its co-hosts.
  if (role === 'teacher') {
    return roomRole(room, userId)
      ? { ok: true }
      : { ok: false, error: 'Not authorized for this room' }
  }

  if (role === 'student') {
    return room.endedAt
      ? { ok: false, error: 'This room has ended' }
      : { ok: true }
  }

  return { ok: false, error: 'Not authorized' }
}
