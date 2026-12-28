import mongoose from 'mongoose'

const topicItemSchema = new mongoose.Schema({
  title: { type: String, required: true, trim: true },
  summary: { type: String, default: '', trim: true }
}, { _id: false })

const lectureTopicSchema = new mongoose.Schema({
  room: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Room',
    required: true
  },
  segmentNumber: {
    type: Number,
    required: true
  },
  keywords: {
    type: [String],
    default: []
  },
  topics: {
    type: [topicItemSchema],
    default: []
  },
  createdAt: {
    type: Date,
    default: Date.now
  }
})

// Unique per room + segment so the same segment is never extracted or saved twice.
lectureTopicSchema.index({ room: 1, segmentNumber: 1 }, { unique: true })

const LectureTopic = mongoose.model('LectureTopic', lectureTopicSchema)

export default LectureTopic
