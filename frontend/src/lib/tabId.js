// One id per browser tab (new on every page load). Sent with room-settings saves (X-Spandan-Tab) so the
// server's 'room:settings' echo reaches every host console — co-hosts and the same teacher's other tabs or
// devices — and only the tab that saved ignores it.
export const TAB_ID = (typeof crypto !== 'undefined' && crypto.randomUUID)
  ? crypto.randomUUID()
  : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`

// The settings keys whose value differs from `before` (objects such as questionTypeMix compared by value).
// Saves send only these, so a tab never re-sends values it did not change.
export const changedSettings = (before, after) => {
  const out = {}
  for (const [k, v] of Object.entries(after || {})) {
    if (JSON.stringify(v) !== JSON.stringify((before || {})[k])) out[k] = v
  }
  return out
}
