'use client'

import { Fragment, type ReactNode, useMemo, useState } from 'react'
import { ChevronDown, Wrench } from 'lucide-react'

import { ChatTurn } from '@/components/chat/chat-turn'
import { AssistantAvatar } from '@/components/chat/public-chat-bubble-view'
import { AssistantMarkdownContent } from '@/components/dashboard/chat-markdown'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import type {
  CopilotActivityEvent,
  CopilotCardAnswer,
  CopilotEntityReference,
  CopilotMessageCard,
  CopilotOperatorMessage,
  CopilotOutcomeStatus,
  CopilotProposalSummary,
} from '@/lib/api-copilot'
import { cardReceipts } from '@/lib/copilot/thread-state'
import { resolveCopilotEntityLabel, type CopilotEntity, type CopilotLocalMessage } from '@/lib/copilot-context'
import { RAY_AVATAR_URL, RAY_NAME } from '@/lib/ray'
import { CopilotProposalCard } from './copilot-proposal-card'

/** The thread's own words; a surface in another language gives its own. */
interface CopilotThreadLabels {
  retry: string
  turnFailed: string
  budgetExhausted: string
}

const DEFAULT_LABELS: CopilotThreadLabels = { retry: 'Retry', turnFailed: 'Turn failed', budgetExhausted: 'Budget exhausted' }

const outcomeLabel = (outcome: Exclude<CopilotOutcomeStatus, 'completed'>, labels: CopilotThreadLabels) =>
  outcome === 'budget_exhausted' ? labels.budgetExhausted : labels.turnFailed

function ActivityLines({ activities, live = false }: { activities: CopilotActivityEvent[]; live?: boolean }) {
  const [expanded, setExpanded] = useState(live)
  const [prevLive, setPrevLive] = useState(live)
  if (live !== prevLive) {
    setPrevLive(live)
    if (!live) setExpanded(false)
  }
  if (activities.length === 0) return null

  if (!expanded) {
    return (
      <button
        type="button"
        className="inline-flex items-center gap-1.5 rounded-full border border-border/60 bg-muted/30 px-3 py-1 text-xs text-muted-foreground hover:bg-muted/50"
        onClick={() => setExpanded(true)}
      >
        Looked at {activities.length} {activities.length === 1 ? 'source' : 'sources'}
        <ChevronDown className="size-3 shrink-0" aria-hidden />
      </button>
    )
  }

  return (
    <div className="space-y-1.5 rounded-md border border-border/70 bg-muted/20 p-3" aria-label="Ray activity">
      {activities.map((activity, index) => (
        <div className="flex items-center gap-2 text-xs text-muted-foreground" key={`${activity.toolCallId}-${index}`}>
          <Wrench className="h-3.5 w-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1 truncate">{activity.tool}</span>
          {activity.stage === 'started' ? (
            <span className="flex size-2 shrink-0" aria-label="In progress">
              <span className="size-2 rounded-full bg-secondary animate-pulse" aria-hidden />
            </span>
          ) : (
            <span className={activity.stage === 'failed' ? 'text-destructive' : 'text-muted-foreground'}>{activity.stage}</span>
          )}
        </div>
      ))}
      <button type="button" className="text-[11px] text-primary hover:underline" onClick={() => setExpanded(false)}>
        Collapse activity
      </button>
      {live ? <p className="sr-only" role="status">Ray is running</p> : null}
    </div>
  )
}

function EntityChips({
  activities,
  entities,
  onOpen,
}: {
  activities: CopilotActivityEvent[]
  entities: readonly CopilotEntity[]
  onOpen: (entity: CopilotEntityReference) => void
}) {
  const linked = activities
    .map((activity) => activity.entity)
    .filter((entity): entity is CopilotEntityReference => Boolean(entity))
    .filter((entity, index, all) => all.findIndex((candidate) => candidate.type === entity.type && candidate.id === entity.id) === index)
  if (linked.length === 0) return null

  return (
    <div className="flex flex-wrap items-center gap-2" aria-label="Read during this turn">
      <span className="text-xs text-muted-foreground">Read during this turn</span>
      {linked.map((entity) => (
        <button
          type="button"
          key={`${entity.type}:${entity.id}`}
          className="rounded-full border border-border px-2.5 py-1 text-xs hover:border-primary/60 hover:text-primary"
          onClick={() => onOpen(entity)}
        >
          {resolveCopilotEntityLabel(entities, entity.type, entity.id)}
        </button>
      ))}
    </div>
  )
}

/** What a surface's card slot receives for one card on a Ray message. */
export interface CopilotCardSlotProps {
  card: CopilotMessageCard
  /** The operator's answer to the card, shown as its receipt; null while it is open. */
  receipt: CopilotOperatorMessage | null
  /** False while a turn runs, when a click would be refused. */
  answerable: boolean
}

const activitiesOf = (message: Extract<CopilotLocalMessage, { role: 'copilot' }>): CopilotActivityEvent[] => (
  message.liveActivity?.length
    ? message.liveActivity
    : message.activity.map((entry, index) => ({ toolCallId: `${message.id}-${index}`, tool: entry.tool, stage: entry.outcome, entity: entry.entity }))
)

/**
 * A Ray conversation's turns: the operator's messages, Ray's answers with their activity, the
 * proposals and cards they carry, and a retry on a failed turn. Cards render through `renderCard`,
 * so each surface decides which card types it shows (null shows none). An operator message that
 * answered a card the surface shows is that card's receipt and is drawn there; on a surface that
 * does not show the card, it stays a turn of its own, so the operator's answer never disappears.
 */
