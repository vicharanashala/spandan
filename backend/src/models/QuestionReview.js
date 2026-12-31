import mongoose from 'mongoose'

// One entry per AI-generated question the teacher reviewed in an approval pop-up: approved (launched,
// possibly after editing), rejected, or skipped (the pop-up closed before a decision). Append-only
// research log: nothing in the live session path reads it, and rejected/skipped questions never enter
// the Question collection, so results, insights and counts are unaffected.
const snapshotSchema = new mongoose.Schema({
  type: { type: String, enum: ['MCQ', 'TF', 'MSQ'] },
  question: { type: String, default: '' },
  options: [{
    _id: false,
    text: { type: String, default: '' },
    isCorrect: { type: Boolean, default: false }
  }],
  explanation: { type: String, default: '' }
}, { _id: false })

const questionReviewSchema = new mongoose.Schema({
  roomId: { type: mongoose.Schema.Types.ObjectId, ref: 'Room', required: true },
  teacherId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  // 'segment' = automatic/manual Generate Q on the live (audio/video) segment; 'paste' = Paste & Generate;
  // 'bank' = a question from the Question Bank popup (Session Mode "Question Bank").
  source: { type: String, enum: ['segment', 'paste', 'bank'], required: true },
  segmentIndex: { type: Number, default: null },
  // Client-made id shared by the questions of one generated batch, and the question's place in it.
  batchId: { type: String, required: true },
  position: { type: Number, default: null },
  // 'unused' = a Question Bank question still waiting when the room ended.
  decision: { type: String, enum: ['approved', 'rejected', 'skipped', 'unused'], required: true },
  // The question exactly as generated, before any teacher edit.
  generated: { type: snapshotSchema, required: true },
  // Co-hosts: the host whose batch this was, when it reached the deciding host from another host's console
  // (the server kept the batch as it was shared, so `generated` cannot be forged by the deciding client).
  sharedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  // Approved only: the launched version as stored, and the Question it became.
  final: { type: snapshotSchema, default: null },
  questionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Question', default: null },
  // Approved only: computed on the server by comparing generated with final.
  edited: { type: Boolean, default: false },
  changes: {
    _id: false,
    question: { type: Boolean, default: false },
    optionText: { type: Boolean, default: false },
    correctAnswer: { type: Boolean, default: false },
    optionCount: { type: Boolean, default: false },
    type: { type: Boolean, default: false }
  },
  decidedAt: { type: Date, default: Date.now }
})

questionReviewSchema.index({ roomId: 1, decidedAt: 1 })

const QuestionReview = mongoose.model('QuestionReview', questionReviewSchema)

export default QuestionReview
