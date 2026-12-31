import useAuthStore from '../stores/authStore'

import { API_URL } from '../config.js'

// Question Bank (Session Mode "Question Bank"): /api/rooms/:id/bank. Teacher (room owner) only.
const call = async (path, { method = 'GET', body } = {}) => {
  const token = useAuthStore.getState().token
  const response = await fetch(`${API_URL}/rooms/${path}`, {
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

// One segment's transcript. The server saves it and generates its questions in the background.
export const submitBankBatch = (roomId, { segmentIndex, text, duration }) =>
  call(`${roomId}/bank/batches`, { method: 'POST', body: { segmentIndex, text, duration } })

export const getQuestionBank = (roomId) => call(`${roomId}/bank`)

export const retryBankBatch = (roomId, segmentIndex) =>
  call(`${roomId}/bank/batches/${segmentIndex}/retry`, { method: 'POST' })

export const rejectBankQuestion = (roomId, draftId) =>
  call(`${roomId}/bank/${draftId}`, { method: 'PATCH', body: { status: 'rejected' } })
