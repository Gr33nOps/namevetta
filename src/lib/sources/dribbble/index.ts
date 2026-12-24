/**
 * Dribbble check.
 *
 * Designer portfolios. The profile page answers 404 for a free handle.
 *
 * The page is HTML, and Dribbble answers 404 for *every* profile when a request
 * asks for JSON, which is this client's default. Without the header below each
 * taken handle was reported as free.
 *
 * Verified against two known-taken names and a known-free one.
 */
import { exactProbeAdapter } from '@/lib/sources/exact-probe'

export const dribbbleAdapter = exactProbeAdapter({
  id: 'dribbble',
  label: 'Dribbble',
  probe: (n) => `https://dribbble.com/${encodeURIComponent(n)}`,
  page: (n) => `https://dribbble.com/${encodeURIComponent(n)}`,
  kind: 'designer profile',
  method: 'HEAD',
  headers: { accept: 'text/html' },
})
