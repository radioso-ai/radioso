'use client'

import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ExternalLink } from 'lucide-react'

import { ChatComposer } from '@/components/chat/chat-composer'
import { CopilotThread, type CopilotCardSlotProps } from '@/components/dashboard/copilot-thread'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { LogoSpinner } from '@/components/ui/spinner'
import { useChatScroll } from '@/hooks/use-chat-scroll'
import { usePolledRead } from '@/hooks/use-polled-read'
import { workspaceApi } from '@/lib/api'
import { copilotApi, type CopilotProposalSummary } from '@/lib/api-copilot'
import { getApiErrorDetails } from '@/lib/api-error'
import { onboardingApi, type OnboardingBrief } from '@/lib/api-onboarding'
import { initialCopilotSessionState, type CopilotLocalMessage, type CopilotSessionState } from '@/lib/copilot-context'
import { workspaceDashboardHref } from '@/lib/copilot-dashboard-path'
import { scrollMessagesOf } from '@/lib/copilot/thread-state'
import { useCopilotThread } from '@/lib/copilot/use-copilot-thread'
import { buildDashboardHref } from '@/lib/dashboard-routes'
import { buildProviderSettingsHref, isLlmMissing } from '@/lib/llm-readiness'
import { onboardingCopyFor, type OnboardingCopy } from '@/lib/onboarding/copy'
import { getUsageLimitNotice } from '@/lib/usage-limit-error'
import { onboardingCardRegistry } from './cards/registry'
import { JobDescriptionCard } from './cards/job-description'
import { PlanColumn, PlanStatusLine } from './plan-column'
import { PlanPanel } from './plan-panel'
import { ReadingStrip } from './reading-strip'

type BriefLoad =
  | { status: 'loading' }
  | { status: 'failed' }
  | { status: 'closed' }
  | { status: 'open'; brief: OnboardingBrief }

/** What the brief shows that a card presents: when it changes, the thread is read again so its cards follow. */
const briefSignature = (brief: OnboardingBrief | null): string => brief
  ? [...brief.slots.map((slot) => `${slot.key}:${slot.status}:${slot.updatedAt}`), ...brief.sources.map((source) => `${source.id}:${source.state}`), brief.firstAnswer.state].join('|')
  : ''

function Notice({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-6">
      <div className="max-w-md space-y-4 text-center">
        <p className="text-base">{title}</p>
        {children}
      </div>
    </div>
  )
}

const threadCopy = (copy: OnboardingCopy) => ({
  loadFailed: copy.threadLoadFailed,
  busy: copy.busy,
  turnFailed: copy.turnFailed,
  turnFailedContent: copy.turnFailedContent,
  cardRefused: copy.cardRefused,
  cardInvalid: copy.cardInvalid,
})

/** The plan's onboarding turn cap, as the turn route's usage-limit refusal names it. */
const isOnboardingTurnCap = (error: unknown): boolean => {
  const details = getApiErrorDetails(error)
  return Boolean(details && typeof details === 'object' && (details as { resource?: unknown }).resource === 'onboarding_turns')
}

/**
 * Ray's latest finished line, for a polite live region: a line that arrives by the head poll, such
 * as the first answer, is read out once it is complete. A line already there when the region
 * mounts is not, and the server's copy of a line that streamed here reads the same, so it is not
 * read out twice.
 */
const latestRayLine = (messages: readonly CopilotLocalMessage[]): string => {
  const latest = messages.findLast((message) => message.role === 'copilot')
  return latest && latest.role === 'copilot' && !latest.streaming ? latest.content : ''
}

/**
 * Setting up a new assistant with Ray: Ray's onboarding thread, whose cards take the operator's
 * material and answers, beside the plan of five outcomes and what is being read. It starts (or
 * reopens) the workspace's brief while onboarding is eligible or open, and polls the brief and the
 * thread's head, since Ray and the workers write while nobody types.
 */
