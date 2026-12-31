// Colour of the student's live question card. Each question takes one light colour from this palette,
// picked from its id, so the class sees the same colour and a reload keeps it. The next question never
// gets a colour from the same family (no look-alike back to back). The card's text is dark (TEXT) and
// the selection / timer / Submit use the colour's accent; contrast is checked in the tests
// (text >= 4.5:1 on the card, accent border >= 3:1, white on accent >= 4.5:1).
export const TEXT = '#1f2937'

export const PALETTE = [
  { name: 'Lavender', from: '#ede9fe', to: '#ddd6fe', accent: '#6d28d9', family: 'violet' },
  { name: 'Periwinkle', from: '#e0e7ff', to: '#c7d2fe', accent: '#4338ca', family: 'violet' },
  { name: 'Sky', from: '#e0f2fe', to: '#bae6fd', accent: '#0369a1', family: 'blue' },
  { name: 'Aqua', from: '#cffafe', to: '#a5f3fc', accent: '#0e7490', family: 'blue' },
  { name: 'Mint', from: '#ccfbf1', to: '#99f6e4', accent: '#0f766e', family: 'green' },
  { name: 'Lemon', from: '#fef9c3', to: '#fde68a', accent: '#a16207', family: 'yellow' },
  { name: 'Peach', from: '#ffedd5', to: '#fed7aa', accent: '#c2410c', family: 'orange' },
  { name: 'Sand', from: '#f5f0e6', to: '#e8dcc4', accent: '#7c5a1e', family: 'yellow' },
  { name: 'Blush', from: '#fce7f3', to: '#fbcfe8', accent: '#be185d', family: 'pink' },
  { name: 'Orchid', from: '#fae8ff', to: '#f5d0fe', accent: '#a21caf', family: 'violet' }
]

// FNV-1a: a small, stable string hash (same id -> same number in every browser).
function hash(str) {
  let h = 0x811c9dc5
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

// Index into PALETTE for a question. previousIndex = the colour of the question shown just before
// (or null); if the id's colour is in the same family, step on to the next colour of another family.
export function pickQuestionColour(questionId, previousIndex = null) {
  let i = hash(String(questionId ?? '')) % PALETTE.length
  const prev = PALETTE[previousIndex]
  if (prev) {
    while (PALETTE[i].family === prev.family) i = (i + 1) % PALETTE.length
  }
  return i
}

// Remembers the last colour per room for this tab, so a reload during a question keeps its colour and
// the next question still avoids it. Storage can be unavailable (private mode): then it just re-picks.
// Only a hash of the question key is stored, never the key itself (it can be the question text).
const storeKey = (roomCode) => `spandan:qcolour:${roomCode}`

export function questionColourFor(roomCode, questionId) {
  const q = hash(String(questionId ?? ''))
  let last = null
  try { last = JSON.parse(sessionStorage.getItem(storeKey(roomCode)) || 'null') } catch { /* no storage */ }
  if (last && last.q === q && PALETTE[last.i]) return PALETTE[last.i]
  const i = pickQuestionColour(questionId, last ? last.i : null)
  try { sessionStorage.setItem(storeKey(roomCode), JSON.stringify({ q, i })) } catch { /* no storage */ }
  return PALETTE[i]
}
