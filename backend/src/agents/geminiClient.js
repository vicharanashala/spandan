/**
 * Shared AI API client for multi-agent question generation.
 *
 * Supports Gemini, Groq, OpenRouter, NVIDIA, MiniMax, OpenAI, and Anthropic. To use two providers at once see
 * providerRace.js.
 * Automatically resolves Gemini model names and falls back to MiniMax/OpenAI if Google API fails or has no key.
 */

import { config } from '../config.js'

// Map UI model names to actual valid Google Gemini API model identifiers
function resolveGoogleModel(model) {
  if (!model || model.includes('1.5') || model.includes('default') || model === 'gemini-2.0-flash') {
    return 'gemini-3.8-flash'
  }
  return model
}

// Gemini model names that returned 404 in this process — skipped on later calls so every request
// doesn't re-probe models that don't exist for this key (each probe is a wasted round-trip).
const unavailableGeminiModels = new Set()

// Per (key, model) cooldown after a 429, so later calls don't re-hit exhausted models before
// reaching a working one (one Generate Q was making ~40 requests). Three kinds of 429:
//   unavailable — free-tier "limit: 0": never usable on this key → skip for the cooldown cap
//   daily       — a per-day quota is used up → skip; retrying within this request can't help
//   rate        — a per-minute limit (e.g. several agents hitting the model at once) → skip only
//                 for its retryDelay, and keep the error RETRYABLE so the orchestrator waits and
//                 retries instead of failing that agent outright.
const geminiCooldownUntil = new Map()
const MAX_COOLDOWN_MS = 10 * 60 * 1000
const DEFAULT_COOLDOWN_MS = 60 * 1000
// The longest wait the orchestrator should still sit through for a per-minute limit.
export const RETRYABLE_WAIT_MS = 65 * 1000

function parseRetryDelayMs(errorText) {
  const m = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(errorText || '')
  return m ? Math.ceil(Number(m[1]) * 1000) : null
}

export function classifyGemini429(errorText) {
  const text = errorText || ''
  if (/limit:\s*0\b/.test(text)) return { kind: 'unavailable', cooldownMs: MAX_COOLDOWN_MS }
  const retryMs = parseRetryDelayMs(text)
  if (/PerDay/i.test(text)) return { kind: 'daily', cooldownMs: Math.min(MAX_COOLDOWN_MS, Math.max(retryMs || 0, DEFAULT_COOLDOWN_MS)) }
  return { kind: 'rate', cooldownMs: Math.min(MAX_COOLDOWN_MS, retryMs || DEFAULT_COOLDOWN_MS) }
}

// Providers that failed with a non-transient account error (no credits / invalid key) are skipped
// in auto mode for a while instead of being called — and failing — on every request.
const providerCooldownUntil = {}
const PROVIDER_COOLDOWN_MS = 10 * 60 * 1000
const isAccountError = (msg) =>
  /insufficient_quota|credit_balance_exhausted|invalid_api_key|incorrect api key|\(401\)|\(402\)|\(403\)/i.test(msg || '')

// Is this provider configured and not skipped after an account error?
export const PROVIDER_KEYS = {
  google: 'googleApiKey', groq: 'groqApiKey', openrouter: 'openrouterApiKey', nvidia: 'nvidiaApiKey', anthropic: 'anthropicApiKey', minimax: 'minimaxApiKey', openai: 'openaiApiKey'
}
export const isProviderUsable = (id) =>
  !!config[PROVIDER_KEYS[id]] && !((providerCooldownUntil[id] || 0) > Date.now())

// After a failed call: skip the provider for a while if the failure is not transient (no credits,
// invalid key, or — for a backup provider — an endpoint that is gone). Returns the reason, or null.
export function noteProviderFailure(id, message) {
  const endpointGone = id !== 'google' && /\(404\)/.test(message || '')
  if (!isAccountError(message) && !endpointGone) return null
  providerCooldownUntil[id] = Date.now() + PROVIDER_COOLDOWN_MS
  console.warn(`[aiClient] ${id} is unavailable (${endpointGone ? 'endpoint not found' : 'account error'}); skipping it for ${PROVIDER_COOLDOWN_MS / 60000} min`)
  return endpointGone ? 'endpoint not found' : 'account error (no credits or invalid key)'
}

// Abort `controller` when the caller's signal aborts (a race was won elsewhere, or time is up).
// Callers then see 'cancelled' rather than a timeout.
function linkSignal(signal, controller) {
  if (!signal) return
  if (signal.aborted) controller.abort()
  else signal.addEventListener('abort', () => controller.abort(), { once: true })
}

// Optional per-run usage accounting (request count + tokens when the provider reports them).
function countRequest(stats) {
  if (stats) stats.requests = (stats.requests || 0) + 1
}
function recordUsage(stats, inputTokens, outputTokens) {
  if (!stats) return
  if (Number.isFinite(inputTokens)) stats.inputTokens = (stats.inputTokens || 0) + inputTokens
  if (Number.isFinite(outputTokens)) stats.outputTokens = (stats.outputTokens || 0) + outputTokens
}

// Try one provider's models, best first: the next one starts at once when one fails, or alongside it when it
// has not answered after MODEL_HEDGE_AFTER_MS. The first answer wins and the other request is cancelled.
const MODEL_HEDGE_AFTER_MS = 5000
function raceModels({ label, models, cooldownUntil, ask, mainOnly, used, signal, hedgeMs = MODEL_HEDGE_AFTER_MS }) {
  const ready = models.filter(m => !((cooldownUntil.get(m) || 0) > Date.now()))
  const queue = mainOnly ? ready.filter(m => !SMALLER_MODEL.test(m)) : [...ready]
  const smallerLeft = mainOnly && queue.length < ready.length

  return new Promise((resolve, reject) => {
    const race = new AbortController() // stops the slower model once one has answered
    let running = 0
    let settled = false
    let hedgeTimer = null
    let lastError = null
    const finish = (fn) => {
      if (settled) return
      settled = true
      clearTimeout(hedgeTimer)
      signal?.removeEventListener('abort', onAbort)
      race.abort()
      fn()
    }
    const onAbort = () => finish(() => reject(new Error('cancelled')))
    if (signal?.aborted) return onAbort()
    signal?.addEventListener('abort', onAbort, { once: true })

    const giveUp = () => {
      if (smallerLeft) return reject(onlySmallerModels(`${label}: ${lastError?.message || 'full-size models are rate-limited'}`))
      if (lastError) return reject(lastError)
      const waitMs = Math.min(...models.map(m => cooldownUntil.get(m) || 0)) - Date.now()
      reject(new Error(waitMs <= RETRYABLE_WAIT_MS
        ? `${label} API error (429): rate-limited (retry in ~${Math.max(1, Math.ceil(waitMs / 1000))}s)`
        : `${label}: no model is available right now`))
    }
    const launchNext = () => {
      if (settled) return
      clearTimeout(hedgeTimer)
      const model = queue.shift()
      if (!model) {
        if (running === 0) finish(giveUp)
        return
      }
      running++
      ask(model, race.signal)
        .then(text => finish(() => {
          if (used) used.model = model
          resolve(text)
        }))
        .catch(err => {
          running--
          if (settled) return
          lastError = err
          console.warn(`[aiClient] ${err.message.slice(0, 200)}`)
          if (err.fatal) return finish(() => reject(err))
          launchNext()
        })
      if (queue.length > 0) hedgeTimer = setTimeout(launchNext, hedgeMs)
    }
    launchNext()
  })
}

