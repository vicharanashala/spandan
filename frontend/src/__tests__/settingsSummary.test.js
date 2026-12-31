import { settingsSummary, settingsDetails } from '../lib/settingsSummary'

// The one-line settings summary under the console microphone.
describe('settingsSummary', () => {
  it('reads as one plain sentence', () => {
    expect(settingsSummary({ questionsPerSegment: 2, segmentTime: 2, timeToAnswer: 30 })).toBe('2 questions every 2 minutes, 30 seconds to answer')
  })
  it('uses the singular for 1', () => {
    expect(settingsSummary({ questionsPerSegment: 1, segmentTime: 1, timeToAnswer: 1 })).toBe('1 question every 1 minute, 1 second to answer')
  })
  it('an answer time of 0 or unset shows the 30 s that is actually used', () => {
    expect(settingsSummary({ questionsPerSegment: 3, segmentTime: 5, timeToAnswer: 0 })).toBe('3 questions every 5 minutes, 30 seconds to answer')
  })
})

describe('settingsDetails', () => {
  it('lists difficulty, points and the generator by name', () => {
    expect(settingsDetails({ difficulty: 'medium', points: 100, questionProvider: 'minimax' })).toBe('Medium · 100 points · MiniMax')
    expect(settingsDetails({ difficulty: 'hard', points: 1, questionProvider: 'anthropic' })).toBe('Hard · 1 point · Claude')
    expect(settingsDetails({ difficulty: 'medium', points: 100, questionProvider: 'minimax', secondQuestionProvider: 'groq' })).toBe('Medium · 100 points · MiniMax + Groq')
  })
  it('falls back to MiniMax, and shows an unknown generator as stored', () => {
    expect(settingsDetails({ difficulty: 'easy', points: 50 })).toBe('Easy · 50 points · MiniMax')
    expect(settingsDetails({ difficulty: 'easy', points: 50, questionProvider: 'ollama' })).toBe('Easy · 50 points · ollama')
  })
})
