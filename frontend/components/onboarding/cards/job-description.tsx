'use client'

import { useEffect, useState } from 'react'
import { Lock } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { copilotApi, isCopilotApiErrorStatus, type CopilotProposalDetail, type CopilotProposalSummary } from '@/lib/api-copilot'
import type { OnboardingCopy } from '@/lib/onboarding/copy'
import {
  canUntick,
  excludedKeysFor,
  itemLine,
  leftOutCount,
  readJobDescription,
  sectionsOf,
  signOutcomeOf,
  toggleUnticked,
  type JobDescription,
  type JobDescriptionItem,
} from '@/lib/onboarding/job-description'
import { CardReceipt } from './card-receipt'

type Standing =
  | { kind: 'pending' }
  | { kind: 'signing' }
  | { kind: 'signed'; unticked: number }
  | { kind: 'dismissed' }
  | { kind: 'stale'; message: string }
  | { kind: 'failed'; message: string }

const standingOf = (proposal: CopilotProposalSummary, detail: CopilotProposalDetail | null, copy: OnboardingCopy): Standing => {
  const status = detail?.status ?? proposal.status
  if (status === 'applied') return { kind: 'signed', unticked: leftOutCount(detail?.appliedRef) }
  if (status === 'dismissed') return { kind: 'dismissed' }
  if (status === 'stale' || (status === 'pending' && detail && !detail.currentVersionMatches)) return { kind: 'stale', message: copy.jdStale }
  if (status === 'failed') return { kind: 'failed', message: copy.jdFailed }
  return { kind: 'pending' }
}

function ItemRow({ item, description, unticked, disabled, copy, onToggle }: {
  item: JobDescriptionItem
  description: JobDescription
  unticked: boolean
  disabled: boolean
  copy: OnboardingCopy
  onToggle: () => void
}) {
  const [exactOpen, setExactOpen] = useState(false)
  const line = itemLine(item, description, copy)
  const kindLabel = copy.jdKinds[item.kind]
  const tickable = canUntick(item)
  const notes = [
    item.nameTaken ? copy.jdNameTaken : null,
    item.kind === 'hand_off' ? (item.handOffTested ? copy.jdHandOffTested : copy.jdHandOffUntested) : item.origin === 'assumed' ? copy.jdAssumed : null,
    item.kind === 'hand_off' && !description.routineDrafted ? copy.jdNoRoutine : null,
  ].filter((note): note is string => note !== null)
  return (
    <li className="flex gap-3" data-item-key={item.itemKey} data-item-kind={item.kind}>
      {tickable ? (
        <input
          type="checkbox"
          className="mt-1 size-4 shrink-0 accent-[var(--color-primary)]"
          checked={!unticked}
          disabled={disabled}
          aria-label={copy.jdInclude(line)}
          onChange={onToggle}
        />
      ) : (
        <span className="mt-1 flex size-4 shrink-0 items-center justify-center text-muted-foreground" aria-hidden>{item.lifecycle === 'fixed' ? <Lock className="size-3" /> : null}</span>
      )}
      <div className={`min-w-0 space-y-0.5 ${unticked || item.nameTaken ? 'text-muted-foreground line-through decoration-muted-foreground/60' : ''}`}>
        <p className="text-xs text-muted-foreground no-underline">{kindLabel}{item.lifecycle === 'fixed' && item.kind !== 'hand_off' ? ` · ${copy.jdAlwaysOn}` : ''}</p>
        <p className="break-words text-sm">{line === kindLabel ? '' : line}</p>
        {notes.length > 0 ? <p className="text-xs text-muted-foreground no-underline">{notes.join(' · ')}</p> : null}
        {item.exactText ? (
          <div className="no-underline">
            <button type="button" className="text-xs text-muted-foreground underline-offset-4 hover:underline" aria-expanded={exactOpen} onClick={() => setExactOpen((value) => !value)}>
              {exactOpen ? copy.jdHideExact : copy.jdShowExact}
            </button>
            {exactOpen ? <p className="mt-1 whitespace-pre-wrap rounded-md border border-border bg-muted/30 p-2 text-xs text-foreground">{item.exactText}</p> : null}
          </div>
        ) : null}
      </div>
    </li>
  )
}

/**
 * The job description as Ray proposes it: the assistant's name, what it is for and every item
 * signing writes, with the ones that may be left out unticked. One click signs all of it, or
 * nothing; a description that changed since it was drafted says so and waits for Ray to draft
 * it again. Nothing changes for guests until the assistant goes live.
 */
