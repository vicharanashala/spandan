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
  // Co-hosts: other approved teachers the owner invited to run the room with them (same console; only the
  // owner can end or delete the room). Empty for every room created before co-hosting existed.
  coHosts: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
  // The room's co-host invite: one link token + one 8-character code, reusable until the room ends or the
  // owner revokes / regenerates it. select:false, because room documents are sent to students and co-hosts
  // and the invite must only ever reach the owner (read it with .select('+coHostInvite')).
  coHostInvite: {
    type: new mongoose.Schema({ token: String, code: String, createdAt: Date }, { _id: false }),
    select: false,
    default: null
  },
  // Personal invites sent by email: only that teacher can use the token (stored as a SHA-256 hash; the raw token
  // is only in their notification). Joining with one needs no approval.
  coHostPersonal: {
    type: [new mongoose.Schema({ user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, tokenHash: String, createdAt: Date }, { _id: false })],
    select: false,
    default: undefined
  },
  // Teachers who opened the room link / typed its code and wait for the owner to approve. Owner-only.
  coHostRequests: {
    type: [new mongoose.Schema({ user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, at: Date }, { _id: false })],
    select: false,
    default: undefined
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
  // When currentQuestion was launched (server clock). Gives a refreshing student the seconds really
  // left and lets POST /responses refuse answers once the poll's time is over.
  currentQuestionLaunchedAt: {
    type: Date,
    default: null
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
    // Optional second AI provider used at the same time as the first, for speed ('' = one only).
    secondQuestionProvider: { type: String, default: '' },
    questionTypeMix: {
      MCQ: { type: Number, default: 0 },
      TF: { type: Number, default: 100 },
      MSQ: { type: Number, default: 0 }
    },
    // Anonymous leaderboard. When ON, students see only an anonymised top-N board (every row
    // 'Anonymous #<rank>', no self-highlight, unless showOwnPositionToStudents); the teacher sees real names for the BOTTOM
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
    // --- Multi-Agent Question Generation settings ---
    // When ON, question generation runs 3 AI agents (60%, 75%, 90%) instead of a single provider.
    // The teacher sees all results and picks which question to launch.
    multiAgentEnabled: { type: Boolean, default: false },
    // Which agents to run when multi-agent is enabled. Subset of ['agent_1','agent_2','agent_3'].
    activeAgents: { type: [String], default: ['agent_1', 'agent_2', 'agent_3'] },
    // Who launches a multi-agent question: 'manual' = the teacher selects one of the agents'
    // candidates; 'auto' = Agent 4's recommended question is launched automatically (the teacher
    // can still cancel, and slots Agent 4 isn't confident about fall back to manual).
    launchMode: { type: String, enum: ['manual', 'auto'], default: 'manual' },
    // Only meaningful while anonymousLeaderboard is ON. When ON, each student also sees their OWN row
    // (real name, rank and points, highlighted), even below the top N; everyone else stays masked and
    // nobody sees another student's name. OFF (default) = a student cannot locate themselves.
    showOwnPositionToStudents: { type: Boolean, default: false },
    // Scoring split (Advanced settings → Scoring): share of a question's max points for a CORRECT answer;
    // the rest (100 - this) is the speed share, scaled by time remaining. Whole number 50-100; wrong = 0.
    // Rooms saved before this existed have no value and score with the default (services/scoring.js).
    scoringCorrectnessPercent: { type: Number, default: 80, min: 50, max: 100 }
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
// Co-hosted rooms in a teacher's lists, and invite lookups by link token or code (only rooms with an invite).
roomSchema.index({ coHosts: 1, createdAt: -1 })
roomSchema.index({ 'coHostInvite.code': 1 }, { unique: true, partialFilterExpression: { 'coHostInvite.code': { $type: 'string' } } })
roomSchema.index({ 'coHostInvite.token': 1 }, { unique: true, partialFilterExpression: { 'coHostInvite.token': { $type: 'string' } } })
roomSchema.index({ 'coHostPersonal.tokenHash': 1 }, { sparse: true })

const Room = mongoose.model('Room', roomSchema)

export default Room