/**
 * Deno check.
 *
 * Third-party Deno modules, via the version index the deno.land/x CDN serves
 * for every published module. The registry API this used before was shut down,
 * which left every Deno check unanswered.
 *
 * Verified against two known-taken names and a known-free one.
 */
import { exactProbeAdapter } from '@/lib/sources/exact-probe'

export const denoAdapter = exactProbeAdapter({
  id: 'deno',
  label: 'Deno',
  probe: (n) => `https://cdn.deno.land/${encodeURIComponent(n)}/meta/versions.json`,
  page: (n) => `https://deno.land/x/${encodeURIComponent(n)}`,
  kind: 'deno module',
})
