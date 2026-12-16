'use client'

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Bug, Search, Workflow, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { AgentCallerChip } from '@/components/dashboard/caller-kind-chip'
import { CopyValueField } from '@/components/ui/copy-value-field'
import {
  admitClose,
  admitSelection,
  initialCloseOnceGuard,
  type CloseOnceGuard,
} from '@/lib/close-once-per-selection'
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from '@/components/ui/drawer'
import { LogoSpinner } from '@/components/ui/spinner'
import { ActivityTraceDetail } from './activity-trace-detail'
import { ActivityTraceGraph } from './activity-trace-graph'
import { TurnFlowOverlay } from './turn-flow-overlay'
import { operatorVisitorImages } from '@/components/chat/visitor-image-thumbnails'
import { ChatMessageThread } from './chat-message-thread'
import { ContinueInTestChatAction } from './workbench/continue-in-test-chat-action'
import { DeleteConversationAction } from './delete-conversation-action'
import { attributeEditingFor, ConversationAttributes } from './conversation-attributes'
import { useLiveConversationAttributes } from './use-live-conversation-attributes'
import { ConversationConsents } from './conversation-consents'
import { VisitorPanel } from './visitor-panel'
import { HistoryDocumentDialog } from '@/components/dashboard/history/history-document-dialog'
import { MetadataBadges } from '@/components/dashboard/shared/metadata-badges'
import {
  useHistoryDetailState,
  useHistoryDocumentDialogState,
} from '@/components/dashboard/history/use-chat-history-state'
import type { SelectedHistoryItem } from '@/components/dashboard/history/history-list'
import {
  type ChatConversationTurn,
  type ContactHistoryDetail,
  type DocumentSearchResponse,
} from '@/lib/api'
import { useConversationActivity } from '@/hooks/use-conversation-activity'
import { useConversationTail } from '@/hooks/use-conversation-tail'
import {
  formatConversationChannelContextDetails,
  formatConversationLocation,
  getConversationSourceBadge,
} from '@/lib/history-source'
import { getAgentOperatorLabel } from '@/lib/agent-label'
import { useCopilotEntity } from '@/lib/copilot-context'
import {
  presentActivityOutcome,
  presentRunParameters,
} from '@/lib/activity-diagnostics'
import {
  CompactIdField,
  DiagnosticPresentationSection,
  TurnDiagnosticsPanel,
  type TurnDiagnosticsInput,
} from '@/components/dashboard/turn-inspector/turn-diagnostics-panel'
import { useSkillCatalog } from '@/lib/skill-catalog'
import { computeRoutineThreadMarkers } from '@/lib/routine-thread-grouping'
import { useRoutineCatalog } from '@/lib/routine-catalog'
import { useAgentLinkUtm } from '@/lib/agent-link-utm'
import { webChatTagsReplyLinks } from '@/lib/assistant-link-analytics'
import { withheldMessageView } from '@/lib/conversation-consents'
import { routineTurnSignalFromSpine } from '@/lib/turn-trace'

const contactStatusLabels: Record<ContactHistoryDetail['status'], string> = {
  pending: 'Pending',
  delivering: 'Delivering',
  delivered: 'Delivered',
  failed: 'Failed',
}

const drawerTimestampFormatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: 'medium',
  timeStyle: 'short',
})

const formatDrawerTimestamp = (value: string) => drawerTimestampFormatter.format(new Date(value))

