import { create } from 'zustand'

// In-app replacements for the browser's own alert() / confirm() boxes, drawn by components/AppDialog.jsx
// (mounted once in App.jsx) in Spandan's own style. Unlike the browser boxes they do not freeze the
// page: showAlert / showConfirm return a Promise, so code that must wait for the answer awaits it.
// Several requests queue up and are shown one at a time.

let nextId = 1

export const useAppDialogStore = create((set) => ({
  queue: [],
  push: (dialog) => set((s) => ({ queue: [...s.queue, dialog] })),
  // Close the dialog on screen with this answer (true = confirmed / OK, false = cancelled).
  answer: (value) => set((s) => {
    const [top, ...rest] = s.queue
    if (top) top.resolve(value)
    return { queue: rest }
  }),
}))

// tone: 'error' | 'warning' | 'info'. Resolves once the user closes it.
export function showAlert(message, { title, tone = 'error', okLabel = 'OK' } = {}) {
  return new Promise((resolve) => {
    useAppDialogStore.getState().push({ id: nextId++, kind: 'alert', message, title, tone, okLabel, resolve: () => resolve() })
  })
}

// Resolves true when the action button is pressed, false on Cancel, Escape or a click outside.
// danger: the action can't be undone (red button, and Cancel is the focused default).
export function showConfirm(message, { title, confirmLabel = 'OK', cancelLabel = 'Cancel', danger = false } = {}) {
  return new Promise((resolve) => {
    useAppDialogStore.getState().push({ id: nextId++, kind: 'confirm', message, title, confirmLabel, cancelLabel, danger, resolve: (v) => resolve(!!v) })
  })
}
