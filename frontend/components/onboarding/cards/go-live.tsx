'use client'

import { useEffect, useRef, useState } from 'react'
import { ExternalLink } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { CopyValueField } from '@/components/ui/copy-value-field'
import { Switch } from '@/components/ui/switch'
import { goLiveCardAnswer } from '@/lib/onboarding/card-answers'
import { defaultGoLivePorts, goLive, turnLinkOn, type GoLiveResult, type GoLiveStep, type PublishAttempt } from '@/lib/onboarding/go-live'
import { ChatLinkQr } from '../chat-link-qr'
import { CardReceipt } from './card-receipt'
import type { OnboardingCardProps } from './registry'

interface GoLiveData {
  agentId: string
  published: boolean
  publicDoor: boolean
  linkSwitchDefault: boolean
  guestsGet: { rules: number; routineName: string | null; greeting: boolean }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

const readGoLiveData = (data: Record<string, unknown>): GoLiveData | null => {
  if (typeof data.agentId !== 'string' || !isRecord(data.guestsGet)) return null
  const { rules, routineName, greeting } = data.guestsGet
  return {
    agentId: data.agentId,
    published: data.published === true,
    publicDoor: data.publicDoor === true,
    linkSwitchDefault: data.linkSwitchDefault !== false,
    guestsGet: { rules: typeof rules === 'number' ? rules : 0, routineName: typeof routineName === 'string' ? routineName : null, greeting: greeting === true },
  }
}

type Phase =
  | { kind: 'idle' }
  | { kind: 'working'; step: GoLiveStep }
  | { kind: 'failed'; result: Extract<GoLiveResult, { kind: 'publish_failed' | 'link_failed' }> }
  | { kind: 'live'; linkUrl: string | null }

/** The chat link and its QR code: the address the operator opens on a phone. */
function LinkBlock({ url, copy }: { url: string; copy: OnboardingCardProps['copy'] }) {
  return (
    <div className="flex flex-wrap items-start gap-4" data-chat-link>
      <div className="min-w-0 flex-1 basis-64 space-y-3">
        <CopyValueField label={copy.glLinkHeading} value={url} ariaLabel={copy.glCopyLink} compact truncate />
        <Button asChild variant="outline" size="sm">
          <a href={url} target="_blank" rel="noreferrer">{copy.glOpenLink} <ExternalLink className="ml-2 size-3.5" aria-hidden /></a>
        </Button>
      </div>
      <div className="space-y-1">
        <ChatLinkQr url={url} alt={copy.glQrAlt} />
        <p className="text-xs text-muted-foreground">{copy.glQrHint}</p>
      </div>
    </div>
  )
}

/**
 * Going live: what guests get, the switch for the chat link, and the click that publishes the
 * assistant and turns the link on, in that order. The link and its QR code stay on the card
 * afterwards. The click's answer to Ray says only that it published and whether the link is on.
 */
export function GoLiveCard({ card, receipt, answerable, copy, brief, onAnswer, onWorkingChange }: OnboardingCardProps) {
  const data = readGoLiveData(card.data)
  const [linkSwitch, setLinkSwitch] = useState(data?.linkSwitchDefault ?? true)
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })
  const [readLink, setReadLink] = useState<{ agentId: string; url: string | null } | null>(null)
  // The candidate of a publish that failed, so the next click replays that publication.
  const attemptRef = useRef<PublishAttempt | null>(null)
  const agentId = data?.agentId ?? null
  const alreadyLive = Boolean(data?.published && data.publicDoor)
  const shown = Boolean(receipt) || alreadyLive

  // A card that comes back after the click, on a reload or from another tab, shows the link the agent has.
  useEffect(() => {
    if (!agentId || !shown || phase.kind !== 'idle') return
    let live = true
    defaultGoLivePorts.readLinkUrl(agentId)
      .then((url) => { if (live) setReadLink({ agentId, url }) })
      .catch(() => { if (live) setReadLink({ agentId, url: null }) })
    return () => { live = false }
  }, [agentId, phase.kind, shown])

  if (!data) return receipt ? <CardReceipt text={receipt.content} copy={copy} /> : null

  const finish = (result: GoLiveResult) => {
    if (result.kind === 'live') {
      attemptRef.current = null
      setPhase({ kind: 'live', linkUrl: result.linkUrl })
      onAnswer(goLiveCardAnswer(result.linkUrl !== null, copy))
    } else {
      attemptRef.current = result.kind === 'publish_failed' ? result.attempt : null
      setPhase({ kind: 'failed', result })
    }
    onWorkingChange(false)
  }
  const start = async () => {
    onWorkingChange(true)
    setPhase({ kind: 'working', step: 'publishing' })
    finish(await goLive({ agentId: data.agentId, briefId: brief.id, linkSwitch, alreadyPublished: data.published, attempt: attemptRef.current }, undefined, (step) => setPhase({ kind: 'working', step })))
  }
  const retryLink = async () => {
    onWorkingChange(true)
    setPhase({ kind: 'working', step: 'linking' })
    finish(await turnLinkOn(data.agentId))
  }

  const resolvedLink = readLink?.agentId === data.agentId ? readLink : null
  const linkUrl = phase.kind === 'live' ? phase.linkUrl : resolvedLink?.url ?? null
  // A card that comes back live shows the link the agent has; until it is read, the card does not say the link is off.
  const linkKnown = phase.kind === 'live' || resolvedLink !== null
  if (receipt || phase.kind === 'live' || (alreadyLive && phase.kind === 'idle')) {
    return (
      <div className="space-y-4">
        {receipt || phase.kind === 'live' ? <CardReceipt text={receipt?.content ?? copy.glAnswerLabel(linkUrl !== null)} copy={copy} /> : null}
        {linkUrl ? <LinkBlock url={linkUrl} copy={copy} /> : linkKnown ? <p className="text-sm text-muted-foreground">{copy.glLinkOff}</p> : <div className="h-44" aria-hidden />}
      </div>
    )
  }

  const { rules, routineName, greeting } = data.guestsGet
  const gets = [rules > 0 ? copy.glRules(rules) : null, routineName ? copy.glRoutine(routineName) : null, greeting ? copy.glGreeting : null].filter((line): line is string => line !== null)
  const working = phase.kind === 'working'
  const linkFailed = phase.kind === 'failed' && phase.result.kind === 'link_failed'
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <h3 className="text-sm font-medium">{copy.glGuestsGetHeading}</h3>
        <ul className="list-disc space-y-1 pl-5 text-sm">{(gets.length > 0 ? gets : [copy.glNothingDrafted]).map((line) => <li key={line}>{line}</li>)}</ul>
      </div>
      {!linkFailed ? (
        <div className="flex items-start gap-3">
          <Switch id={`link-switch-${card.cardId}`} checked={linkSwitch} onCheckedChange={setLinkSwitch} disabled={working || !answerable} />
          <label htmlFor={`link-switch-${card.cardId}`} className="space-y-0.5 text-sm">
            <span className="block font-medium">{copy.glLinkSwitch}</span>
            <span className="block text-muted-foreground">{copy.glLinkHint}</span>
          </label>
        </div>
      ) : null}
      {phase.kind === 'failed' ? (
        <p className="text-sm text-destructive" role="alert">
          {phase.result.kind === 'link_failed' ? copy.glLinkFailed : phase.result.reason === 'draft_changed' ? copy.glDraftChanged : copy.glPublishFailed}
        </p>
      ) : null}
      <Button type="button" loading={working} disabled={!answerable || working} onClick={() => void (linkFailed ? retryLink() : start())}>
        {working ? (phase.step === 'linking' ? copy.glLinking : copy.glPublishing) : linkFailed || data.published ? copy.glRetryLink : copy.glGoLive}
      </Button>
    </div>
  )
}
