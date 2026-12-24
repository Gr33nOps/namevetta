import 'server-only'
/**
 * From ideas to names somebody can use (§12).
 *
 * A name is offered only when its exact .com has no registration *and* a full
 * Quick Check, plus the free company registers, found nobody else using it. A
 * `.dev`, or a `get` in front of the .com, does not rescue a taken name: the
 * person who owns the .com owns the name as far as customers are concerned.
 */
import { deadline, withDeadline } from '@/lib/abort'
import {
  CATEGORY_LABELS,
  GENERATED_NAME_COUNT,
  type Category,
} from '@/lib/core/scan'
import type { SourceId, SourceResult } from '@/lib/core/types'
import {
  compareCandidates,
  type Candidate,
  type ComparisonResult,
  type RankedCandidate,
} from '@/lib/compare/rank'
import { SOURCE_MANIFEST } from '@/lib/core/adapter'
import { isDatabaseConfigured } from '@/lib/db/client'
import { consumeProviderBudget } from '@/lib/db/quota'
import { classifyScanContext } from '@/lib/industry/enrich'
import { runScanToCompletion, runSource } from '@/lib/orchestrator/run'
import { normalize } from '@/lib/similarity/normalize'
import { checkCandidateDomain } from '@/lib/sources/domain'
import { sameFamily } from './dedupe'
import { generateNames, type GenerateNamesOutcome } from './namegen'

export interface ShortlistInput {
  category: Category
  description: string
  seed?: string
  includeSpecialized?: boolean
  signal?: AbortSignal
  onProgress?: (progress: ShortlistProgress) => void
  /** Explicit server diagnostic hook: why a name was turned down. */
  onReject?: (name: string, reason: string) => void
}

/** A name that has passed, sent while the rest are still being checked. */
export interface FoundName {
  name: string
  domain: string
  why?: string
}

export interface ShortlistProgress {
  checked: number
  accepted: number
  round: number
  message?: string
  found?: FoundName[]
}

export type ShortlistOutcome =
  | { status: 'ready'; ranked: ComparisonResult }
  | { status: 'partial'; ranked: ComparisonResult; message: string }
  | { status: 'incomplete'; message: string }

/** Rounds of fresh ideas before settling for what passed. */
const MAX_ROUNDS = 3
/** Fewer picks than this and the next round starts before they are checked. */
const THIN_SHORTLIST = 9
/** Full checks across the whole run. */
const MAX_FULL_CHECKS = 30
/** Names in full check at once. Each one asks some sixty sources one question. */
const PARALLEL_CHECKS = 6
/** Whole run, kept below the route's own limit so the last message gets out. */
const RUN_DEADLINE_MS = 90_000
const SCAN_TIMEOUT_MS = 9_000
/** .com lookups in flight. Verisign answers in well under a second. */
const PARALLEL_LOOKUPS = 16
const LOOKUP_TIMEOUT_MS = 5_000

const MIN_SCORE = 70
const MIN_COVERAGE = 50

/** Registers a Quick Check leaves out. Free, and where real companies are listed. */
const REGISTERS: readonly SourceId[] = [
  'wikidata',
  'gleif',
  'companies_house',
  'edgar',
  'fr_entreprises',
]

/**
 * Web searches the generator may use in a month.
 *
 * They come out of the same 900 as Deep Research, so the generator gets a slice
 * of its own and cannot leave Deep Research with nothing.
 */
const WEB_SLICE = 'tavily-names'
const WEB_SLICE_MONTHLY = 300

/**
 * Personal handles.
 *
 * Someone called @hearthlow on Flickr is not a rival brand. A name with one of
 * these taken is held back, and used only when fewer than four names came
 * through with nothing taken at all. A match anywhere else rules the name out.
 */
const MINOR_SOURCES: ReadonlySet<SourceId> = new Set<SourceId>([
  'about_me',
  'behance',
  'bitbucket',
  'bluesky',
  'codeberg',
  'dailymotion',
  'dribbble',
  'flickr',
  'gravatar',
  'hacker_news',
  'linktree',
  'patreon',
  'roblox',
  'soundcloud',
  'vimeo',
])
const MAX_MINOR = 2

/** Platforms inside the combined social check that a company would use itself. */
const COMPANY_PLATFORMS: ReadonlySet<string> = new Set(['LinkedIn'])

type Finding =
  | { kind: 'clear' }
  | { kind: 'minor'; places: string[] }
  | { kind: 'taken'; places: string[] }

