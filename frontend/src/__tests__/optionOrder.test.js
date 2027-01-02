import { shuffledOrder, optionOrderFor, storedOptionOrder } from '../lib/optionOrder'

const isPerm = (o, n) => o.length === n && [...o].sort((a, b) => a - b).every((v, i) => v === i)

describe('optionOrder', () => {
  beforeEach(() => { sessionStorage.clear(); jest.restoreAllMocks() })

  it('shuffledOrder returns a permutation for every size (TF = 2 included)', () => {
    for (const n of [1, 2, 3, 4, 5, 6]) {
      for (let k = 0; k < 50; k++) expect(isPerm(shuffledOrder(n), n)).toBe(true)
    }
  })

  it('is random: every order of 4 options appears, with no strong bias', () => {
    const counts = new Map()
    const runs = 24000
    for (let k = 0; k < runs; k++) {
      const key = shuffledOrder(4).join('')
      counts.set(key, (counts.get(key) || 0) + 1)
    }
    expect(counts.size).toBe(24) // all 4! orders
    for (const c of counts.values()) expect(Math.abs(c - runs / 24)).toBeLessThan(runs / 24 * 0.2)
  })

  it('True/False: both orders come up about half the time (no fixed flip)', () => {
    let swapped = 0
    const runs = 4000
    for (let k = 0; k < runs; k++) if (shuffledOrder(2)[0] === 1) swapped++
    expect(swapped / runs).toBeGreaterThan(0.45)
    expect(swapped / runs).toBeLessThan(0.55)
  })

  it('uses crypto.getRandomValues', () => {
    const spy = jest.spyOn(globalThis.crypto, 'getRandomValues')
    shuffledOrder(4)
    expect(spy).toHaveBeenCalled()
  })

  it('keeps the same order for the same question in this tab (reload-safe)', () => {
    const a = optionOrderFor('ROOM1', 'q1', 4)
    for (let k = 0; k < 20; k++) expect(optionOrderFor('ROOM1', 'q1', 4)).toEqual(a)
    expect(storedOptionOrder('ROOM1', 'q1', 4)).toEqual(a)
  })

  it('stores only a hash of the question key, never the key itself', () => {
    optionOrderFor('ROOM1', 'What is a primary key?', 4)
    const raw = sessionStorage.getItem('spandan:optorder:ROOM1')
    expect(raw).not.toContain('primary')
    expect(JSON.parse(raw)[0]).toEqual({ q: expect.any(Number), o: expect.any(Array) })
  })

  it('makes a new order if the option count changed', () => {
    optionOrderFor('ROOM1', 'q1', 4)
    const o = optionOrderFor('ROOM1', 'q1', 3)
    expect(isPerm(o, 3)).toBe(true)
  })

  it('keeps only the latest 30 orders per room', () => {
    for (let k = 0; k < 40; k++) optionOrderFor('ROOM1', `q${k}`, 4)
    expect(JSON.parse(sessionStorage.getItem('spandan:optorder:ROOM1'))).toHaveLength(30)
    expect(storedOptionOrder('ROOM1', 'q0', 4)).toEqual([0, 1, 2, 3]) // dropped -> original order
  })

  it('storedOptionOrder never creates an order (original order when unknown)', () => {
    expect(storedOptionOrder('ROOM1', 'never-seen', 3)).toEqual([0, 1, 2])
    expect(sessionStorage.getItem('spandan:optorder:ROOM1')).toBeNull()
  })

  it('still works when storage is unavailable', () => {
    jest.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    expect(isPerm(optionOrderFor('ROOM1', 'q1', 4), 4)).toBe(true)
    expect(storedOptionOrder('ROOM1', 'q1', 4)).toEqual([0, 1, 2, 3])
  })

  it('handles empty questions', () => {
    expect(optionOrderFor('ROOM1', 'q1', 0)).toEqual([])
    expect(storedOptionOrder('ROOM1', 'q1', 0)).toEqual([])
  })
})
