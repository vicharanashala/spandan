// Visual countdown only. `offsetMs` is captured once from the server's `serverNow`
// so a skewed laptop clock still counts down to the server deadline.
// Reaching 0 here does not close the poll.

export function deadlineOffset(serverNow, clientNow = Date.now()) {
  const server = new Date(serverNow).getTime()
  if (!Number.isFinite(server)) return 0
  return clientNow - server
}

export function secondsRemaining(endsAt, offsetMs = 0, now = Date.now()) {
  if (!endsAt) return null
  const ends = new Date(endsAt).getTime()
  if (!Number.isFinite(ends)) return null
  const adjustedNow = now - offsetMs
  return Math.max(0, Math.ceil((ends - adjustedNow) / 1000))
}
