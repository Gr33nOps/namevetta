import { beforeEach, expect, it, vi } from 'vitest'
const complete = vi.hoisted(() => vi.fn())
vi.mock('@/lib/providers/fallback', () => ({ completeWithFallback: complete }))
import { LLMUnavailableError } from '@/lib/providers/llm'
import { generateNames } from './namegen'

interface Row { id: number; name: string; style: string }
const reply = (value: unknown) => ({ text: JSON.stringify(value), model: 'test', promptTokens: 1, completionTokens: 1 })
const input = (request: { user: string }) => JSON.parse(request.user) as Record<string, unknown> & { candidates?: Row[] }
const inputs = () => complete.mock.calls.map(([request]) => input(request))
const explored = () => inputs().filter((entry) => entry.candidates === undefined)
const judged = () => inputs().flatMap((entry) => entry.candidates ?? []).map((row) => row.name)

/** Four explorations answered from `batches`, then a judge that likes everything. */
function healthy(batches: string[][], judge = (rows: Row[]): unknown => ({
  picks: rows.map(({ id, name }) => ({ id, grade: 'good', score: 90 - id, why: `About ${name}` })),
})) {
  let index = 0
  complete.mockImplementation(async (request) => {
    const { candidates } = input(request)
    return reply(candidates === undefined ? { world: ['crust'], names: batches[index++] ?? [] } : judge(candidates))
  })
}
const run = (options = {}, seed?: string) => generateNames('Bakery', 'a bakery', seed, options)

beforeEach(() => {
  complete.mockReset()
})

it('asks for four styles, drops famous and repeated names, and explains each pick', async () => {
  healthy([['Cedar Table', 'Google', 'Bcdfgh'], ['Cedar Tables', 'Copper Apron'], ['Sunday Crumb'], ['Orchard Oven']])
  const result = await run()
  expect(new Set(explored().map((entry) => entry.direction)).size).toBe(4)
  if (result.status !== 'ready') throw new Error('expected names')
  expect([...result.names].sort()).toEqual(['Cedar Table', 'Copper Apron', 'Orchard Oven', 'Sunday Crumb'])
  expect(result.reasons['Cedar Table']).toBe('About Cedar Table.')
})

it('looks up domains before anyone picks favourites', async () => {
  healthy([['Cedar Table', 'Copper Apron'], ['Sunday Crumb']])
  const result = await run({ prepareCandidates: async () => ['Copper Apron'] })
  expect(judged()).toEqual(['Copper Apron'])
  expect(result).toMatchObject({ status: 'ready', names: ['Copper Apron'] })
})

it('does not call the judge when every .com is registered', async () => {
  healthy([['Cedar Table']])
  expect(await run({ prepareCandidates: async () => [] })).toMatchObject({ status: 'unavailable' })
  expect(judged()).toEqual([])
})

it('drops names built from a feature word', async () => {
  healthy([['Premiere Tracker', 'Crescentlog', 'Plushdisk', 'Copper Apron']])
  await run()
  expect(judged()).toEqual(['Copper Apron'])
})

it('drops names too long to use', async () => {
  healthy([['Lighthousemurmur', 'Copper Apron']])
  await run()
  expect(judged()).toEqual(['Copper Apron'])
})

it('passes earlier names on and rejects them if they come back', async () => {
  healthy([['Cedar Table', 'Cedar Tables'], ['Copper Apron']])
  const result = await run({ exclude: ['Cedar Table'] })
  for (const entry of explored()) expect(entry.avoid).toContain('Cedar Table')
  expect(result).toMatchObject({ names: ['Copper Apron'] })
})

it('ignores ids the judge invented or repeated, weak grades and malformed rows', async () => {
  healthy([['Cedar Table', 'Copper Apron', 'Sunday Crumb']], () => ({
    picks: [
      { id: 40, grade: 'strong', score: 99, why: '' },
      { id: 0, grade: 'good', score: 80, why: '' },
      { id: 0, grade: 'good', score: 80, why: '' },
      { id: 1, grade: 'weak', score: 99, why: '' },
      { id: 'x' },
    ],
  }))
  expect(await run()).toMatchObject({ status: 'ready', names: ['Cedar Table'] })
})

it('puts a strong name above a higher-scored good one', async () => {
  healthy([['Cedar Table', 'Copper Apron']], () => ({
    picks: [{ id: 0, grade: 'good', score: 85, why: '' }, { id: 1, grade: 'strong', score: 80, why: '' }],
  }))
  expect(await run()).toMatchObject({ names: ['Copper Apron', 'Cedar Table'] })
})

it('does not lead with the same word part twice', async () => {
  healthy([['Wrenloaf', 'Crestloaf', 'Copper Apron']])
  expect(await run()).toMatchObject({ names: ['Wrenloaf', 'Copper Apron', 'Crestloaf'] })
})

it('takes dashes out of the reasons and drops overlong ones', async () => {
  healthy([['Cedar Table', 'Copper Apron']], () => ({
    picks: [{ id: 0, grade: 'good', score: 80, why: 'warm wood — a shared meal' }, { id: 1, grade: 'good', score: 70, why: 'x'.repeat(200) }],
  }))
  expect(await run()).toMatchObject({ reasons: { 'Cedar Table': 'Warm wood, a shared meal.' } })
})

it('works outwards from the seed and never offers a copy of it', async () => {
  healthy([['Lumenn', 'Lumenlight', 'Lantern Lane', 'Glowmark']])
  await run({}, 'Lumen')
  for (const entry of explored()) {
    expect(entry.seed).toBe('Lumen')
    expect(entry.direction).toContain('cannot have')
  }
  expect(judged()).toEqual(['Lantern Lane', 'Glowmark'])
})

it('carries on when some styles fail', async () => {
  let calls = 0
  complete.mockImplementation(async (request) => {
    if (input(request).candidates !== undefined) return reply({ picks: [{ id: 0, grade: 'good', score: 80, why: '' }] })
    if (++calls < 4) throw new LLMUnavailableError('provider_error', 'down')
    return reply({ names: ['Cedar Table'] })
  })
  expect(await run()).toMatchObject({ status: 'ready', names: ['Cedar Table'] })
})

it('does not wait for a style that never answers', async () => {
  vi.useFakeTimers()
  try {
    let calls = 0
    complete.mockImplementation((request) => {
      if (input(request).candidates !== undefined) return Promise.resolve(reply({ picks: [{ id: 0, grade: 'good', score: 80, why: '' }] }))
      return ++calls > 2 ? new Promise(() => {}) : Promise.resolve(reply({ names: [calls === 1 ? 'Cedar Table' : 'Copper Apron'] }))
    })
    const pending = run()
    await vi.advanceTimersByTimeAsync(5_000)
    expect((await pending).status).toBe('ready')
  } finally {
    vi.useRealTimers()
  }
})

it.each(['no_api_key', 'budget_exhausted', 'rate_limited', 'timeout'] as const)('explains %s and stops the run', async (reason) => {
  complete.mockRejectedValue(new LLMUnavailableError(reason, 'internal detail'))
  const result = await run()
  expect(result).toMatchObject({ status: 'unavailable', final: true })
  expect(JSON.stringify(result)).not.toContain('internal detail')
})

it('asks nobody after cancellation', async () => {
  expect((await run({ signal: AbortSignal.abort() })).status).toBe('unavailable')
  expect(complete).not.toHaveBeenCalled()
})
