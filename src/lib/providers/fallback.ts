import 'server-only'
import { deadline } from '@/lib/abort'
import { groqProvider } from './groq'
import { completeWithFastGemini, geminiProvider } from './gemini'
import type { LLMRequest, LLMResult } from './llm'
import { LLMUnavailableError } from './llm'

/**
 * Gemini first, with a backup already on its way when Gemini is slow.
 *
 * The providers used to be tried strictly in turn, so an overloaded Gemini cost
 * its whole timeout, plus a retry, before anything else was asked. That was
 * most of the time a naming run took. Now each provider gets a short head start
 * over the next one, a failure starts the next one at once, and the first
 * answer wins.
 */
const HEAD_START_MS = 5_000

/** Longest one request may take across every provider. */
const OVERALL_MS = 40_000

/**
 * How long the main model is left alone after it fails or loses the race.
 *
 * Without this every stage of a run, and every run after it, would spend the
 * same head start rediscovering the same outage.
 */
const PRIMARY_COOLDOWN_MS = 5 * 60_000
let primaryPausedUntil = 0

/** Test seam: forget a recorded outage. */
export function resetProviderCooldown(): void {
  primaryPausedUntil = 0
}

/** The error worth reporting when nobody answered. */
function mostUseful(errors: readonly unknown[]): unknown {
  const reasons = errors.filter((error) => error instanceof LLMUnavailableError)
  return (
    // A rate limit carries a wait time, so it is the one a caller can act on.
    reasons.find((error) => error.reason === 'rate_limited') ??
    reasons.find((error) => !['no_api_key', 'budget_exhausted'].includes(error.reason)) ??
    reasons.find((error) => error.reason === 'budget_exhausted') ??
    errors[0]
  )
}

export async function completeWithFallback(request: LLMRequest): Promise<LLMResult> {
  request.signal?.throwIfAborted()

  const race = deadline(OVERALL_MS, request.signal)
  const raced: LLMRequest = { ...request, signal: race.signal }

  const primary = {
    main: true,
    run: () => geminiProvider.complete(raced),
  }
  const backups = [
    { main: false, run: () => completeWithFastGemini(raced) },
    { main: false, run: () => groqProvider.complete(raced) },
  ]
  // A paused primary goes to the back rather than away, so it can still answer
  // when both backups are down.
  const queue =
    Date.now() < primaryPausedUntil ? [...backups, primary] : [primary, ...backups]

  return new Promise<LLMResult>((resolve, reject) => {
    const errors: unknown[] = []
    let next = 0
    let running = 0
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined

    const finish = (done: () => void): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      race.signal.removeEventListener('abort', onAbort)
      done()
      race.clear()
      race.abort()
    }
    const onAbort = (): void =>
      finish(() =>
        reject(
          request.signal?.aborted === true
            ? request.signal.reason
            : new LLMUnavailableError('timeout', 'No AI service answered in time.'),
        ),
      )

    const start = (): void => {
      clearTimeout(timer)
      const attempt = queue[next++]
      if (attempt === undefined || settled) return
      running++
      if (next < queue.length) timer = setTimeout(start, HEAD_START_MS)
      attempt.run().then(
        (result) =>
          finish(() => {
            if (attempt.main) primaryPausedUntil = 0
            else if (queue[0] === primary) primaryPausedUntil = Date.now() + PRIMARY_COOLDOWN_MS
            resolve(result)
          }),
        (error: unknown) => {
          running--
          errors.push(error)
          if (settled) return
          if (next < queue.length) start()
          else if (running === 0) finish(() => reject(mostUseful(errors)))
        },
      )
    }

    race.signal.addEventListener('abort', onAbort, { once: true })
    start()
  })
}