// --- MiniMax ------------------------------------------------------------------------------------
// Direct keys (platform.minimax.io) and Samagama gateway keys (sk_live_..., booked for a time slot at
// samagama.in/platform; the older api.vicharanashala.ai address no longer answers). For a key from
// another server, set MINIMAX_BASE_URL (up to and including /v1) and MINIMAX_MODELS (comma-separated, best first).
const MINIMAX_TIMEOUT_MS = 60000
// Left alone, these models think for longer than a live class can wait. M3 only has thinking on or off: one
// question took 9 to 50 s with it and about 2 s without, so it is off unless MINIMAX_REASONING is set.
const isM3 = (model) => /m3$/i.test(model)
const minimaxThinking = (model, effort) => {
  if (isM3(model)) return { thinking: { type: process.env.MINIMAX_REASONING ? 'adaptive' : 'disabled' } }
  return { reasoning_effort: effort || process.env.MINIMAX_REASONING || 'low' }
}
// With thinking off, M3 plans its questions in a few lines first. It takes 2 to 4 s instead of 2, and avoids
// questions with a debatable answer. (Asking it to review its own draft changed nothing.)
const M3_PLAN = `Before the JSON, plan in plain text (at most 100 words in total, no curly or square brackets). For each question:
1. If questions are listed above as already asked, note the ideas they cover: those ideas are not allowed again, even reworded, reversed or as another question type. Pick a different idea from the transcript that best fits the level you were asked for, and a different idea for each question in this set. If that level asks for reasoning, use a link the transcript itself makes (a cause, a condition, an exception, a contrast or a sequence it states) and ask what follows from it, not something one sentence already answers word for word.
2. Never add a link of your own: do not claim a reason, purpose, aim, mechanism, result or importance ("because", "in order to", "the main purpose", "guarantees") unless the transcript says it. Two facts standing near each other are not cause and effect.
3. Work out the correct answer yourself and make sure the transcript proves it.
4. Make each wrong option a mistake a student could really make, and check that none of them could be defended.
Then write the JSON exactly in the format described above. All the rules above still apply.`
// Left to itself M3 makes nearly every True/False statement true, against the prompt's half-and-half rule. It is
// told which kind of statement to aim for, but not the key: given the key, it marked true statements False.
const m3TrueFalse = () => {
  const [first, second] = Math.random() < 0.5 ? ['True', 'False'] : ['False', 'True']
  return `For any True/False questions: aim for a ${first} statement first, then a ${second} one, and so on in turn. For a false statement, note the true fact in your plan, then change its key point (the cause, the direction, the part responsible or the result) into something the transcript clearly contradicts; something it merely does not mention is not false, so do not use it. Decide the answer LAST: read the finished statement on its own and compare it with the transcript. If the transcript agrees with it, the correct answer is True, even if you were aiming for a false one. In the JSON of a True/False question, add one more field, "check", straight after "question" and before "options": "The transcript says <the matching fact>, so the statement is <True or False>". Then mark exactly that option as correct.`
}
// About 1 in 6 requests to the Samagama gateway never gets an answer, while the others take 2 to 5 s. So a
// slow request is sent again (up to 3 in all) and the first answer is used. 
const MINIMAX_TRIES = 3
const MINIMAX_AGAIN_MS = 3500
const MINIMAX_AGAIN_EVALUATION_MS = 3000
const minimaxCooldownUntil = new Map()
const minimaxNoReasoning = new Set() // models that rejected the thinking option

function minimaxSetup() {
  const isGateway = config.minimaxApiKey.startsWith('sk_live_')
  const baseUrl = (process.env.MINIMAX_BASE_URL || (isGateway ? 'https://samagama.in/platform/proxy/v1' : 'https://api.minimax.io/v1')).trim().replace(/\/+$/, '')
  const models = (process.env.MINIMAX_MODELS || (isGateway ? 'MiniMax-M3' : 'MiniMax-M4-Highspeed,MiniMax-M3.1-Flash'))
    .split(',').map(m => m.trim()).filter(Boolean)
  return { baseUrl, models, isGateway: /samagama|vicharanashala/.test(baseUrl) }
}

