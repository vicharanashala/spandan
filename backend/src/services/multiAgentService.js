/**
 * Multi-Agent Question Generation Orchestrator
 *
 * Runs 3 AI agents (Basic, Intermediate, Advanced) against the same transcript, each with its own
 * system instruction via the shared AI client. A 4th Evaluator Agent then scores every candidate
 * in ONE call and recommends one question per slot based on quality — never on agent level
 * (see services/questionEvaluator.js).
 *
 * With two AI providers (chosen in the room settings, or Auto with both keys set) the agents are
 * split between them and whichever provider answers first is used (agents/providerRace.js).
 *
 * A live class is waiting, so parallel runs have a time budget: see GENERATION_BUDGET_MS.
 *
 * Generators run concurrently by default. Set MULTI_AGENT_CONCURRENCY=1 to restore the previous
 * sequential behaviour (with inter-agent delays) if a provider key's request-per-minute limit is
 * hit. Each agent keeps its own rate-limit retry with backoff + jitter.
 *
 * Flow:
 *   transcript → Agent 1 (Basic)       ┐
 *             → Agent 2 (Intermediate) ├→ parse, cap to N, tag
 *             → Agent 3 (Advanced)     ┘
 *             → Agent 4 (Evaluator)    → one call over all candidates → one pick per slot
 *             → return { agentResults, evaluatorResults, timings, apiStats }
 */

import { callProviders, resolveProviders, fastestProvider } from '../agents/providerRace.js'
import { AI_PROVIDERS } from '../config.js'
import agent60 from '../agents/agent60.js'
import agent75 from '../agents/agent75.js'
import agent90 from '../agents/agent90.js'
import agentEvaluator from '../agents/agent_evaluator.js'
import { buildQuestionPrompt, parseQuestions, fitToTypes, TYPE_NAMES, balanceAnswerPositions, planAnswerPositions } from './questionService.js'
import { evaluateCandidates, parseEvaluation, checkStructure, structuralProblems } from './questionEvaluator.js'

// All available generator agent configs, keyed by agentId for easy lookup
const AGENTS = {
  agent_1: agent60,
  agent_2: agent75,
  agent_3: agent90
}

const AGENT_PROFILE = {
  agent_1: 'basic',
  agent_2: 'intermediate',
  agent_3: 'advanced'
}

/**
 * Get agent config by ID
 * @param {string} agentId — 'agent_1', 'agent_2', or 'agent_3'
 * @returns {Object|null}
 */
export function getAgentConfig(agentId) {
  return AGENTS[agentId] || null
}

/**
 * Get all available agents (for the settings UI)
 * @returns {Array<Object>}
 */
export function getAllAgents() {
  return Object.values(AGENTS).map(a => ({
    agentId: a.agentId,
    efficiencyLevel: a.efficiencyLevel,
    label: a.label,
    shortLabel: a.shortLabel,
    color: a.color,
    icon: a.icon
  }))
}

const agentMeta = (agentConfig) => ({
  agentId: agentConfig.agentId,
  efficiencyLevel: agentConfig.efficiencyLevel,
  label: agentConfig.label,
  shortLabel: agentConfig.shortLabel,
  color: agentConfig.color,
  icon: agentConfig.icon
})

const isRateLimitError = (msg) =>
  !!msg && (msg.includes('503') || msg.includes('429') || msg.includes('high demand') || msg.includes('UNAVAILABLE'))

// Resolves after ms, or at once when the signal aborts.
const sleep = (ms, signal = null) => new Promise(resolve => {
  if (signal?.aborted) return resolve()
  const done = () => { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve() }
  const timer = setTimeout(done, ms)
  signal?.addEventListener('abort', done, { once: true })
})

// --- Time budget (parallel mode) ---
// Stop waiting for slow agents after GENERATION_BUDGET_MS as soon as at least one agent has
// questions; Agent 4 then has until TOTAL_BUDGET_MS (but always EVALUATOR_MIN_MS). Extra rounds
// (regenerating a bad answer or a rejected slot) only start if they can still finish in time.
const GENERATION_BUDGET_MS = Number(process.env.MULTI_AGENT_GENERATION_BUDGET_MS) || 15000
const TOTAL_BUDGET_MS = Number(process.env.MULTI_AGENT_TOTAL_BUDGET_MS) || 20000
const EVALUATOR_MIN_MS = 5000
// Optional: a run that finishes sooner than this writes a second set of questions and keeps the better
// ones. Off by default (0): it roughly doubles the time and the AI requests of a quick run.
const minQualityMs = () => Number(process.env.MULTI_AGENT_MIN_QUALITY_MS ?? 0)
// When Gemini is slow, another full model is tried at half this time; a Lite model (simpler
// questions) only as a last resort after all of it.
const GENERATOR_LITE_BACKUP_MS = 10000
const EVALUATOR_LITE_BACKUP_MS = 4000
// Agent 4 is last, so it asks the second provider sooner than the generators do.
const EVALUATOR_HEDGE_MS = 2000

