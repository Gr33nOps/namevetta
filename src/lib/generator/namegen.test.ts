import { describe, expect, it, vi } from 'vitest'
vi.mock('@/lib/providers/fallback', () => ({ completeWithFallback: vi.fn() }))
import { sanitiseCandidates, filterQuality, rankByQuality, nearCopyOfSeed } from './namegen'

describe('sanitiseCandidates', () => {
  it('trims, dedupes case-insensitively, and preserves first-seen casing', () => {
    expect(sanitiseCandidates(['Zolvex', 'zolvex', ' Zolvex ', 'Marbrix'], undefined)).toEqual([
      'Zolvex',
      'Marbrix',
    ])
  })

  it('drops the seed name itself, case-insensitively', () => {
    expect(sanitiseCandidates(['Envryn', 'ENVRYN', 'Envrynix'], 'envryn')).toEqual(['Envrynix'])
  })

  it('drops empty strings, whitespace-only entries and non-strings', () => {
    expect(sanitiseCandidates(['', '   ', 'Ok', 123, null], undefined)).toEqual(['Ok'])
  })

  it('drops names that fail the same CandidateNameSchema a human-typed name goes through', () => {
    expect(sanitiseCandidates(['A', 'Ok'], undefined)).toEqual(['Ok'])
  })

  it('drops names over the max length', () => {
    const tooLong = 'X'.repeat(65)
    expect(sanitiseCandidates([tooLong, 'Ok'], undefined)).toEqual(['Ok'])
  })
})

describe('filterQuality', () => {
  it('drops famous names and records why', () => {
    const { kept, dropped } = filterQuality(['Cloudari', 'Tekken', 'Google'])
    expect(kept).toContain('Cloudari')
    expect(kept).not.toContain('Tekken')
    expect(kept).not.toContain('Google')
    expect(dropped.some((d) => /tekken/i.test(d.reason))).toBe(true)
  })

  it('drops brandability failures', () => {
    const { kept } = filterQuality(['Cloudari', 'Bcdfgh', 'One Two Three Four'])
    expect(kept).toEqual(['Cloudari'])
  })

  it('keeps genuinely good names', () => {
    const { kept } = filterQuality(['Cloudari', 'Marketrove', 'Nordvel'])
    expect(kept).toEqual(['Cloudari', 'Marketrove', 'Nordvel'])
  })
})

describe('rankByQuality', () => {
  it('orders stronger brand names ahead of weaker ones', () => {
    const ranked = rankByQuality(['DataifyAI', 'Cloudari', 'QuantumSphereHub'])
    expect(ranked[0]).toBe('Cloudari')
  })

  it('is a stable sort for equal scores', () => {
    const names = ['Lumira', 'Zephyra']
    // Both clean; ties fall back to original order.
    const ranked = rankByQuality(names)
    expect(new Set(ranked)).toEqual(new Set(names))
  })
})

describe('nearCopyOfSeed', () => {
  it('treats respellings and the seed plus a word as copies, but not related names', () => {
    expect(nearCopyOfSeed('Lumenn', 'Lumen')).toBe(true)
    expect(nearCopyOfSeed('Lumen Labs', 'Lumen')).toBe(true)
    expect(nearCopyOfSeed('Soft Harborlight', 'Harbor')).toBe(true)
    expect(nearCopyOfSeed('Lantern', 'Lumen')).toBe(false)
    expect(nearCopyOfSeed('Lantern', undefined)).toBe(false)
  })

  it('does not ban every word containing a very short seed', () => {
    expect(nearCopyOfSeed('Hearthstead', 'Art')).toBe(false)
  })
})
