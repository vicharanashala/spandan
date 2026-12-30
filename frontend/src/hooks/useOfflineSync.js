import { useEffect, useRef, useState, useCallback } from 'react'
import { API_URL } from '../config.js'
import useAuthStore from '../stores/authStore.js'
import useSocketStore from '../stores/socketStore.js'
import {
  getQueuedResponses,
  removeQueued,
  QUEUE_CHANGED_EVENT
} from '../lib/offlineQueue.js'

export const OFFLINE_SYNCED_EVENT = 'spandan:offline-synced'
export const OFFLINE_RESOLVED_EVENT = 'spandan:offline-resolved'
export const OFFLINE_FLUSH_EVENT = 'spandan:offline-flush-now'

/**
 * Flushes queued offline poll responses whenever the browser comes back online,
 * the Socket.IO connection reconnects, or the app mounts while online.
 *
 * Mount once at the root (App.jsx).
 */
export function useOfflineSync() {
  const socket = useSocketStore(state => state.socket)
  const token = useAuthStore(state => state.token)
  const [isOnline, setIsOnline] = useState(
    typeof navigator !== 'undefined' ? navigator.onLine : true
  )
  const [pendingCount, setPendingCount] = useState(0)
  const [isSyncing, setIsSyncing] = useState(false)
  const [syncNotice, setSyncNotice] = useState(null) // { kind: 'synced'|'dropped', message }
  const flushingRef = useRef(false)
  const noticeTimerRef = useRef(null)

  const showNotice = useCallback((notice) => {
    setSyncNotice(notice)
    if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current)
    noticeTimerRef.current = setTimeout(() => setSyncNotice(null), 5000)
  }, [])

  const refreshCount = useCallback(async () => {
    try {
      const items = await getQueuedResponses()
      setPendingCount(items.length)
      return items
    } catch {
      return []
    }
  }, [])

  const flushQueue = useCallback(async () => {
    if (flushingRef.current) return
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      await refreshCount()
      return
    }
    const authToken = useAuthStore.getState().token
    if (!authToken) {
      await refreshCount()
      return
    }

    const items = await refreshCount()
    if (items.length === 0) return

    flushingRef.current = true
    setIsSyncing(true)
    let syncedCount = 0
    let closedCount = 0

    try {
      for (const item of items) {
        try {
          const res = await fetch(`${API_URL}/responses`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${authToken}`
            },
            body: JSON.stringify({
              roomId: item.roomId,
              questionId: item.questionId,
              studentId: item.studentId,
              selectedOptions: item.selectedOptions,
              responseTime: item.responseTime
            })
          })

          if (res.ok) {
            await removeQueued(item.key)
            syncedCount++
            window.dispatchEvent(new CustomEvent(OFFLINE_SYNCED_EVENT, {
              detail: { roomId: item.roomId, questionId: item.questionId, autoSaved: Boolean(item.autoSaved) }
            }))
            continue
          }

          if (res.status === 409) {
            // Final server decision: duplicate submission OR poll already closed past grace window.
            const data = await res.json().catch(() => ({}))
            const isClosed = data.code === 'poll_closed' || /closed/i.test(data.error || '')
            await removeQueued(item.key)
            if (isClosed) closedCount++
            else syncedCount++ // duplicate means server already accepted the answer
            window.dispatchEvent(new CustomEvent(OFFLINE_RESOLVED_EVENT, {
              detail: {
                roomId: item.roomId,
                questionId: item.questionId,
                reason: isClosed ? 'poll_closed' : 'duplicate'
              }
            }))
            continue
          }

          if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
            // Non-retryable client error (e.g. invalid payload / forbidden) — drop to avoid stuck loop.
            await removeQueued(item.key)
            continue
          }
          // 408 / 429 / 5xx — keep in queue for the next retry
        } catch {
          // Network still unreachable — leave in queue and stop flushing for now.
          break
        }
      }

      if (syncedCount > 0) {
        showNotice({
          kind: 'synced',
          message: `Synced ${syncedCount} saved ${syncedCount === 1 ? 'answer' : 'answers'}!`
        })
      } else if (closedCount > 0) {
        showNotice({
          kind: 'dropped',
          message: `${closedCount} queued ${closedCount === 1 ? 'answer' : 'answers'} arrived after the poll closed.`
        })
      }
    } finally {
      flushingRef.current = false
      setIsSyncing(false)
      await refreshCount()
    }
  }, [refreshCount, showNotice])

  // Initial mount + token change + manual flush + queue change events
  useEffect(() => {
    refreshCount()
    if (token) flushQueue()
  }, [token, refreshCount, flushQueue])

  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true)
      flushQueue()
    }
    const handleOffline = () => setIsOnline(false)
    const handleQueueChanged = (e) => {
      if (typeof e.detail?.count === 'number') setPendingCount(e.detail.count)
      else refreshCount()
    }
    const handleManualFlush = () => flushQueue()

    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    window.addEventListener(QUEUE_CHANGED_EVENT, handleQueueChanged)
    window.addEventListener(OFFLINE_FLUSH_EVENT, handleManualFlush)

    return () => {
      window.removeEventListener('online', handleOnline)
      window.removeEventListener('offline', handleOffline)
      window.removeEventListener(QUEUE_CHANGED_EVENT, handleQueueChanged)
      window.removeEventListener(OFFLINE_FLUSH_EVENT, handleManualFlush)
      if (noticeTimerRef.current) clearTimeout(noticeTimerRef.current)
    }
  }, [flushQueue, refreshCount])

  // Also flush on Socket.IO reconnect (covers brief drops even when navigator.onLine stays true)
  useEffect(() => {
    if (!socket) return
    const handleConnect = () => flushQueue()
    socket.on('connect', handleConnect)
    return () => {
      socket.off('connect', handleConnect)
    }
  }, [socket, flushQueue])

  return { isOnline, pendingCount, isSyncing, syncNotice, flushQueue }
}
