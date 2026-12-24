import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('./namegen', () => ({ generateNames: vi.fn() }))
vi.mock('@/lib/sources/domain', () => ({ checkCandidateDomain: vi.fn() }))
vi.mock('@/lib/orchestrator/run', () => ({ runScanToCompletion: vi.fn(), runSource: vi.fn() }))
vi.mock('@/lib/db/client', () => ({ isDatabaseConfigured: () => false }))
import type { SourceId, SourceResult } from '@/lib/core/types'
import { runScanToCompletion, runSource } from '@/lib/orchestrator/run'
import { checkCandidateDomain } from '@/lib/sources/domain'
import { generateNames } from './namegen'
import { existingUse, generateShortlist, type ShortlistProgress } from './shortlist'

const names = ['Cedar Table', 'Willow Pantry', 'Sunday Crumb', 'Copper Apron', 'Orchard Oven', 'Maple Kiln']
const generate = vi.mocked(generateNames)
const lookup = vi.mocked(checkCandidateDomain)
const scan = vi.mocked(runScanToCompletion)
const web = vi.mocked(runSource)
type Summary = Awaited<ReturnType<typeof runScanToCompletion>>

function result(source: SourceId, owner?: string): SourceResult {
  return {
    source,
    exactMatches: owner === undefined ? [] : [{ owner }],
  } as unknown as SourceResult
}
function summary(over: { results?: SourceResult[]; score?: number; coverage?: number; caps?: unknown[] } = {}): Summary {
  return {
    results: over.results ?? [result('github')],
    viability: { score: over.score ?? 90, rawScore: 90, caps: over.caps ?? [], groups: [], conflicts: [], scoringVersion: 1 },
    coverage: over.coverage ?? 80,
  } as unknown as Summary
}
/** Offers each batch in turn, running the caller's .com check as the real one does. */
function offer(...batches: string[][]) {
  let round = 0
  generate.mockImplementation(async (_category, _description, _seed, options) => {
    const batch = batches[round++] ?? []
    const open = await options!.prepareCandidates!(batch)
    if (open.length === 0) return { status: 'unavailable', reason: 'None were free.' }
    return { status: 'ready', names: open, reasons: Object.fromEntries(open.map((name) => [name, `Why ${name}.`])) }
  })
}
const run = (extra = {}) => generateShortlist({ category: 'saas', description: 'a media tracker', ...extra })
const checkedNames = () => scan.mock.calls.map(([context]) => context.name)

beforeEach(() => {
  vi.resetAllMocks()
  offer(names)
  lookup.mockResolvedValue({ domain: '', state: 'no_registration', note: '' })
  scan.mockResolvedValue(summary())
  web.mockResolvedValue(result('web'))
})

it('returns four names with their .com and the reason for each', async () => {
  const outcome = await run()
  if (outcome.status !== 'ready') throw new Error('expected four names')
  expect(outcome.ranked.candidates).toHaveLength(4)
  expect(outcome.ranked.candidates[0]).toMatchObject({
    name: 'Cedar Table',
    why: 'Why Cedar Table.',
    domain: { name: 'cedartable.com', comState: 'no_registration' },
  })
  expect(outcome.ranked.candidates[0]!.takenOn).toBeUndefined()
})

it.each(['registered', 'unknown'] as const)('never researches a name whose .com is %s', async (state) => {
  lookup.mockImplementation(async (name) => ({ domain: '', state: name === 'Cedar Table' ? state : 'no_registration', note: '' }))
  await run()
  expect(checkedNames()).not.toContain('Cedar Table')
})

it.each<[string, Summary]>([
  ['an exact match on a package registry', summary({ results: [result('npm', 'someone')] })],
  ['a capped score', summary({ caps: [{ reason: 'Exact conflict', maximum: 35 }] })],
  ['thin coverage', summary({ coverage: 49 })],
  ['a low score', summary({ score: 69 })],
])('turns a name down for %s', async (_label, bad) => {
  scan.mockImplementation(async (context) => (context.name === 'Cedar Table' ? bad : summary()))
  const rejected: string[] = []
  const outcome = await run({ onReject: (name: string) => rejected.push(name) })
  expect(outcome.status).toBe('ready')
  expect(rejected).toEqual(['Cedar Table'])
})

