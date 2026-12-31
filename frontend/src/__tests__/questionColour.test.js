import { PALETTE, TEXT, pickQuestionColour, questionColourFor } from '../lib/questionColour'

const lum = (hex) => {
  const c = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(x => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4))
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
}
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }
const ids = Array.from({ length: 200 }, (_, i) => `6b34${i.toString(16).padStart(20, '0')}`)

beforeEach(() => sessionStorage.clear())

describe('question card palette', () => {
  it('has 10 light colours with unique names', () => {
    expect(PALETTE).toHaveLength(10)
    expect(new Set(PALETTE.map(c => c.name)).size).toBe(10)
  })

  it.each(PALETTE.map(c => [c.name, c]))('%s is readable: text 4.5:1 on both ends, accent border 3:1, white on accent 4.5:1', (_, c) => {
    expect(contrast(TEXT, c.from)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(TEXT, c.to)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(c.accent, c.to)).toBeGreaterThanOrEqual(3)
    expect(contrast('#ffffff', c.accent)).toBeGreaterThanOrEqual(4.5)
  })
})

describe('pickQuestionColour', () => {
  it('is stable: the same question always gets the same colour', () => {
    for (const id of ids.slice(0, 20)) expect(pickQuestionColour(id)).toBe(pickQuestionColour(id))
  })

  it('spreads questions over the whole palette', () => {
    expect(new Set(ids.map(id => pickQuestionColour(id))).size).toBe(PALETTE.length)
  })

  it('never gives the next question a colour of the same family (no look-alike back to back)', () => {
    let prev = null
    for (const id of ids) {
      const i = pickQuestionColour(id, prev)
      if (prev !== null) expect(PALETTE[i].family).not.toBe(PALETTE[prev].family)
      prev = i
    }
  })

  it('handles a missing or odd id without throwing', () => {
    for (const id of [undefined, null, '', 42]) expect(PALETTE[pickQuestionColour(id)]).toBeDefined()
  })
})

describe('questionColourFor', () => {
  it('keeps the colour of the same question after a reload (same tab)', () => {
    const first = questionColourFor('ROOM1', ids[0])
    questionColourFor('ROOM1', ids[1])
    questionColourFor('ROOM1', ids[1]) // re-render / reload during question 2
    expect(questionColourFor('ROOM1', ids[1])).toBe(questionColourFor('ROOM1', ids[1]))
    expect(first).toBe(PALETTE[pickQuestionColour(ids[0])])
  })

  it('chains through the room: each question avoids the family of the one before', () => {
    let prev = null
    for (const id of ids.slice(0, 30)) {
      const c = questionColourFor('ROOM2', id)
      if (prev) expect(c.family).not.toBe(prev.family)
      prev = c
    }
  })

  it('stores only a hash of the question key, never the key or question text', () => {
    const text = 'Which normal form removes partial dependencies?'
    const c = questionColourFor('ROOM4', text)
    const raw = sessionStorage.getItem('spandan:qcolour:ROOM4')
    expect(raw).not.toContain('normal form')
    expect(raw).not.toContain(text)
    expect(JSON.parse(raw).q).toEqual(expect.any(Number))
    expect(questionColourFor('ROOM4', text)).toBe(c) // still kept on reload
    questionColourFor('ROOM4', ids[5])
    expect(sessionStorage.getItem('spandan:qcolour:ROOM4')).not.toContain(ids[5])
  })

  it('still works when storage is blocked', () => {
    const spy = jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    const spy2 = jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    expect(questionColourFor('ROOM3', ids[0])).toBe(PALETTE[pickQuestionColour(ids[0])])
    spy.mockRestore(); spy2.mockRestore()
  })
})
