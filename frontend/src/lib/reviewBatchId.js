// Id shared by the questions of one generated batch in the teacher review log. crypto.randomUUID needs a
// secure context, which a plain-http deployment is not, so fall back to a time + random id.
export const newReviewBatchId = () =>
  (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function')
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
