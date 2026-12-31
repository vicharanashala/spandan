// In its own module so tests can mock it (jest cannot parse import.meta). Vite bundles the worker.
export const createWhisperWorker = () =>
  new Worker(new URL('../workers/whisperWorker.js', import.meta.url), { type: 'module' })