async function askMiniMaxModel(model, { baseUrl, isGateway, messages: plainMessages, plan, temperature, effort, stats, signal }) {
  let retries = 0
  const planFirst = plan && isM3(model) && !process.env.MINIMAX_REASONING
  const messages = planFirst
    ? plainMessages.map(m => (m.role === 'user' ? { ...m, content: `${m.content}\n\n${M3_PLAN}\n${m3TrueFalse()}` } : m))
    : plainMessages
  const controller = new AbortController()
  linkSignal(signal, controller)
  const timeoutId = setTimeout(() => controller.abort(), MINIMAX_TIMEOUT_MS)
  const started = Date.now()
  try {
    for (;;) {
      const reasoning = !minimaxNoReasoning.has(model)
      countRequest(stats)
      const response = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${config.minimaxApiKey}`,
          'x-api-key': config.minimaxApiKey,
          'Accept-Encoding': 'identity' // the Samagama gateway cuts compressed answers off part-way
        },
        body: JSON.stringify({ model, messages, temperature, max_tokens: 8000, ...(reasoning && minimaxThinking(model, effort)) }),
        signal: controller.signal
      })
      const raw = await response.text()
      let data = null
      try { data = JSON.parse(raw) } catch { /* reported below */ }
      // MiniMax also reports errors with HTTP 200, in base_resp.
      const code = data?.base_resp?.status_code || 0
      if (!response.ok || code) {
        const { status } = response
        const message = String(data?.base_resp?.status_msg || data?.error?.message || raw).split(config.minimaxApiKey).join('<key>').slice(0, 200)
        // The gateway's limit is per second, and it once refused a good key for a moment: try again shortly
        // before a refusal counts.
        const refused = status === 429 || code === 1002 || [401, 402, 403].includes(status) || code === 1004 || code === 1008
        if (isGateway && refused && retries < (status === 429 ? 2 : 1)) {
          retries++
          console.warn(`[aiClient] MiniMax gateway refused a request (${code || status}: ${message}); trying again`)
          await new Promise(r => setTimeout(r, 700 + Math.random() * 600))
          if (controller.signal.aborted) throw Object.assign(new Error('aborted'), { name: 'AbortError' })
          continue
        }
        if (status === 401 || status === 403 || code === 1004) {
          throw Object.assign(new Error(`MiniMax API error (${status === 403 ? 403 : 401}): key not accepted${isGateway ? ' (wrong or revoked key, or its slot is not active now)' : ''}`), { fatal: true })
        }
        if ((status === 400 || status === 422 || code === 2013) && reasoning) {
          minimaxNoReasoning.add(model)
          continue
        }
        if (status === 404 && isGateway) throw new Error('MiniMax API error (404): the Samagama gateway does not serve chat completions at this address')
        if (status === 404) minimaxCooldownUntil.set(model, Date.now() + MAX_COOLDOWN_MS)
        if (status === 429 || code === 1002) {
          minimaxCooldownUntil.set(model, Date.now() + (isGateway ? 2000 : DEFAULT_COOLDOWN_MS))
          throw new Error(`MiniMax API error (429) on ${model}: rate-limited`)
        }
        if (status === 402 || code === 1008) throw new Error('MiniMax API error (402): not enough balance')
        throw new Error(`MiniMax API error (${status === 404 ? 'model not available' : code || status}) on ${model}: ${message}`)
      }
      if (!data) throw new Error(`MiniMax sent an incomplete answer (${model})`)
      recordUsage(stats, data.usage?.prompt_tokens, data.usage?.completion_tokens)
      const choice = data?.choices?.[0]
      const clean = (t) => (t || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim()
      const text = clean(choice?.message?.content) || clean(choice?.message?.reasoning_content)
      if (!text) throw new Error(`MiniMax returned an empty response (${model}, finish_reason: ${choice?.finish_reason})`)
      console.log(`[aiClient] MiniMax ${model} answered in ${((Date.now() - started) / 1000).toFixed(1)}s`)
      return text
    }
  } catch (err) {
    if (err.name === 'AbortError') throw new Error(signal?.aborted ? 'cancelled' : `MiniMax API request timed out after ${MINIMAX_TIMEOUT_MS / 1000}s (${model})`)
    throw err
  } finally {
    clearTimeout(timeoutId)
  }
}

function callMiniMax({ userPrompt, systemInstruction, temperature = 0.7, jsonMode = false, thinking = null, mainOnly = false, used = null, stats = null, signal = null, isReadable = null }) {
  if (!config.minimaxApiKey) return Promise.reject(new Error('MiniMax API key not configured. Set MINIMAX_API_KEY in your .env file.'))
  const { models, ...server } = minimaxSetup()
  const messages = []
  if (systemInstruction && systemInstruction.trim()) messages.push({ role: 'system', content: systemInstruction })
  messages.push({ role: 'user', content: userPrompt })
  return raceModels({
    label: 'MiniMax', cooldownUntil: minimaxCooldownUntil, mainOnly, used, signal,
    models: server.isGateway ? Array.from({ length: MINIMAX_TRIES }, () => models).flat() : models,
    ...(server.isGateway && { hedgeMs: jsonMode ? MINIMAX_AGAIN_EVALUATION_MS : MINIMAX_AGAIN_MS }),
    ask: async (model, raceSignal) => {
      const text = await askMiniMaxModel(model, { ...server, messages, plan: !jsonMode, temperature, effort: thinking, stats, signal: raceSignal })
      if (server.isGateway && isReadable && !isReadable(text)) throw new Error(`MiniMax sent an answer that could not be read (${model})`)
      return text
    }
  })
}

/**
 * Call OpenAI API
 */
async function callOpenAI({ userPrompt, systemInstruction, temperature = 0.7, jsonMode = false, stats = null, signal = null }) {
  if (!config.openaiApiKey) {
    throw new Error('OpenAI API key not configured.')
  }

  const messages = []
  if (systemInstruction) messages.push({ role: 'system', content: systemInstruction })
  messages.push({ role: 'user', content: userPrompt })

  const body = {
    model: 'gpt-4o-mini',
    messages,
    temperature,
    max_tokens: 8000
  }
  if (jsonMode) body.response_format = { type: 'json_object' }

  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), 60_000)
  linkSignal(signal, controller)

  try {
    countRequest(stats)
    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${config.openaiApiKey}`
      },
      body: JSON.stringify(body),
      signal: controller.signal
    })
    clearTimeout(timeoutId)

    if (!response.ok) {
      const errorData = await response.text()
      throw new Error(`OpenAI API error (${response.status}): ${errorData.substring(0, 300)}`)
    }

    const data = await response.json()
    recordUsage(stats, data.usage?.prompt_tokens, data.usage?.completion_tokens)
    return data.choices?.[0]?.message?.content || ''
  } catch (err) {
    clearTimeout(timeoutId)
    if (err.name === 'AbortError') {
      if (signal?.aborted) throw new Error('cancelled')
      throw new Error('OpenAI API request timed out after 60s')
    }
    throw err
  }
}

// --- Groq ---------------------------------------------------------------------------------------
// Groq's rate limits (requests and tokens per minute/day) are counted per model, so calls running at
// the same time are spread over these models, and a limited model is skipped until it frees up.
// The last one is smaller, so it is only used when the others are unavailable. (Qwen is left out: the
// free plan allows it 1,000 output tokens a minute, less than one set of questions.)
// Override with GROQ_MODELS (comma-separated, best first).
const GROQ_MODELS = (process.env.GROQ_MODELS || 'openai/gpt-oss-120b,openai/gpt-oss-20b')
  .split(',').map(m => m.trim()).filter(Boolean)
const GROQ_TIMEOUT_MS = Number(process.env.GROQ_TIMEOUT_MS) || 15000
const groqCooldownUntil = new Map()
const groqInFlight = new Map()
// With `mainOnly`, wait up to this long for a rate-limited full-size model to free up, rather than
// dropping to a smaller model at once.
const GROQ_MAIN_WAIT_MS = Number(process.env.GROQ_MAIN_WAIT_MS ?? 3000)
const groqReasoningUnsupported = new Set() // models that rejected reasoning_effort

// "Please try again in 7.66s" / "2m59.56s" / "850ms" → ms
function parseGroqWaitMs(text) {
  const m = /try again in (?:(\d+)h)?(?:(\d+)m(?!s))?(?:(\d+(?:\.\d+)?)s)?(?:(\d+(?:\.\d+)?)ms)?/i.exec(text || '')
  if (!m) return null
  const ms = (Number(m[1]) || 0) * 3600e3 + (Number(m[2]) || 0) * 60e3 + (Number(m[3]) || 0) * 1000 + (Number(m[4]) || 0)
  return ms > 0 ? Math.ceil(ms) : null
}

// With `mainOnly`, a provider gives up once only its smaller models are left, so that the other
// provider's full-size model is used before any small one (see providerRace.js).
const onlySmallerModels = (message) => Object.assign(new Error(message), { kind: 'onlySmaller' })

