// Use two AI providers at once so one slow or rate-limited provider can't hold up a live class.
//
// Each call starts on one provider. If that provider fails, the next one starts immediately; if it is
// merely slow, the next one starts in parallel after PROVIDER_HEDGE_AFTER_MS, and the first answer
// wins (the other request is cancelled). Full-size models of every chosen provider come before anyone's
// smaller model (Gemini Lite, GPT-OSS 20B), because question quality matters more than a few seconds.
// With a single provider, others are only asked if it fails, or if it is slow and has not answered once since the server started (e.g. MiniMax being unreachable).
//
// With `split` (multi-agent mode) the work is divided on purpose, so the provider that was given a job
// gets the full hedgeAfterMs for it. Quality still comes first: with no full-size model left, it hands over.
import { callGemini, isProviderUsable, noteProviderFailure, PROVIDER_KEYS } from './geminiClient.js'

const HEDGE_AFTER_MS = Number(process.env.PROVIDER_HEDGE_AFTER_MS) || 5000
// A provider that has not worked yet since the server started gets less patience.
const UNPROVEN_HEDGE_AFTER_MS = 4000
// These offer free models that are slower, so taking longer does not mean they are unreachable.
const SLOWER_PROVIDERS = ['openrouter', 'nvidia']
const SLOWER_HEDGE_AFTER_MS = 10000
// MiniMax sends a stuck request again by itself (see geminiClient.js), so once it has worked it keeps its
// own jobs: another provider takes over only if it fails.
const KEEPS_ITS_JOB = 'minimax'
const UNPROVEN_MINIMAX_MS = 7000
// "Auto" uses the first two of these that have a key.
const AUTO_PROVIDERS = ['google', 'groq', 'openrouter', 'nvidia']

const hasAnswered = new Set() // providers that have worked since the server started

// Test hook.
export const _resetProviderRaceState = () => hasAnswered.clear()

/**
 * The providers to use for a room's settings: the chosen one, plus the second one when chosen and
 * available. Auto = two of Gemini, Groq, OpenRouter and NVIDIA together, or whichever of them has a key.
 */
export function resolveProviders(provider = 'auto', secondProvider = null) {
  const chosen = [...new Set([provider, secondProvider])].filter(id => id && PROVIDER_KEYS[id] && isProviderUsable(id))
  if (provider !== 'auto' && chosen.length > 0) return chosen
  const auto = AUTO_PROVIDERS.filter(isProviderUsable).slice(0, 2)
  if (auto.length > 0) return auto
  return Object.keys(PROVIDER_KEYS).filter(isProviderUsable).slice(0, 1)
}

/**
 * @param {Object}   opts            — options of callGemini (userPrompt, systemInstruction, stats, ...)
 * @param {string[]} opts.providers  — from resolveProviders()
 * @param {string}   [opts.first]    — which of them to start with
 * @param {number}   [opts.hedgeAfterMs]
 * @param {boolean}  [opts.split]   — the job belongs to `first`; see the top of this file
 * @param {AbortSignal} [opts.signal]
 * @param {Function} [opts.isReadable] — (text) => boolean; an unreadable answer counts as a failure, so the
 *   next provider is asked. If nobody gives a readable one, the unreadable text is returned.
 * @param {Function} [opts.onAnswer] — called with { provider, model } of the answer that is used
 * @param {Function} [opts.onProblem] — called with { provider, reason } when a provider did not deliver
 * @param {Function} [call]          — injectable (tests)
 */
