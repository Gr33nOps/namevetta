import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.mock('./gemini', () => ({ geminiProvider: { complete: vi.fn() }, completeWithFastGemini: vi.fn() }))
vi.mock('./groq', () => ({ groqProvider: { complete: vi.fn() } }))
import { completeWithFastGemini, geminiProvider } from './gemini'
import { groqProvider } from './groq'
import { completeWithFallback, resetProviderCooldown } from './fallback'
import { LLMUnavailableError, type LLMRequest, type LLMResult } from './llm'

const request = { system: 's', user: 'u' }
const main = vi.mocked(geminiProvider.complete)
const fast = vi.mocked(completeWithFastGemini)
const groq = vi.mocked(groqProvider.complete)
const answer = (text: string): LLMResult => ({ text, model: text, promptTokens: 1, completionTokens: 1 })
const down = (reason: LLMUnavailableError['reason'] = 'provider_error') => new LLMUnavailableError(reason, 'down')
const hang = (seen?: (signal: AbortSignal) => void) => (r: LLMRequest) =>
  new Promise<LLMResult>((_, reject) => {
    seen?.(r.signal!)
    r.signal!.addEventListener('abort', () => reject(new Error('aborted')))
  })

beforeEach(() => {
  vi.resetAllMocks()
  resetProviderCooldown()
  vi.useFakeTimers()
})
afterEach(() => vi.useRealTimers())

it('keeps Gemini primary', async () => {
  main.mockResolvedValue(answer('main'))
  expect((await completeWithFallback(request)).text).toBe('main')
  expect(fast).not.toHaveBeenCalled()
  expect(groq).not.toHaveBeenCalled()
})

it('asks the next provider at once when one fails', async () => {
  main.mockRejectedValue(down())
  fast.mockRejectedValue(down())
  groq.mockResolvedValue(answer('groq'))
  expect((await completeWithFallback(request)).text).toBe('groq')
})

it('starts a backup beside a slow primary, takes the first answer and cancels the loser', async () => {
  let primarySignal: AbortSignal | undefined
  main.mockImplementation(hang((signal) => { primarySignal = signal }))
  fast.mockResolvedValue(answer('fast'))
  const pending = completeWithFallback(request)
  await vi.advanceTimersByTimeAsync(4_999)
  expect(fast).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect((await pending).text).toBe('fast')
  expect(primarySignal!.aborted).toBe(true)
})

it('leaves a failed primary alone for five minutes, then returns to it', async () => {
  main.mockRejectedValueOnce(down()).mockResolvedValue(answer('main'))
  fast.mockResolvedValue(answer('fast'))
  await completeWithFallback(request)
  expect((await completeWithFallback(request)).text).toBe('fast')
  expect(main).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(5 * 60_000 + 1)
  expect((await completeWithFallback(request)).text).toBe('main')
})

it('still tries a paused primary when both backups are down', async () => {
  main.mockRejectedValueOnce(down()).mockResolvedValue(answer('main'))
  fast.mockResolvedValueOnce(answer('fast')).mockRejectedValue(down())
  groq.mockRejectedValue(down())
  await completeWithFallback(request)
  expect((await completeWithFallback(request)).text).toBe('main')
})

it('reports a rate limit over other failures, because it says how long to wait', async () => {
  const limited = down('rate_limited')
  main.mockRejectedValue(down())
  fast.mockRejectedValue(down('no_api_key'))
  groq.mockRejectedValue(limited)
  await expect(completeWithFallback(request)).rejects.toBe(limited)
})

it('gives up when nobody ever answers', async () => {
  for (const provider of [main, fast, groq]) provider.mockImplementation(() => new Promise(() => {}))
  const pending = expect(completeWithFallback(request)).rejects.toMatchObject({ reason: 'timeout' })
  await vi.advanceTimersByTimeAsync(40_000)
  await pending
})

it('asks nobody after cancellation', async () => {
  await expect(completeWithFallback({ ...request, signal: AbortSignal.abort() })).rejects.toBeDefined()
  expect(main).not.toHaveBeenCalled()
})