async function callGroq({ userPrompt, systemInstruction, temperature = 0.7, jsonMode = false, thinking = null, mainOnly = false, maxTokens = 4000, used = null, stats = null, signal = null }) {
  if (!config.groqApiKey) throw new Error('Groq API key not configured. Set GROQ_API_KEY in your .env file.')
  const messages = []
  if (systemInstruction && systemInstruction.trim()) messages.push({ role: 'system', content: systemInstruction })
  messages.push({ role: 'user', content: userPrompt })

  const isLastResort = (m) => Number(GROQ_MODELS.length > 1 && m === GROQ_MODELS[GROQ_MODELS.length - 1])
  const tried = new Set()
  const waitUntil = Date.now() + GROQ_MAIN_WAIT_MS
  let lastError = null
  for (;;) {
    if (signal?.aborted) throw new Error('cancelled')
    const now = Date.now()
    const model = GROQ_MODELS
      .filter(m => !tried.has(m) && !((groqCooldownUntil.get(m) || 0) > now))
      .sort((a, b) => isLastResort(a) - isLastResort(b) || (groqInFlight.get(a) || 0) - (groqInFlight.get(b) || 0))[0]
    if (!model) break
    if (mainOnly && isLastResort(model)) {
      const freeAt = Math.min(...GROQ_MODELS.filter(m => !isLastResort(m)).map(m => groqCooldownUntil.get(m) || 0).filter(t => t > now)) + 100
      if (freeAt <= waitUntil) {
        console.log(`[aiClient] Waiting ${((freeAt - now) / 1000).toFixed(1)}s for Groq's full-size model`)
        await new Promise(resolve => {
          const timer = setTimeout(resolve, freeAt - now)
          signal?.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
        })
        tried.clear()
        continue
      }
    }
    if (mainOnly && isLastResort(model)) throw onlySmallerModels(`Groq: ${lastError?.message || 'main model rate-limited'}`)
    tried.add(model)

    const body = { model, messages, temperature, max_completion_tokens: maxTokens }
    if (jsonMode) body.response_format = { type: 'json_object' }
    // Full quality by default; callers ask for 'low' where little deliberation is needed (Agent 4).
    const reasoning = !groqReasoningUnsupported.has(model)
    if (reasoning) body.reasoning_effort = isLastResort(model) ? 'low' : thinking || 'medium' // the small one overthinks and runs out of tokens

    const controller = new AbortController()
    linkSignal(signal, controller)
    const timeoutId = setTimeout(() => controller.abort(), GROQ_TIMEOUT_MS)
    const started = Date.now()
    groqInFlight.set(model, (groqInFlight.get(model) || 0) + 1)
    try {
      countRequest(stats)
      const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${config.groqApiKey}` },
        body: JSON.stringify(body),
        signal: controller.signal
      })
      if (!response.ok) {
        const text = await response.text().catch(() => '')
        if (response.status === 401 || response.status === 403) {
          throw Object.assign(new Error(`Groq API error (${response.status}): invalid or blocked API key`), { fatal: true })
        }
        if (response.status === 400 && reasoning && /reasoning/i.test(text)) {
          groqReasoningUnsupported.add(model)
          tried.delete(model) // once more without the option
        } else if (response.status === 429) {
          groqCooldownUntil.set(model, Date.now() + Math.min(MAX_COOLDOWN_MS, parseGroqWaitMs(text) || DEFAULT_COOLDOWN_MS))
        } else if (response.status === 404 || /decommissioned|model_not_found/i.test(text)) {
          groqCooldownUntil.set(model, Date.now() + MAX_COOLDOWN_MS)
        }
        // 413 = this prompt is too big for the plan's per-minute tokens on this model. A retired
        // model must not read as "(404)", which would mark the whole provider as gone.
        const status = response.status === 404 ? 'model not available' : response.status
        throw new Error(`Groq API error (${status}) on ${model}: ${text.slice(0, 200)}`)
      }
      const data = await response.json()
      recordUsage(stats, data.usage?.prompt_tokens, data.usage?.completion_tokens)
      const text = (data.choices?.[0]?.message?.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim()
      if (!text) throw new Error(`Groq returned an empty response (${model}, finish_reason: ${data.choices?.[0]?.finish_reason})`)
      if (used) used.model = model
      console.log(`[aiClient] Groq ${model} answered in ${((Date.now() - started) / 1000).toFixed(1)}s`)
      return text
    } catch (err) {
      if (signal?.aborted) throw new Error('cancelled')
      if (err.fatal) throw err
      lastError = err.name === 'AbortError'
        ? new Error(`Groq API request timed out after ${Math.round(GROQ_TIMEOUT_MS / 1000)}s (${model})`)
        : err
      console.warn(`[aiClient] ${lastError.message.slice(0, 200)}`)
    } finally {
      clearTimeout(timeoutId)
      groqInFlight.set(model, groqInFlight.get(model) - 1)
    }
  }

  // Every model is rate-limited: report when the first one frees up, in the wording the
  // orchestrator's retry understands.
  const waitMs = Math.min(...GROQ_MODELS.map(m => groqCooldownUntil.get(m) || 0).filter(t => t > Date.now())) - Date.now()
  if (Number.isFinite(waitMs) && (!lastError || /\(429\)/.test(lastError.message))) {
    throw new Error(waitMs <= RETRYABLE_WAIT_MS
      ? `Groq API error (429): rate-limited (retry in ~${Math.max(1, Math.ceil(waitMs / 1000))}s)`
      : `Groq quota exhausted on all models (next retry in ~${Math.ceil(waitMs / 1000)}s)`)
  }
  throw lastError || new Error('No Groq model is available')
}

// --- OpenRouter ---------------------------------------------------------------------------------
// One key for many models. OpenRouter itself moves to the next model of the list when one is down or
// rate-limited, so a call is a single request. The defaults are all free models (no charge; 20 requests
// a minute and 50 a day, or 1,000 a day once $10 of credits was ever bought). Override with
// OPENROUTER_MODELS (comma-separated, best first). (Nemotron 3.5 is left out: it accepted a request but
// had not answered after 55 s, which also keeps OpenRouter from moving on to the next model.)
const OPENROUTER_MODELS = (process.env.OPENROUTER_MODELS || 'prime-intellect/intellect-4:free,z-ai/glm-5.3:free,google/gemma-4-31b-it:free')
  .split(',').map(m => m.trim()).filter(Boolean)
const OPENROUTER_TIMEOUT_MS = Number(process.env.OPENROUTER_TIMEOUT_MS) || 30000
// The free models only offer low, high and max. At low, Intellect 4 still reasons (about 600 tokens for one
// question) and answers in about 7 s; high would not fit a live class.
const OPENROUTER_REASONING = process.env.OPENROUTER_REASONING || 'low'
// Smaller models of any provider: only used when no full-size one is available.
export const SMALLER_MODEL = /lite|gpt-oss-20b|gemma|lightning/i
const openrouterRetired = new Set() // models OpenRouter said do not exist
let openrouterReasoningOff = false

async function callOpenRouter({ userPrompt, systemInstruction, temperature = 0.7, jsonMode = false, thinking = null, mainOnly = false, used = null, stats = null, signal = null }) {
  if (!config.openrouterApiKey) throw new Error('OpenRouter API key not configured. Set OPENROUTER_API_KEY in your .env file.')
  const messages = []
  if (systemInstruction && systemInstruction.trim()) messages.push({ role: 'system', content: systemInstruction })
  messages.push({ role: 'user', content: userPrompt })

  const controller = new AbortController()
  linkSignal(signal, controller)
  const timeoutId = setTimeout(() => controller.abort(), OPENROUTER_TIMEOUT_MS)
  const started = Date.now()
  try {
    for (;;) {
      const available = OPENROUTER_MODELS.filter(m => !openrouterRetired.has(m))
      const models = mainOnly ? available.filter(m => !SMALLER_MODEL.test(m)) : available
      if (models.length === 0 && available.length > 0) throw onlySmallerModels('OpenRouter: only smaller models are left')
      if (models.length === 0) throw new Error('OpenRouter: none of the models in OPENROUTER_MODELS is available')
      const body = { model: models[0], messages, temperature, max_tokens: 8000 } // includes the reasoning
      if (models.length > 1) body.models = models
      if (jsonMode) body.response_format = { type: 'json_object' }
      if (!openrouterReasoningOff) body.reasoning = { effort: thinking || OPENROUTER_REASONING, exclude: true }

      countRequest(stats)
      const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${config.openrouterApiKey}` },
        body: JSON.stringify(body),
        signal: controller.signal
      })
      const raw = await response.text()
      let data = null
      try { data = JSON.parse(raw) } catch { /* not JSON: handled below */ }

      // An error can also arrive with HTTP 200, in the body or in the choice.
      const error = data?.error || data?.choices?.[0]?.error
      if (!response.ok || error || !data) {
        const status = Number(response.ok ? error?.code : response.status) || 502
        const message = String(error?.message || raw).slice(0, 300)
        if (status === 400 && body.reasoning && /reasoning/i.test(message)) {
          openrouterReasoningOff = true
          continue
        }
        // Only a "no such model" error drops a model; the privacy error below is about the account.
        const dataPolicy = /data policy|privacy/i.test(message)
        if ((status === 400 || status === 404) && !dataPolicy) {
          const gone = models.find(m => message.includes(m)) || (/not a valid model|no endpoints found/i.test(message) && models.length === 1 ? models[0] : null)
          if (gone) {
            console.warn(`[aiClient] OpenRouter no longer offers ${gone}; leaving it out`)
            openrouterRetired.add(gone)
            continue
          }
        }
        const failure = openRouterError(status, message, dataPolicy, response.headers)
        // Busy full-size models: let the other provider's full-size model go before a smaller one here.
        const busy = status >= 500 || /\(429\)/.test(failure.message)
        if (mainOnly && busy && models.length < available.length) throw onlySmallerModels(failure.message)
        throw failure
      }

      recordUsage(stats, data.usage?.prompt_tokens, data.usage?.completion_tokens)
      const model = data.model || models[0]
      const text = (data.choices?.[0]?.message?.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim()
      if (!text) throw new Error(`OpenRouter returned an empty response (${model}, finish_reason: ${data.choices?.[0]?.finish_reason})`)
      if (used) used.model = model
      console.log(`[aiClient] OpenRouter ${model} answered in ${((Date.now() - started) / 1000).toFixed(1)}s`)
      return text
    }
  } catch (err) {
    if (signal?.aborted) throw new Error('cancelled')
    if (err.name === 'AbortError') throw new Error(`OpenRouter API request timed out after ${Math.round(OPENROUTER_TIMEOUT_MS / 1000)}s`)
    throw err
  } finally {
    clearTimeout(timeoutId)
  }
}

