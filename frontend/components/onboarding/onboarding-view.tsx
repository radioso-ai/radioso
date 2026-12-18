'use client'

import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { ExternalLink } from 'lucide-react'

import { ChatComposer } from '@/components/chat/chat-composer'
import { CopilotThread, type CopilotCardSlotProps } from '@/components/dashboard/copilot-thread'
import { Button } from '@/components/ui/button'
import { LogoSpinner } from '@/components/ui/spinner'
import { useChatScroll } from '@/hooks/use-chat-scroll'
import { usePolledRead } from '@/hooks/use-polled-read'
import { workspaceApi } from '@/lib/api'
import { copilotApi } from '@/lib/api-copilot'
import { onboardingApi, type OnboardingBrief } from '@/lib/api-onboarding'
import { initialCopilotSessionState, type CopilotSessionState } from '@/lib/copilot-context'
import { workspaceDashboardHref } from '@/lib/copilot-dashboard-path'
import { scrollMessagesOf } from '@/lib/copilot/thread-state'
import { useCopilotThread } from '@/lib/copilot/use-copilot-thread'
import { buildDashboardHref } from '@/lib/dashboard-routes'
import { buildProviderSettingsHref, isLlmMissing } from '@/lib/llm-readiness'
import { onboardingCopyFor, type OnboardingCopy } from '@/lib/onboarding/copy'
import { getUsageLimitNotice } from '@/lib/usage-limit-error'
import { cn } from '@/lib/utils'
import { onboardingCardRegistry } from './cards/registry'
import { PlanColumn, PlanStatusLine } from './plan-column'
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
})

/**
 * Setting up a new assistant with Ray: Ray's onboarding thread, whose cards take the operator's
 * material and answers, beside the plan of five outcomes and what is being read. It starts (or
 * reopens) the workspace's brief while onboarding is eligible or open, and polls the brief and the
 * thread's head, since Ray and the workers write while nobody types.
 */
export function OnboardingView({ accountId, workspaceId, workspaceKey }: { accountId: string; workspaceId: string; workspaceKey: string }) {
  const router = useRouter()
  const [load, setLoad] = useState<BriefLoad>({ status: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [thread, setThread] = useState<CopilotSessionState>(initialCopilotSessionState)
  const [planOpen, setPlanOpen] = useState(false)
  const brief = load.status === 'open' ? load.brief : null
  const copy = onboardingCopyFor(brief?.operatorLanguage)
  const briefId = brief?.id ?? null
  const conversationId = brief?.copilotConversationId ?? null
  const waiting = (brief?.waiting.length ?? 0) > 0

  useEffect(() => {
    let live = true
    workspaceApi.getSetupState()
      .then((setup) => (setup.onboarding.state === 'eligible' || setup.onboarding.state === 'open'
        ? onboardingApi.startBrief(typeof navigator === 'undefined' ? null : navigator.language || null)
        : null))
      .then((started) => { if (live) setLoad(started ? { status: 'open', brief: started.brief } : { status: 'closed' }) })
      .catch(() => { if (live) setLoad({ status: 'failed' }) })
    return () => { live = false }
  }, [workspaceId, attempt])

  const sync = async () => {
    if (!briefId) return
    const { brief: next } = await onboardingApi.syncBrief(briefId)
    setLoad({ status: 'open', brief: next })
  }
  usePolledRead({ enabled: briefId !== null, waiting, read: sync })

  const copilot = useCopilotThread({
    state: thread,
    setState: setThread,
    pageContext: () => ({ view: 'copilot', agentId: brief?.agentId ?? null, conversationId: null, selection: null, entities: [] }),
    headPolling: brief ? { waiting: waiting || thread.messages.length === 0 } : null,
    copy: threadCopy(copy),
    describeError: (error) => (getUsageLimitNotice(error) ? copy.usageLimit : null),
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
    return Card ? <Card {...slot} copy={copy} brief={brief} onAnswer={({ answer, label }) => void copilot.answerCard(slot.card.cardId, answer, label)} /> : null
  }
  const openAgent = () => router.push(buildDashboardHref(accountId, { section: 'agents', agentId: brief.agentId, agentTab: 'behavior', workspaceId, workspacePublicRouteKey: workspaceKey }))
  const openDashboardPath = (dashboardPath: string) => {
    const href = workspaceDashboardHref(workspaceKey, dashboardPath)
    if (href) router.push(href)
  }
  const running = thread.isRunning || thread.conversationBusy

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-onboarding-brief={brief.id}>
      <header className="flex min-h-14 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-border px-4 py-2 sm:px-6">
        <h1 className="font-display text-lg">{copy.viewTitle}</h1>
        <PlanStatusLine brief={brief} copy={copy} expanded={planOpen} onToggle={() => setPlanOpen((value) => !value)} />
      </header>
      {thread.error ? <div className="border-b border-destructive/30 bg-destructive/5 px-4 py-3 text-sm text-destructive sm:px-6" role="alert">{thread.error}</div> : null}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <aside
          id="onboarding-plan-panel"
          className={cn(
            'shrink-0 overflow-y-auto border-b border-border bg-muted/20 p-4 lg:order-last lg:block lg:max-h-none lg:w-80 lg:border-b-0 lg:border-l lg:p-5',
            planOpen ? 'block max-h-[44vh]' : 'hidden',
          )}
        >
          <div className="space-y-6">
            <PlanColumn brief={brief} copy={copy} />
            <ReadingStrip brief={brief} copy={copy} />
          </div>
        </aside>
        <main className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div ref={scrollContainerRef} className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
            <div className="mx-auto flex max-w-3xl flex-col gap-6">
              {thread.messages.length === 0 ? (
                <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status"><span className="size-2 rounded-full bg-secondary animate-pulse" aria-hidden />{copy.rayOpening}</p>
              ) : (
                <CopilotThread
                  messages={thread.messages}
                  isRunning={thread.isRunning}
                  entities={[]}
                  applyableProposalTargets={thread.availability?.applyableProposalTargets ?? []}
                  defaultAgentId={brief.agentId}
                  onOpenEntity={openAgent}
                  onOpenDashboardPath={openDashboardPath}
                  onRetry={(message) => void copilot.submit({ message })}
                  renderCard={renderCard}
                  runningLabel={copy.rayReplying}
                  showActivity={false}
                  labels={{ retry: copy.retry, turnFailed: copy.turnFailed, budgetExhausted: copy.budgetExhausted }}
                />
              )}
              <div ref={messagesEndRef} aria-hidden />
            </div>
          </div>
          <div className="border-t border-border bg-background p-4 sm:px-6">
            {/* Never locked: the operator can always type; a message waits in the composer while Ray replies. */}
            <ChatComposer
              value={thread.input}
              onChange={(value) => setThread((current) => ({ ...current, input: value }))}
              onSubmit={() => void copilot.submit({ message: thread.input })}
              placeholder={copy.composerPlaceholder}
              ariaLabel={copy.composerLabel}
              maxLength={8000}
              hint={running ? copy.rayReplying : copy.composerHint}
              className="mx-auto max-w-3xl"
            />
          </div>
        </main>
      </div>
    </div>
  )
}
