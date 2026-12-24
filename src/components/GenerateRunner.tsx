'use client'

import { useId, useRef } from 'react'
import { useSessionState } from '@/components/ResearchSession'
import { GeneratedNames } from '@/components/GeneratedNames'
import { CategorySelect } from '@/components/CategorySelect'
import { ResearchProgress } from '@/components/ResearchProgress'
import {
  GENERATE_DESCRIPTION_REQUIRED,
  GenerateRequestSchema,
  MAX_DESCRIPTION_LENGTH,
  MAX_NAME_LENGTH,
  MIN_GENERATE_DESCRIPTION_LENGTH,
  type Category,
} from '@/lib/core/scan'
import type { ComparisonResult } from '@/lib/compare/rank'
import { requestNames, type NameProgress } from '@/lib/generator/client'

type Phase =
  | { kind: 'setup' }
  | { kind: 'generating' }
  | { kind: 'done'; result: ComparisonResult; notice?: string }
  | { kind: 'error'; message: string }

const NO_PROGRESS: NameProgress = { checked: 0, found: [] }

export function GenerateRunner({
  guestGenerateLimit,
  userGenerateLimit,
}: {
  guestGenerateLimit: number
  userGenerateLimit: number
}) {
  const [description, setDescription] = useSessionState('generate:description', '')
  const [category, setCategory] = useSessionState<Category>('generate:category', 'other')
  const [seed, setSeed] = useSessionState('generate:seed', '')
  const [phase, setPhase] = useSessionState<Phase>('generate:phase', { kind: 'setup' })
  const [error, setError] = useSessionState<string | null>('generate:error', null)
  const descriptionRef = useRef<HTMLTextAreaElement>(null)
  const [requestRef] = useSessionState('generate:request', () => ({ current: null as AbortController | null }))
  const [progress, setProgress] = useSessionState<NameProgress>('generate:progress', NO_PROGRESS)
  const errorId = useId()

  const submit = async (event?: React.FormEvent): Promise<void> => {
    event?.preventDefault()
    if (requestRef.current && !requestRef.current.signal.aborted) return

    /*
      Validated before anything is sent, and before the loading state.

      A blank submit used to reach the API, spend a generation unit and then
      show "Coming up with ideas…" over a prompt with nothing in it. The same
      schema the route parses runs here first, so an empty form costs nothing
      and says why.
    */
    const parsed = GenerateRequestSchema.safeParse({
      category,
      description,
      seed: seed.trim() === '' ? undefined : seed,
    })
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? GENERATE_DESCRIPTION_REQUIRED)
      descriptionRef.current?.focus()
      return
    }
    setError(null)
    setProgress(NO_PROGRESS)
    setPhase({ kind: 'generating' })
    const controller = new AbortController()
    requestRef.current = controller

    const outcome = await requestNames(parsed.data, {
      signal: controller.signal,
      onProgress: (next) =>
        setProgress((current) => ({ ...next, message: next.message ?? current.message ?? '' })),
    })
    if (requestRef.current === controller) requestRef.current = null
    if (outcome.status === 'cancelled') return
    if (outcome.status === 'error') setPhase({ kind: 'error', message: outcome.message })
    else {
      setPhase({
        kind: 'done',
        result: outcome.ranked,
        ...(outcome.status === 'partial' ? { notice: outcome.message } : {}),
      })
    }
  }

  if (phase.kind === 'done') {
    return (
      <div className="mx-auto w-full max-w-4xl space-y-6">
        <h2 className="font-display text-center text-2xl font-semibold text-charcoal">
          {phase.notice ? 'Your checked names' : 'Four names to consider'}
        </h2>
        {phase.notice ? <div className="panel rounded-xl p-4 text-sm text-charcoal-2" role="status"><p>{phase.notice}</p><button type="button" className="btn-secondary mt-3 rounded-xl px-4 py-2" onClick={()=>void submit()}>Try for more names</button></div> : null}
        <GeneratedNames result={phase.result} category={category} />

        <div className="flex flex-wrap gap-3">
          {phase.notice ? null : (
            <button type="button" onClick={() => void submit()} className="btn-primary rounded-xl px-4 py-3 text-sm">
              Generate four more
            </button>
          )}
          <button
            type="button"
            onClick={() => setPhase({ kind: 'setup' })}
            className="btn-secondary rounded-xl px-4 py-3 text-sm"
          >
            Edit your brief
          </button>
        </div>
      </div>
    )
  }

  if (phase.kind === 'error') {
    return (
      <div role="alert" className="panel mx-auto max-w-3xl rounded-panel p-6 text-center sm:p-10">
        <h2 className="text-xl font-semibold text-danger">Couldn&rsquo;t generate names</h2>
        <p className="mt-2 text-sm text-danger/90">{phase.message}</p>
        <button
          type="button"
          onClick={() => void submit()}
          className="mt-4 btn-primary rounded-xl px-4 py-2 text-sm"
        >
          Try again
        </button>
        <button type="button" onClick={() => setPhase({ kind: 'setup' })} className="btn-secondary ml-3 mt-4 rounded-xl px-4 py-2 text-sm">Edit your brief</button>
      </div>
    )
  }

  if (phase.kind === 'generating') {
    const stage = progress.found.length > 0 || progress.checked > 0 ? 1 : 0
    return (
      <ResearchProgress
        title={stage === 0 ? 'Writing names for your brief' : 'Checking who already uses them'}
        detail="Only names with an unregistered .com go through to the full check. This usually takes 20 to 40 seconds."
        status={progress.message || 'Reading your brief.'}
      >
        <ol className="loading-stages mx-auto mt-7 grid max-w-md grid-cols-3 gap-2 text-xs text-charcoal-2" aria-label="Generation stages">
          {['Find ideas', 'Check names', 'Your shortlist'].map((label, index) => <li key={label} aria-current={index === stage ? 'step' : undefined} className={`border-t-2 pt-3 ${index <= stage ? 'border-accent text-accent-ink' : 'border-line'}`}>{label}</li>)}
        </ol>
        {progress.found.length === 0 ? null : (
          <ul className="mx-auto mt-6 grid max-w-xl gap-2 text-left sm:grid-cols-2" aria-label="Names that passed so far">
            {progress.found.map((entry) => (
              <li key={entry.name} className="rounded-xl border border-line bg-surface px-3.5 py-3">
                <span className="font-display block break-words font-semibold text-charcoal">{entry.name}</span>
                <span className="mt-0.5 block break-all font-mono text-[11px] text-ok">{entry.domain}</span>
              </li>
            ))}
          </ul>
        )}
        <button type="button" className="btn-secondary mt-6 rounded-xl px-4 py-2 text-sm" onClick={() => { requestRef.current?.abort(); setPhase({ kind: 'setup' }) }}>Back to your brief</button>
      </ResearchProgress>
    )
  }

  return (
    <form onSubmit={submit} noValidate className="mx-auto w-full max-w-3xl">
      <div className="panel glass-spotlight rounded-panel p-5 sm:p-7">
        <div>
          <label htmlFor="gen-description" className="mb-1.5 block text-sm font-medium">
            What are you naming?
          </label>
          <div>
            <textarea
              id="gen-description"
              aria-label="What are you naming?"
              ref={descriptionRef}
              value={description}
              onChange={(e) => {
                setDescription(e.target.value)
                // Clearing on edit rather than on the next submit: an error
                // still on screen while the user fixes the field reads as a
                // second, unrelated problem.
                if (error !== null) setError(null)
              }}
              required
              minLength={MIN_GENERATE_DESCRIPTION_LENGTH}
              maxLength={MAX_DESCRIPTION_LENGTH}
              aria-invalid={error !== null}
              aria-describedby={error === null ? undefined : errorId}
              rows={4}
              placeholder="Describe your idea, who it is for, and the feeling you want the name to have."
              className={`w-full min-w-0 resize-y field rounded-xl px-4 py-3 text-base leading-relaxed ${
                error === null ? '' : 'border-danger'
              }`}
            />
          </div>
          <p className="mt-2 text-xs text-faint">Include your audience, the feeling you want, and any languages or markets that matter.</p>
          {/*
            The message sits under the field it belongs to, not at the bottom
            of the form: `aria-describedby` points here, and a screen reader
            reaching the input should hear what is wrong with it.
          */}
          {error === null ? null : (
            <p id={errorId} role="alert" className="mt-1.5 text-xs text-danger">
              {error}
            </p>
          )}
        </div>

        <div className="mt-5">
          <CategorySelect value={category} onChange={setCategory} />
        </div>

        <div className="mt-4">
          <label htmlFor="gen-seed" className="mb-1.5 block text-sm font-medium">
            Starting point <span className="font-normal text-faint">(optional)</span>
          </label>
          <input
            id="gen-seed"
            value={seed}
            onChange={(e) => setSeed(e.target.value)}
            maxLength={MAX_NAME_LENGTH}
            placeholder="A name you like"
            className="w-full field rounded-xl px-3 py-2.5 text-base"
          />
        </div>
        <button type="submit" className="btn-primary mt-6 w-full gap-2 rounded-xl px-5 py-3.5 text-base">Generate ideas <span aria-hidden="true">→</span></button>
        <p className="mt-3 text-center text-xs leading-relaxed text-charcoal-2">Four names, each with an unregistered .com and no matching company, app or package found. Trademarks need a separate search.</p>
      </div>

      <p className="mt-4 text-center text-xs text-faint">
        One run includes ideas and checks. Daily limits: {guestGenerateLimit} as a guest, {userGenerateLimit} with an account.
      </p>
    </form>
  )
}
