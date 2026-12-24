import { beforeEach, expect, it, vi } from 'vitest'
import type { SourceAdapter } from '@/lib/core/adapter'
import type { SourceId } from '@/lib/core/types'
import { buildResult } from '@/lib/sources/result'

const registry = vi.hoisted(() => ({ adapters: {} as Partial<Record<SourceId, SourceAdapter>> }))
const recordOutcome = vi.hoisted(() => vi.fn())
vi.mock('./registry', () => ({ ADAPTERS: registry.adapters, adapterFor: (id: SourceId) => registry.adapters[id] }))
vi.mock('@/lib/sources/health', async (original) => ({ ...(await original<object>()), recordOutcome }))
import { runScanToCompletion } from './run'

beforeEach(() => {
  recordOutcome.mockReset()
})

it('stops early, cancels the rest and does not blame them for it', async () => {
  let cancelled = false
  registry.adapters.npm = { id: 'npm', run: async () => buildResult({ source: 'npm', status: 'no_conflict' }) }
  registry.adapters.pypi = {
    id: 'pypi',
    run: (_ctx, deps) =>
      new Promise((_, reject) =>
        deps.signal.addEventListener('abort', () => {
          cancelled = true
          reject(new Error('aborted'))
        }),
      ),
  }
  const summary = await runScanToCompletion(
    { name: 'Envryn', category: 'saas', scanType: 'quick' },
    { stopWhen: (results) => results.some((result) => result.source === 'npm') },
  )
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(summary.results.some((result) => result.source === 'pypi')).toBe(false)
  expect(cancelled).toBe(true)
  expect(recordOutcome).toHaveBeenCalledWith('npm', 'success')
  expect(recordOutcome.mock.calls.filter(([id]) => id === 'pypi')).toEqual([])
})

it('holds a source that ignores its signal to the overall limit', async () => {
  registry.adapters.npm = { id: 'npm', run: () => new Promise(() => {}) }
  const started = Date.now()
  const summary = await runScanToCompletion(
    { name: 'Envryn', category: 'saas', scanType: 'quick' },
    { overallTimeoutMs: 50 },
  )
  expect(Date.now() - started).toBeLessThan(2_000)
  expect(summary.results.find((result) => result.source === 'npm')?.error?.code).toBe('TIMEOUT')
})
