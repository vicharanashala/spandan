import useAuthStore from '../stores/authStore'

import { API_URL } from '../config.js'

// Save transcript to backend
export const saveTranscript = async (roomId, segmentIndex, text, duration = 0, source = 'audio') => {
  const token = useAuthStore.getState().token
  const response = await fetch(`${API_URL}/transcripts`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token}`
    },
    body: JSON.stringify({
      roomId,
      segmentIndex,
      text,
      duration,
      wordCount: text.split(/\s+/).length,
      source
    })
  })
  return response.json()
}

// Get all transcripts for a room
export const getTranscripts = async (roomId) => {
  const token = useAuthStore.getState().token
  const response = await fetch(`${API_URL}/transcripts/room/${roomId}`, {
    headers: {
      'Authorization': `Bearer ${token}`
    }
  })
  return response.json()
}

// Get transcript for a specific segment
export const getSegmentTranscript = async (roomId, segmentIndex) => {
  const token = useAuthStore.getState().token
  const response = await fetch(`${API_URL}/transcripts/${roomId}/${segmentIndex}`, {
    headers: {
      'Authorization': `Bearer ${token}`
    }
  })
  return response.json()
}

// Broadcast a live ~10s transcript chunk for student subtitles (fire-and-forget, display-only)
export const sendLiveTranscriptChunk = async (roomId, sequence, text) => {
  if (!roomId || !text || !text.trim()) return
  const token = useAuthStore.getState().token
  if (!token) return
  try {
    await fetch(`${API_URL}/transcripts/live-chunk`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${token}`
      },
      body: JSON.stringify({ roomId, sequence, text: text.trim() })
    })
  } catch {
    // Never interrupt live transcription if caption delivery fails
  }
}

// Register or clear this student's live subtitle language for the room
export const setSubtitleLanguage = async (roomId, language) => {
  if (!roomId) return null
  const token = useAuthStore.getState().token
  if (!token) return null
  const response = await fetch(`${API_URL}/transcripts/subtitle-language`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${token}`
    },
    body: JSON.stringify({ roomId, language })
  })
  return response.json()
}

// Fetch YouTube caption track cues for a Video Mode room (translated server-side, display-only)
export const getVideoCaptions = async (roomId, language, playheadMs = 0) => {
  if (!roomId || !language || language === 'off') return { source: 'off', cues: [] }
  const token = useAuthStore.getState().token
  if (!token) return { source: 'unavailable', cues: [] }
  const playheadParam = Number.isFinite(playheadMs) && playheadMs > 0
    ? `&playheadMs=${Math.floor(playheadMs)}`
    : ''
  const response = await fetch(`${API_URL}/transcripts/video-captions/${roomId}?lang=${encodeURIComponent(language)}${playheadParam}`, {
    headers: {
      'Authorization': `Bearer ${token}`
    }
  })
  if (!response.ok) {
    return { source: 'unavailable', cues: [] }
  }
  return response.json()
}

// Get extracted key topics for a room grouped by segment (newest first)
export const getRoomTopics = async (roomId) => {
  const token = useAuthStore.getState().token
  const response = await fetch(`${API_URL}/transcripts/topics/room/${roomId}`, {
    headers: {
      'Authorization': `Bearer ${token}`
    }
  })
  if (!response.ok) {
    throw new Error('Could not load key topics.')
  }
  return response.json()
}