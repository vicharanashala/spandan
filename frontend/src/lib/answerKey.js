// The one rule for a launchable answer key, used by every launch path (segment review, Paste &
// Generate review, Question Bank, Create Q). A question that breaks it does not reach students.
// AI drafts can arrive with no option marked correct (Paper 2 evaluation E4: 15 of 29 true/false
// drafts), and Create Q could launch an MSQ with fewer than two ticks.
//   MCQ / TF: exactly one option correct. MSQ: at least two correct and at least one wrong.
//   Always: at least two options, none empty, no two the same.
// Returns null when the question can launch, else a sentence telling the teacher what to fix.
// inEditor: the teacher is already editing (Create Q), so the message does not say "click Edit".

export function answerKeyProblem(question, { inEditor = false } = {}) {
  const fix = inEditor ? 'Please' : 'Please click Edit and'
  const type = question?.type || 'MCQ'
  const options = Array.isArray(question?.options) ? question.options : []

  if (options.length < 2) return `This question needs at least two answer options. ${fix} add them before launching.`
  const texts = options.map((o) => String(o?.text ?? '').trim())
  if (texts.some((t) => !t)) return `One of the answer options is empty. ${fix} fill it in or remove it before launching.`
  const seen = new Set()
  for (const t of texts) {
    const key = t.toLowerCase()
    if (seen.has(key)) return `Two answer options are the same. ${fix} change one of them before launching.`
    seen.add(key)
  }

  const correct = options.filter((o) => o?.isCorrect === true).length
  if (type === 'MSQ') {
    if (correct < 2 || correct === options.length) {
      return `This question needs at least two correct answers and at least one wrong answer marked. ${fix} fix the answers before launching.`
    }
    return null
  }
  if (correct === 0) return `This question has no correct answer marked. ${fix} pick the correct answer before launching.`
  if (correct > 1) return `This question has more than one correct answer marked. ${fix} keep only one correct answer before launching.`
  return null
}

export const hasValidAnswerKey = (question) => answerKeyProblem(question) === null
