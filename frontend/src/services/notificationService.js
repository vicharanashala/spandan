import useAuthStore from '../stores/authStore'
import { API_URL } from '../config.js'

// The signed-in user's notifications (the bell): /api/notifications
const call = async (path, { method = 'GET' } = {}) => {
  const token = useAuthStore.getState().token
  const response = await fetch(`${API_URL}/notifications${path}`, {
    method, headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${token}` }
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`)
  return data
}

export const listNotifications = () => call('')                     // { notifications, unread }
export const markNotificationRead = (id) => call(`/${id}/read`, { method: 'PATCH' })
export const markAllNotificationsRead = () => call('/read-all', { method: 'POST' })
