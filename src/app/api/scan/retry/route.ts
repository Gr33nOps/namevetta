/**
 * Retry the sources that could not be verified, without spending a quota unit.
 *
 * A transient rate limit or a momentary upstream outage should not permanently
 * cap a report's coverage. One request carries every source to retry and counts
 * once: "try them again" on five failed sources used to spend five of the three
 * retries a report has.
 *
 * With a database the report is recomputed from the stored results, never from
 * what the browser sends, so nobody can write findings into a saved report.
 * Without one there is nothing stored, and the results on screen are used.
 */
import { z } from 'zod'
import { CategorySchema, ScanContextSchema, type ScanContext } from '@/lib/core/scan'
import { isVerified, SourceIdSchema, SourceResultSchema } from '@/lib/core/types'
import { storedScan } from '@/lib/db/history'
import { currentUser } from '@/lib/db/auth'
import { isDatabaseConfigured } from '@/lib/db/client'
import { identifySubject } from '@/lib/db/identity'
import { canRetrySource, completeScan, saveSourceResult } from '@/lib/db/scans'
import { classifyScanContext } from '@/lib/industry/enrich'
import { runSource } from '@/lib/orchestrator/run'
import { computeCoverage } from '@/lib/scoring/confidence'
import { computeViability } from '@/lib/scoring/viability'
import { weightsFor } from '@/lib/scoring/weights'
import { isActiveSource, sourcesFor } from '@/lib/core/adapter'
import type { SourceResult } from '@/lib/core/types'

export const maxDuration = 30
export const dynamic = 'force-dynamic'
const API_NO_STORE = 'no-store, no-transform'

function apiError(error: string, status: number): Response {
  return Response.json({ error }, { status, headers: { 'cache-control': API_NO_STORE } })
}

export function GET(): Response {
  return Response.json(
    { error: 'Use POST to retry a source.' },
    { status: 405, headers: { allow: 'POST, OPTIONS', 'cache-control': API_NO_STORE } },
  )
}

export function OPTIONS(): Response {
  return new Response(null, { status: 204, headers: { allow: 'POST, OPTIONS', 'cache-control': API_NO_STORE } })
}

const SOURCE_LIMIT = SourceIdSchema.options.length

const RetryRequestSchema = z.object({
  context: ScanContextSchema,
  results: z.array(SourceResultSchema).max(SOURCE_LIMIT),
  sources: z.array(SourceIdSchema).min(1).max(SOURCE_LIMIT),
  scanId: z.uuid().optional(),
})

export async function POST(req: Request): Promise<Response> {
  let body: unknown
  try {
    body = await req.json()
  } catch {
    return apiError('Request body must be JSON', 400)
  }

  const parsed = RetryRequestSchema.safeParse(body)
  if (!parsed.success) {
    return apiError(parsed.error.issues[0]?.message ?? 'Invalid request', 400)
  }
  const { scanId } = parsed.data
  const sources = [...new Set(parsed.data.sources)]
  let context: ScanContext = parsed.data.context
  let results: SourceResult[] = parsed.data.results
  const stored = isDatabaseConfigured()
  let reload: (() => Promise<SourceResult[] | undefined>) | undefined

  if (stored) {
    const user = await currentUser()
    if (user === undefined) {
      return apiError('Retrying needs an account. Sign in, or run the check again.', 401)
    }
    const subject = identifySubject(req.headers, user.id)
    const scan = subject === undefined || scanId === undefined ? undefined : await storedScan(subject, scanId)
    if (subject === undefined || scanId === undefined || scan === undefined) {
      return apiError('That report could not be found. Run the check again.', 404)
    }
    context = {
      name: scan.name,
      category: CategorySchema.catch('other').parse(scan.category),
      scanType: scan.scanType,
      ...(scan.includeSpecialized ? { includeSpecialized: true } : {}),
      ...(scan.description === undefined ? {} : { description: scan.description }),
    }
    results = readStored(scan.results)
    reload = async () => {
      const latest = await storedScan(subject, scanId)
      return latest === undefined ? undefined : readStored(latest.results)
    }

    const refused = refusal(context, results, sources)
    if (refused !== undefined) return apiError(refused, 400)
    if (!(await canRetrySource(subject, scanId))) {
      return apiError('This report has used all its retries. Run the check again for fresh results.', 429)
    }
  } else {
    const refused = refusal(context, results, sources)
    if (refused !== undefined) return apiError(refused, 400)
  }

  const classification = classifyScanContext(context)
  // `runSource` already enriches with industry relevance internally (the
  // orchestrator's normal path), so its output is used as-is.
  const retried = await Promise.all(
    sources.map((source) => runSource(source, context, classification, req.signal)),
  )

  if (stored && scanId !== undefined) {
    await Promise.all(retried.map((result) => saveSourceResult(scanId, result, true).catch(() => {})))
    // Another tab may have retried something else in the meantime.
    results = (await reload?.().catch(() => undefined)) ?? results
  }

  const fresh = new Map(retried.map((result) => [result.source, result]))
  const newResults = results.map((result) => fresh.get(result.source) ?? result)
  const viability = computeViability({ category: context.category, results: newResults })
  const coverage = computeCoverage({
    intended: sourcesFor(context.scanType).map((source) => source.id),
    results: new Map(newResults.map((result) => [result.source, result])),
    weights: weightsFor(context.category),
  })
  const summary = { results: newResults, viability, coverage }

  if (stored && scanId !== undefined) await completeScan(scanId, summary).catch(() => undefined)

  return Response.json({ summary }, { headers: { 'cache-control': API_NO_STORE } })
}

/** Rows written by an older version have to clear today's rules to be used. */
function readStored(rows: readonly unknown[]): SourceResult[] {
  return rows.flatMap((row) => {
    const parsed = SourceResultSchema.safeParse(row)
    return parsed.success && isActiveSource(parsed.data.source) ? [parsed.data] : []
  })
}

function refusal(
  context: ScanContext,
  results: readonly SourceResult[],
  sources: readonly string[],
): string | undefined {
  const intended = new Set<string>(sourcesFor(context.scanType).map((source) => source.id))
  if (sources.some((source) => !intended.has(source))) return 'That source is not part of this check.'
  const unverified = new Set<string>(
    results.filter((result) => !isVerified(result.status)).map((result) => result.source),
  )
  if (sources.some((source) => !unverified.has(source))) {
    return 'Only a source that could not be verified can be retried.'
  }
  return undefined
}
