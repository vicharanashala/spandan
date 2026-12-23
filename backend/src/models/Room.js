import mongoose from 'mongoose'

const roomSchema = new mongoose.Schema({
  name: {
    type: String,
    required: [true, 'Room name is required'],
    trim: true,
    maxlength: [200, 'Room name cannot exceed 200 characters']
  },
  teacher: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true
  },
  code: {
    type: String,
    unique: true
  },
  isActive: {
    type: Boolean,
    default: true
  },
  endedAt: {
    type: Date,
    default: null
  },
  currentQuestion: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Question'
  },
  settings: {
    allowLateJoin: { type: Boolean, default: true },
    showResultsImmediately: { type: Boolean, default: true },
    requireCorrectAnswer: { type: Boolean, default: false },
    // Video mode: 'normal' = live mic + transcript (default); 'video' = YouTube link, tab-audio transcript;
    // 'meeting' = a moderator runs the room beside a meeting in another browser tab (that tab's audio,
    // optionally mixed with the moderator's mic)
    mode: { type: String, enum: ['normal', 'video', 'meeting'], default: 'normal' },
    // Session Mode (top of the console's Settings): 'segment' = Review mode, today's flow (each segment's
    // questions open in a review popup and capture pauses); 'bank' = Question Bank (capture never pauses,
    // each segment's questions are saved in the background and the teacher launches from the bank popup).
    questionFlow: { type: String, enum: ['segment', 'bank'], default: 'segment' },
    videoUrl: { type: String, default: '' },
    // Quiz settings
    timeToAnswer: { type: Number, default: 30 },
    points: { type: Number, default: 100 },
    segmentTime: { type: Number, default: 10 },
    questionsPerSegment: { type: Number, default: 5 },
    difficulty: { type: String, default: 'medium' },
    questionProvider: { type: String, default: 'minimax' },
    questionTypeMix: {
      MCQ: { type: Number, default: 0 },
      TF: { type: Number, default: 100 },
      MSQ: { type: Number, default: 0 }
    },
    // Anonymous leaderboard. When ON, students see only an anonymised top-N board (every row
    // 'Anonymous #<rank>', no self-highlight); the teacher sees real names for the BOTTOM
    // anonymityPercent% of the class (the lowest scorers) and 'Anonymous #<rank>' for everyone else.
    // OFF = names shown as normal (default).
    anonymousLeaderboard: { type: Boolean, default: false },
    // Class-wide chime switch (the teacher's bell in the console). OFF = no "questions ready" chime for
    // the teacher or any student in this room; each student's own bell can only mute their device.
    classChime: { type: Boolean, default: true },
    anonymityPercent: { type: Number, default: 20, min: 0, max: 100 },
    // Only meaningful while anonymousLeaderboard is ON. When the teacher turns this ON, students ALSO
    // see the real names of the bottom anonymityPercent% (the same lowest-scorer slice the teacher
    // sees) appended to their masked top-N board. OFF (default) = students see only the masked top-N.
    revealBottomToStudents: { type: Boolean, default: false },
    // Opt-in Student Focus & Attendance HUD. OFF by default so existing rooms are unaffected.
    // When ON, students see a local self-view/tab-focus timer & presence check (video stays in browser).
    focusHudEnabled: { type: Boolean, default: false },
    classDurationMinutes: { type: Number, default: 60, min: 5, max: 180 },
    attendanceQualifyPercent: { type: Number, default: 75, min: 10, max: 100 }
  }
}, {
  timestamps: true
})

// Generate unique room code before saving
roomSchema.pre('save', function(next) {
  if (!this.code) {
    this.code = generateRoomCode()
  }
  next()
})

function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  let code = ''
  for (let i = 0; i < 6; i++) {
    code += chars.charAt(Math.floor(Math.random() * chars.length))
  }
  return code
}

// Static method to find by code
roomSchema.statics.findByCode = function(code) {
  return this.findOne({ code: code.toUpperCase() })
}

// Teacher dashboards and access checks query rooms by teacher; index avoids a COLLSCAN.
roomSchema.index({ teacher: 1, createdAt: -1 })

const Room = mongoose.model('Room', roomSchema)

export default Room