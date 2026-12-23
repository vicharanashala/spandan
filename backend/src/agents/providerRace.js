// Use two AI providers at once so one slow or rate-limited provider can't hold up a live class.
//
// Each call starts on one provider. If that provider fails, the next one starts immediately; if it is
// merely slow, the next one starts in parallel after PROVIDER_HEDGE_AFTER_MS, and the first answer
// wins (the other request is cancelled). Full-size models of every chosen provider come before anyone's
// smaller model (Gemini Lite, GPT-OSS 20B), because question quality matters more than a few seconds. With a single provider, others are only asked if it fails, or
// if it is slow and has not answered once since the server started (e.g. MiniMax being unreachable).
import { callGemini, isProviderUsable, noteProviderFailure, PROVIDER_KEYS } from './geminiClient.js'

const HEDGE_AFTER_MS = Number(process.env.PROVIDER_HEDGE_AFTER_MS) || 5000
// A provider that has not worked yet since the server started gets less patience.
const UNPROVEN_HEDGE_AFTER_MS = 4000
// What "Auto" uses together when both keys are present.
const AUTO_PROVIDERS = ['google', 'groq']

const latencyMs = new Map() // provider -> EWMA of its answer times
const noteLatency = (id, ms) => latencyMs.set(id, latencyMs.has(id) ? latencyMs.get(id) * 0.5 + ms * 0.5 : ms)

const hasAnswered = new Set() // providers that have worked since the server started

// Test hook.
export const _resetProviderRaceState = () => { latencyMs.clear(); hasAnswered.clear() }

/**
 * The providers to use for a room's settings: the chosen one, plus the second one when chosen and
 * available. Auto = Gemini and Groq together, or whichever of them has a key.
 */
export function resolveProviders(provider = 'auto', secondProvider = null) {
  const chosen = [...new Set([provider, secondProvider])].filter(id => id && PROVIDER_KEYS[id] && isProviderUsable(id))
  if (provider !== 'auto' && chosen.length > 0) return chosen
  const auto = AUTO_PROVIDERS.filter(isProviderUsable)
  if (auto.length > 0) return auto
  return Object.keys(PROVIDER_KEYS).filter(isProviderUsable).slice(0, 1)
}

// The provider that has been answering fastest (used for Agent 4, the last step).
export const fastestProvider = (providers) =>
  [...providers].sort((a, b) => (latencyMs.get(a) ?? Infinity) - (latencyMs.get(b) ?? Infinity))[0]

/**
 * @param {Object}   opts            — options of callGemini (userPrompt, systemInstruction, stats, ...)
 * @param {string[]} opts.providers  — from resolveProviders()
 * @param {string}   [opts.first]    — which of them to start with
 * @param {number}   [opts.hedgeAfterMs]
 * @param {AbortSignal} [opts.signal]
 * @param {Function} [opts.isReadable] — (text) => boolean; an unreadable answer counts as a failure, so the
 *   next provider is asked. If nobody gives a readable one, the unreadable text is returned.
 * @param {Function} [opts.onAnswer] — called with { provider, model } of the answer that is used
 * @param {Function} [call]          — injectable (tests)
 */
export function callProviders({ providers, first = providers[0], hedgeAfterMs = HEDGE_AFTER_MS, signal = null, onAnswer = null, isReadable = null, ...opts }, call = callGemini) {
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

    const finish = (fn) => {
      if (settled) return
      settled = true
      clearTimeout(hedgeTimer)
      signal?.removeEventListener('abort', onAbort)
      for (const [id, r] of running) {
        r.controller.abort()
        const waited = Date.now() - r.started
        if (waited > (latencyMs.get(id) ?? 0)) noteLatency(id, waited) // at least this slow
      }
      fn()
    }
    const onAbort = () => finish(() => reject(new Error('cancelled')))
    if (signal?.aborted) return onAbort()
    signal?.addEventListener('abort', onAbort, { once: true })

    const launch = (allowBackup = running.size === 0) => {
      if (settled) return
      clearTimeout(hedgeTimer)
      if (queue.length === 0 && running.size === 0 && mainOnly && smallerLeft.length > 0) {
        mainOnly = false
        queue.push(...smallerLeft)
        console.log(`[aiClient] No full-size model is available; using a smaller one (${smallerLeft.join(', ')})`)
      }
      const id = queue.shift() || (allowBackup ? backups.shift() : null)
      if (!id) {
        if (running.size === 0 && unreadable) finish(unreadable)
        if (running.size === 0) finish(() => reject(new Error(`All available AI providers failed:\n${errors.join('\n')}`)))
        return
      }
      const controller = new AbortController()
      const started = Date.now()
      running.set(id, { controller, started })
      const used = {}
      call({ ...opts, provider: id, mainOnly, used, signal: controller.signal })
        .then(text => {
          running.delete(id)
          if (settled) return
          noteLatency(id, Date.now() - started)
          hasAnswered.add(id)
          const answer = () => {
            onAnswer?.({ provider: id, model: used.model || null })
            resolve(text)
          }
          if (isReadable && !isReadable(text)) {
            console.warn(`[aiClient] ${id} sent an answer that could not be read`)
            unreadable = answer
            errors.push(`${id}: unreadable answer`)
            return launch()
          }
          finish(answer)
        })
        .catch(err => {
          running.delete(id)
          if (settled) return
          if (err.kind === 'onlySmaller') {
            smallerLeft.push(id)
            return launch()
          }
          const reason = noteProviderFailure(id, err.message)
          console.warn(`[aiClient] ${id} failed: ${String(err.message).slice(0, 200)}`)
          // Account problems are worded without a status code, so they never trigger a retry.
          errors.push(`${id}: ${reason || err.message}`)
          launch()
        })
      // Gemini has its own backup models, so only the others need this.
      const unproven = id !== 'google' && !hasAnswered.has(id) && (queue.length > 0 || backups.length > 0)
      if (queue.length > 0 || unproven) {
        const waitMs = unproven ? Math.min(hedgeAfterMs, UNPROVEN_HEDGE_AFTER_MS) : hedgeAfterMs
        hedgeTimer = setTimeout(() => {
          console.log(`[aiClient] ${id} has not answered after ${(waitMs / 1000).toFixed(1)}s; also asking ${queue[0] || backups[0]}`)
          launch(true)
        }, waitMs)
      }
    }
    launch()
  })
}
