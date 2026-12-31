import { Queue } from 'bullmq'
import IORedis from 'ioredis'
import { isRedisEnabled } from '../config/redis.js'

// Phase 2D — async question generation via a BullMQ queue on Redis. This lets POST /generate
// return a jobId immediately (freeing the HTTP connection) while a separate worker runs the LLM
// call with bounded concurrency. Graceful: when Redis is disabled the route falls back to
// synchronous generation, so nothing here is required for single-instance / no-Redis setups.

export const GENERATION_QUEUE = 'question-generation'

// BullMQ uses ioredis (separate from the node-redis client in config/redis.js). Each Queue/Worker
// gets its own connection. maxRetriesPerRequest:null is required by BullMQ.
export function makeBullConnection() {
  return new IORedis(process.env.REDIS_URL, { maxRetriesPerRequest: null })
}

let queue = null
// Returns the generation Queue, or null when Redis is disabled (caller falls back to sync).
export function getGenerationQueue() {
  if (!isRedisEnabled()) return null
  if (!queue) {
    queue = new Queue(GENERATION_QUEUE, { connection: makeBullConnection() })
  }
  return queue
}

// Question Bank (Session Mode "Question Bank"): each segment's text is generated in the background on its
// own queue, so a room's steady stream of bank batches never holds up a teacher's Generate Q / Paste &
// Generate, which wait on the queue above. Worker: services/bankWorker.js (started from worker.js).
export const BANK_QUEUE = 'question-bank'
export const BANK_JOB = 'bank-generate'

let bankQueue = null
// Returns the bank Queue, or null when Redis is disabled (the bank route then generates inline).
export function getBankQueue() {
  if (!isRedisEnabled()) return null
  if (!bankQueue) {
    bankQueue = new Queue(BANK_QUEUE, { connection: makeBullConnection() })
  }
  return bankQueue
}
