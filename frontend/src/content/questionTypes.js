// One set of names for the three question types, used on every screen, so a teacher learns each once.
// The codes (MCQ, TF, MSQ) stay as they are in the data and the API; only what people read changes.
//   label: in choices and settings, where there is room ("One correct answer")
//   short: on small badges and pills ("One answer")
export const QUESTION_TYPES = {
  MCQ: { label: 'One correct answer', short: 'One answer' },
  MSQ: { label: 'More than one correct', short: 'Several answers' },
  TF: { label: 'True or false', short: 'True/False' }
}

export const QUESTION_TYPE_ORDER = ['MCQ', 'TF', 'MSQ']

export const typeLabel = (type) => QUESTION_TYPES[type]?.label ?? type ?? ''
export const typeShort = (type) => QUESTION_TYPES[type]?.short ?? type ?? ''
