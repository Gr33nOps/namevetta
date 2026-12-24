'use client'

import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import { SparklesIcon } from '@/components/vetta/Icons'
import { CATEGORY_LABELS, MAX_DESCRIPTION_LENGTH, type Category } from '@/lib/core/scan'
import { requestNames, type FoundName } from '@/lib/generator/client'

type Phase =
  | { kind: 'idle' }
  | { kind: 'running'; found: FoundName[]; message: string }
  | { kind: 'done'; found: FoundName[]; notice?: string }
  | { kind: 'error'; message: string }

const buttonClass =
  'rounded-full border border-line px-3 py-1 text-[11px] font-medium text-charcoal-2 transition-colors hover:border-accent-border hover:text-charcoal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent'

function Names({ found, category }: { found: FoundName[]; category: Category }) {
  return (
    <ul className="mt-3 grid gap-2 text-left sm:grid-cols-2">
      {found.map((entry) => (
        <li key={entry.name}>
          <Link
            href={`/n/${encodeURIComponent(entry.name)}?as=${category}`}
            className="press block h-full rounded-xl border border-line bg-surface px-3.5 py-3 transition-colors hover:border-accent-border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            <span className="font-display block break-words text-base font-semibold text-charcoal">{entry.name}</span>
            {entry.why === undefined ? null : (
              <span className="mt-0.5 block text-xs leading-relaxed text-charcoal-2">{entry.why}</span>
            )}
            <span className="mt-1.5 block break-all text-[11px] text-ok">
              <span className="font-mono">{entry.domain}</span> has no registration
            </span>
          </Link>
        </li>
      ))}
    </ul>
  )
}

/**
 * Alternatives to a name that is already taken.
 *
 * Asks the generator for names that carry the same meaning as the one typed,
 * and shows only those that came back clear of the same checks a search runs,
 * as each one passes.
 *
 * It is a button, not something that fires as you type: a run spends one
 * generation from the daily allowance.
 */
export function NameSuggestions({
  seed,
  category,
  description,
}: {
  seed: string
  category: Category
  description?: string
}) {
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })
  const request = useRef<AbortController | null>(null)

  useEffect(() => () => request.current?.abort(), [])

  const run = async (): Promise<void> => {
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    setPhase({ kind: 'running', found: [], message: 'Writing names with a similar meaning.' })

    const outcome = await requestNames(
      {
        category,
        seed,
        // With no description of their own, say plainly what the person wants:
        // the same idea under a free name.
        description: (
          description ??
          `A ${category === 'other' ? '' : `${CATEGORY_LABELS[category]} `}name close in meaning, imagery and feel to ${seed}, which is already taken`
        ).slice(0, MAX_DESCRIPTION_LENGTH),
      },
      {
        signal: controller.signal,
        onProgress: ({ found, message }) =>
          setPhase((current) => ({
            kind: 'running',
            found,
            message: message ?? (current.kind === 'running' ? current.message : ''),
          })),
      },
    )
    if (outcome.status === 'cancelled') return
    if (outcome.status === 'error') return setPhase({ kind: 'error', message: outcome.message })
    setPhase({
      kind: 'done',
      found: outcome.ranked.candidates.map((candidate) => ({
        name: candidate.name,
        domain: candidate.domain?.name ?? '',
        ...(candidate.why === undefined ? {} : { why: candidate.why }),
      })),
      ...(outcome.status === 'partial' ? { notice: outcome.message } : {}),
    })
  }

  if (phase.kind === 'idle') {
    return (
      <div className="mt-4 flex flex-wrap items-center gap-2 text-xs text-faint">
        <span aria-hidden="true">
          <SparklesIcon />
        </span>
        Name taken?
        <button type="button" onClick={() => void run()} className={buttonClass}>
          Suggest alternatives
        </button>
        <span>Uses one idea run.</span>
      </div>
    )
  }

  if (phase.kind === 'running') {
    return (
      <div className="mt-4">
        <p role="status" className="flex flex-wrap items-center gap-2 text-xs text-charcoal-2">
          <span
            aria-hidden="true"
            className="h-3 w-3 animate-spin rounded-full border-2 border-line-strong border-t-accent motion-reduce:animate-none"
          />
          {phase.message}
        </p>
        {phase.found.length === 0 ? null : <Names found={phase.found} category={category} />}
      </div>
    )
  }

  if (phase.kind === 'error') {
    return (
      <div className="mt-4 flex flex-wrap items-center gap-2 text-xs">
        <p role="alert" className="text-danger">
          {phase.message}
        </p>
        <button type="button" onClick={() => void run()} className={buttonClass}>
          Try again
        </button>
      </div>
    )
  }

  return (
    <div className="mt-4">
      <p className="flex items-center gap-2 text-xs text-faint">
        <span aria-hidden="true">
          <SparklesIcon />
        </span>
        {phase.notice ?? `Close to ${seed} in meaning. Open one for the full report.`}
      </p>
      <Names found={phase.found} category={category} />
      <button type="button" onClick={() => void run()} className={`${buttonClass} mt-3`}>
        Suggest more
      </button>
    </div>
  )
}
