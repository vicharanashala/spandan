import { answerKeyProblem } from '../services/answerKey.js'

const o = (text, isCorrect = false) => ({ text, isCorrect })

describe('answerKeyProblem (server rule, same as the launch screens)', () => {
  it.each([
    ['MCQ with one correct', { type: 'MCQ', options: [o('A', true), o('B'), o('C')] }],
    ['TF with one correct', { type: 'TF', options: [o('True'), o('False', true)] }],
    ['MSQ with two correct and one wrong', { type: 'MSQ', options: [o('A', true), o('B', true), o('C')] }]
  ])('accepts %s', (_, q) => expect(answerKeyProblem(q)).toBeNull())

  it.each([
    ['TF with nothing marked', { type: 'TF', options: [o('True'), o('False')] }, /no correct answer/],
    ['MCQ with nothing marked', { type: 'MCQ', options: [o('A'), o('B')] }, /no correct answer/],
    ['MCQ with two marked', { type: 'MCQ', options: [o('A', true), o('B', true)] }, /more than one/],
    ['MSQ with one correct', { type: 'MSQ', options: [o('A', true), o('B'), o('C')] }, /at least two correct/],
    ['MSQ with all correct', { type: 'MSQ', options: [o('A', true), o('B', true)] }, /at least one wrong/],
    ['one option', { type: 'MCQ', options: [o('A', true)] }, /at least two answer options/],
    ['no options field', { type: 'MCQ' }, /at least two answer options/],
    ['an empty option', { type: 'MCQ', options: [o('A', true), o('  ')] }, /empty/],
    ['duplicate options', { type: 'MCQ', options: [o('Same', true), o('same ')] }, /the same/],
    ['isCorrect as a string', { type: 'MCQ', options: [o('A', 'true'), o('B')] }, /no correct answer/]
  ])('refuses %s', (_, q, re) => expect(answerKeyProblem(q)).toMatch(re))
})
