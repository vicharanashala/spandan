import useAuthStore from '../stores/authStore'
import { API_URL, BASE_PATH } from '../config.js'

// Co-hosts. Owner side: /api/rooms/:id/cohost-invite and /cohosts; joining side: /api/cohost/:key.
const call = async (path, { method = 'GET', body } = {}) => {
  const token = useAuthStore.getState().token
  const response = await fetch(`${API_URL}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` },
    body: body ? JSON.stringify(body) : undefined
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) {
    const err = new Error(data.error || `Request failed (${response.status})`)
    err.status = response.status
    throw err
  }
  return data
}

// Owner: the current invite ({ code, token } | null) and the co-host list
export const getCohostInvite = (roomId) => call(`/rooms/${roomId}/cohost-invite`)
export const createCohostInvite = (roomId) => call(`/rooms/${roomId}/cohost-invite`, { method: 'POST' })
export const revokeCohostInvite = (roomId) => call(`/rooms/${roomId}/cohost-invite`, { method: 'DELETE' })
export const inviteCohostByEmail = (roomId, email) => call(`/rooms/${roomId}/cohost-invite/email`, { method: 'POST', body: { email } })
export const removeCohost = (roomId, userId) => call(`/rooms/${roomId}/cohosts/${userId}`, { method: 'DELETE' })
export const approveCohostRequest = (roomId, userId) => call(`/rooms/${roomId}/cohost-requests/${userId}/approve`, { method: 'POST' })
export const declineCohostRequest = (roomId, userId) => call(`/rooms/${roomId}/cohost-requests/${userId}/decline`, { method: 'POST' })

// Joining teacher: preview the room behind a link token / code / personal invite, then accept. The key goes in
// the request body, never in a URL (so it stays out of server access logs).
export const previewCohostInvite = (key) => call('/cohost/preview', { method: 'POST', body: { key } })
export const acceptCohostInvite = (key) => call('/cohost/accept', { method: 'POST', body: { key } })

// The link a teacher opens. The token is after '#': browsers never send that part to the server.
export const cohostLink = (token) => `${window.location.origin}${BASE_PATH}/teacher/cohost#${token}`