export function OnboardingView({ accountId, workspaceId, workspaceKey, onSetupClosed, onSkipped }: {
  accountId: string
  workspaceId: string
  workspaceKey: string
  /** The server says setup is not open (done or skipped): a host that shows the view in the dashboard shows the ordinary screen instead. */
  onSetupClosed?: () => void
  /** The operator skipped setup; without it the view opens the dashboard itself. */
  onSkipped?: () => void
}) {
  const router = useRouter()
  const [load, setLoad] = useState<BriefLoad>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [thread, setThread] = useState<CopilotSessionState>(initialCopilotSessionState)
  const [planOpen, setPlanOpen] = useState(false)
  const [cardWorking, setCardWorking] = useState(false)
  const composerRef = useRef<HTMLTextAreaElement | null>(null)
  const onSetupClosedRef = useRef(onSetupClosed)
  useEffect(() => { onSetupClosedRef.current = onSetupClosed })
  const [skipOpen, setSkipOpen] = useState(false)
  const [skipping, setSkipping] = useState(false)
  const [skipFailed, setSkipFailed] = useState(false)
  const brief = load.status === 'open' ? load.brief : null
  const copy = onboardingCopyFor(brief?.operatorLanguage)
  const briefId = brief?.id ?? null
  const conversationId = brief?.copilotConversationId ?? null
  const waiting = (brief?.waiting.length ?? 0) > 0
  // A signed description waits for what happens outside the thread: the go-live card Ray posts, then a guest's first conversation.
  const awaitingLaunch = brief !== null && brief.signed && !brief.setupCompleted

  useEffect(() => {
    let live = true
    workspaceApi.getSetupState()
      .then((setup) => (setup.onboarding.state === 'eligible' || setup.onboarding.state === 'open'
        ? onboardingApi.startBrief(typeof navigator === 'undefined' ? null : navigator.language || null)
        : null))
      .then((started) => {
        if (!live) return
        setLoad(started ? { status: 'open', brief: started.brief } : { status: 'closed' })
        if (!started) onSetupClosedRef.current?.()
      })
      .catch(() => { if (live) setLoad({ status: 'failed' }) })
    return () => { live = false }
  }, [workspaceId, attempt])

  const sync = async () => {
    if (!briefId) return
    const { brief: next } = await onboardingApi.syncBrief(briefId)
    // A slower read answered after a newer one must not roll the brief back.
    setLoad((current) => (current.status === 'open' && current.brief.version > next.version ? current : { status: 'open', brief: next }))
  }
  usePolledRead({ enabled: briefId !== null, waiting: waiting || awaitingLaunch, read: sync })

  const copilot = useCopilotThread({
    state: thread,
    setState: setThread,
    pageContext: () => ({ view: 'copilot', agentId: brief?.agentId ?? null, conversationId: null, selection: null, entities: [] }),
    headPolling: brief ? { waiting: waiting || awaitingLaunch || thread.messages.length === 0 } : null,
    copy: threadCopy(copy),
    describeError: (error) => (isOnboardingTurnCap(error) ? copy.onboardingTurnsUsed : getUsageLimitNotice(error) ? copy.usageLimit : null),
    // A card answer can add a source or settle a slot: read the brief at once rather than at the next poll.
    onTurnSettled: () => { void sync().catch(() => undefined) },
  })
  const { loadConversation, refreshConversation } = copilot

  useEffect(() => {
    if (!conversationId) return
    let live = true
    copilotApi.getAvailability()
      .then((availability) => {
        if (!live) return undefined
        setThread((current) => ({ ...current, availability, isLoading: false, selectedConversationId: conversationId }))
        return availability.available ? loadConversation(conversationId) : undefined
      })
      .catch(() => { if (live) setThread((current) => ({ ...current, isLoading: false, error: copy.threadLoadFailed })) })
    return () => { live = false }
  }, [conversationId, copy.threadLoadFailed, loadConversation])

  // Cards present the brief as it stands, so a brief that moved means the thread's cards may have too.
  const signature = briefSignature(brief)
  const shownSignature = useRef(signature)
  const selectedConversationId = thread.selectedConversationId
  useEffect(() => {
    if (shownSignature.current === signature) return
    shownSignature.current = signature
    if (selectedConversationId) void refreshConversation(selectedConversationId).catch(() => undefined)
  }, [signature, selectedConversationId, refreshConversation])

  const scrollContainerRef = useRef<HTMLDivElement | null>(null)
  const messagesEndRef = useRef<HTMLDivElement | null>(null)
  const scrollMessages = useMemo(() => scrollMessagesOf(thread.messages), [thread.messages])
  useChatScroll({ messages: scrollMessages, containerRef: scrollContainerRef, sentinelRef: messagesEndRef })

  if (load.status === 'loading' || (brief && thread.isLoading && conversationId)) {
    return <div className="flex min-h-0 flex-1 items-center justify-center"><LogoSpinner imageClassName="h-7 w-7" /></div>
  }
  if (load.status === 'failed') {
    return (
      <Notice title={copy.loadFailed}>
        <Button type="button" variant="outline" onClick={() => { setLoad({ status: 'loading' }); setAttempt((value) => value + 1) }}>{copy.retry}</Button>
      </Notice>
    )
  }
  if (load.status === 'closed' && onSetupClosed) {
    return <div className="flex min-h-0 flex-1 items-center justify-center"><LogoSpinner imageClassName="h-7 w-7" /></div>
  }
  if (load.status === 'closed' || !brief) {
    return (
      <Notice title={copy.setupClosed}>
        <Button asChild variant="outline"><Link href={`/w/${encodeURIComponent(workspaceKey)}`}>{copy.openDashboard}</Link></Button>
      </Notice>
    )
  }
  if (isLlmMissing(thread.availability)) {
    return (
      <Notice title={copy.connectModel}>
        <p className="text-sm text-muted-foreground">{copy.connectModelBody}</p>
        <Button asChild variant="outline">
          <a href={buildProviderSettingsHref(accountId, { workspaceId, workspacePublicRouteKey: workspaceKey })}>
            {copy.openProviderSettings} <ExternalLink className="ml-2 h-4 w-4" aria-hidden />
          </a>
        </Button>
      </Notice>
    )
  }

  const renderCard = (slot: CopilotCardSlotProps) => {
    const Card = onboardingCardRegistry[slot.card.cardType]
    const onAnswer = ({ answer, label }: { answer: Record<string, unknown>; label: string }) => {
      void copilot.answerCard(slot.card.cardId, answer, label)
      // The clicked control turns into the card's receipt, so focus moves on to where the operator writes next.
      composerRef.current?.focus()
    }
    return Card ? <Card {...slot} copy={copy} brief={brief} inboxHref={inboxHref} onAnswer={onAnswer} onWorkingChange={setCardWorking} /> : null
  }
  // Signing is Ray's proposal, rendered as its own card; every other proposal keeps the standard one.
  const renderProposal = (proposal: CopilotProposalSummary) => proposal.targetType === 'onboarding_bundle' ? (
    <JobDescriptionCard
      proposal={proposal}
      canApply={(thread.availability?.applyableProposalTargets ?? []).includes(proposal.targetType)}
      copy={copy}
      onSigned={() => {
        composerRef.current?.focus()
        // The brief reads signed at once, and the go-live card Ray's job posts is read from the thread.
        void sync().catch(() => undefined)
        if (thread.selectedConversationId) void refreshConversation(thread.selectedConversationId).catch(() => undefined)
      }}
    />
  ) : undefined
  const openAgent = () => router.push(buildDashboardHref(accountId, { section: 'agents', agentId: brief.agentId, agentTab: 'behavior', workspaceId, workspacePublicRouteKey: workspaceKey }))
  const inboxHref = (conversationId: string) => buildDashboardHref(accountId, {
    section: 'activity',
    activityTab: 'all',
    historyItemKind: 'chat',
    historyItemId: conversationId,
    workspaceId,
    workspacePublicRouteKey: workspaceKey,
  })
  const openDashboardPath = (dashboardPath: string) => {
    const href = workspaceDashboardHref(workspaceKey, dashboardPath)
    if (href) router.push(href)
  }
  const skipSetup = async () => {
    setSkipping(true)
    setSkipFailed(false)
    try {
      await workspaceApi.updateSetupState({ dismissed: true })
      setSkipOpen(false)
      if (onSkipped) onSkipped()
      else router.push(`/w/${encodeURIComponent(workspaceKey)}`)
    } catch {
      setSkipFailed(true)
    } finally {
      setSkipping(false)
    }
  }
  const running = thread.isRunning || thread.conversationBusy
  const turnCapReached = thread.error === copy.onboardingTurnsUsed

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-onboarding-brief={brief.id}>
      <header className="flex min-h-14 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-border px-4 py-2 sm:px-6">
        <h1 className="font-display text-lg">{copy.viewTitle}</h1>
        <div className="flex items-center gap-2">
          {brief.setupCompleted ? null : (
            <Button type="button" variant="ghost" size="sm" className="text-muted-foreground" onClick={() => { setSkipFailed(false); setSkipOpen(true) }}>{copy.skipSetup}</Button>
          )}
          <PlanStatusLine brief={brief} copy={copy} expanded={planOpen} onToggle={() => setPlanOpen((value) => !value)} />
        </div>
      </header>
      {thread.error ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive sm:px-6" role="alert">
          <span>{thread.error}</span>
          {turnCapReached ? <Link className="font-medium underline underline-offset-4" href={`/w/${encodeURIComponent(workspaceKey)}`}>{copy.openDashboard}</Link> : null}
        </div>
      ) : null}
      <div className="sr-only" aria-live="polite">{latestRayLine(thread.messages)}</div>
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {brief.setupCompleted ? null : (
          <PlanPanel open={planOpen} label={copy.planHeading}>
            <PlanColumn brief={brief} copy={copy} />
            <ReadingStrip brief={brief} copy={copy} />
          </PlanPanel>
        )}
        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div ref={scrollContainerRef} className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
            <div className="mx-auto flex max-w-3xl flex-col gap-6">
              {thread.messages.length === 0 ? (
                <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status"><span className="size-2 rounded-full bg-secondary animate-pulse motion-reduce:animate-none" aria-hidden />{copy.rayOpening}</p>
              ) : (
                <CopilotThread
                  messages={thread.messages}
                  isRunning={thread.isRunning}
                  entities={[]}
                  applyableProposalTargets={thread.availability?.applyableProposalTargets ?? []}
                  defaultAgentId={brief.agentId}
                  onOpenEntity={openAgent}
                  onOpenDashboardPath={openDashboardPath}
                  onRetry={(turn) => void copilot.submit(turn)}
                  renderCard={renderCard}
                  renderProposal={renderProposal}
                  runningLabel={copy.rayReplying}
                  conversationBusy={thread.conversationBusy}
                  cardsLocked={cardWorking}
                  showActivity={false}
                  labels={{ retry: copy.retry, turnFailed: copy.turnFailed, budgetExhausted: copy.budgetExhausted }}
                />
              )}
              <div ref={messagesEndRef} aria-hidden />
            </div>
          </div>
          <div className="border-t border-border bg-background p-4 sm:px-6">
            {/* Never locked for typing: a message waits in the composer while Ray replies or a card's upload runs. */}
            <ChatComposer
              inputRef={composerRef}
              value={thread.input}
              onChange={(value) => setThread((current) => ({ ...current, input: value }))}
              onSubmit={() => void copilot.submit({ message: thread.input })}
              placeholder={copy.composerPlaceholder}
              ariaLabel={copy.composerLabel}
              sendLabel={copy.send}
              sendDisabled={running || cardWorking}
              maxLength={8000}
              hint={running ? copy.rayReplying : copy.composerHint}
              className="mx-auto max-w-3xl"
            />
          </div>
        </main>
      </div>
      <AlertDialog open={skipOpen} onOpenChange={(open) => { if (!skipping) setSkipOpen(open) }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{copy.skipTitle}</AlertDialogTitle>
            <AlertDialogDescription>{copy.skipBody}</AlertDialogDescription>
          </AlertDialogHeader>
          {skipFailed ? <p className="text-sm text-destructive" role="alert">{copy.skipFailed}</p> : null}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={skipping}>{copy.skipKeep}</AlertDialogCancel>
            <AlertDialogAction disabled={skipping} onClick={(event) => { event.preventDefault(); void skipSetup() }}>{copy.skipConfirm}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