/** What the check found out about who else uses this exact name. */
export function existingUse(results: readonly SourceResult[]): Finding {
  const places: string[] = []
  for (const result of results) {
    if (result.meta?.canonicalComState === 'registered') return { kind: 'taken', places: ['.com'] }
    for (const match of result.exactMatches) {
      if (result.source === 'social_check') {
        const platform = match.owner ?? 'Social'
        if (COMPANY_PLATFORMS.has(platform)) return { kind: 'taken', places: [platform] }
        places.push(platform)
      } else if (MINOR_SOURCES.has(result.source)) {
        places.push(SOURCE_MANIFEST[result.source].label)
      } else {
        return { kind: 'taken', places: [SOURCE_MANIFEST[result.source].label] }
      }
    }
  }
  if (places.length === 0) return { kind: 'clear' }
  return places.length <= MAX_MINOR ? { kind: 'minor', places } : { kind: 'taken', places }
}

interface Accepted extends Candidate {
  domain: NonNullable<RankedCandidate['domain']>
  why?: string
  takenOn: string[]
  /** Position in the judge's order, which settles ties. */
  order: number
}

/** Four checked names, or an honest account of falling short. Never padded. */
export async function generateShortlist(input: ShortlistInput): Promise<ShortlistOutcome> {
  const limit = deadline(RUN_DEADLINE_MS, input.signal)
  const { signal } = limit

  /** Every name already considered, so a new round brings new ideas. */
  const seen: string[] = []
  const clear: Accepted[] = []
  const held: Accepted[] = []
  let checked = 0
  let started = 0
  let failure: string | undefined

  const progress = (round: number, message?: string): void => {
    input.onProgress?.({
      checked,
      accepted: clear.length,
      round,
      ...(message === undefined ? {} : { message }),
      found: clear.map((entry) => ({
        name: entry.name,
        domain: entry.domain.name,
        ...(entry.why === undefined ? {} : { why: entry.why }),
      })),
    })
  }

  const rank = (entries: readonly Accepted[]): ComparisonResult => {
    const ranked = compareCandidates(entries)
    const details = new Map(entries.map((entry) => [entry.name, entry]))
    ranked.candidates = ranked.candidates
      .map((candidate) => {
        const entry = details.get(candidate.name)!
        return {
          ...candidate,
          domain: entry.domain,
          ...(entry.why === undefined ? {} : { why: entry.why }),
          ...(entry.takenOn.length === 0 ? {} : { takenOn: entry.takenOn }),
        }
      })
      // List position must agree with rank. Tied names keep the judge's order.
      .sort((a, b) => a.rank - b.rank || details.get(a.name)!.order - details.get(b.name)!.order)
    return ranked
  }

  const finish = (): ShortlistOutcome => {
    const chosen = [...clear, ...held].slice(0, GENERATED_NAME_COUNT)
    if (chosen.length === GENERATED_NAME_COUNT) return { status: 'ready', ranked: rank(chosen) }
    if (chosen.length > 0) {
      return {
        status: 'partial',
        ranked: rank(chosen),
        message: `${chosen.length === 1 ? 'Only one name' : `Only ${chosen.length} names`} passed every check this time. Try again for more.`,
      }
    }
    return {
      status: 'incomplete',
      message:
        failure ??
        'Every name we came up with was already in use somewhere. Try again, or add a detail to your description.',
    }
  }

  /** Keep only names whose exact .com has no registration. */
  async function withFreeCom(names: string[]): Promise<string[]> {
    const free = new Set<string>()
    const queue = [...names]
    await Promise.all(
      Array.from({ length: Math.min(PARALLEL_LOOKUPS, queue.length) }, async () => {
        for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
          if (signal.aborted) return
          const lookup = await withDeadline(LOOKUP_TIMEOUT_MS, signal, (lookupSignal) =>
            checkCandidateDomain(name!, lookupSignal),
          )
          // "Unknown" is not free. There are plenty of other names.
          if (lookup.state === 'no_registration') free.add(name)
        }
      }),
    )
    return names.filter((name) => free.has(name))
  }

  /** Whether an open-web search turns up a site already using the name. */
  async function usedOnTheWeb(name: string): Promise<boolean> {
    if (
      isDatabaseConfigured() &&
      !(await consumeProviderBudget(WEB_SLICE, WEB_SLICE_MONTHLY).catch(() => false))
    ) {
      return false
    }
    const context = {
      name,
      category: input.category,
      description: input.description,
      scanType: 'quick' as const,
    }
    const result = await runSource('web', context, classifyScanContext(context), signal)
    return result.exactMatches.length > 0
  }

  async function check(name: string, why: string | undefined, order: number): Promise<void> {
    const checkedAt = new Date().toISOString()
    const summary = await runScanToCompletion(
      {
        name,
        category: input.category,
        description: input.description,
        scanType: 'quick',
        ...(input.includeSpecialized === true ? { includeSpecialized: true } : {}),
      },
      {
        signal,
        overallTimeoutMs: SCAN_TIMEOUT_MS,
        extraSources: REGISTERS,
        focused: true,
        // One company already using it settles the matter.
        stopWhen: (results) => existingUse(results).kind === 'taken',
      },
    )
    if (signal.aborted) return
    const reject = (reason: string): void => input.onReject?.(name, reason)
    const use = existingUse(summary.results)
    if (use.kind === 'taken') return reject(`taken: ${use.places.join(', ')}`)
    if (summary.viability.caps.length > 0) return reject(summary.viability.caps[0]!.reason)
    if (summary.coverage < MIN_COVERAGE) {
      const silent = summary.results
        .filter((result) => result.status === 'unable_to_verify')
        .map((result) => `${result.source} ${result.error?.code ?? ''}`)
      return reject(`coverage ${summary.coverage}% (${silent.join(', ')})`)
    }
    if (summary.viability.score < MIN_SCORE) return reject(`score ${summary.viability.score}`)
    // Costs a credit, so it is asked last and only about names that passed.
    if (use.kind === 'clear' && (await usedOnTheWeb(name))) return reject('taken: the open web')
    if (signal.aborted) return

    const entry: Accepted = {
      name,
      summary,
      order,
      takenOn: use.kind === 'minor' ? use.places : [],
      domain: { name: `${normalize(name)}.com`, checkedAt, comState: 'no_registration' },
      ...(why === undefined ? {} : { why }),
    }
    ;(use.kind === 'clear' ? clear : held).push(entry)
  }

  async function run(): Promise<ShortlistOutcome> {
    /** The round being written ahead of time, if the current one looks thin. */
    let ahead: Promise<GenerateNamesOutcome> | undefined
    let current = 1

    const write = (round: number): Promise<GenerateNamesOutcome> => {
      // Rounds written ahead stay quiet until it is their turn.
      const say = (message: string): void => {
        if (round === current) progress(round, message)
      }
      return generateNames(
        CATEGORY_LABELS[input.category],
        input.description,
        input.seed,
        {
          exclude: [...seen],
          prepareCandidates: async (names) => {
            // Taken names are remembered too, or the next round repeats them.
            seen.push(...names)
            say(`Looking up ${names.length} .com domains.`)
            return withFreeCom(names)
          },
          signal,
          onStage: (stage) =>
            say(
              stage === 'explore'
                ? round === 1
                  ? 'Writing names in four different styles.'
                  : 'Writing a fresh set of names.'
                : 'Picking the strongest names with a free .com.',
            ),
        },
      )
    }

    for (let round = 1; round <= MAX_ROUNDS && !signal.aborted; round++) {
      current = round
      if (ahead !== undefined) progress(round, 'Going through more names.')
      const generated = await (ahead ?? write(round))
      ahead = undefined
      if (generated.status === 'unavailable') {
        failure = generated.reason
        if (generated.final === true) break
        continue
      }
      failure = undefined

      const queue = generated.names.filter(
        (name) => ![...clear, ...held].some((entry) => sameFamily(entry.name, name)),
      )
      const total = queue.length
      // About half of any shortlist turns out to be in use. When this one is too
      // short to survive that, write the next while it is being checked.
      if (total < THIN_SHORTLIST && round < MAX_ROUNDS) ahead = write(round + 1)
      progress(round, `Checking the best ${total} names for anyone already using them.`)

      await Promise.all(
        Array.from({ length: Math.min(PARALLEL_CHECKS, total) }, async () => {
          while (clear.length < GENERATED_NAME_COUNT && started < MAX_FULL_CHECKS && !signal.aborted) {
            const name = queue.shift()
            if (name === undefined) return
            const order = started++
            // One name failing must not lose the others.
            await check(name, generated.reasons[name], order).catch(() => undefined)
            checked++
            // Enough found: stop paying for checks nobody will see.
            if (clear.length >= GENERATED_NAME_COUNT) limit.abort()
            progress(round)
          }
        }),
      )
      if (clear.length >= GENERATED_NAME_COUNT || started >= MAX_FULL_CHECKS) break
      // A second round looks for names with nothing taken at all. After that,
      // four good names with a stray handle beat another half minute of waiting.
      if (round >= 2 && clear.length + held.length >= GENERATED_NAME_COUNT) break
    }
    return finish()
  }

  // A source that ignores its abort signal must not hold the answer back.
  const stopped = new Promise<ShortlistOutcome>((resolve) => {
    if (signal.aborted) resolve(finish())
    else signal.addEventListener('abort', () => resolve(finish()), { once: true })
  })
  try {
    return await Promise.race([run(), stopped])
  } finally {
    limit.clear()
  }
}