it('turns a name down when a web search finds somebody using it', async () => {
  web.mockImplementation(async (_id, context) => result('web', context.name === 'Cedar Table' ? 'cedartable.net' : undefined))
  const outcome = await run()
  expect(outcome.status === 'ready' && outcome.ranked.candidates.map((c) => c.name)).not.toContain('Cedar Table')
})

it('writes a fresh round when the first falls short, without repeating names', async () => {
  offer(names.slice(0, 2), names.slice(2))
  expect((await run()).status).toBe('ready')
  expect(generate.mock.calls[1]![3]!.exclude).toEqual(names.slice(0, 2))
})

it('uses a name with a stray personal handle only to make up the numbers, and says so', async () => {
  offer(names.slice(0, 4), [], [])
  scan.mockImplementation(async (context) =>
    summary({ results: [result('flickr', context.name === 'Cedar Table' ? 'someone' : undefined)] }),
  )
  const outcome = await run()
  if (outcome.status !== 'ready') throw new Error('expected four names')
  expect(outcome.ranked.candidates.find((c) => c.name === 'Cedar Table')!.takenOn).toEqual(['Flickr'])
})

it('returns what passed when it cannot find four, and never pads', async () => {
  offer(['Cedar Table'])
  const outcome = await run()
  expect(outcome).toMatchObject({ status: 'partial', message: expect.stringContaining('Only one name') })
})

it('writes the next round while a thin shortlist is still being checked', async () => {
  offer(names.slice(0, 2), names.slice(2))
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  scan.mockImplementation(async () => { await gate; return summary() })
  const pending = run()
  await vi.waitFor(() => expect(generate).toHaveBeenCalledTimes(2))
  expect(checkedNames()).toEqual(names.slice(0, 2))
  release()
  expect((await pending).status).toBe('ready')
})

it('stops at once when the naming service is out', async () => {
  generate.mockResolvedValue({ status: 'unavailable', final: true, reason: 'Out of allowance.' })
  expect(await run()).toEqual({ status: 'incomplete', message: 'Out of allowance.' })
  expect(generate).toHaveBeenCalledTimes(1)
})

it('survives one check crashing', async () => {
  scan.mockImplementationOnce(async () => { throw new Error('boom') })
  expect((await run()).status).toBe('ready')
})

it('streams each name as it passes', async () => {
  const seen: ShortlistProgress[] = []
  await run({ onProgress: (progress: ShortlistProgress) => seen.push(progress) })
  expect(seen.at(-1)!.found!.length).toBeGreaterThanOrEqual(3)
  expect(seen.at(-1)!.found![0]).toMatchObject({ domain: expect.stringMatching(/\.com$/), why: expect.any(String) })
})

it('returns within its deadline even if a check never settles', async () => {
  vi.useFakeTimers()
  try {
    scan.mockImplementation(() => new Promise(() => {}))
    const pending = run()
    await vi.advanceTimersByTimeAsync(90_000)
    expect((await pending).status).toBe('incomplete')
  } finally {
    vi.useRealTimers()
  }
})

describe('existingUse', () => {
  it('treats a LinkedIn page as taken and one other handle as minor', () => {
    expect(existingUse([result('social_check', 'LinkedIn')]).kind).toBe('taken')
    expect(existingUse([result('social_check', 'TikTok')])).toEqual({ kind: 'minor', places: ['TikTok'] })
  })
  it('treats three stray handles as taken', () => {
    expect(existingUse([result('flickr', 'a'), result('vimeo', 'b'), result('patreon', 'c')]).kind).toBe('taken')
  })
  it('is clear when nothing matched', () => expect(existingUse([result('npm')])).toEqual({ kind: 'clear' }))
})
