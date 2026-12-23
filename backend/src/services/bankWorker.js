import mongoose from 'mongoose'
import { Worker } from 'bullmq'
import Transcript from '../models/Transcript.js'
import { generateQuestions } from './questionService.js'
import { BANK_QUEUE, makeBullConnection } from './generationQueue.js'
import { saveBatchQuestions, markBatchFailed } from './questionBankService.js'

// Question Bank worker (started by worker.js): turns one saved segment transcript into QuestionDrafts.
// Unlike the Generate Q queue it writes to Mongo itself, so the questions are kept even if nobody is
// watching; the API instances relay the finish to the teacher (questionBankService.startBankEvents).
// One slot by default: bank batches are background work and must not crowd out the 2 Generate Q slots.
export async function startBankWorker() {
  const uri = process.env.MONGODB_URI || 'mongodb://localhost:27017/spandan'
  if (mongoose.connection.readyState === 0) await mongoose.connect(uri)

  const concurrency = Number(process.env.BANK_CONCURRENCY) || 1
  const worker = new Worker(
    BANK_QUEUE,
    async (job) => {
      const startedAt = Date.now()
      const t = await Transcript.findById(job.data.transcriptId).lean()
      if (!t) return 0 // room deleted meanwhile
      const questions = await generateQuestions(t.text, job.data.config || {})
      const saved = await saveBatchQuestions(t._id, questions, job.data.config?.provider)
      console.log(`[bank-worker] job ${job.id} attempt ${job.attemptsMade + 1}: ${saved} questions for segment ${t.segmentIndex} in ${Date.now() - startedAt}ms`)
      return saved
    },
    { connection: makeBullConnection(), concurrency }
  )
  worker.on('failed', (job, err) => {
    console.error(`[bank-worker] job ${job?.id} attempt ${job?.attemptsMade} failed: ${err?.message}`)
    // Out of retries: the popup shows "Couldn't generate · Retry" for this segment.
    if (job && job.attemptsMade >= (job.opts?.attempts || 1)) {
      markBatchFailed(job.data.transcriptId).catch((e) => console.error('[bank-worker] mark failed:', e.message))
    }
  })
  worker.on('error', (err) => console.error('[bank-worker] error:', err?.message))
  console.log(`[bank-worker] question-bank worker started (concurrency ${concurrency})`)
  return worker
}
