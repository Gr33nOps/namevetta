/**
 * Deadlines that always fire.
 *
 * `AbortSignal.any([parent, AbortSignal.timeout(ms)])` reads well and is not
 * safe: nothing holds on to the timer signal, so Node can garbage collect it
 * and the deadline silently never happens. A generation run hung for good that
 * way. This keeps an ordinary timer instead, which nothing can collect.
 */
export interface Deadline {
  signal: AbortSignal
  /** Stop the timer and detach from the parents. Call it when the work ends. */
  clear: () => void
  /** End it early, as if the time were up. */
  abort: () => void
}

export function deadline(ms: number, ...parents: (AbortSignal | undefined)[]): Deadline {
  const controller = new AbortController()
  const attached = parents.filter((parent) => parent !== undefined)
  const onParent = (event: Event): void => controller.abort((event.target as AbortSignal).reason)
  const timer = setTimeout(
    () => controller.abort(new DOMException('The operation timed out.', 'TimeoutError')),
    ms,
  )
  const clear = (): void => {
    clearTimeout(timer)
    for (const parent of attached) parent.removeEventListener('abort', onParent)
  }

  for (const parent of attached) {
    if (parent.aborted) controller.abort(parent.reason)
    else parent.addEventListener('abort', onParent, { once: true })
  }
  return { signal: controller.signal, clear, abort: () => controller.abort() }
}

/** Run `work` under a deadline and tidy up afterwards. */
export async function withDeadline<T>(
  ms: number,
  parent: AbortSignal | undefined,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const limit = deadline(ms, parent)
  try {
    return await work(limit.signal)
  } finally {
    limit.clear()
  }
}
