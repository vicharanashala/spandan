// Shared priority rate-limit queue for Gemini free-tier quota (15 req/min).
// - Caption translation (PRIORITY_CAPTION = 0) ALWAYS beats topic extraction (PRIORITY_TOPIC = 1).
// - Topic extraction pauses while ANY caption task is queued or running.
// - Identical queued tasks with the same dedupeKey share one promise instead of double-queuing.
// - Tasks with shouldCancel() === true are dropped before dispatch without consuming quota.

export const MAX_SHARED_LLM_RPM = 10
export const PRIORITY_CAPTION = 0
export const PRIORITY_TOPIC = 1

const defaultSleep = (ms) => new Promise(resolve => setTimeout(resolve, ms))

const pendingItems = []
const pendingByKey = new Map()
const requestTimestamps = []
let activeCaptionCount = 0
let seqCounter = 0
let draining = false

function priorityName(priority) {
  return priority === PRIORITY_CAPTION ? 'caption' : 'topic'
}

function pruneWindow(nowMs) {
  const windowStart = nowMs - 60000
  while (requestTimestamps.length > 0 && requestTimestamps[0] <= windowStart) {
    requestTimestamps.shift()
  }
}

function sortQueue() {
  pendingItems.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority
    return a.seq - b.seq
  })
}

async function drainQueue() {
  if (draining) return
  draining = true
  try {
    while (pendingItems.length > 0) {
      sortQueue()
      const item = pendingItems[0]

      // Pause topic extraction while any caption task is queued or currently running.
      if (item.priority === PRIORITY_TOPIC && activeCaptionCount > 0) {
        await item.sleep(50)
        continue
      }

      // Drop cancelled tasks (e.g. no viewers left watching that language/room).
      if (typeof item.shouldCancel === 'function' && item.shouldCancel()) {
        pendingItems.shift()
        if (item.dedupeKey) pendingByKey.delete(item.dedupeKey)
        console.log(`[llm-queue] cancelled task=${item.label} priority=${priorityName(item.priority)} queueLen=${pendingItems.length}`)
        item.resolve(undefined)
        continue
      }

      const nowMs = item.now()
      pruneWindow(nowMs)

      if (requestTimestamps.length >= item.maxRpm) {
        const waitMs = Math.max(requestTimestamps[0] + 60000 - nowMs + 50, 50)
        console.log(
          `[llm-queue] waiting ${waitMs}ms task=${item.label} priority=${priorityName(item.priority)} queueLen=${pendingItems.length} (limit=${item.maxRpm}/min)`
        )
        await item.sleep(waitMs)
        const afterMs = item.now()
        if (afterMs <= nowMs) {
          // Clock did not advance (e.g. mocked sleep/now in tests); release the oldest slot so we don't spin.
          requestTimestamps.shift()
        }
        continue
      }

      pendingItems.shift()
      if (item.dedupeKey) pendingByKey.delete(item.dedupeKey)
      const dispatchNow = item.now()
      const waitedMs = Math.max(0, dispatchNow - item.enqueuedAt)
      requestTimestamps.push(dispatchNow)

      if (typeof item.onStart === 'function') {
        try { item.onStart(waitedMs) } catch { /* ignore */ }
      }
      console.log(
        `[llm-queue] started task=${item.label} priority=${priorityName(item.priority)} waitedMs=${waitedMs} queueLen=${pendingItems.length}`
      )

      const isCaption = item.priority === PRIORITY_CAPTION
      if (isCaption) activeCaptionCount += 1
      try {
        const result = await item.fn()
        item.resolve(result)
      } catch (err) {
        item.reject(err)
      } finally {
        if (isCaption) activeCaptionCount = Math.max(0, activeCaptionCount - 1)
      }
    }
  } finally {
    draining = false
  }
}

/**
 * Enqueue an LLM call in the shared priority queue.
 * Caption tasks (PRIORITY_CAPTION = 0) always execute before topic tasks (PRIORITY_TOPIC = 1),
 * and topic tasks pause while any caption task is queued or running.
 */
export function enqueueSharedLLM(fn, {
  priority = PRIORITY_TOPIC,
  label = 'llm',
  dedupeKey = null,
  shouldCancel = null,
  onStart = null,
  sleep = defaultSleep,
  now = () => Date.now(),
  maxRpm = MAX_SHARED_LLM_RPM
} = {}) {
  if (dedupeKey && pendingByKey.has(dedupeKey)) {
    console.log(`[llm-queue] deduped task=${label} key=${dedupeKey} queueLen=${pendingItems.length}`)
    return pendingByKey.get(dedupeKey).promise
  }

  let resolve, reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })

  const item = {
    fn,
    priority,
    label,
    dedupeKey,
    shouldCancel,
    onStart,
    sleep,
    now,
    maxRpm,
    enqueuedAt: now(),
    seq: seqCounter++,
    promise,
    resolve,
    reject
  }

  pendingItems.push(item)
  if (dedupeKey) pendingByKey.set(dedupeKey, item)
  sortQueue()
  console.log(
    `[llm-queue] enqueued task=${label} priority=${priorityName(priority)} queueLen=${pendingItems.length}`
  )
  drainQueue()
  return promise
}

export function getSharedLLMQueueStats() {
  let captionPending = 0
  let topicPending = 0
  for (const item of pendingItems) {
    if (item.priority === PRIORITY_CAPTION) captionPending += 1
    else topicPending += 1
  }
  pruneWindow(Date.now())
  return {
    pending: pendingItems.length,
    captionPending,
    topicPending,
    activeCaptionCount,
    recentRequests: requestTimestamps.length,
    maxRpm: MAX_SHARED_LLM_RPM
  }
}

export function resetSharedLLMQueueForTests() {
  pendingItems.length = 0
  pendingByKey.clear()
  requestTimestamps.length = 0
  activeCaptionCount = 0
  seqCounter = 0
  draining = false
}
