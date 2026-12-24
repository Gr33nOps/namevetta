import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { deadline, withDeadline } from './abort'
beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

it('aborts when the time is up', () => {
  const limit = deadline(1_000)
  vi.advanceTimersByTime(999)
  expect(limit.signal.aborted).toBe(false)
  vi.advanceTimersByTime(1)
  expect(limit.signal.aborted).toBe(true)
  expect(limit.signal.reason.name).toBe('TimeoutError')
})

it('follows any parent, including one that has already ended', () => {
  const parent = new AbortController()
  const limit = deadline(1_000, undefined, parent.signal)
  parent.abort('gone')
  expect(limit.signal.reason).toBe('gone')
  expect(deadline(1_000, AbortSignal.abort()).signal.aborted).toBe(true)
})

it('leaves no timer behind once the work is done', async () => {
  await expect(withDeadline(1_000, undefined, async () => 'ok')).resolves.toBe('ok')
  expect(vi.getTimerCount()).toBe(0)
})