function openRouterError(status, message, dataPolicy, headers) {
  if (dataPolicy) return new Error('OpenRouter: your privacy settings block these models. Allow free models at openrouter.ai/settings/privacy')
  if (status === 401) return new Error('OpenRouter API error (401): invalid API key')
  if (status === 402) return new Error('OpenRouter API error (402): not enough credits')
  if (status === 429) {
    const resetIn = Number(headers?.get?.('x-ratelimit-reset')) - Date.now() // epoch in ms
    if (/per-day/i.test(message)) {
      // Worded without the status code: waiting a few seconds cannot help.
      providerCooldownUntil.openrouter = Date.now() + (resetIn > 0 ? Math.min(resetIn, PROVIDER_COOLDOWN_MS) : PROVIDER_COOLDOWN_MS)
      return new Error("OpenRouter: today's free-model limit is used up")
    }
    const wait = resetIn > 0 && resetIn <= RETRYABLE_WAIT_MS ? ` (retry in ~${Math.max(1, Math.ceil(resetIn / 1000))}s)` : ''
    return new Error(`OpenRouter API error (429): rate-limited${wait}`)
  }
  // 403 (e.g. moderation) and 404 are about this request or model, so their codes are left out: they
  // would make the whole provider count as unavailable.
  return new Error(`OpenRouter API error ${status === 403 || status === 404 ? '' : `(${status})`}: ${message}`)
}

// --- NVIDIA (build.nvidia.com) --------------------------------------------------------------------
// Free endpoints, up to 40 requests a minute and 10,000 a day. A model that fails is followed by the next
// one at once; one that is merely slow gets the next one as company (see raceModels). Override the models with NVIDIA_MODELS (comma-separated, best first).
const NVIDIA_MODELS = (process.env.NVIDIA_MODELS || 'z-ai/glm-5.3-flash,minimaxai/minimax-m3.1-flash,nvidia/nemotron-3.5-lightning-30b-a3b')
  .split(',').map(m => m.trim()).filter(Boolean)
const NVIDIA_TIMEOUT_MS = Number(process.env.NVIDIA_TIMEOUT_MS) || 30000
// Left alone, these models think at their maximum, which is too slow for a live class.
const NVIDIA_REASONING = process.env.NVIDIA_REASONING || 'low'
const nvidiaCooldownUntil = new Map()
// Models take the thinking level in different places and reject a request with an unknown field, so each
// of these is tried in turn and the one that works is remembered.
const NVIDIA_THINKING_STYLES = [
  (effort) => ({ reasoning_effort: effort }),
  (effort) => ({ chat_template_kwargs: { reasoning_effort: effort } }),
  () => ({})
]
const nvidiaThinkingStyle = new Map() // model -> index in NVIDIA_THINKING_STYLES

async function askNvidiaModel(model, { messages, temperature, effort, stats, signal }) {
  const controller = new AbortController()
  linkSignal(signal, controller)
  const timeoutId = setTimeout(() => controller.abort(), NVIDIA_TIMEOUT_MS)
  const started = Date.now()
  try {
    for (;;) {
      const style = nvidiaThinkingStyle.get(model) || 0
      countRequest(stats)
      const response = await fetch('https://integrate.api.nvidia.com/v1/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json', 'Authorization': `Bearer ${config.nvidiaApiKey}` },
        // No response_format: these endpoints do not list it, and the prompts already ask for JSON.
        body: JSON.stringify({ model, messages, temperature, max_tokens: 8000, stream: false, ...NVIDIA_THINKING_STYLES[style](effort) }),
        signal: controller.signal
      })
      const raw = await response.text()
      if (response.status !== 200) {
        const { status } = response
        if (status === 401 || status === 403) throw Object.assign(new Error(`NVIDIA API error (${status}): invalid or blocked API key`), { fatal: true })
        if (status === 402) throw Object.assign(new Error('NVIDIA API error (402): no credits left'), { fatal: true })
        if ((status === 400 || status === 422) && style < NVIDIA_THINKING_STYLES.length - 1) {
          nvidiaThinkingStyle.set(model, style + 1)
          continue
        }
        const gone = status === 404 || status === 410
        if (gone) nvidiaCooldownUntil.set(model, Date.now() + MAX_COOLDOWN_MS)
        if (status === 429) {
          const waitS = Number(response.headers?.get?.('retry-after'))
          nvidiaCooldownUntil.set(model, Date.now() + Math.min(MAX_COOLDOWN_MS, waitS > 0 ? waitS * 1000 : DEFAULT_COOLDOWN_MS))
        }
        // A retired model must not read as "(404)", which would mark the whole provider as gone.
        throw new Error(`NVIDIA API error (${gone ? 'model not available' : status}) on ${model}: ${raw.slice(0, 200)}`)
      }
      let data = null
      try { data = JSON.parse(raw) } catch { /* reported as empty below */ }
      recordUsage(stats, data?.usage?.prompt_tokens, data?.usage?.completion_tokens)
      const text = (data?.choices?.[0]?.message?.content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim()
      if (!text) throw new Error(`NVIDIA returned an empty response (${model}, finish_reason: ${data?.choices?.[0]?.finish_reason})`)
      console.log(`[aiClient] NVIDIA ${model} answered in ${((Date.now() - started) / 1000).toFixed(1)}s`)
      return text
    }
  } catch (err) {
    if (err.name === 'AbortError') throw new Error(signal?.aborted ? 'cancelled' : `NVIDIA API request timed out after ${Math.round(NVIDIA_TIMEOUT_MS / 1000)}s (${model})`)
    throw err
  } finally {
    clearTimeout(timeoutId)
  }
}