export function CopilotThread({
  messages,
  isRunning,
  entities,
  applyableProposalTargets,
  defaultAgentId,
  onOpenEntity,
  onOpenDashboardPath,
  onRetry,
  renderCard,
  renderProposal,
  runningLabel,
  conversationBusy = false,
  cardsLocked = false,
  showActivity = true,
  labels = DEFAULT_LABELS,
}: {
  messages: readonly CopilotLocalMessage[]
  isRunning: boolean
  entities: readonly CopilotEntity[]
  applyableProposalTargets: readonly string[]
  defaultAgentId: string | null
  onOpenEntity: (entity: CopilotEntityReference, targetAgentId?: string) => void
  onOpenDashboardPath: (dashboardPath: string) => void
  /** Sends the failed turn again as it was sent, a card's answer included. */
  onRetry: (turn: { message: string; cardAnswer?: CopilotCardAnswer }) => void
  renderCard?: (props: CopilotCardSlotProps) => ReactNode
  /** A surface's own card for a proposal; null or undefined leaves the proposal to the standard card. */
  renderProposal?: (proposal: CopilotProposalSummary) => ReactNode
  runningLabel: string
  /** The head says a turn is running on the server, so no card takes a click until it ends. */
  conversationBusy?: boolean
  /** The surface has work of its own in flight, such as an upload, that a card click must wait for. */
  cardsLocked?: boolean
  /** Shows which tools each turn ran; off where the tools are the thread's own plumbing. */
  showActivity?: boolean
  labels?: CopilotThreadLabels
}) {
  const receipts = useMemo(() => cardReceipts(messages), [messages])
  const answerable = !isRunning && !conversationBusy && !cardsLocked
  // Each card drawn once, before the turns, so a receipt is hidden only under a card that shows.
  const drawnCards = new Map<string, ReactNode>()
  const shownReceiptIds = new Set<string>()
  if (renderCard) {
    for (const message of messages) {
      if (message.role !== 'copilot') continue
      for (const card of message.cards ?? []) {
        const receipt = receipts.get(card.cardId) ?? null
        const drawn = renderCard({ card, receipt, answerable })
        if (drawn === null || drawn === undefined || drawn === false) continue
        drawnCards.set(card.cardId, drawn)
        if (receipt) shownReceiptIds.add(receipt.id)
      }
    }
  }

  return (
    <>
      {messages.map((message, index) => {
        if (message.role === 'operator') {
          if (shownReceiptIds.has(message.id)) return null
          return <ChatTurn key={message.id} messageId={message.id} role="user" userVariant="quiet">{message.content}</ChatTurn>
        }
        const previousOperatorMessage = [...messages.slice(0, index)].reverse().find((candidate) => candidate.role === 'operator')
        const activities = showActivity ? activitiesOf(message) : []
        const proposals = message.proposals ?? []
        const cards = (message.cards ?? []).filter((card) => drawnCards.has(card.cardId))
        const footer = (
          <>
            {activities.length > 0 ? (
              <div className="space-y-2">
                <ActivityLines activities={activities} live={message.streaming} />
                <EntityChips activities={activities} entities={entities} onOpen={onOpenEntity} />
              </div>
            ) : null}
            {cards.length > 0 ? (
              <div className="mt-4 space-y-3">
                {cards.map((card) => (
                  <div key={card.cardId} data-card-type={card.cardType}>{drawnCards.get(card.cardId)}</div>
                ))}
              </div>
            ) : null}
            {proposals.length > 0 ? (
              <div className="mt-4 space-y-3">
                {proposals.map((proposal) => (
                  <Fragment key={proposal.id}>
                    {renderProposal?.(proposal) ?? <CopilotProposalCard proposal={proposal} canApply={applyableProposalTargets.includes(proposal.targetType)} defaultAgentId={defaultAgentId} onOpenEntity={onOpenEntity} onOpenDashboardPath={onOpenDashboardPath} />}
                  </Fragment>
                ))}
              </div>
            ) : null}
            {!message.streaming && (message.outcome === 'budget_exhausted' || message.outcome === 'failed') ? (
              <div className="mt-4 flex flex-wrap items-center gap-2">
                <Badge variant="outline" className="border-destructive/40 text-destructive">{outcomeLabel(message.outcome, labels)}</Badge>
                {previousOperatorMessage ? <Button type="button" variant="outline" size="sm" onClick={() => onRetry({ message: previousOperatorMessage.content, ...(previousOperatorMessage.cardAnswer ? { cardAnswer: previousOperatorMessage.cardAnswer } : {}) })}>{labels.retry}</Button> : null}
              </div>
            ) : null}
          </>
        )

        return (
          <ChatTurn key={message.id} messageId={message.id} role="assistant" avatar={<AssistantAvatar avatarUrl={RAY_AVATAR_URL} label={RAY_NAME} className="size-8 ring-2 ring-secondary/50 ring-offset-2 ring-offset-background" />} streaming={message.streaming} footer={footer}>
            {message.content ? (
              <div className="border-l-2 border-secondary/40 pl-4 text-[15px] leading-7 [&>*+*]:mt-3 [&_li::marker]:text-muted-foreground [&_li]:leading-7 [&_ol]:space-y-1.5 [&_p]:leading-7 [&_strong]:font-semibold [&_strong]:text-foreground [&_ul]:space-y-1.5">
                <AssistantMarkdownContent content={message.content} />
              </div>
            ) : undefined}
          </ChatTurn>
        )
      })}
      {isRunning ? <p className="flex items-center gap-2 text-xs text-muted-foreground" role="status"><span className="size-2 rounded-full bg-secondary animate-pulse motion-reduce:animate-none" aria-hidden />{runningLabel}</p> : null}
    </>
  )
}
