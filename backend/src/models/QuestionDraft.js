import mongoose from 'mongoose'

// Question bank (Session Mode "Question Bank"): every segment's generated questions are saved here, in the
// background, while transcription keeps running. The teacher picks from them in the bank popup; a launched
// draft becomes a normal Question (questionId). Kept out of the Question collection on purpose: teacher
// question lists and counts read every Question, so unlaunched drafts there would distort them.
const draftSchema = new mongoose.Schema({
  roomId: { type: mongoose.Schema.Types.ObjectId, ref: 'Room', required: true },
  teacherId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  // The segment (batch) number, same meaning as in review mode: results, review log and research group by it.
  segmentIndex: { type: Number, required: true },
  // One per generated batch; matches the review-log batchId of the decisions taken on these drafts.
  batchId: { type: String, required: true },
  position: { type: Number, required: true },
  transcriptId: { type: mongoose.Schema.Types.ObjectId, ref: 'Transcript', default: null },
  // The question exactly as generated (edits happen at launch and are recorded in the review log).
  type: { type: String, enum: ['MCQ', 'TF', 'MSQ'], required: true },
  question: { type: String, required: true },
  options: [{
    _id: false,
    text: { type: String, default: '' },
    isCorrect: { type: Boolean, default: false }
  }],
  explanation: { type: String, default: '' },
  provider: { type: String, default: '' },
  // new = waiting in the bank; launched = became questionId; rejected by the teacher; unused = room ended first.
  status: { type: String, enum: ['new', 'launched', 'rejected', 'unused'], default: 'new' },
  questionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Question', default: null }
}, { timestamps: true })

draftSchema.index({ roomId: 1, segmentIndex: -1, position: 1 })
// A batch is written once even if the job is retried or two writers race.
draftSchema.index({ batchId: 1, position: 1 }, { unique: true })

const QuestionDraft = mongoose.model('QuestionDraft', draftSchema)

export default QuestionDraft