const timeUpError = () => new Error('Stopped waiting: this agent was too slow for the time limit')

// Settle as soon as the signal aborts, even if the call itself ignores the signal.
function untilAborted(signal, promise) {
  if (!signal) return promise
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(timeUpError())
    if (signal.aborted) onAbort()
    else signal.addEventListener('abort', onAbort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

// Which AI answered, for the teacher: { provider, name, icon, model, smaller }.
const SMALLER_MODEL = /lite|gpt-oss-20b/i
const describeSource = ({ provider, model }) => ({
  provider,
  name: AI_PROVIDERS[provider]?.name || provider,
  icon: AI_PROVIDERS[provider]?.icon || '',
  model,
  smaller: SMALLER_MODEL.test(model || '')
})

// Output limit for N questions. Groq counts it towards its tokens-per-minute, so keep it tight.
const maxTokensFor = (numQuestions) => 2000 + 200 * numQuestions // includes the model's reasoning

// Rule 9 checks on one agent's output: missing questions, broken structure (option count, number
// of correct answers, duplicate/placeholder options) and a type other than the one requested.
function findProblems(questions, questionTypes) {
  const problems = []
  const count = questions.filter(Boolean).length
  if (count < questionTypes.length) {
    problems.push(`only ${count} of ${questionTypes.length} questions were returned`)
  }
  questions.forEach((q, i) => {
    if (!q) return
    const flags = [...structuralProblems(q, questionTypes[i])]
    if (checkStructure(q, questionTypes[i]).includes('type_mismatch')) flags.push(`type should be ${questionTypes[i]}`)
    if (flags.length > 0) problems.push(`question ${i + 1}: ${flags.join(', ').replace(/_/g, ' ')}`)
  })
  return problems
}

/**
 * Run a SINGLE agent against a transcript.
 * Uses the agent's systemInstruction + the shared question prompt.
 *
 * @param {Object} agentConfig — One of agent60/agent75/agent90
 * @param {string} transcript  — The session transcript text
 * @param {Object} cfg         — { difficulty, questionTypes, provider, batchId, stats, callModel, previousQuestions }
 * @returns {Promise<Object>}  — { agentId, questions: [...], error: null } or { agentId, questions: [], error: '...' }
 */
async function runSingleAgent(agentConfig, transcript, cfg) {
  const { difficulty = 'medium', questionTypes, provider = 'auto', batchId, stats, callModel, previousQuestions = [], answerPositions = null, providers, first, signal = null, deadline = Infinity, onUsable = () => {} } = cfg
  const startTime = Date.now()

  try {
    // Build the user prompt (injecting the specific agent profile to create true variance)
    const userPrompt = buildQuestionPrompt(transcript, questionTypes, difficulty, AGENT_PROFILE[agentConfig.agentId] || null, { previousQuestions })

    console.log(`[multi-agent] Running ${agentConfig.label} (${agentConfig.agentId})...`)

    // One model call → parsed questions, capped to the configured count (an over-producing model
    // can never add extra slots), plus the rule-9 problems found in them.
    const generateOnce = async (prompt) => {
      let generatedBy = null
      const responseText = await untilAborted(signal, callModel({
        userPrompt: prompt,
        systemInstruction: agentConfig.systemInstruction,
        provider,
        providers,
        first,
        // No `thinking` limit here: question quality matters more than a few seconds.
        liteBackupAfterMs: deadline === Infinity ? null : GENERATOR_LITE_BACKUP_MS,
        maxTokens: maxTokensFor(questionTypes.length),
        isReadable: (text) => parseQuestions(text, questionTypes).length > 0,
        onAnswer: (source) => { generatedBy = describeSource(source) },
        signal,
        stats
      }))
      console.log(`[multi-agent] ${agentConfig.agentId} returned ${responseText?.length || 0} chars in ${((Date.now() - startTime) / 1000).toFixed(1)}s`)
      const parsed = parseQuestions(responseText, questionTypes)
      const capped = fitToTypes(parsed, questionTypes).map(q => q && ({ ...q, generatedBy })) // generatedBy: which AI wrote it
      if (parsed.length > capped.length) {
        console.warn(`[multi-agent] ${agentConfig.agentId} returned ${parsed.length} questions; capped to ${questionTypes.length}`)
      }
      return { questions: capped, problems: findProblems(capped, questionTypes) }
    }

    // The teacher chose the question types, so a question of another type never counts as usable.
    const rightType = (q, i) => q?.type === questionTypes[i]
    let { questions, problems } = await generateOnce(userPrompt)
    if (questions.some(rightType)) onUsable()

    // Rule 9: if any question fails the checks (or some are missing), regenerate ONCE, telling the
    // model what was wrong, and keep whichever attempt is better. A failed retry keeps the first.
    // Skipped when another round of the same length would not fit in the time budget, except for a wrong
    // question type: that is always asked again, until the deadline stops it.
    const roundMs = Date.now() - startTime
    if (problems.length > 0 && questions.length > 0 && questions.every(rightType) && Date.now() + roundMs > deadline) {
      console.warn(`[multi-agent] ${agentConfig.agentId} output failed checks (${problems.join('; ')}); no time left to regenerate`)
    } else if (problems.length > 0) {
      console.warn(`[multi-agent] ${agentConfig.agentId} output failed checks (${problems.join('; ')}); regenerating once`)
      try {
        const retry = await generateOnce(`${userPrompt}\n\nYOUR PREVIOUS ANSWER FAILED THESE CHECKS — fix them and return the FULL set again:\n${problems.map(p => `- ${p}`).join('\n')}`)
        const first = questions
        if (retry.problems.length < problems.length || (retry.problems.length === problems.length && retry.questions.length > questions.length)) {
          ;({ questions, problems } = retry)
        }
        // Slot by slot, a question of the right type beats one of the wrong type or none.
        const other = questions === first ? retry.questions : first
        questions = Array.from({ length: Math.max(questions.length, other.length) }, (_, i) =>
          rightType(questions[i], i) || !rightType(other[i], i) ? questions[i] || other[i] : other[i])
        if (questions.some(rightType)) onUsable()
      } catch (retryErr) {
        console.warn(`[multi-agent] ${agentConfig.agentId} regeneration failed (${retryErr.message.split('\n')[0]}); keeping the first attempt`)
      }
    }

    // Rule 5: spread correct answers evenly across A–D (models favour A/B), using the per-slot plan
    // shared by all agents so the launched set is balanced whichever agent wins each slot.
    questions = balanceAnswerPositions(questions, Math.random, answerPositions)
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1)

    if (questions.length === 0) {
      console.error(`[multi-agent] ${agentConfig.agentId} parsed 0 questions`)
      return { ...agentMeta(agentConfig), questions: [], error: 'Failed to parse questions from AI response', elapsed }
    }

    // Never show a type the teacher did not ask for; the slot stays empty (null) instead.
    const wrongAt = questions.findIndex((q, i) => q && !rightType(q, i))
    if (wrongAt >= 0) {
      const got = TYPE_NAMES[questions[wrongAt].type] || questions[wrongAt].type
      const message = `The AI wrote ${got} instead of ${TYPE_NAMES[questionTypes[wrongAt]]}, so the question is not shown. Regenerate to try again.`
      console.warn(`[multi-agent] ${agentConfig.agentId}: ${message}`)
      questions = questions.map((q, i) => (rightType(q, i) ? q : null))
      if (!questions.some(Boolean)) return { ...agentMeta(agentConfig), questions: [], error: message, elapsed }
    }

    // Tag each question with agent metadata. IDs are tied to batch + agent + slot so they stay
    // unique even when agents finish in the same millisecond.
    const taggedQuestions = questions.map((q, i) => q && ({
      ...q,
      id: `${batchId}_${agentConfig.agentId}_${i}`,
      agent: agentConfig.agentId,
      efficiencyLevel: agentConfig.efficiencyLevel,
      agentLabel: agentConfig.label,
      generationBatchId: batchId
    }))

    console.log(`[multi-agent] ${agentConfig.agentId} generated ${taggedQuestions.filter(Boolean).length} question(s) successfully`)

    return { ...agentMeta(agentConfig), questions: taggedQuestions, error: null, elapsed }
  } catch (error) {
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(1)
    console.error(`[multi-agent] ${agentConfig.agentId} FAILED in ${elapsed}s:`, error.message)
    return { ...agentMeta(agentConfig), questions: [], error: error.message || 'Unknown error', elapsed }
  }
}

// Exponential backoff delays for rate-limit retries (3s, 8s, 20s) plus up to 1s of jitter so
// concurrently running agents don't retry in lock-step.
const RETRY_DELAYS = [3000, 8000, 20000]
// A 503 "high demand" is a momentary load spike that comes back in ~2s, not a quota limit, so it
// gets short waits. (With the long schedule above, three 503s alone added ~33s to a long paste.)
const BUSY_RETRY_DELAYS = [1500, 3000, 6000]
const isBusyError = (msg) => !!msg && !msg.includes('429') && /503|high demand|UNAVAILABLE/.test(msg)
// Delay before the evaluator's retry (overridable so tests don't wait).
const EVALUATOR_RETRY_MS = Number(process.env.EVALUATOR_RETRY_MS) || 3000

// Total time one agent may spend waiting between retries, so a long rate-limit wait can't push the
// request past the 5-minute HTTP timeout.
const MAX_RETRY_WAIT_MS = Number(process.env.MULTI_AGENT_MAX_RETRY_WAIT_MS) || 90000

// Wait at least the backoff step, or longer if the provider said when to retry ("retry in ~Ns").
export function retryDelayFor(errorMessage, baseMs) {
  const hints = [...String(errorMessage || '').matchAll(/retry in ~(\d+)s/g)].map(m => Number(m[1]) * 1000)
  const hint = hints.length ? Math.min(...hints) : 0
  return Math.max(baseMs, hint) + Math.floor(Math.random() * 1000)
}

// A provider timeout (slow model under load) gets ONE retry, but only while there is still time
// for it inside the 5-minute HTTP limit. Advanced — the longest, most reasoned answer — is the
// agent most likely to exceed the per-request timeout, so without this it was the one that failed.
const isTimeoutError = (msg) => /timed out/i.test(msg || '')
const TIMEOUT_RETRY_DEADLINE_MS = Number(process.env.MULTI_AGENT_TIMEOUT_RETRY_DEADLINE_MS) || 150000

async function runAgentWithRetry(agentConfig, transcript, cfg) {
  const { signal = null } = cfg
  const startedAt = Date.now()
  let result = await runSingleAgent(agentConfig, transcript, cfg)
  if (!signal?.aborted && !isRateLimitError(result.error) && isTimeoutError(result.error)) {
    if (Date.now() - startedAt < TIMEOUT_RETRY_DEADLINE_MS) {
      console.log(`[multi-agent] ${agentConfig.agentId} timed out, retrying once...`)
      result = await runSingleAgent(agentConfig, transcript, cfg)
    } else {
      console.warn(`[multi-agent] ${agentConfig.agentId} timed out with no time left to retry`)
    }
  }
  let waited = 0
  for (let retry = 0; retry < RETRY_DELAYS.length && !signal?.aborted && isRateLimitError(result.error); retry++) {
    const schedule = isBusyError(result.error) ? BUSY_RETRY_DELAYS : RETRY_DELAYS
    const delay = retryDelayFor(result.error, schedule[retry])
    if (waited + delay > MAX_RETRY_WAIT_MS) {
      console.warn(`[multi-agent] ${agentConfig.agentId} rate-limited; next wait ${delay}ms would exceed the ${MAX_RETRY_WAIT_MS}ms retry budget — giving up`)
      break
    }
    console.log(`[multi-agent] ${agentConfig.agentId} hit rate limit, retry ${retry + 1}/${RETRY_DELAYS.length} in ${delay}ms...`)
    await sleep(delay, signal)
    if (signal?.aborted) return { ...result, error: timeUpError().message }
    waited += delay
    result = await runSingleAgent(agentConfig, transcript, cfg)
  }
  return result
}

// Helper: determine question types for generation based on settings questionTypeMix
export function resolveQuestionTypes(numQuestions, questionTypeMix) {
  if (questionTypeMix) {
    const { MCQ = 0, TF = 0, MSQ = 0 } = questionTypeMix
    const mcqVal = Number(MCQ) || 0
    const tfVal = Number(TF) || 0
    const msqVal = Number(MSQ) || 0
    const total = mcqVal + tfVal + msqVal

    if (total > 0) {
      if (numQuestions === 1) {
        const r = Math.random() * total
        if (r < mcqVal) return ['MCQ']
        if (r < mcqVal + tfVal) return ['TF']
        return ['MSQ']
      }

      // Largest-remainder split: each type gets the whole part of its share, and the questions left
      // over go to the largest fractional parts (ties broken at random, so no type is favoured).
      // A type set to 0% never appears; a type set to 100% fills every slot.
      const shares = [['MCQ', mcqVal], ['TF', tfVal], ['MSQ', msqVal]]
        .map(([type, v]) => ({ type, exact: (Math.max(0, v) / total) * numQuestions, tie: Math.random() }))
      shares.forEach(s => { s.count = Math.floor(s.exact) })
      let left = numQuestions - shares.reduce((n, s) => n + s.count, 0)
      const byRemainder = shares.filter(s => s.exact > 0)
        .sort((a, b) => (b.exact - b.count) - (a.exact - a.count) || a.tie - b.tie)
      for (let i = 0; left > 0 && byRemainder.length > 0; i = (i + 1) % byRemainder.length, left--) byRemainder[i].count++

      const types = []
      for (const s of shares) for (let i = 0; i < s.count; i++) types.push(s.type)

      for (let i = types.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [types[i], types[j]] = [types[j], types[i]]
      }

      return types.slice(0, numQuestions)
    }
  }

  // Default: MCQ
  return Array(numQuestions).fill('MCQ')
}

// Approval rule 6: regenerate a slot once when Agent 4 rejects all of its candidates. Set
// MULTI_AGENT_REGENERATE_REJECTED=0 to turn it off. Not attempted after this much time, so the
// request stays inside the 5-minute limit.
const REGENERATE_REJECTED_SLOTS = process.env.MULTI_AGENT_REGENERATE_REJECTED !== '0'
const REGENERATE_DEADLINE_MS = Number(process.env.MULTI_AGENT_REGENERATE_DEADLINE_MS) || 120000

// Trim very long transcripts to avoid exhausting the provider's tokens-per-minute quota.
// Keeping it under ~7,500 words gives each agent ~10K tokens, well within limits.
const MAX_WORDS = 7500

/**
 * Main orchestrator: run the generator agents, then the evaluator.
 *
 * @param {string} transcript — The session transcript
 * @param {Object} cfg — Configuration:
 *   @param {number}   [cfg.numQuestions=1]    — Questions per agent (= configured count / slots)
 *   @param {string}   [cfg.difficulty='medium']
 *   @param {Object}   [cfg.questionTypeMix]   — { MCQ, TF, MSQ } percentages
 *   @param {string[]} [cfg.agents]            — Which agents to run: ['agent_1','agent_2','agent_3']
 *   @param {string}   [cfg.provider='auto']
 *   @param {string}   [cfg.secondProvider]    — optional second provider to use in parallel
 * @param {Object} [deps] — { callModel, budgets } injectable AI call and time limits (tests)
 * @returns {Promise<Object>} — { success, batchId, agentResults, evaluatorResults, errors, totalElapsed, ... }
 */
export async function generateMultiAgentQuestions(transcript, cfg = {}, deps = {}) {
  const {
    numQuestions = 1,
    difficulty = 'medium',
    questionTypeMix = null,
    agents: requestedAgents = ['agent_1', 'agent_2', 'agent_3'],
    provider = 'auto',
    secondProvider = null,
    previousQuestions = [] // question texts already asked in this room (rule 7: no repetition)
  } = cfg
  const callModel = deps.callModel || callProviders
  const providers = resolveProviders(provider, secondProvider)

  if (!transcript || transcript.trim().length === 0) {
    throw new Error('Transcript is required')
  }

  let trimmedTranscript = transcript.trim()
  const words = trimmedTranscript.split(/\s+/)
  const wordCount = words.length
  const truncated = wordCount > MAX_WORDS
  if (truncated) {
    // Keep the LAST N words (most recent content is usually most relevant)
    trimmedTranscript = words.slice(-MAX_WORDS).join(' ')
    console.log(`[multi-agent] Transcript trimmed from ${wordCount} to ${MAX_WORDS} words (kept most recent)`)
  }

  // Validate requested agents
  const validAgents = requestedAgents.filter(id => AGENTS[id])
  if (validAgents.length === 0) {
    throw new Error('No valid agents specified. Use: agent_1, agent_2, agent_3')
  }

  // Resolve question types once (same types for all agents for fair comparison)
  const questionTypes = resolveQuestionTypes(numQuestions, questionTypeMix)

  const envConcurrency = parseInt(process.env.MULTI_AGENT_CONCURRENCY, 10)
  const concurrency = Math.max(1, Math.min(validAgents.length, Number.isFinite(envConcurrency) ? envConcurrency : 3))

  console.log(`[multi-agent] Starting generation with ${validAgents.length} agent(s): ${validAgents.join(', ')} (providers=${providers.join('+') || 'none'}, concurrency=${concurrency})`)
  console.log(`[multi-agent] Config: ${numQuestions} question(s) per agent, difficulty=${difficulty}, types=${questionTypes.join(',')}, words=${wordCount}`)

  const startTime = Date.now()
  const agentResults = {}
  const errors = []
  const stats = { requests: 0, inputTokens: 0, outputTokens: 0 }

  // Generate a unique batch ID so all questions from this run can be linked
  const batchId = `batch_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`

  // One correct-answer position per MCQ slot, shared by every agent (rule 5).
  const answerPositions = planAnswerPositions(questionTypes)
  // Sequential mode exists to go easy on rate limits, so it is not held to the live-class budget.
  const budgets = concurrency === 1
    ? { generation: Infinity, total: Infinity, evaluatorMin: EVALUATOR_MIN_MS, quality: 0 }
    : { generation: GENERATION_BUDGET_MS, total: TOTAL_BUDGET_MS, evaluatorMin: EVALUATOR_MIN_MS, quality: minQualityMs(), ...deps.budgets }
  const runCfg = { difficulty, questionTypes, provider, providers, batchId, stats, callModel, previousQuestions, answerPositions }

  // Sequential mode keeps the inter-agent buffer to avoid consecutive-request TPM spikes.
  const INTER_AGENT_DELAY_MS = wordCount > 3000 ? 3000 : wordCount > 1000 ? 2000 : 1000
  // Concurrent mode staggers starts slightly so the provider doesn't see one simultaneous burst.
  const STAGGER_MS = 250

  // Run every agent (in parallel by default) with the given config; results in requested order.
  // At `deadline` the agents still running are stopped, provided some agent already has questions;
  // if none has, the run continues until the first one does.
  const runAllAgents = async (cfgForRun, deadline, stopRegardless = false) => {
    const controller = new AbortController()
    let usable = false
    let late = false
    const timer = deadline === Infinity ? null : setTimeout(() => {
      late = true
      if (usable || stopRegardless) controller.abort()
    }, Math.max(0, deadline - Date.now()))
    const onUsable = () => {
      usable = true
      if (late) controller.abort()
    }
    const results = new Array(validAgents.length)
    let next = 0
    const worker = async () => {
      while (next < validAgents.length) {
        const i = next++
        if (concurrency === 1 && i > 0) {
          console.log(`[multi-agent] Waiting ${INTER_AGENT_DELAY_MS}ms before next agent...`)
          await sleep(INTER_AGENT_DELAY_MS)
        } else if (concurrency > 1 && i > 0) {
          await sleep(STAGGER_MS * i, controller.signal)
        }
        results[i] = await runAgentWithRetry(AGENTS[validAgents[i]], trimmedTranscript, {
          ...cfgForRun,
          first: providers[i % providers.length], // split the agents between the providers
          signal: controller.signal,
          deadline,
          onUsable
        })
      }
    }
    await Promise.all(Array.from({ length: concurrency }, worker))
    clearTimeout(timer)
    return results
  }

  const results = await runAllAgents(runCfg, startTime + budgets.generation)

  // Insert in the requested order so the response shape is stable regardless of finish order.
  validAgents.forEach((agentId, i) => {
    agentResults[agentId] = results[i]
    if (results[i].error) errors.push({ agentId, error: results[i].error })
  })
  const firstGenerationMs = Date.now() - startTime
  const generationElapsed = (firstGenerationMs / 1000).toFixed(1)

  // --- 4th Agent: Evaluator ---
  // Run evaluation only when at least one generator succeeded and produced questions.
  const successfulResults = Object.values(agentResults).filter(r => r.questions.length > 0)
  let evaluatorResults = []
  let evaluatorMeta = { elapsed: '0.0', error: null, evaluatedCount: 0 }
  let regeneration = null

  if (successfulResults.length > 0) {
    if (concurrency === 1) {
      const evalDelayMs = wordCount > 3000 ? 3000 : 2000
      console.log(`[multi-agent] Waiting ${evalDelayMs}ms before evaluator agent...`)
      await sleep(evalDelayMs)
    }

    const evaluate = async (resultsToJudge, typesToJudge, { sameSetQuestions = [], minMs = budgets.evaluatorMin } = {}) => {
      let evaluatedBy = null
      const outcome = await evaluateCandidates({
        agentResults: resultsToJudge,
        questionTypes: typesToJudge,
        transcript: trimmedTranscript,
        previousQuestions, // only what was really asked in this room
        sameSetQuestions,  // chosen for other slots of this run
        difficulty, // the teacher's difficulty setting (approval rule 3 tie-break)
        // One retry on a transient rate-limit / high-demand error, so a momentary 503 doesn't
        // leave the teacher without recommendations.
        callModel: async (userPrompt) => {
          const budgetMs = Math.max(minMs, startTime + budgets.total - Date.now())
          const signal = budgetMs === Infinity ? null : AbortSignal.timeout(budgetMs)
          const candidateCount = Object.values(resultsToJudge).reduce((n, r) => n + r.questions.length, 0)
          const call = () => untilAborted(signal, callModel({
            userPrompt,
            systemInstruction: agentEvaluator.systemInstruction,
            provider,
            providers,
            first: fastestProvider(providers),
            hedgeAfterMs: EVALUATOR_HEDGE_MS,
            liteBackupAfterMs: signal ? EVALUATOR_LITE_BACKUP_MS : null,
            maxTokens: 800 + 250 * candidateCount,
            signal,
            temperature: 0.2,
            jsonMode: true,
            thinking: 'low', // scoring needs little deliberation; keeps Agent 4 fast
            isReadable: (text) => !!parseEvaluation(text),
          onAnswer: (source) => { evaluatedBy = describeSource(source) },
            stats
          }))
          // Up to 2 quick retries for a 503 spike; 1 retry (honouring the provider's wait) for a 429.
          for (let attempt = 0; ; attempt++) {
            try {
              return await call()
            } catch (err) {
              if (signal?.aborted) throw new Error('Agent 4 ran out of time')
              const busy = isBusyError(err.message)
              if (!isRateLimitError(err.message) || attempt >= (busy ? 2 : 1)) throw err
              const delay = busy
                ? BUSY_RETRY_DELAYS[attempt] + Math.floor(Math.random() * 500)
                : Math.min(retryDelayFor(err.message, EVALUATOR_RETRY_MS), MAX_RETRY_WAIT_MS)
              console.log(`[multi-agent] Evaluator ${busy ? 'got 503 (busy)' : 'hit rate limit'}, retry ${attempt + 1} in ${delay}ms...`)
              await sleep(delay, signal)
            }
          }
        }
      })
      if (!outcome.meta.error) outcome.results.forEach(r => { r.evaluatedBy = evaluatedBy })
      return outcome
    }

    const { results: evalResults, meta } = await evaluate(agentResults, questionTypes)
    evaluatorResults = evalResults
    evaluatorMeta = meta
    const evaluatorMs = Number(meta.elapsed) * 1000
    if (meta.error) console.warn(`[multi-agent] Evaluator unavailable: ${meta.error}`)
    console.log(`[multi-agent] Evaluator returned ${evaluatorResults.length} slot result(s) in ${meta.elapsed}s ` +
      `on ${meta.contextWords} words${meta.excerpted ? ' (relevant excerpts)' : ''} ` +
      `(${evaluatorResults.map(r => `${r.questionIndex}:${r.status}${r.recommendedAgentId ? '→' + r.recommendedAgentId : ''}`).join(', ')})`)

    // Regenerate only the given slots: new candidates from every agent, judged again by Agent 4,
    // then merged back into agentResults / evaluatorResults at the same slot positions.
    const regenerateSlots = async (slots) => {
      const t0 = Date.now()
      const slotTypes = slots.map(i => questionTypes[i])
      const approvedTexts = evaluatorResults
        .filter(r => r.status === 'recommended')
        .map(r => agentResults[r.recommendedAgentId]?.questions?.[r.questionIndex]?.question)
        .filter(Boolean)
      const rejectedTexts = slots.flatMap(i => validAgents.map(a => agentResults[a]?.questions?.[i]?.question)).filter(Boolean)
      const keptTexts = evaluatorResults
        .filter(r => r.status === 'recommended' && !slots.includes(r.questionIndex))
        .map(r => agentResults[r.recommendedAgentId]?.questions?.[r.questionIndex]?.question)
        .filter(Boolean)

      const sub = await runAllAgents({
        ...runCfg,
        questionTypes: slotTypes,
        answerPositions: slots.map(i => answerPositions[i]),
        batchId: `${batchId}_r`,
        // Avoid repeating approved questions AND the rejected ones.
        previousQuestions: [...previousQuestions, ...approvedTexts, ...rejectedTexts]
      }, startTime + budgets.total - evaluatorMs, true)
      const subResults = Object.fromEntries(validAgents.map((id, k) => [id, sub[k]]))
      const done = (recovered) => ({ slots: slots.map(i => i + 1), recovered, elapsed: ((Date.now() - t0) / 1000).toFixed(1) })
      if (!Object.values(subResults).some(r => r.questions.length > 0)) return done(0)

      const { results: subEval } = await evaluate(subResults, slotTypes, { sameSetQuestions: keptTexts, minMs: 0 })
      let recovered = 0
      // recommended > best-usable fallback for review > nothing usable
      const rank = (r) => r?.status === 'recommended' ? 3 : r?.status === 'needs_review' ? 2 : r?.status === 'no_good_candidate' ? 1 : 0
      for (const e of subEval) {
        if (e.status === 'unavailable') continue // keep the original candidates
        const slot = slots[e.questionIndex]
        const old = evaluatorResults.find(r => r.questionIndex === slot)
        // Keep the original candidates unless the regenerated ones are better.
        const better = rank(e) > rank(old) || (rank(e) >= 2 && rank(e) === rank(old) && (e.score ?? -1) > (old.score ?? -1))
        if (!better) {
          if (old && old.status !== 'recommended') {
            old.regenerated = true
            if (old.status === 'no_good_candidate') old.reasoning = 'Every candidate was rejected again after regenerating once (weak, inaccurate, repetitive or ambiguous). Edit a question or regenerate.'
          }
          continue
        }
        for (const a of validAgents) {
          const q = subResults[a]?.questions?.[e.questionIndex]
          if (q && agentResults[a]) agentResults[a].questions[slot] = q
        }
        const merged = {
          ...e,
          questionIndex: slot,
          regenerated: true,
          reasoning: e.status === 'no_good_candidate'
            ? 'Every candidate was rejected again after regenerating once (weak, inaccurate, repetitive or ambiguous). Edit a question or regenerate.'
            : rank(old) === 3
              ? `Chosen over the first set because it scored higher. ${e.reasoning}`
              : `Regenerated because no first candidate met the quality bar. ${e.reasoning}`
        }
        if (e.status === 'recommended') recovered++
        console.log(`[multi-agent] Slot ${slot + 1}: second set is better (score ${old?.score ?? 'none'} → ${e.score})`)
        const pos = evaluatorResults.findIndex(r => r.questionIndex === slot)
        if (pos >= 0) evaluatorResults[pos] = merged
        else evaluatorResults.push(merged)
        evaluatorResults.sort((x, y) => x.questionIndex - y.questionIndex)
      }
      console.log(`[multi-agent] Regeneration: ${recovered}/${slots.length} slot(s) improved in ${((Date.now() - t0) / 1000).toFixed(1)}s`)
      return done(recovered)
    }

    // Approval rule 6: a slot where Agent 4 rejected every candidate is regenerated ONCE — the
    // three agents write new questions for just those slots (told to avoid the approved and the
    // rejected ones) and Agent 4 judges them again. Skipped when time is short.
    // A slot offered only as a "best usable, needs review" fallback is regenerated too.
    const failedSlots = evaluatorResults.filter(r => r.status === 'no_good_candidate' || r.fallback).map(r => r.questionIndex)
    // Slots where no agent wrote a question of the requested type have no result at all yet.
    questionTypes.forEach((_, i) => { if (!evaluatorResults.some(r => r.questionIndex === i)) failedSlots.push(i) })
    // It costs about as long as the first round, so it only starts if that still fits.
    const roundMs = firstGenerationMs + evaluatorMs
    const fits = Date.now() + roundMs <= startTime + budgets.total
    // A quick run redoes every slot, not only the rejected ones, and keeps the better question.
    const spareTime = Date.now() - startTime < budgets.quality
    const slotsToRedo = spareTime ? questionTypes.map((_, i) => i) : failedSlots
    if (failedSlots.length > 0 && REGENERATE_REJECTED_SLOTS && !fits) {
      console.log(`[multi-agent] Not regenerating ${failedSlots.length} rejected slot(s): another ~${(roundMs / 1000).toFixed(0)}s would exceed the time budget`)
    } else if (failedSlots.length > 0 && REGENERATE_REJECTED_SLOTS && Date.now() - startTime < REGENERATE_DEADLINE_MS) {
      console.log(`[multi-agent] No candidate met the quality bar for slot(s) ${failedSlots.map(i => i + 1).join(', ')}; regenerating once`)
      regeneration = await regenerateSlots(slotsToRedo)
    } else if (spareTime && fits && !evaluatorMeta.error) {
      console.log(`[multi-agent] Done in ${((Date.now() - startTime) / 1000).toFixed(1)}s; using the spare time for a second set of questions`)
      regeneration = await regenerateSlots(slotsToRedo)
    }
  } else {
    console.warn('[multi-agent] Skipping evaluator — all generator agents failed.')
  }

  const totalElapsed = ((Date.now() - startTime) / 1000).toFixed(1)

  const totalQuestions = Object.values(agentResults).reduce((sum, r) => sum + r.questions.filter(Boolean).length, 0)
  console.log(`[multi-agent] Complete: ${totalQuestions} total question(s) from ${validAgents.length} agent(s) in ${totalElapsed}s ` +
    `(generation ${generationElapsed}s, evaluator ${evaluatorMeta.elapsed}s, requests=${stats.requests}, tokens in/out=${stats.inputTokens}/${stats.outputTokens})`)

  if (errors.length > 0) {
    console.warn(`[multi-agent] ${errors.length} agent(s) had errors:`, errors.map(e => `${e.agentId}: ${e.error}`).join('; '))
  }

  return {
    success: true,
    batchId,
    agentResults,
    evaluatorResults,
    evaluatorError: evaluatorMeta.error,
    regeneration, // null, or { slots, recovered, elapsed } when rejected slots were regenerated
    errors,
    totalElapsed,
    providers,
    timings: {
      generation: generationElapsed,
      evaluator: evaluatorMeta.elapsed,
      agents: Object.fromEntries(Object.entries(agentResults).map(([id, r]) => [id, r.elapsed])),
      concurrency
    },
    apiStats: stats,
    transcriptInfo: { wordCount, truncated, usedWords: truncated ? MAX_WORDS : wordCount }
  }
}

export default generateMultiAgentQuestions