function callNvidia({ userPrompt, systemInstruction, temperature = 0.7, thinking = null, mainOnly = false, used = null, stats = null, signal = null }) {
  if (!config.nvidiaApiKey) return Promise.reject(new Error('NVIDIA API key not configured. Set NVIDIA_API_KEY in your .env file.'))
  const messages = []
  if (systemInstruction && systemInstruction.trim()) messages.push({ role: 'system', content: systemInstruction })
  messages.push({ role: 'user', content: userPrompt })

  return raceModels({
    label: 'NVIDIA', models: NVIDIA_MODELS, cooldownUntil: nvidiaCooldownUntil, mainOnly, used, signal,
    ask: (model, raceSignal) => askNvidiaModel(model, { messages, temperature, effort: thinking || NVIDIA_REASONING, stats, signal: raceSignal })
  })
}

// --- Latency-aware model order + hedged requests -----------------------------------------------
// Gemini models' speed varies hugely with load (the same long prompt took 18s on one model and
// 130s+ on another). Instead of waiting up to the full timeout on a slow model before falling
// back, we (1) try models in order of recently observed latency and (2) if the current attempt
// hasn't answered after GEMINI_HEDGE_AFTER_MS, start the next model in parallel and keep
// whichever answers first (the loser is aborted). At most MAX_IN_FLIGHT attempts run at once.
const geminiLatencyMs = new Map()      // model -> EWMA latency in ms
const UNKNOWN_LATENCY_MS = 20000       // neutral score for a model we haven't timed yet
const GEMINI_TIMEOUT_MS = Number(process.env.GEMINI_TIMEOUT_MS) || 60000
const HEDGE_AFTER_MS = Number(process.env.GEMINI_HEDGE_AFTER_MS) || 20000
const MAX_IN_FLIGHT = 2
// With `liteBackupAfterMs` (a live class is waiting) a slow model gets a second full model as backup at
// half that time, and a Lite model at that time: Lite models answer in 2–4s even when the full ones
// are overloaded, but write simpler questions.
const FAST_MAX_IN_FLIGHT = 3
// Fallbacks once the full Flash models are out of quota. The offset (larger than any latency
// penalty) keeps them behind all full models in the try order.
const LITE_GEMINI_MODELS = ['gemini-3.5-flash-lite', 'gemini-flash-lite-latest', 'gemini-3.1-flash-lite']
const LITE_RANK_OFFSET_MS = 1_000_000
// Models that rejected thinkingConfig (HTTP 400) — the option is dropped for them.
const thinkingUnsupported = new Set()

function noteLatency(model, ms) {
  const prev = geminiLatencyMs.get(model)
  geminiLatencyMs.set(model, prev == null ? ms : Math.round(prev * 0.5 + ms * 0.5))
}

// A cancelled attempt took at least this long: without noting it, a hanging model would keep its
// neutral score and be tried first again on every request.
function noteSlow(model, ms) {
  geminiLatencyMs.set(model, Math.max(geminiLatencyMs.get(model) ?? UNKNOWN_LATENCY_MS, ms + UNKNOWN_LATENCY_MS))
}

// Test hook: clear all per-process model state.
export function _resetGeminiClientState() {
  unavailableGeminiModels.clear()
  geminiCooldownUntil.clear()
  geminiLatencyMs.clear()
  thinkingUnsupported.clear()
  groqCooldownUntil.clear()
  groqInFlight.clear()
  groqReasoningUnsupported.clear()
  openrouterRetired.clear()
  openrouterReasoningOff = false
  nvidiaCooldownUntil.clear()
  nvidiaThinkingStyle.clear()
  minimaxCooldownUntil.clear()
  minimaxNoReasoning.clear()
  for (const k of Object.keys(providerCooldownUntil)) delete providerCooldownUntil[k]
}

/**
 * Call Google Gemini API: latency-ordered models, quota cooldowns, hedged requests.
 * @param {string} [thinking] — 'low' asks thinking models to reason less (faster); ignored by
 *                              models that don't support it.
 */
