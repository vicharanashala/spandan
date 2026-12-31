import { TAB_ID, changedSettings } from '../lib/tabId.js'

describe('tab id + changed settings', () => {
  it('TAB_ID is a header-safe string', () => {
    expect(TAB_ID).toMatch(/^[A-Za-z0-9-]{1,64}$/)
  })

  it('changedSettings returns only keys whose value differs (objects by value)', () => {
    const before = { classChime: true, points: 100, scoringCorrectnessPercent: 60, questionTypeMix: { MCQ: 0, TF: 100, MSQ: 0 } }
    expect(changedSettings(before, { ...before })).toEqual({})
    expect(changedSettings(before, { ...before, classChime: false })).toEqual({ classChime: false })
    expect(changedSettings(before, { ...before, questionTypeMix: { MCQ: 0, TF: 100, MSQ: 0 } })).toEqual({})
    expect(changedSettings(before, { ...before, questionTypeMix: { MCQ: 50, TF: 50, MSQ: 0 } })).toEqual({ questionTypeMix: { MCQ: 50, TF: 50, MSQ: 0 } })
  })

  it('a key missing before (old room without a split) counts as changed', () => {
    expect(changedSettings({ points: 100 }, { points: 100, scoringCorrectnessPercent: 80 })).toEqual({ scoringCorrectnessPercent: 80 })
  })
})
