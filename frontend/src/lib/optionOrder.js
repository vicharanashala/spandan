// Per-student option order for the live question. Every student sees the options (MCQ, MSQ and True/False)
// in their own random order: a crypto-random Fisher-Yates shuffle, no seed and no pattern, so the order
// cannot be predicted from the question, the student or the room, and the original order can come up too.
// Only the DISPLAY changes: the card keeps and sends the ORIGINAL option indices, so the server, scoring,
// results and exports are untouched.
//
// The order is kept per tab (sessionStorage), so a reload or re-render during the question shows the same
// order, and the student's Past Questions list can show the options as that student saw them. Only a hash
// of the question key is stored, never the key itself, and only the latest MAX_KEPT orders per room.

const MAX_KEPT = 30

// FNV-1a, same as lib/questionColour.js: a small, stable string hash.
function hash(str) {
  let h = 0x811c9dc5
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

const storeKey = (roomCode) => `spandan:optorder:${String(roomCode ?? '').toUpperCase()}`

// Uniform random integer in [0, n) from the browser's crypto source (Math.random only if crypto is missing).
function randomBelow(n) {
  const c = globalThis.crypto
  if (c && typeof c.getRandomValues === 'function') {
    const limit = Math.floor(0x100000000 / n) * n // reject the top slice so every value is equally likely
    const buf = new Uint32Array(1)
    do { c.getRandomValues(buf) } while (buf[0] >= limit)
    return buf[0] % n
  }
  return Math.floor(Math.random() * n)
}

export function shuffledOrder(n) {
  const order = Array.from({ length: n }, (_, i) => i)
  for (let i = n - 1; i > 0; i--) {
    const j = randomBelow(i + 1)
    ;[order[i], order[j]] = [order[j], order[i]]
  }
  return order
}

// A stored order is usable only if it is a permutation of 0..n-1 (the question may have changed length).
function isPermutation(order, n) {
  if (!Array.isArray(order) || order.length !== n) return false
  const seen = new Set(order)
  return seen.size === n && order.every((v) => Number.isInteger(v) && v >= 0 && v < n)
}

function readStore(roomCode) {
  try {
    const list = JSON.parse(sessionStorage.getItem(storeKey(roomCode)) || '[]')
    return Array.isArray(list) ? list : []
  } catch { return [] }
}

// Order for the live question: the stored one if this tab already has it, else a new random one (stored).
export function optionOrderFor(roomCode, questionKey, n) {
  if (!n || n < 1) return []
  const q = hash(String(questionKey ?? ''))
  const list = readStore(roomCode)
  const found = list.find((e) => e && e.q === q)
  if (found && isPermutation(found.o, n)) return found.o
  const order = shuffledOrder(n)
  const next = [...list.filter((e) => e && e.q !== q), { q, o: order }].slice(-MAX_KEPT)
  try { sessionStorage.setItem(storeKey(roomCode), JSON.stringify(next)) } catch { /* no storage: order is per render */ }
  return order
}

// Order this tab showed for a past question, or the original order if it has none (never creates one).
export function storedOptionOrder(roomCode, questionKey, n) {
  const identity = Array.from({ length: n || 0 }, (_, i) => i)
  if (!n || n < 1) return identity
  const q = hash(String(questionKey ?? ''))
  const found = readStore(roomCode).find((e) => e && e.q === q)
  return found && isPermutation(found.o, n) ? found.o : identity
}
