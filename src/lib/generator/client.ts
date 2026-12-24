/**
 * The browser's side of `/api/generate`.
 *
 * Every run ends in exactly one outcome, including the ways a stream can end
 * without saying so: a dropped connection, a proxy that closes early, a server
 * that never finishes. A caller that only handled the happy events used to
 * leave its spinner turning for good.
 */
import type { ComparisonResult } from '@/lib/compare/rank'
import { GENERATED_NAME_COUNT, type Category } from '@/lib/core/scan'

export interface FoundName {
  name: string
  domain: string
  why?: string
}

export interface NameProgress {
  checked: number
  message?: string
  found: FoundName[]
}

export type NameOutcome =
  | { status: 'ready'; ranked: ComparisonResult }
  | { status: 'partial'; ranked: ComparisonResult; message: string }
  | { status: 'error'; message: string }
  /** The caller cancelled. There is nothing to show. */
  | { status: 'cancelled' }

interface StreamEvent {
  type?: string
  ranked?: ComparisonResult
  message?: string
  checked?: number
  found?: FoundName[]
}

/** A little past the server's own limit, so its explanation arrives first. */
const CLIENT_TIMEOUT_MS = 125_000

function outcomeOf(event: StreamEvent): NameOutcome | undefined {
  if (event.type === 'error') {
    return { status: 'error', message: event.message ?? 'Name generation failed. Please try again.' }
  }
  if (event.type !== 'result' && event.type !== 'partial') return undefined
  const ranked = event.ranked
  if (ranked === undefined || ranked.candidates.length === 0) {
    return { status: 'error', message: 'No names passed the checks this time. Please try again.' }
  }
  if (event.type === 'result' && ranked.candidates.length === GENERATED_NAME_COUNT) {
    return { status: 'ready', ranked }
  }
  return {
    status: 'partial',
    ranked,
    message: event.message ?? 'Some names are ready. This run could not find all four.',
  }
}

export async function requestNames(
  brief: { category: Category; description: string; seed?: string | undefined },
  options: { signal: AbortSignal; onProgress?: (progress: NameProgress) => void },
): Promise<NameOutcome> {
  const controller = new AbortController()
  const cancel = (): void => controller.abort()
  options.signal.addEventListener('abort', cancel, { once: true })
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, CLIENT_TIMEOUT_MS)

  try {
    if (options.signal.aborted) return { status: 'cancelled' }
    const response = await fetch('/api/generate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(brief),
      signal: controller.signal,
    })
    if (!response.ok || response.body === null) {
      const body: { error?: string } = await response.json().catch(() => ({}))
      return { status: 'error', message: body.error ?? 'Name generation could not be started. Please try again.' }
    }

    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
    const read = (line: string): NameOutcome | undefined => {
      if (line.trim() === '') return undefined
      let event: StreamEvent
      try {
        event = JSON.parse(line) as StreamEvent
      } catch {
        return undefined
      }
      if (event.type === 'progress') {
        options.onProgress?.({
          checked: event.checked ?? 0,
          found: event.found ?? [],
          ...(event.message === undefined ? {} : { message: event.message }),
        })
      }
      return outcomeOf(event)
    }

    let buffer = ''
    for (;;) {
      const { done, value } = await reader.read()
      const lines = done ? [buffer] : (buffer + value).split('\n')
      buffer = done ? '' : (lines.pop() ?? '')
      for (const line of lines) {
        const outcome = read(line)
        if (outcome !== undefined) {
          void reader.cancel().catch(() => {})
          return outcome
        }
      }
      if (done) break
    }
    return { status: 'error', message: 'The connection ended before your names arrived. Please try again.' }
  } catch {
    if (options.signal.aborted) return { status: 'cancelled' }
    return {
      status: 'error',
      message: timedOut
        ? 'This run took too long. Please try again.'
        : 'The connection dropped. Check your connection and try again.',
    }
  } finally {
    clearTimeout(timer)
    options.signal.removeEventListener('abort', cancel)
  }
}
