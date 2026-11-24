/**
 * Database keep-alive.
 *
 * Supabase pauses a free-tier project after about a week with no database
 * traffic, and a paused project takes accounts, history, quotas and share
 * links down with it until someone restores it by hand. Quiet weeks are normal
 * for a side project, so this endpoint runs one tiny real query and is called
 * on a schedule from two places that do not depend on each other:
 *
 *  * a Vercel cron (`vercel.json`), once a day, and
 *  * a GitHub Actions workflow (`.github/workflows/supabase-keepalive.yml`),
 *    as a backup in case the Vercel cron is ever disabled or the project moves.
 *
 * The query is a head-only count on one indexed table: it returns no rows and
 * reads nothing anyone could use, so the endpoint is safe to leave public. That
 * is also what lets the GitHub workflow call it without holding a secret.
 */
import { isDatabaseConfigured, serviceClient } from '@/lib/db/client'

export const dynamic = 'force-dynamic'

const NO_STORE = 'no-store, no-transform'

export async function GET(): Promise<Response> {
  const headers = { 'cache-control': NO_STORE }

  if (!isDatabaseConfigured()) {
    return Response.json({ ok: false, database: 'not_configured' }, { status: 503, headers })
  }

  const startedAt = Date.now()
  try {
    const { error } = await serviceClient()
      .from('source_health')
      .select('source', { head: true, count: 'exact' })
      .limit(1)
    if (error !== null) {
      return Response.json({ ok: false, database: 'error' }, { status: 503, headers })
    }
  } catch {
    return Response.json({ ok: false, database: 'unreachable' }, { status: 503, headers })
  }

  return Response.json(
    { ok: true, database: 'reachable', ms: Date.now() - startedAt, at: new Date().toISOString() },
    { headers },
  )
}
