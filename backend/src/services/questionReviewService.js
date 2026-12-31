import QuestionReview from '../models/QuestionReview.js'
import { stripHtml } from '../utils/sanitize.js'

// Teacher review log for AI-generated questions (see models/QuestionReview.js). Approvals are written
// by POST /questions right after the question is saved; rejections and skips arrive in batches on
// POST /questions/reviews. Entries are built here so both paths store the same shape.

const TYPES = ['MCQ', 'TF', 'MSQ']
const SOURCES = ['segment', 'paste', 'bank']
const MAX_TEXT = 5000
const MAX_OPTIONS = 10

const text = (v) => (typeof v === 'string' ? stripHtml(v).slice(0, MAX_TEXT) : '')

// A question reduced to the fields the log keeps. Returns null when it is not a usable question.
export const toSnapshot = (q) => {
  if (!q || typeof q !== 'object' || !TYPES.includes(q.type) || !Array.isArray(q.options)) return null
  return {
    type: q.type,
    question: text(q.question),
    options: q.options.slice(0, MAX_OPTIONS).map((o) => ({ text: text(o?.text), isCorrect: o?.isCorrect === true })),
    explanation: text(q.explanation)
  }
}

// What the teacher changed between the generated and the launched version.
export const computeChanges = (generated, final) => {
  const g = generated.options, f = final.options
  const changes = {
    question: generated.question.trim() !== final.question.trim(),
    optionText: g.length !== f.length || g.some((o, i) => o.text.trim() !== f[i].text.trim()),
    correctAnswer: g.length !== f.length || g.some((o, i) => o.isCorrect !== f[i].isCorrect),
    optionCount: g.length !== f.length,
    type: generated.type !== final.type
  }
  return { edited: Object.values(changes).some(Boolean), changes }
}

// Common fields of one entry, or null when the review metadata is unusable.
const baseEntry = (review, { roomId, teacherId }) => {
  if (!review || typeof review !== 'object') return null
  const generated = toSnapshot(review.generated)
  if (!generated || !SOURCES.includes(review.source)) return null
  if (typeof review.batchId !== 'string' || !review.batchId || review.batchId.length > 100) return null
  return {
    roomId,
    teacherId,
    source: review.source,
    segmentIndex: Number.isInteger(review.segmentIndex) ? review.segmentIndex : null,
    batchId: review.batchId,
    position: Number.isInteger(review.position) ? review.position : null,
    sharedBy: /^[a-f0-9]{24}$/.test(String(review.sharedBy || '')) ? review.sharedBy : null,
    generated
  }
}

// Log the approval of a just-saved question. Never throws: a failed log write must not fail the launch.
export const logApproval = async (review, question, { roomId, teacherId }) => {
  try {
    const base = baseEntry(review, { roomId, teacherId })
    if (!base) return null
    const final = toSnapshot(question)
    const { edited, changes } = computeChanges(base.generated, final)
    return await QuestionReview.create({ ...base, decision: 'approved', final, questionId: question._id, edited, changes })
  } catch (err) {
    console.error('[review-log] failed to log approval:', err.message)
    return null
  }
}

// Log rejected/skipped questions. Invalid entries are dropped; returns how many were stored.
export const logDecisions = async (entries, { roomId, teacherId }) => {
  const docs = []
  for (const e of entries) {
    if (e?.decision !== 'rejected' && e?.decision !== 'skipped') continue
    const base = baseEntry(e, { roomId, teacherId })
    if (base) docs.push({ ...base, decision: e.decision })
  }
  if (docs.length) await QuestionReview.insertMany(docs)
  return docs.length
}
