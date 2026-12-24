/**
 * X / Twitter check, through X's own public oEmbed endpoint.
 *
 * The profile page used to answer 404 for a handle nobody holds. X now serves
 * the same 200 application shell for every handle, so probing the page called
 * every name taken. oEmbed still answers the question it was built for: 200
 * with an embed document for a public account, 404 for anything else.
 *
 * Only a real embed document counts as taken, so another silent change to a
 * catch-all 200 resolves to unverified instead of a false conflict.
 *
 * Verified against two known-taken and two known-free handles.
 */
import { exactProbeAdapter } from '@/lib/sources/exact-probe'

export const xTwitterAdapter = exactProbeAdapter({
  id: 'x_twitter',
  label: 'X / Twitter',
  probe: (n) =>
    `https://publish.x.com/oembed?omit_script=1&url=${encodeURIComponent(`https://twitter.com/${n}`)}`,
  page: (n) => `https://x.com/${encodeURIComponent(n)}`,
  kind: 'social handle',
  decide: (status, body) => {
    if (status === 404) return false
    return status === 200 && /"provider_name"\s*:/.test(body) ? true : undefined
  },
})
