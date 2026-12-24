import { afterEach, expect, it, vi } from 'vitest'
import { requestNames } from './client'

const brief = { category: 'saas' as const, description: 'a media tracker' }
const ranked = (count: number) => ({ candidates: Array.from({ length: count }, (_, i) => ({ name: `N${i}` })) })
const stream = (...events: unknown[]) =>
  vi.stubGlobal('fetch', vi.fn(async () => new Response(events.map((event) => (typeof event === 'string' ? event : JSON.stringify(event))).join('\n'))))
const request = (onProgress?: () => void) =>
  requestNames(brief, { signal: new AbortController().signal, ...(onProgress === undefined ? {} : { onProgress }) })

afterEach(() => vi.unstubAllGlobals())

it('reads progress and a final line without a newline', async () => {
  const onProgress = vi.fn()
  stream({ type: 'progress', checked: 1, found: [{ name: 'N0', domain: 'n0.com' }] }, { type: 'result', ranked: ranked(4) })
  expect((await request(onProgress)).status).toBe('ready')
  expect(onProgress).toHaveBeenCalledWith({ checked: 1, found: [{ name: 'N0', domain: 'n0.com' }] })
})

it('returns a partial shortlist instead of waiting for more', async () => {
  stream({ type: 'partial', ranked: ranked(2), message: 'Only 2 names passed.' })
  expect(await request()).toMatchObject({ status: 'partial', message: 'Only 2 names passed.' })
})

it('ends with an error when the stream stops early, is empty, or sends no names', async () => {
  stream({ type: 'generating' })
  expect(await request()).toMatchObject({ status: 'error', message: expect.stringContaining('connection ended') })
  stream({ type: 'result', ranked: ranked(0) })
  expect((await request()).status).toBe('error')
})

it('skips a corrupt line', async () => {
  stream('{"type":', { type: 'result', ranked: ranked(4) })
  expect((await request()).status).toBe('ready')
})

it('passes on the reason for a refusal', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'Daily limit reached.' }, { status: 429 })))
  expect(await request()).toEqual({ status: 'error', message: 'Daily limit reached.' })
})

it('says nothing when the caller cancelled', async () => {
  const outcome = await requestNames(brief, { signal: AbortSignal.abort() })
  expect(outcome).toEqual({ status: 'cancelled' })
})
