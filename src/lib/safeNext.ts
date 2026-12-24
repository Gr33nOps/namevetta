const DEFAULT_NEXT = '/history'
const ORIGIN = 'http://local.invalid'

/**
 * Where to go after signing in, if it is a page of this site.
 *
 * Resolved the way a browser would, not by looking at the first characters:
 * `/\evil.com` starts with a single slash and still leaves the site, because
 * browsers read a backslash as a forward one.
 */
export function safeNext(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('/')) return DEFAULT_NEXT
  try {
    const url = new URL(value, ORIGIN)
    if (url.origin !== ORIGIN) return DEFAULT_NEXT
    const path = `${url.pathname}${url.search}${url.hash}`
    // `/.//evil.com` stays on this origin and resolves to a path that would not.
    return path.startsWith('//') ? DEFAULT_NEXT : path
  } catch {
    return DEFAULT_NEXT
  }
}
