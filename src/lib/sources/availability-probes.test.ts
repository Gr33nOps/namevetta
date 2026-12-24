/**
 * Four checks that used to answer wrongly, each in its own way: X called every
 * handle taken, Dribbble called every handle free, CocoaPods missed names that
 * differ only by a capital, and GitHub gave up when its token expired.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resetEnvCache } from '@/lib/env'
import { cocoapodsAdapter as cocoapods } from './cocoapods'
import { dribbbleAdapter as dribbble } from './dribbble'
import { githubAdapter as github } from './github'
import { xTwitterAdapter as xTwitter } from './x_twitter'

const ctx = { name: 'kestrelden', category: 'saas', scanType: 'quick' } as const
const deps = () => ({ signal: new AbortController().signal, log: () => {} })
const serve = (answer: (url: string, init: RequestInit) => Response) => {
  const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => answer(String(url), init ?? {}))
  vi.stubGlobal('fetch', fetcher)
  return fetcher
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  resetEnvCache()
})

describe('X', () => {
  it.each<[string, () => Response, string]>([
    ['a 404 as free', () => new Response('', { status: 404 }), 'no_conflict'],
    ['an embed as taken', () => Response.json({ provider_name: 'X' }), 'confirmed_conflict'],
    ['a page with no embed as unverified', () => new Response('<html></html>'), 'unable_to_verify'],
  ])('reads %s', async (_label, answer, status) => {
    serve(answer)
    expect((await xTwitter.run(ctx, deps())).status).toBe(status)
  })
})

it('asks Dribbble for a page, because it answers 404 to JSON for every handle', async () => {
  serve((_url, init) => new Response('', { status: new Headers(init.headers).get('accept') === 'text/html' ? 200 : 404 }))
  expect((await dribbble.run(ctx, deps())).status).toBe('confirmed_conflict')
})

it('finds a CocoaPod whose name differs only by its capital', async () => {
  serve((url) => new Response('{}', { status: url.includes('Kestrelden') ? 200 : 404 }))
  expect((await cocoapods.run(ctx, deps())).status).toBe('confirmed_conflict')
})

it('does not call a CocoaPod free when one spelling went unanswered', async () => {
  serve((url) => new Response('', { status: url.includes('Kestrelden') ? 403 : 404 }))
  expect((await cocoapods.run(ctx, deps())).status).toBe('unable_to_verify')
})

describe('GitHub with an expired token', () => {
  beforeEach(() => {
    vi.stubEnv('GITHUB_TOKEN', 'expired-token')
    resetEnvCache()
  })
  it('asks again without it', async () => {
    const fetcher = serve((url, init) => {
      if (new Headers(init.headers).has('authorization')) return new Response('{}', { status: 401 })
      return url.includes('/search/') ? Response.json({ total_count: 0, items: [] }) : new Response('{}', { status: 404 })
    })
    expect((await github.run(ctx, deps())).status).toBe('no_conflict')
    expect(fetcher.mock.calls.some(([, init]) => !new Headers(init?.headers).has('authorization'))).toBe(true)
  })
})