function ContactRequestPanel({
  contact,
  className,
}: {
  contact: ContactHistoryDetail
  className?: string
}) {
  return (
    <div className={className}>
      <div className="rounded-lg border border-border/70 bg-background/70 p-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="text-sm font-medium text-foreground">Contact request</p>
            <p className="mt-1 text-xs text-muted-foreground">
              {contactStatusLabels[contact.status]} - {contact.triggerSource.replaceAll('_', ' ')}
            </p>
          </div>
          <CopyValueField
            label="Email:"
            value={contact.userEmail}
            copyValue={contact.userEmail}
            ariaLabel="Copy contact email"
            compact
            fitContent
            inlineLabel
          />
        </div>
        <div className="mt-4">
          <p className="text-xs font-medium uppercase tracking-normal text-muted-foreground">Message</p>
          <p className="mt-1 whitespace-pre-wrap text-sm text-foreground">{contact.message}</p>
        </div>
        {contact.triggerReason || contact.finalDeliveryError ? (
          <div className="mt-4 grid gap-3 md:grid-cols-2">
            {contact.triggerReason ? (
              <div>
                <p className="text-xs font-medium uppercase tracking-normal text-muted-foreground">Trigger reason</p>
                <p className="mt-1 text-sm text-muted-foreground">{contact.triggerReason}</p>
              </div>
            ) : null}
            {contact.finalDeliveryError ? (
              <div>
                <p className="text-xs font-medium uppercase tracking-normal text-muted-foreground">Delivery error</p>
                <p className="mt-1 text-sm text-destructive">{contact.finalDeliveryError}</p>
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}

/**
 * Maps a history-shaped conversation turn (debug nested under `message.debug`)
 * into the surface-neutral {@link TurnDiagnosticsInput} the shared inspector
 * consumes. `activityTrace`/`activeEnvelope` are the already-resolved values the
 * history detail hook derives from the turn spine.
 */
function buildHistoryTurnDiagnostics({
  selectedThreadMessage,
  diagnosticsMessage,
  activityTrace,
  activeEnvelope,
}: {
  selectedThreadMessage: ChatConversationTurn | null
  diagnosticsMessage: ChatConversationTurn | null
  activityTrace?: TurnDiagnosticsInput['activityTrace']
  activeEnvelope?: TurnDiagnosticsInput['turnTrace']
}): TurnDiagnosticsInput | null {
  if (!selectedThreadMessage) {
    return null
  }

  const debug = diagnosticsMessage?.role === 'assistant' ? diagnosticsMessage.debug : undefined

  return {
    messageId: selectedThreadMessage.id,
    route: debug?.route,
    answerOutcome: debug?.answerOutcome,
    errorMessage: debug?.errorMessage ?? undefined,
    activityTrace: activityTrace ?? debug?.activityTrace,
    turnTrace: activeEnvelope,
    answerCoverage: debug?.answerCoverage,
    interactionTrace: debug?.interactionTrace,
  }
}

function SearchDiagnosticsPanel({
  search,
  selectedStageId,
  graphPane,
}: {
  search: DocumentSearchResponse
  selectedStageId?: string
  graphPane: ReactNode
}) {
  if (!search.activityTrace) {
    return (
      <div className="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground">
        Diagnostics are unavailable for this search.
      </div>
    )
  }

  const outcomePresentation = presentActivityOutcome({ trace: search.activityTrace })
  const runParameters = presentRunParameters(search.activityTrace)

  return (
    <div className="space-y-4">
      <DiagnosticPresentationSection label="Outcome summary" presentation={outcomePresentation} />
      {runParameters ? (
        <DiagnosticPresentationSection label="Run parameters" presentation={runParameters} />
      ) : null}
      <div className="grid grid-cols-[minmax(180px,220px)_1fr] gap-4">
        <div className="sticky top-0 self-start overflow-y-auto rounded-lg border border-border/50 bg-muted/20 p-2">
          {graphPane}
        </div>
        <div className="min-h-0">
          <ActivityTraceDetail
            activityTrace={search.activityTrace}
            selectedStageId={selectedStageId}
          />
        </div>
      </div>
    </div>
  )
}

interface ConversationDrawerProps {
  selectedItem: SelectedHistoryItem
  onSelectedItemChange: (item: SelectedHistoryItem) => void
  anchorMessageId?: string | null
  /**
   * True when Audience Pulse opens the drawer on one of a report's questions: the thread stays as of
   * that question, with no live tail, and a question older than the recent window loads through the
   * bounded Audience Pulse evidence window.
   */
  isAudiencePulseEvidence?: boolean
  /**
   * Optional caller-owned context rendered below the drawer chrome and above
   * the scrollable detail workspace.
   */
  accessory?: ReactNode
  /**
   * Optional callback fired after the drawer closes (either via user action or
   * because the conversation was not found). Use this to sync URL state.
   */
  onAfterClose?: () => void
  /**
   * Builds a dashboard link to a routine version for the diagnostics routine
   * band. Supplied by call sites that own the route state; omitted where routine
   * deep-links don't apply.
   */
  buildRoutineHref?: (agentId: string, routineId: string) => string
}

export function ConversationDrawer({
  selectedItem,
  onSelectedItemChange,
  anchorMessageId,
  isAudiencePulseEvidence,
  accessory,
  onAfterClose,
  buildRoutineHref,
}: ConversationDrawerProps) {
  const selectedChatConversationId = selectedItem?.kind === 'chat' ? selectedItem.id : null
  const skillCatalog = useSkillCatalog(selectedItem?.id ?? null)

  // Guards `closeDrawer` to run at most once per conversation open, so a tail 404 racing an
  // in-drawer delete's own close — both can resolve before React re-renders with the cleared
  // selection — fires `onAfterClose` once, not twice. See `close-once-per-selection.ts`.
  const selectedItemKey = selectedItem ? `${selectedItem.kind}:${selectedItem.id}` : null
  const closeGuardRef = useRef<CloseOnceGuard>(initialCloseOnceGuard)
  // Refs update outside render (the lint rule `react-hooks/refs` forbids it inline); nothing reads
  // this ref during render, only `closeDrawer`, which event handlers and the tail/detail-fetch
  // not-found callbacks invoke well after this effect has flushed.
  useEffect(() => {
    closeGuardRef.current = admitSelection(closeGuardRef.current, selectedItemKey)
  }, [selectedItemKey])
  // `closeDrawer` is defined below `useHistoryDetailState` (it needs `setShowGraph`), but
  // `useConversationTail` — constructed before that hook, since `useHistoryDetailState` reads its
  // `messages` — needs a stable callback now. `handleTailNotFound` reads this ref at call time,
  // always invoking whichever `closeDrawer` closure the latest render produced.
  const closeDrawerRef = useRef<() => void>(() => {})
  // Bumped after a consent withdrawal, so the tail reads its window again with the withheld messages.
  const [tailRestartKey, setTailRestartKey] = useState(0)

  const handleItemNotFound = useCallback(() => {
    onAfterClose?.()
  }, [onAfterClose])
  // Deleted, or aged out, while the drawer is open: close through the same path a user close
  // takes, so stale overlay state (the debug graph, the flow overlay) doesn't carry into the next
  // conversation opened, and so this doesn't fire `onAfterClose` a second time when it races an
  // in-drawer delete's own close for the same conversation.
  const handleTailNotFound = useCallback(() => {
    closeDrawerRef.current()
  }, [])
  const conversationTail = useConversationTail({
    conversationId: selectedChatConversationId ?? '',
    // A no-cursor tail poll returns the newest history window. Audience Pulse
    // evidence is reviewing a historical citation as of the report's window, so
    // merging that unrelated live window would defeat the evidence anchor.
    enabled: selectedChatConversationId !== null && !isAudiencePulseEvidence,
    intervalMs: 1000,
    onNotFound: handleTailNotFound,
    restartKey: tailRestartKey,
  })

  const {
    conversationDetail,
    searchDetail,
    contactDetail,
    isDetailLoading,
    detailError,
    selectedThreadMessage,
    selectedThreadMessageId,
    selectedDiagnosticsAssistantMessage,
    activeTrace,
    activeEnvelope,
    activeInitialStageId,
    selectedStageId,
    setSelectedStageId,
    showGraph,
    setShowGraph,
    handleSelectThreadMessage,
    loadOlderMessages,
    refetchDetail,
    effectiveConversationMessages,
  } = useHistoryDetailState({
    selectedItem,
    setSelectedItem: onSelectedItemChange,
    onItemNotFound: handleItemNotFound,
    anchorMessageId,
    isAudiencePulseEvidence,
    additionalConversationMessages: conversationTail.messages,
  })
  const { attributes, applyChange: applyAttributeChange } = useLiveConversationAttributes({
    conversationId: selectedChatConversationId,
    loaded: conversationDetail?.attributes,
    tail: conversationTail,
  })
  useCopilotEntity(
    'conversation',
    selectedChatConversationId,
    'Selected conversation',
    Boolean(selectedChatConversationId),
  )

  const {
    isDocumentDialogOpen,
    isDocumentLoading,
    documentDetail,
    documentError,
    handleOpenCitation,
    handleDocumentDialogOpenChange,
  } = useHistoryDocumentDialogState()

  const [flowOpen, setFlowOpen] = useState(false)

  // A message withheld after its consent was withdrawn reads as withheld, not as its redaction marker.
  const renderedConversationMessages = useMemo(
    () => effectiveConversationMessages.map(withheldMessageView),
    [effectiveConversationMessages],
  )
  const handleConsentWithdrawn = useCallback(() => {
    setTailRestartKey((key) => key + 1)
    void refetchDetail()
  }, [refetchDetail])
  // Held across renders so the thread re-places its events only when a read brings new ones.
  const conversationActivity = useConversationActivity({
    conversationId: selectedChatConversationId,
    detail: conversationDetail?.activity,
    poll: conversationTail.activity,
  })

  // Mark which turns a routine drove so the conversation thread can band the
  // routine's span (start chip, paused/ended marker). The signal lives on each
  // assistant turn's spine trace, which history always carries for diagnostics.
  const routineMarkers = useMemo(
    () =>
      renderedConversationMessages.length > 0
        ? computeRoutineThreadMarkers(
            renderedConversationMessages.map((message) => ({
              role: message.role,
              routine:
                message.role === 'assistant'
                  ? routineTurnSignalFromSpine(message.debug?.turnTrace?.spine)
                  : undefined,
            })),
          )
        : undefined,
    [renderedConversationMessages],
  )

  // The trace carries only the routine id; join its readable name from the
  // agent's routine catalog (fetched only when the conversation has a routine).
  const conversationHasRoutines = routineMarkers?.some((marker) => marker.groupKey !== null) ?? false
  const routineNamesById = useRoutineCatalog(
    conversationHasRoutines ? conversationDetail?.agentId ?? null : null,
  )
  // Only authored routines we can resolve a name for get a deep link — built-in
  // routines (and superseded versions no longer in the catalog) stay plain text.
  const conversationAgentId = conversationDetail?.agentId ?? null
  const linkUtm = useAgentLinkUtm(webChatTagsReplyLinks(conversationDetail?.sourceChannel) ? conversationAgentId : null)
  const namedRoutineMarkers = useMemo(
    () =>
      routineMarkers?.map((marker) => {
        if (!marker.routineId) {
          return marker
        }
        const routineName = routineNamesById.get(marker.routineId)
        const routineHref =
          routineName && conversationAgentId && buildRoutineHref
            ? buildRoutineHref(conversationAgentId, marker.routineId)
            : undefined
        return { ...marker, routineName, routineHref }
      }),
    [routineMarkers, routineNamesById, conversationAgentId, buildRoutineHref],
  )

  const closeDrawer = () => {
    const { guard, shouldClose } = admitClose(closeGuardRef.current)
    closeGuardRef.current = guard
    if (!shouldClose) {
      return
    }
    onSelectedItemChange(null)
    setShowGraph(false)
    setFlowOpen(false)
    onAfterClose?.()
  }
  useEffect(() => {
    closeDrawerRef.current = closeDrawer
  })

  return (
    <>
      <Drawer
        open={selectedItem !== null}
        onOpenChange={(open) => {
          if (!open) {
            closeDrawer()
          }
        }}
        direction="right"
        handleOnly
      >
        <DrawerContent
          className={`h-full !w-[96vw] !max-w-[96vw] transition-[width,max-width] duration-300 ease-in-out ${
            showGraph
              ? 'lg:!w-[94vw] lg:!max-w-[94vw]'
              : 'lg:!w-[56vw] lg:!max-w-[56vw]'
          }`}
        >
          <DrawerHeader className="border-b border-border py-3">
            <div className="flex items-center justify-between gap-4">
              <DrawerTitle className="sr-only">
                {selectedItem?.kind === 'chat'
                  ? 'Conversation details'
                  : selectedItem?.kind === 'contact'
                    ? 'Contact request details'
                    : 'Search details'}
              </DrawerTitle>
              <div className="flex min-w-0 items-center gap-3">
                {selectedItem ? (
                  <CompactIdField
                    label={selectedItem.kind === 'chat' ? 'Conversation' : selectedItem.kind === 'contact' ? 'Contact' : 'Search'}
                    value={selectedItem.id}
                  />
                ) : null}
                {(selectedItem?.kind === 'chat' || selectedItem?.kind === 'contact') && conversationDetail ? (() => {
                  const location = formatConversationLocation(conversationDetail)
                  const sourceBadge = getConversationSourceBadge(conversationDetail)
                  const contextDetails = formatConversationChannelContextDetails(conversationDetail.channelContext)
                  return (
                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                      <span className="shrink-0 font-medium text-foreground">
                        {getAgentOperatorLabel({ internalName: conversationDetail.agentInternalName, name: conversationDetail.agentName }, conversationDetail.agentId ? 'Unknown agent' : 'No agent')}
                      </span>
                      <span className="shrink-0">{conversationDetail.messageCount} messages</span>
                      <span className="shrink-0">Created {formatDrawerTimestamp(conversationDetail.createdAt)}</span>
                      <span className="shrink-0">Updated {formatDrawerTimestamp(conversationDetail.updatedAt)}</span>
                      {conversationDetail.callerKind === 'agent' ? <AgentCallerChip /> : null}
                      {sourceBadge ? (
                        <span className={`${sourceBadge.className} shrink-0 font-medium`}>{sourceBadge.label}</span>
                      ) : null}
                      {location.href ? (
                        <a
                          href={location.href}
                          target="_blank"
                          rel="noopener noreferrer"
                          title={location.title ?? undefined}
                          className="min-w-0 max-w-64 truncate rounded-full bg-muted px-2.5 py-0.5 hover:text-primary"
                        >
                          {location.text}
                        </a>
                      ) : (
                        <span className="min-w-0 max-w-64 truncate rounded-full bg-muted px-2.5 py-0.5" title={location.title ?? undefined}>
                          {location.text}
                        </span>
                      )}
                      {contextDetails.length > 0 ? (
                        <span className="min-w-0 truncate">{contextDetails.join(' · ')}</span>
                      ) : null}
                    </div>
                  )
                })() : null}
              </div>
              <div className="flex items-center gap-2">
                {selectedItem?.kind === 'chat' && conversationDetail?.agentId ? (
                  <ContinueInTestChatAction
                    conversationId={selectedItem.id}
                    agentId={conversationDetail.agentId}
                  />
                ) : null}
                {selectedItem?.kind === 'chat' && conversationDetail ? (
                  <DeleteConversationAction conversationId={selectedItem.id} onDeleted={closeDrawer} />
                ) : null}
                {showGraph && activeEnvelope ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="gap-1.5"
                    onClick={() => setFlowOpen(true)}
                  >
                    <Workflow className="h-3.5 w-3.5" />
                    Flow
                  </Button>
                ) : null}
                {/* The Debug button is always available once a conversation/search
                    detail is loaded — not gated on trace presence. Turns without a
                    trace envelope (routine, direct-reply, suspended/action-required,
                    human-handled) still open the panel, which renders a graceful
                    "unavailable" state. Gating on trace data hid the button for whole
                    classes of turns. */}
                {(selectedItem?.kind === 'search' ? searchDetail : conversationDetail) ? (
                  <Button
                    type="button"
                    size="sm"
                    variant={showGraph ? 'secondary' : 'outline'}
                    className="gap-1.5"
                    onClick={() => {
                      if (showGraph) {
                        setShowGraph(false)
                        setFlowOpen(false)
                        setSelectedStageId(activeInitialStageId)
                      } else {
                        setShowGraph(true)
                      }
                    }}
                  >
                    <Bug className="h-3.5 w-3.5" />
                    {showGraph ? 'Close' : 'Debug'}
                  </Button>
                ) : null}
                <DrawerClose
                  aria-label="Close details panel"
                  className="shrink-0 rounded-md p-1 text-muted-foreground hover:text-foreground"
                >
                  <span className="sr-only">Close details panel</span>
                  <X className="h-4 w-4" />
                </DrawerClose>
              </div>
            </div>
            <DrawerDescription className="sr-only">Conversation details panel</DrawerDescription>
          </DrawerHeader>

          {accessory}

          <div className="min-h-0 flex-1 overflow-hidden p-4">
            {isDetailLoading ? (
              <div className="flex h-full items-center justify-center">
                <LogoSpinner imageClassName="h-7 w-7" />
              </div>
            ) : detailError ? (
              <div className="rounded-lg border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive">
                {detailError}
              </div>
            ) : (selectedItem?.kind === 'chat' || selectedItem?.kind === 'contact') && conversationDetail ? (
              <div className={`grid h-full min-h-0 gap-4 ${showGraph ? 'xl:grid-cols-[minmax(280px,0.8fr)_minmax(0,1.2fr)]' : ''}`}>
                <div className="min-h-0 overflow-y-auto pr-1">
                  {selectedItem.kind === 'contact' && contactDetail ? (
                    <ContactRequestPanel contact={contactDetail.contact} className="mb-4" />
                  ) : null}
                  <VisitorPanel
                    conversation={conversationDetail}
                    onSelectConversation={(conversationId) => onSelectedItemChange({ kind: 'chat', id: conversationId })}
                    className="mb-4"
                  />
                  <ConversationAttributes
                    attributes={attributes}
                    editing={attributeEditingFor(conversationDetail, applyAttributeChange)}
                    className="mb-4"
                  />
                  {selectedItem.kind === 'chat' ? (
                    <ConversationConsents
                      conversationId={selectedItem.id}
                      routineNamesById={routineNamesById}
                      onWithdrawn={handleConsentWithdrawn}
                      className="mb-4"
                    />
                  ) : null}
                  {conversationDetail.hasOlderMessages ? (
                    <div className="mb-3 flex justify-center">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={isDetailLoading || !conversationDetail.nextCursor}
                        onClick={() => void loadOlderMessages()}
                      >
                        Load older messages
                      </Button>
                    </div>
                  ) : null}
                  <ChatMessageThread
                    messages={renderedConversationMessages.map((message) =>
                      // History messages already have a persisted DB id; the
                      // ChatMessageThread component derives `assistantMessageId`
                      // from `persistedAssistantMessageId`, which is only set
                      // by the live-streaming flow. Mirror it from `id` here so
                      // feedback + send-to-eval render on historical turns.
                      message.role === 'assistant'
                        ? { ...message, persistedAssistantMessageId: message.id }
                        : message
                    )}
                    onOpenDocument={handleOpenCitation}
                    onMessageSelect={handleSelectThreadMessage}
                    selectedMessageId={selectedThreadMessageId ?? undefined}
                    conversationId={selectedItem?.kind === 'chat' ? selectedItem.id : undefined}
                    evalCaptureEnabled={selectedItem?.kind === 'chat'}
                    analyticsSurface="history"
                    audience="operator"
                    activity={conversationActivity}
                    hasOlderMessages={conversationDetail.hasOlderMessages}
                    skillCatalog={skillCatalog}
                    routineMarkers={namedRoutineMarkers}
                    visitorImages={operatorVisitorImages(conversationDetail.workspaceId, conversationDetail.conversationId)}
                    linkUtm={linkUtm}
                  />
                </div>

                {showGraph ? (
                  <div className="min-h-0 overflow-y-auto rounded-xl border border-border/70 bg-background/50 p-4">
                    <TurnDiagnosticsPanel
                      diagnostics={buildHistoryTurnDiagnostics({
                        selectedThreadMessage,
                        diagnosticsMessage: selectedDiagnosticsAssistantMessage,
                        activityTrace: activeTrace,
                        activeEnvelope,
                      })}
                      routineNamesById={routineNamesById}
                      selectedStageId={selectedStageId}
                      onSelectLeafStage={setSelectedStageId}
                      onOpenTargetMessage={handleSelectThreadMessage}
                    />
                  </div>
                ) : null}
              </div>
            ) : selectedItem?.kind === 'search' && searchDetail ? (
              <div className={`grid h-full min-h-0 gap-4 ${showGraph ? 'xl:grid-cols-[minmax(280px,0.8fr)_minmax(0,1.2fr)]' : ''}`}>
                <div className="min-h-0 overflow-y-auto pr-1">
                  <div className="space-y-4">
                    <div>
                      <p className="text-lg font-medium text-foreground">{searchDetail.query}</p>
                      <p className="text-sm text-muted-foreground">
                        {searchDetail.resultCount} document{searchDetail.resultCount === 1 ? '' : 's'} retrieved
                      </p>
                    </div>

                    {searchDetail.results.length === 0 ? (
                      <div className="rounded-lg border border-dashed border-border p-6 text-sm text-muted-foreground">
                        No matching documents were stored for this search.
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {searchDetail.results.map((result) => (
                          <button
                            key={`${searchDetail.searchId}-${result.documentId}`}
                            type="button"
                            onClick={() => void handleOpenCitation(result.documentId)}
                            disabled={!result.actions.some((action) => action.type === 'open_document' && action.status === 'available')}
                            className="w-full rounded-lg border border-border bg-card p-4 text-left transition hover:border-primary/40 hover:bg-accent/20 disabled:cursor-not-allowed disabled:opacity-60"
                          >
                            <div className="space-y-2">
                              <div className="flex items-center gap-2">
                                <Search className="h-4 w-4 text-muted-foreground" />
                                <p className="text-sm font-medium text-foreground">{result.title}</p>
                              </div>
                              <p className="text-xs text-muted-foreground">
                                Rank {result.rank} • Score {result.score.toFixed(3)}
                              </p>
                              <MetadataBadges metadata={result.metadata} className="" />
                              {result.matchEvidence.map((evidence) => (
                                <p key={evidence} className="text-sm text-muted-foreground">
                                  {evidence}
                                </p>
                              ))}
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </div>

                {showGraph && searchDetail.activityTrace ? (
                  <div className="min-h-0 overflow-y-auto rounded-xl border border-border/70 bg-background/50 p-4">
                    <SearchDiagnosticsPanel
                      search={searchDetail}
                      selectedStageId={selectedStageId}
                      graphPane={
                        <ActivityTraceGraph
                          activityTrace={searchDetail.activityTrace}
                          selectedStageId={selectedStageId ?? searchDetail.activityTrace.stages[0]?.stageId ?? ''}
                          onSelectStage={setSelectedStageId}
                        />
                      }
                    />
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
                Select an activity entry to inspect it.
              </div>
            )}
          </div>

          {showGraph && activeEnvelope ? (
            <TurnFlowOverlay
              key={activeEnvelope.spine.traceId}
              open={flowOpen}
              envelope={activeEnvelope}
              leafTrace={activeTrace}
              onClose={() => setFlowOpen(false)}
              // Pass the drawer's already-authorized conversation messages so the
              // overlay can show user/history/answer text without the trace
              // envelope embedding raw content.
              messages={renderedConversationMessages}
              assistantMessageId={selectedDiagnosticsAssistantMessage?.id}
            />
          ) : null}
        </DrawerContent>
      </Drawer>

      <HistoryDocumentDialog
        open={isDocumentDialogOpen}
        isLoading={isDocumentLoading}
        error={documentError}
        document={documentDetail}
        onOpenChange={handleDocumentDialogOpenChange}
      />
    </>
  )
}