async function callGoogleGeminiDirect({ userPrompt, systemInstruction, model = 'gemini-2.0-flash', temperature = 0.7, jsonMode = false, thinking = null, liteBackupAfterMs = null, mainOnly = false, used = null, stats = null, signal = null }) {
  if (!config.googleApiKey) {
    throw new Error('Google API key not configured.')
  }

  const apiKeys = config.googleApiKey.split(',').map(k => k.trim()).filter(Boolean)
  const isAnyStandard = apiKeys.some(k => k.startsWith('AIzaSy') || k.startsWith('AQ.'))
  if (!isAnyStandard) {
    console.warn(`[geminiClient] Warning: GOOGLE_API_KEY format might be incorrect (Google AI Studio keys start with 'AIzaSy' or 'AQ.').`)
  }

  const primaryModel = resolveGoogleModel(model)
  const allModels = [
    primaryModel,
    'gemini-flash-latest',
    'gemini-3.8-flash',
    'gemini-3.5-flash',
    'gemini-3-flash-preview',
    // (gemini-2.0-flash removed: retired by Google, it only ever returned 404 and wasted the
    // backup slot when a request was hedged.)
    'gemini-pro-latest',
    // Lite models: separate free quotas, slightly simpler questions — used after the full models.
    ...LITE_GEMINI_MODELS
  ].filter((m, idx, self) => m && self.indexOf(m) === idx)
  // Skip models already known to 404; if that would leave none, probe them all again.
  const knownGood = allModels.filter(m => !unavailableGeminiModels.has(m))
  // Fastest first, but every full Flash model ranks ahead of every Lite model for quality.
  const candidateModels = (knownGood.length > 0 ? knownGood : allModels)
    .map((m, i) => ({ m, i, score: (geminiLatencyMs.get(m) ?? UNKNOWN_LATENCY_MS) + (LITE_GEMINI_MODELS.includes(m) ? LITE_RANK_OFFSET_MS : 0) }))
    .sort((a, b) => a.score - b.score || a.i - b.i)
    .map(x => x.m)

  let lastError = null
  let attempted = 0
  let soonestRetryAt = Infinity       // any cooled-down model
  let soonestRateRetryAt = Infinity   // a model that is only per-minute limited (worth waiting for)
  const noteCooldown = ({ until, kind }) => {
    soonestRetryAt = Math.min(soonestRetryAt, until)
    if (kind === 'rate') soonestRateRetryAt = Math.min(soonestRateRetryAt, until)
  }

  // Build the attempt queue, skipping (key, model) pairs that are cooling down after a 429.
  const queue = []
  for (const targetModel of candidateModels) {
    for (const currentKey of apiKeys) {
      const pair = `${currentKey}|${targetModel}`
      const cd = geminiCooldownUntil.get(pair)
      if (cd && cd.until > Date.now()) { noteCooldown(cd); continue }
      queue.push({ model: targetModel, key: currentKey, pair })
    }
  }

  // Lite models are quick, so when time is limited but not yet short they are asked to think harder.
  const lateAt = liteBackupAfterMs ? Date.now() + liteBackupAfterMs - 20 : 0
  const buildBody = (targetModel) => {
    const thinkHarder = !thinking && LITE_GEMINI_MODELS.includes(targetModel) && Date.now() < lateAt
    const level = thinking || (thinkHarder ? 'medium' : null)
    const body = {
      contents: [{ parts: [{ text: userPrompt }] }],
      generationConfig: { temperature, maxOutputTokens: thinkHarder ? 16000 : 8000 }
    }
    if (jsonMode) body.generationConfig.responseMimeType = 'application/json'
    if (level && !thinkingUnsupported.has(targetModel)) {
      body.generationConfig.thinkingConfig = { thinkingLevel: level }
    }
    if (systemInstruction && systemInstruction.trim().length > 0) {
      body.systemInstruction = { parts: [{ text: systemInstruction }] }
    }
    return body
  }

  // One request. Resolves with text, or rejects with err.kind:
  // timeout | notfound | quota | busy | thinking | other  (or 'cancelled' when another attempt won).
  const runAttempt = async (t, controller) => {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${t.model}:generateContent?key=${t.key}`
    const body = buildBody(t.model)
    let timedOut = false
    const timeoutId = setTimeout(() => { timedOut = true; controller.abort() }, GEMINI_TIMEOUT_MS)
    const started = Date.now()
    const fail = (kind, message) => Object.assign(new Error(message), { kind })
    try {
      countRequest(stats)
      const response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal
      })
      if (!response.ok) {
        const errorData = await response.text().catch(() => '')
        if (response.status === 404) throw fail('notfound', `Gemini API error (404): ${errorData.substring(0, 300)}`)
        if (response.status === 429) {
          const { kind, cooldownMs } = classifyGemini429(errorData)
          const cd = { until: Date.now() + cooldownMs, kind }
          geminiCooldownUntil.set(t.pair, cd)
          noteCooldown(cd)
          console.warn(`[geminiClient] ${t.model} ${kind === 'rate' ? 'per-minute rate-limited' : 'out of quota'} for key #${apiKeys.indexOf(t.key) + 1}; skipping it for ${Math.round(cooldownMs / 1000)}s`)
          throw fail('quota', `Gemini API error (429): ${errorData.substring(0, 500)}`)
        }
        if (response.status === 400 && body.generationConfig.thinkingConfig && /thinking/i.test(errorData)) {
          throw fail('thinking', `Gemini API error (400): thinkingConfig not supported by ${t.model}`)
        }
        if (response.status === 503) throw fail('busy', `Gemini API error (503): ${errorData.substring(0, 300)}`)
        throw fail('other', `Gemini API error (${response.status}): ${errorData.substring(0, 500)}`)
      }

      const data = await response.json()
      recordUsage(stats, data.usageMetadata?.promptTokenCount, data.usageMetadata?.candidatesTokenCount)
      const text = data.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || ''
      if (!text) {
        const finishReason = data.candidates?.[0]?.finishReason || 'UNKNOWN'
        throw fail('other', `Gemini returned empty response (finishReason: ${finishReason})`)
      }
      const elapsed = Date.now() - started
      noteLatency(t.model, elapsed)
      console.log(`[geminiClient] Successfully generated questions with model: ${t.model} in ${(elapsed / 1000).toFixed(1)}s`)
      return text
    } catch (err) {
      if (err.name === 'AbortError') {
        if (!timedOut) {
          if (liteBackupAfterMs && Date.now() - started >= liteBackupAfterMs / 2) noteSlow(t.model, Date.now() - started)
          throw Object.assign(new Error('cancelled'), { kind: 'cancelled' })
        }
        noteLatency(t.model, GEMINI_TIMEOUT_MS)
        throw Object.assign(new Error(`Gemini API request timed out after ${Math.round(GEMINI_TIMEOUT_MS / 1000)}s`), { kind: 'timeout' })
      }
      if (!err.kind) err.kind = 'other' // network error etc.
      throw err
    } finally {
      clearTimeout(timeoutId)
    }
  }

  const finalError = () => {
    // A model is only per-minute limited and frees up soon: report a RETRYABLE 429 with the wait,
    // so the orchestrator sleeps that long and retries instead of failing the agent.
    const rateWaitMs = soonestRateRetryAt - Date.now()
    if (soonestRateRetryAt !== Infinity && rateWaitMs <= RETRYABLE_WAIT_MS) {
      return new Error(`Gemini API error (429): rate-limited (retry in ~${Math.max(1, Math.ceil(rateWaitMs / 1000))}s)`)
    }
    // Every model is out of quota (daily limit / not available on this tier): fail fast without
    // spending requests, and without a 429 so the caller doesn't sit through pointless retries.
    if (attempted === 0 && soonestRetryAt !== Infinity) {
      const waitS = Math.ceil((soonestRetryAt - Date.now()) / 1000)
      return new Error(`Gemini quota exhausted on all models for this key (next retry in ~${waitS}s)`)
    }
    if (!isAnyStandard) {
      return new Error(`Invalid GOOGLE_API_KEY format. Google AI Studio keys generally start with 'AIzaSy' or 'AQ.'.`)
    }
    return lastError || new Error('All Gemini model candidates returned 404 Not Found')
  }

  return new Promise((resolve, reject) => {
    let inFlight = 0
    let settled = false
    let hedgeTimer = null
    const controllers = new Set()
    const callStarted = Date.now()
    // Time until the next backup: half of liteBackupAfterMs, then all of it, then every half again.
    const nextHedgeMs = () => {
      if (!liteBackupAfterMs) return HEDGE_AFTER_MS
      const elapsed = Date.now() - callStarted
      const half = liteBackupAfterMs / 2
      return elapsed < half - 20 ? half - elapsed : elapsed < liteBackupAfterMs - 20 ? liteBackupAfterMs - elapsed : half
    }
    const maxInFlight = liteBackupAfterMs ? FAST_MAX_IN_FLIGHT : MAX_IN_FLIGHT

    const finish = (fn) => {
      if (settled) return
      settled = true
      clearTimeout(hedgeTimer)
      for (const c of controllers) c.abort() // cancel the slower attempt
      fn()
    }

    if (signal?.aborted) return finish(() => reject(new Error('cancelled')))
    signal?.addEventListener('abort', () => finish(() => reject(new Error('cancelled'))), { once: true })

    const armHedge = () => {
      clearTimeout(hedgeTimer)
      if (queue.length === 0) return
      hedgeTimer = setTimeout(() => {
        if (settled || queue.length === 0) return
        console.log(`[geminiClient] still waiting after ${((Date.now() - callStarted) / 1000).toFixed(0)}s; starting a backup model`)
        launchNext()
      }, nextHedgeMs())
    }

    const launchNext = () => {
      if (settled) return
      clearTimeout(hedgeTimer)
      if (queue.length === 0) {
        if (inFlight === 0) finish(() => reject(finalError()))
        return
      }
      if (inFlight >= maxInFlight) return
      // Time is running short: prefer a Lite model over the next full one.
      const late = liteBackupAfterMs && Date.now() - callStarted >= liteBackupAfterMs - 20
      const isLite = (q) => LITE_GEMINI_MODELS.includes(q.model)
      if (mainOnly && !late && queue.every(isLite)) {
        if (inFlight === 0) finish(() => reject(onlySmallerModels(`Gemini: only Lite models are available. ${finalError().message}`)))
        else armHedge()
        return
      }
      const lite = late ? queue.findIndex(isLite) : -1
      const [t] = queue.splice(Math.max(0, lite), 1)
      inFlight++
      attempted++
      const controller = new AbortController()
      controllers.add(controller)

      runAttempt(t, controller)
        .then(text => finish(() => {
          if (used) used.model = t.model
          resolve(text)
        }))
        .catch(err => {
          controllers.delete(controller)
          inFlight--
          if (settled || err.kind === 'cancelled') return
          lastError = err
          if (err.kind === 'notfound') {
            console.warn(`[geminiClient] Model ${t.model} returned 404 Not Found, trying next...`)
            unavailableGeminiModels.add(t.model)
            // Same model on other keys won't exist either.
            for (let i = queue.length - 1; i >= 0; i--) if (queue[i].model === t.model) queue.splice(i, 1)
          } else if (err.kind === 'thinking') {
            thinkingUnsupported.add(t.model)
            queue.unshift(t) // retry the same model without thinkingConfig
          } else if (err.kind === 'busy') {
            noteLatency(t.model, GEMINI_TIMEOUT_MS / 2) // high demand — deprioritize for a while
            console.warn(`[geminiClient] ${t.model} is busy (503), trying next...`)
          } else if (err.kind === 'timeout') {
            console.warn(`[geminiClient] ${t.model} timed out, trying next...`)
          } else if (err.kind === 'other') {
            console.warn(`[geminiClient] ${t.model} failed: ${err.message.slice(0, 160)}`)
          }
          launchNext()
        })

      armHedge() // still waiting by then? start a backup on the next model
    }

    launchNext()
  })
}