export function JobDescriptionCard({ proposal, canApply, copy, onSigned }: {
  proposal: CopilotProposalSummary
  canApply: boolean
  copy: OnboardingCopy
  /** Signing took effect: the brief and the thread move on. */
  onSigned: () => void
}) {
  const [detail, setDetail] = useState<CopilotProposalDetail | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [standing, setStanding] = useState<Standing | null>(null)
  const [unticked, setUnticked] = useState<ReadonlySet<string>>(new Set())

  useEffect(() => {
    let live = true
    copilotApi.getProposal(proposal.id)
      .then((next) => { if (live) setDetail(next) })
      .catch(() => { if (live) setLoadFailed(true) })
    return () => { live = false }
  }, [proposal.id])

  const description = detail ? readJobDescription(detail.preview.proposed) : null
  const current = standing ?? standingOf(proposal, detail, copy)
  const settle = (kind: Standing['kind']) => current.kind === kind

  const reread = async () => {
    try {
      setDetail(await copilotApi.getProposal(proposal.id))
      setStanding(null)
    } catch {
      setStanding({ kind: 'failed', message: copy.jdFailed })
    }
  }
  const sign = async () => {
    if (!description) return
    const excludedItemKeys = excludedKeysFor(description, unticked)
    setStanding({ kind: 'signing' })
    try {
      const outcome = signOutcomeOf(await copilotApi.applyProposal(proposal.id, undefined, { excludedItemKeys }), copy)
      if (outcome.kind === 'signed') {
        setStanding({ kind: 'signed', unticked: excludedItemKeys.length })
        onSigned()
      } else {
        setStanding(outcome)
      }
    } catch (error) {
      // Already resolved elsewhere, such as in another tab: show it as the server has it.
      if (isCopilotApiErrorStatus(error, 409)) await reread()
      else setStanding({ kind: 'failed', message: copy.jdFailed })
    }
  }
  const dismiss = async () => {
    try {
      await copilotApi.dismissProposal(proposal.id)
      setStanding({ kind: 'dismissed' })
    } catch (error) {
      if (isCopilotApiErrorStatus(error, 409)) await reread()
      else setStanding({ kind: 'failed', message: copy.jdFailed })
    }
  }

  if (current.kind === 'signed') {
    return <CardReceipt text={current.unticked > 0 ? `${copy.jdSignedLabel} · ${copy.jdUnticked(current.unticked)}` : copy.jdSignedLabel} copy={copy} />
  }
  if (current.kind === 'dismissed') return <p className="text-sm text-muted-foreground" data-job-description="dismissed">{copy.jdDismissed}</p>
  if (loadFailed) return <p className="text-sm text-destructive" role="alert">{copy.jdLoadFailed}</p>
  if (!description) return null

  const sections = sectionsOf(description)
  const busy = settle('signing')
  const open = current.kind === 'pending' || current.kind === 'signing' || current.kind === 'failed'
  return (
    <section className="space-y-4 rounded-md border border-border p-4" aria-label={copy.jdHeading} data-job-description="open" data-agent-published={description.agentPublished}>
      <header className="space-y-1">
        <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{copy.jdHeading}</p>
        <h3 className="font-display text-lg">{description.name}</h3>
        {description.summary ? <p className="text-sm text-muted-foreground">{description.summary}</p> : null}
      </header>
      {sections.map((section) => (
        <div key={section.id} className="space-y-2" data-section={section.id}>
          {section.id === 'now' || (section.id === 'later' && description.agentPublished) ? (
            <h4 className="text-xs font-medium text-muted-foreground">{section.id === 'now' ? copy.jdAppliesNow : copy.jdAppliesAtGoLive}</h4>
          ) : null}
          <ul className="space-y-3">
            {section.items.map((item) => (
              <ItemRow
                key={item.itemKey}
                item={item}
                description={description}
                unticked={unticked.has(item.itemKey)}
                disabled={!open || busy || !canApply}
                copy={copy}
                onToggle={() => setUnticked((previous) => toggleUnticked(previous, item.itemKey))}
              />
            ))}
          </ul>
        </div>
      ))}
      {!description.agentPublished ? <p className="text-sm text-muted-foreground">{copy.jdNothingChangesForGuests}</p> : null}
      {current.kind === 'stale' || current.kind === 'failed' ? <p className="text-sm text-destructive" role="alert">{current.message}</p> : null}
      {current.kind !== 'stale' ? (
        <div className="flex flex-wrap gap-2">
          {canApply ? <Button type="button" loading={busy} disabled={busy} onClick={() => void sign()}>{busy ? copy.jdSigning : copy.jdSign}</Button> : null}
          <Button type="button" variant="outline" disabled={busy} onClick={() => void dismiss()}>{copy.jdNotYet}</Button>
        </div>
      ) : null}
    </section>
  )
}