export function callProviders({ providers, first = providers[0], hedgeAfterMs = HEDGE_AFTER_MS, split = false, signal = null, onAnswer = null, onProblem = null, isReadable = null, ...opts }, call = callGemini) {
  if (providers.length === 0) return call({ ...opts, signal, provider: 'auto' }) // reports "no API keys"
  const queue = [first, ...providers.filter(id => id !== first)]
  // Any other provider with a key, for when the chosen ones fail or seem to be unreachable.
  const backups = Object.keys(PROVIDER_KEYS).filter(id => !queue.includes(id) && isProviderUsable(id))

  return new Promise((resolve, reject) => {
    const errors = []
    let unreadable = null // last answer that could not be read
    const smallerLeft = [] // providers that only have smaller models available now
    let mainOnly = true
    const running = new Map() // provider -> { controller, started }
    let settled = false
    let hedgeTimer = null
    // Backups were not chosen by the teacher, so their problems are not reported.
    const problem = (id, reason) => providers.includes(id) && onProblem?.({ provider: id, reason: String(reason).split('\n')[0].slice(0, 200) })
    // One provider is hanging and the others only have smaller models left: rather than waiting until the
    // time is up, ask another provider's full-size model, and a little later those smaller models.
    const startedAt = Date.now()
    const helpAt = startedAt + hedgeAfterMs
    const smallerAt = startedAt + hedgeAfterMs * (backups.length > 0 ? 1.5 : 1.25)
    let helpTimer = null
    const armHelp = () => {
      clearTimeout(helpTimer)
      if (settled || queue.length > 0 || running.size === 0 || smallerLeft.length === 0) return
      const at = backups.length > 0 && Date.now() < smallerAt ? helpAt : smallerAt
      helpTimer = setTimeout(() => {
        if (at === helpAt) return launch(true)
        useSmaller()
        launch(false)
      }, Math.max(0, at - Date.now()))
    }
    const useSmaller = () => {
      mainOnly = false
      console.log(`[aiClient] No full-size model is available; using a smaller one (${smallerLeft.join(', ')})`)
      queue.push(...smallerLeft.splice(0))
    }

    const finish = (fn) => {
      if (settled) return
      settled = true
      clearTimeout(hedgeTimer)
      clearTimeout(helpTimer)
      signal?.removeEventListener('abort', onAbort)
      for (const { controller } of running.values()) controller.abort()
      fn()
    }
    const onAbort = () => {
      for (const [id, { started }] of running) if (Date.now() - started > UNPROVEN_MINIMAX_MS) hasAnswered.delete(id) // maybe down
      for (const [id, { started }] of running) problem(id, `no answer within ${Math.round((Date.now() - started) / 1000)}s`)
      finish(() => reject(new Error('cancelled')))
    }
    if (signal?.aborted) return onAbort()
    signal?.addEventListener('abort', onAbort, { once: true })

    const launch = (allowBackup = running.size === 0) => {
      if (settled) return
      clearTimeout(hedgeTimer)
      if (queue.length === 0 && running.size === 0 && smallerLeft.length > 0) useSmaller()
      const id = queue.shift() || (allowBackup ? backups.shift() : null)
      if (!id) {
        if (running.size === 0 && unreadable) finish(unreadable)
        if (running.size === 0) finish(() => reject(new Error(`All available AI providers failed:\n${errors.join('\n')}`)))
        return armHelp()
      }
      const controller = new AbortController()
      running.set(id, { controller, started: Date.now() })
      const used = {}
      call({ ...opts, provider: id, mainOnly, used, isReadable, signal: controller.signal })
        .then(text => {
          running.delete(id)
          if (settled) return
          hasAnswered.add(id)
          const answer = () => {
            onAnswer?.({ provider: id, model: used.model || null })
            resolve(text)
          }
          if (isReadable && !isReadable(text)) {
            console.warn(`[aiClient] ${id} sent an answer that could not be read`)
            unreadable = answer
            errors.push(`${id}: unreadable answer`)
            problem(id, 'its answer could not be read')
            return launch()
          }
          finish(answer)
        })
        .catch(err => {
          running.delete(id)
          if (settled) return
          if (err.kind === 'onlySmaller') {
            smallerLeft.push(id)
            problem(id, 'its full-size model is busy or at its limit')
            return launch()
          }
          const reason = noteProviderFailure(id, err.message)
          console.warn(`[aiClient] ${id} failed: ${String(err.message).slice(0, 200)}`)
          // Account problems are worded without a status code, so they never trigger a retry.
          errors.push(`${id}: ${reason || err.message}`)
          problem(id, reason || err.message)
          launch()
        })
      // Gemini has its own backup models, so only the others need this.
      const unproven = !split && id !== 'google' && !hasAnswered.has(id) && (queue.length > 0 || backups.length > 0)
      const keepsIt = split && id === KEEPS_ITS_JOB && hasAnswered.has(id)
      if ((queue.length > 0 && !keepsIt) || unproven) {
        const waitMs = unproven && id === KEEPS_ITS_JOB ? UNPROVEN_MINIMAX_MS : unproven ? SLOWER_PROVIDERS.includes(id) ? SLOWER_HEDGE_AFTER_MS : Math.min(hedgeAfterMs, UNPROVEN_HEDGE_AFTER_MS) : hedgeAfterMs
        hedgeTimer = setTimeout(() => {
          console.log(`[aiClient] ${id} has not answered after ${(waitMs / 1000).toFixed(1)}s; also asking ${queue[0] || backups[0]}`)
          problem(id, `no answer after ${Math.round(waitMs / 1000)}s`)
          launch(true)
        }, waitMs)
      }
      armHelp()
    }
    launch()
  })
}