/**
 * Call Anthropic API
 */
async function callAnthropic({ userPrompt, systemInstruction, temperature = 0.7, stats = null, signal = null }) {
  if (!config.anthropicApiKey) {
    throw new Error('Anthropic API key not configured.')
  }

  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), 60_000)
  linkSignal(signal, controller)

  try {
    countRequest(stats)
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': config.anthropicApiKey,
        'anthropic-version': '2023-06-01'
      },
      body: JSON.stringify({
        model: 'claude-3-5-haiku-20241022',
        system: systemInstruction || undefined,
        messages: [{ role: 'user', content: userPrompt }],
        max_tokens: 8000,
        temperature
      }),
      signal: controller.signal
    })
    clearTimeout(timeoutId)

    if (!response.ok) {
      const errorData = await response.text()
      throw new Error(`Anthropic API error (${response.status}): ${errorData.substring(0, 300)}`)
    }

    const data = await response.json()
    recordUsage(stats, data.usage?.input_tokens, data.usage?.output_tokens)
    return data.content?.[0]?.text || ''
  } catch (err) {
    clearTimeout(timeoutId)
    if (err.name === 'AbortError') {
      if (signal?.aborted) throw new Error('cancelled')
      throw new Error('Anthropic API request timed out after 60s')
    }
    throw err
  }
}

/**
 * Main export: call AI provider (Gemini with automatic fallback to Anthropic, MiniMax, OpenAI)
 *
 * Optional, backward-compatible extras:
 *   temperature — defaults to 0.7 (unchanged); the evaluator uses a low value for consistency
 *   jsonMode    — ask providers that support it (Gemini, OpenAI) for a JSON-only response
 *   thinking    — 'low' asks Gemini thinking models to reason less (faster); others ignore it
 *   liteBackupAfterMs — Gemini: back up a slow model with a Lite one after this long
 *   mainOnly    — reject (kind 'onlySmaller') instead of falling back to a smaller model
 *   maxTokens   — Groq: output limit (it counts towards Groq's tokens-per-minute)
 *   used        — object whose .model is set to the model that answered (all but OpenAI and Anthropic)
 *   signal      — AbortSignal; cancels the request(s)
 *   stats       — object that accumulates { requests, inputTokens, outputTokens } for measurement
 */
export async function callGemini({
  userPrompt,
  systemInstruction = '',
  model = 'gemini-1.5-flash',
  provider = 'auto',
  temperature = 0.7,
  jsonMode = false,
  thinking = null,
  liteBackupAfterMs = null,
  mainOnly = false,
  maxTokens,
  used = null,
  isReadable = null,
  signal = null,
  stats = null
}) {
  if (!userPrompt || userPrompt.trim().length === 0) {
    throw new Error('userPrompt is required')
  }
  const opts = { userPrompt, systemInstruction, temperature, jsonMode, thinking, liteBackupAfterMs, mainOnly, maxTokens, used, isReadable, signal, stats }

  // Explicit provider requested
  if (provider === 'minimax') return callMiniMax(opts)
  if (provider === 'openai') return callOpenAI(opts)
  if (provider === 'anthropic') return callAnthropic(opts)
  if (provider === 'groq') return callGroq(opts)
  if (provider === 'openrouter') return callOpenRouter(opts)
  if (provider === 'nvidia') return callNvidia(opts)
  if (provider === 'google') return callGoogleGeminiDirect({ ...opts, model })

  // AUTO mode: systematically try providers in order
  const errors = []
  const chain = [
    ['google', 'Google', () => callGoogleGeminiDirect({ ...opts, model })],
    ['groq', 'Groq', () => callGroq(opts)],
    ['openrouter', 'OpenRouter', () => callOpenRouter(opts)],
    ['nvidia', 'NVIDIA', () => callNvidia(opts)],
    ['anthropic', 'Anthropic', () => callAnthropic(opts)],
    ['minimax', 'MiniMax', () => callMiniMax(opts)],
    ['openai', 'OpenAI', () => callOpenAI(opts)]
  ]

  for (const [id, name, call] of chain) {
    if (!config[PROVIDER_KEYS[id]]) continue
    const until = providerCooldownUntil[id] || 0
    if (until > Date.now()) {
      // Deliberately worded without a status code so it never triggers a rate-limit retry.
      errors.push(`${name}: skipped — unavailable earlier (no credits, invalid key or endpoint gone); retrying in ~${Math.ceil((until - Date.now()) / 60000)} min`)
      continue
    }
    try {
      return await call()
    } catch (err) {
      console.warn(`[aiClient] ${name} API failed: ${err.message}`)
      if (signal?.aborted) throw err
      const unavailable = noteProviderFailure(id, err.message)
      if (unavailable) {
        errors.push(`${name}: ${unavailable} — ${err.message.slice(0, 200).replace(/\(\d{3}\)|\b(429|503)\b|UNAVAILABLE|high demand/g, '')}`)
      } else {
        errors.push(`${name}: ${err.message}`)
      }
    }
  }

  if (errors.length === 0) {
    throw new Error('No AI provider API keys configured. Please set GOOGLE_API_KEY, GROQ_API_KEY, OPENROUTER_API_KEY, NVIDIA_API_KEY, ANTHROPIC_API_KEY, OPENAI_API_KEY, or MINIMAX_API_KEY in backend/.env')
  }

  throw new Error(`All available AI providers failed:\n` + errors.join('\n'))
}

export default callGemini

