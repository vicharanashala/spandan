// When a launched poll can be answered, and what a student may see of it.
//
// A poll runs for `timeToAnswer` seconds from its launch (room.currentQuestionLaunchedAt, stamped by
// the server). room.currentQuestion is NOT cleared when that time ends — the read endpoints still
// need it to withhold the live answer — so anything that shows or accepts a poll checks the time here.

// Extra time after the timer for in-flight / jittered submits.
export const pollGraceMs = () => Number(process.env.POLL_RESPONSE_GRACE_MS) || 10000

const endsAt = (launchedAt, timeToAnswer) => {
  const start = launchedAt ? new Date(launchedAt).getTime() : NaN
  return Number.isFinite(start) ? start + (timeToAnswer || 30) * 1000 : null
}

// Last moment (ms) the server accepts an answer, or null when the launch time is unknown.
export function answerDeadline(launchedAt, timeToAnswer) {
  const end = endsAt(launchedAt, timeToAnswer)
  return end === null ? null : end + pollGraceMs()
}

// closeAt for a poll replaced by the next launch: a short grace from now, but never later than its
// own deadline — otherwise a launch would re-open a poll whose time ended long ago.
export function supersededCloseAt(launchedAt, timeToAnswer, now = Date.now()) {
  return new Date(Math.min(now + pollGraceMs(), answerDeadline(launchedAt, timeToAnswer) ?? Infinity))
}

// Whole seconds left on the poll's timer (0 once it has ended).
export function secondsLeft(launchedAt, timeToAnswer, now = Date.now()) {
  const end = endsAt(launchedAt, timeToAnswer)
  return end === null ? 0 : Math.min(timeToAnswer || 30, Math.max(0, Math.ceil((end - now) / 1000)))
}

// Remove answer-revealing fields (which option is correct, and the explanation) from a question
// before it is sent to STUDENTS. Otherwise they can read `isCorrect` straight from the browser's
// network tab. Removing it breaks nothing: the teacher renders from its own local copy, scoring is
// computed server-side from the submitted option index, and the answer is revealed afterwards
// through the results path. Option order/count are preserved (students submit answers by index).
export function sanitizeQuestionForStudents(q) {
  if (!q || typeof q !== 'object') return q
  const { explanation, ...rest } = q
  if (Array.isArray(rest.options)) {
    rest.options = rest.options.map(o =>
      (o && typeof o === 'object') ? (({ isCorrect, ...opt }) => opt)(o) : o
    )
  }
  return rest
}

// The room as sent to a joining / refreshing student: currentQuestion is the poll still running,
// without its answer and with the seconds really left, or null when its time is over.
// `room` is a plain object with currentQuestion populated.
export function roomForStudent(room, now = Date.now()) {
  const q = room.currentQuestion
  // Rooms whose poll was launched before launch times were stored: questions are saved at launch.
  const left = q ? secondsLeft(room.currentQuestionLaunchedAt || q.createdAt, q.timeToAnswer, now) : 0
  return { ...room, currentQuestion: left > 0 ? { ...sanitizeQuestionForStudents(q), secondsLeft: left } : null }
}
