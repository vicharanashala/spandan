// Lightweight raw IndexedDB helper for offline-resilient answer submissions (Issue #156).
// Zero external dependencies. Falls back to localStorage only if IndexedDB is unavailable.

const DB_NAME = 'spandan-offline-responses'
const DB_VERSION = 1
const STORE_NAME = 'queue'
const FALLBACK_KEY = 'spandan_offline_response_queue'

export const QUEUE_CHANGED_EVENT = 'spandan:offline-queue-changed'

function emitQueueChanged(count) {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(QUEUE_CHANGED_EVENT, { detail: { count } }))
  }
}

function makeKey(payload) {
  return `${payload.roomId}:${payload.questionId}:${payload.studentId}`
}

function hasIndexedDB() {
  return typeof indexedDB !== 'undefined'
}

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'key' })
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error || new Error('Failed to open IndexedDB'))
  })
}

function readFallback() {
  try {
    const raw = localStorage.getItem(FALLBACK_KEY)
    return raw ? JSON.parse(raw) : []
  } catch {
    return []
  }
}

function writeFallback(list) {
  try {
    localStorage.setItem(FALLBACK_KEY, JSON.stringify(list))
  } catch {
    // ignore storage quota errors
  }
}

/**
 * Queue a failed/offline poll response for automatic retry when connectivity returns.
 * Idempotent per {roomId, questionId, studentId}.
 */
export async function enqueueResponse(entry) {
  const key = makeKey(entry)
  const record = {
    key,
    roomId: entry.roomId,
    questionId: entry.questionId,
    studentId: entry.studentId,
    selectedOptions: Array.isArray(entry.selectedOptions) ? entry.selectedOptions : [],
    responseTime: entry.responseTime,
    autoSaved: Boolean(entry.autoSaved),
    queuedAt: entry.queuedAt || Date.now()
  }

  if (!hasIndexedDB()) {
    const list = readFallback().filter(item => item.key !== key)
    list.push(record)
    writeFallback(list)
    emitQueueChanged(list.length)
    return record
  }

  const db = await openDB()
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      tx.objectStore(STORE_NAME).put(record)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error || new Error('Failed to queue response'))
    })
  } finally {
    db.close()
  }

  const count = await countQueuedResponses()
  emitQueueChanged(count)
  return record
}

/**
 * Return all queued responses sorted oldest-first.
 */
export async function getQueuedResponses() {
  if (!hasIndexedDB()) {
    return readFallback().sort((a, b) => (a.queuedAt || 0) - (b.queuedAt || 0))
  }

  const db = await openDB()
  try {
    const rows = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly')
      const req = tx.objectStore(STORE_NAME).getAll()
      req.onsuccess = () => resolve(req.result || [])
      req.onerror = () => reject(req.error || new Error('Failed to read offline queue'))
    })
    return rows.sort((a, b) => (a.queuedAt || 0) - (b.queuedAt || 0))
  } finally {
    db.close()
  }
}

/**
 * Remove a single queued response by its composite key.
 */
export async function removeQueued(key) {
  if (!hasIndexedDB()) {
    const next = readFallback().filter(item => item.key !== key)
    writeFallback(next)
    emitQueueChanged(next.length)
    return
  }

  const db = await openDB()
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite')
      tx.objectStore(STORE_NAME).delete(key)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error || new Error('Failed to remove queued response'))
    })
  } finally {
    db.close()
  }

  const count = await countQueuedResponses()
  emitQueueChanged(count)
}

export async function countQueuedResponses() {
  const rows = await getQueuedResponses()
  return rows.length
}
