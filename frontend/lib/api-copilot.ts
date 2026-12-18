import { API_BASE, buildError, getStoredActiveWorkspaceId, request } from './api-client'
import type { DashboardRouteState } from './dashboard-routes'
import { conversationIdFromNeedsAttentionRouteItemId } from './needs-attention-route'

export const COPILOT_PAGE_VIEWS = [
  'activity',
  'history',
  'agent',
  'documents',
  'workbench',
  'quality',
  'evals',
  'copilot',
  'other',
] as const

export type CopilotPageView = (typeof COPILOT_PAGE_VIEWS)[number]

export interface CopilotPageContext {
  view: CopilotPageView | null
  agentId: string | null
  conversationId: string | null
  selection: string | null
  entities: CopilotPageEntity[]
}

// Mirrors backend/src/modules/operatorCopilot/contracts.ts's copilotPageEntityTypes, the runtime
// list the copilot turn schema accepts for pageContext.entities. There is no shared package
// between the two runtimes, so backend/tests/unit/operatorCopilot/copilot-contracts.test.ts
// parses this file's source to keep the two declarations from drifting apart again — do not
// widen this without adding the value on the backend side (and vice versa).
export const COPILOT_PAGE_ENTITY_TYPES = ['agent', 'conversation', 'routine', 'directive', 'document', 'evalCase'] as const

export type CopilotPageEntityType = (typeof COPILOT_PAGE_ENTITY_TYPES)[number]

export interface CopilotPageEntity {
  type: CopilotPageEntityType
  id: string
  label: string
  focused: boolean
}

export interface CopilotAvailability {
  available: boolean
  reason: 'ok' | 'no_llm_capability'
  canManage: boolean
  /** The proposal kinds this operator may apply. Applying writes to the domain a proposal targets,
   * so a document manager and an agent manager can each apply some cards and not others. */
  applyableProposalTargets?: CopilotProposalTargetType[]
}

/**
 * What Ray's empty panel shows. While setup is open (`phase: 'setup'`) every suggestion is a next
 * incomplete step with the dashboard path that completes it; once setup is over it is a set of
 * open-ended requests to send Ray. `greeting` is null when there is no copy to show.
 * `firstConversationHappened` is the only thing that licenses retrospective copy: null means the
 * server could not say, which reads as no.
 */
export type CopilotEmptySuggestion =
  | { kind: 'setup_outcome'; outcome: string; text: string; href: string }
  | { kind: 'prompt'; intent: string; text: string }

export interface CopilotEmptyState {
  phase: 'setup' | 'open'
  firstConversationHappened: boolean | null
  greeting: string | null
  suggestions: CopilotEmptySuggestion[]
}

export type CopilotConversationStatus = 'idle' | 'running'
export type CopilotMessageRole = 'operator' | 'copilot'
export type CopilotOutcomeStatus = 'completed' | 'budget_exhausted' | 'failed'
/**
 * What a proposal changes. The first-party types (directive, agent, routine, document, workspace
 * setting, ...) are linked by the card itself; an application module can contribute a type the
 * dashboard has never heard of, whose card carries a `presentation` to link instead.
 */
export type CopilotProposalTargetType = string
export type CopilotProposalStatus = 'pending' | 'applied' | 'dismissed' | 'failed' | 'stale'

/** Where an applied contributed proposal's card links to. */
export interface CopilotProposalPresentation {
  /** What the link names, as in "Open usage alerts". */
  label: string
  /** A path inside the workspace's dashboard, relative to its root, such as `/settings`. */
  dashboardPath: string
}

/** What the card states about replays run before the draft. Absent when nothing was measured. */
export interface CopilotProposalEvidenceSummary {
  total: number
  improved: number
  regressed: number
  unchanged: number
  stale: number
}

export interface CopilotProposalEvidenceCase {
  caseId: string
  caseName: string
  runId: string
  before: 'pending' | 'passing' | 'failing' | 'error'
  after: 'pass' | 'fail' | 'error' | 'recorded'
  stale: boolean
}

export interface CopilotProposalSummary {
  id: string
  targetType: CopilotProposalTargetType
  targetLabel: string
  summary: string
  status: CopilotProposalStatus
  reason?: string | null
  evidence?: CopilotProposalEvidenceSummary
  /**
   * True only for a proposal that permanently deletes its target rather than updating it (e.g.
   * a directive removal). Absent, not false, for an ordinary update. Read this instead of
   * parsing `summary`'s prose for irreversibility - the backend already distinguishes a removal
   * structurally (proposalAdapters.ts's `op: "remove"` discriminator) and carries that signal
   * through the card itself.
   */
  removal?: boolean
  /**
   * True only for a proposal that changes who can reach the agent - opening the anonymous chat
   * link, enabling the website embed, or widening its allowed origins - rather than what the agent
   * says. Absent, not false, for a wording change. Read this instead of parsing `summary`: the
   * backend decides reach against the settings the draft was made from, and a client re-deriving
   * it from field names would have to know which of them mean reach.
   */
  reach?: boolean
  /** Present only for a contributed target type: where the applied card links to. */
  presentation?: CopilotProposalPresentation
}

export interface CopilotProposalPreview {
  current: unknown
  proposed: unknown
}

export interface CopilotProposalTargetReference {
  agentId?: string | null
  directiveId?: string | null
  routineId?: string | null
  skillId?: string | null
  variableId?: string | null
  documentId?: string | null
  settingKey?: string | null
  id?: string | null
}

export interface CopilotProposalDetail extends CopilotProposalSummary {
  workspaceId: string
  targetRef?: CopilotProposalTargetReference
  target?: CopilotProposalTargetReference
  preview: CopilotProposalPreview
  currentVersionMatches: boolean
  reason?: string | null
  failureReason?: string | null
  appliedRef?: Record<string, unknown> | null
  /** Required by the contract and null when nothing was measured, never absent. */
  evidenceCases: CopilotProposalEvidenceCase[] | null
  reviewedOperation?: {
    requirement: 'conversation' | 'signed_in_approval'
    effect: { exposure: 'draft' | 'live'; reversibility: 'reversible' | 'irreversible'; metered: boolean }
    reviewDigest: string
    reviewCode: string
    expiresAt: string | null
    approvedAt: string | null
    clientName: string | null
    /** The producer's one-line statement of intent; null when it gave none. */
    summary?: string | null
    /** True when the change alters who can reach an agent. */
    reach?: boolean
    affectedAgents?: { agents: Array<{ id: string; name: string }>; truncated: boolean }
    review: unknown
  } | null
}

export interface CopilotProposalApplyResult {
  status: Extract<CopilotProposalStatus, 'applied' | 'failed' | 'stale'>
  appliedRef?: Record<string, unknown> | null
  reason?: string | null
}

export interface CopilotConversationSummary {
  id: string
  title: string | null
  status: CopilotConversationStatus
  createdAt: string
  updatedAt: string
}

export interface CopilotActivitySummary {
  tool: string
  outcome: 'completed' | 'failed'
  entity?: CopilotEntityReference
}

export interface CopilotEntityReference {
  /**
   * A dashboard-link hint attached by the server (a tool's dashboardSubject/describeEntity) or
   * built locally from a proposal's targetType (e.g. "proposal", "workspace_settings",
   * "agent_skill"). Unlike CopilotPageEntity.type above, this is never sent back to the backend
   * as part of pageContext.entities and is not validated against a closed enum there either — the
   * backend's own CopilotEntityReference types this field as a plain string for the same reason.
   * Keep it a string, not CopilotPageEntityType, or a new value here would reintroduce the
   * client/runtime enum drift the comment on COPILOT_PAGE_ENTITY_TYPES warns about.
   */
  type: string
  /** Absent for a singleton subject such as the workspace's ingestion settings. */
  id?: string
}

export interface CopilotOperatorMessage {
  id: string
  role: 'operator'
  content: string
  createdAt: string
}

/**
 * A card a Ray message carries, presented from server state on every read and on the live `card`
 * event alike. `data` is the card type's own shape; the surface that renders a type narrows it.
 */
export interface CopilotMessageCard {
  cardId: string
  cardType: string
  data: Record<string, unknown>
  answeredAt: string | null
  /** The operator message that answered the card: the thread shows it as the card's receipt. */
  answerMessageId: string | null
}

export interface CopilotAnswerMessage {
  id: string
  role: 'copilot'
  content: string
  createdAt: string
  outcome: CopilotOutcomeStatus
  activity: CopilotActivitySummary[]
  proposals: CopilotProposalSummary[]
  /** Absent from servers that predate message cards. */
  cards?: CopilotMessageCard[]
}

export type CopilotMessage = CopilotOperatorMessage | CopilotAnswerMessage

export interface CopilotConversationDetail extends CopilotConversationSummary {
  messages: CopilotMessage[]
}

/** A click on a card, settled before Ray's turn runs; `message` is then the label clicked. */
export interface CopilotCardAnswer {
  cardId: string
  answer: Record<string, unknown>
}

export interface CopilotTurnRequest {
  conversationId: string | null
  message: string
  pageContext: CopilotPageContext
  cardAnswer?: CopilotCardAnswer
}

/** The newest message of a conversation, read to notice a message Ray wrote while nobody was typing. */
export interface CopilotConversationHead {
  latestMessageId: string | null
  status: CopilotConversationStatus
}

export interface CopilotConversationEvent {
  conversationId: string
  turnId: string
}

export type CopilotActivityStage = 'started' | 'completed' | 'failed'

export interface CopilotActivityEvent {
  toolCallId: string
  tool: string
  stage: CopilotActivityStage
  entity?: CopilotEntityReference
}

export interface CopilotProposalEvent {
  proposalId: string
  targetType: CopilotProposalTargetType
  targetLabel: string
  summary: string
  evidence?: CopilotProposalEvidenceSummary
  removal?: boolean
  reach?: boolean
  presentation?: CopilotProposalPresentation
}

export interface CopilotChunkEvent {
  text: string
}

export interface CopilotOutcomeEvent {
  status: CopilotOutcomeStatus
}

export interface CopilotStreamResult {
  conversationId: string
  turnId: string
  answer: string
  outcome: CopilotOutcomeStatus | null
}

export interface CopilotStreamHandlers {
  onConversation?: (event: CopilotConversationEvent) => void
  onActivity?: (event: CopilotActivityEvent) => void
  onProposal?: (event: CopilotProposalEvent) => void
  onCard?: (event: CopilotMessageCard) => void
  onChunk?: (event: CopilotChunkEvent) => void
  onOutcome?: (event: CopilotOutcomeEvent) => void
  onDone?: () => void
}

export const deriveCopilotPageContext = (
  routeState: Pick<DashboardRouteState, 'section' | 'agentId' | 'activityTab' | 'historyItemKind' | 'historyItemId'> & {
    agentTab?: DashboardRouteState['agentTab']
  },
): CopilotPageContext => {
  const agentId = routeState.agentId ?? null
  const conversationId = routeState.historyItemKind === 'chat'
    ? routeState.historyItemId ?? null
    : routeState.historyItemKind === 'inbox'
      ? conversationIdFromNeedsAttentionRouteItemId(routeState.historyItemId)
      : null

  switch (routeState.section) {
    case 'activity':
      return {
        view: routeState.activityTab === 'all' ? 'history' : 'activity',
        agentId,
        conversationId,
        selection: null,
        entities: [],
      }
    case 'agents':
      return { view: routeState.agentTab === 'chat' ? 'workbench' : 'agent', agentId, conversationId: null, selection: null, entities: [] }
    case 'knowledge':
      return { view: 'documents', agentId, conversationId: null, selection: null, entities: [] }
    case 'quality':
      return { view: 'quality', agentId, conversationId, selection: null, entities: [] }
    case 'eval':
      return { view: 'evals', agentId, conversationId: null, selection: null, entities: [] }
    case 'copilot':
      return {
        view: 'copilot',
        agentId,
        conversationId,
        selection: null,
        entities: [],
      }
    default:
      return { view: 'other', agentId, conversationId: null, selection: null, entities: [] }
  }
}

export const buildCopilotPageContext = (
  routeState: Parameters<typeof deriveCopilotPageContext>[0],
  entities: readonly CopilotPageEntity[] = [],
  selection: string | null = null,
): CopilotPageContext => {
  const base = deriveCopilotPageContext(routeState)
  return {
    ...base,
    selection: selection?.trim().slice(0, 2000) || null,
    entities: entities.slice(0, 30).map((entity) => ({
      ...entity,
      label: entity.label.trim().slice(0, 120) || entity.id,
    })),
  }
}

const parseSseEvent = (rawEvent: string): { eventName: string; data: string } => {
  const dataLines: string[] = []
  let eventName = 'message'

  for (const line of rawEvent.replaceAll('\r', '').split('\n')) {
    if (line.startsWith('event:')) {
      eventName = line.slice(6).trim()
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trim())
    }
  }

  return { eventName, data: dataLines.join('\n') }
}

export const streamCopilotEvents = async (
  response: Response,
  handlers: CopilotStreamHandlers = {},
): Promise<CopilotStreamResult> => {
  if (!response.body) {
    throw new Error('Ray streaming response body was unavailable.')
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let conversationId = ''
  let turnId = ''
  let answer = ''
  let outcome: CopilotOutcomeStatus | null = null

  const flushEvent = (rawEvent: string) => {
    if (!rawEvent.trim()) return

    const parsed = parseSseEvent(rawEvent)
    if (!parsed.data) return

    const payload = JSON.parse(parsed.data) as Record<string, unknown>
    const eventName = parsed.eventName === 'message' && typeof payload.type === 'string'
      ? payload.type
      : parsed.eventName

    switch (eventName) {
      case 'conversation': {
        const event = payload as unknown as CopilotConversationEvent
        conversationId = event.conversationId
        turnId = event.turnId
        handlers.onConversation?.(event)
        break
      }
      case 'activity':
        handlers.onActivity?.(payload as unknown as CopilotActivityEvent)
        break
      case 'proposal':
        handlers.onProposal?.(payload as unknown as CopilotProposalEvent)
        break
      case 'card':
        handlers.onCard?.(payload as unknown as CopilotMessageCard)
        break
      case 'chunk': {
        const event = payload as unknown as CopilotChunkEvent
        answer += event.text
        handlers.onChunk?.(event)
        break
      }
      case 'outcome': {
        const event = payload as unknown as CopilotOutcomeEvent
        outcome = event.status
        handlers.onOutcome?.(event)
        break
      }
      case 'done':
        handlers.onDone?.()
        break
      default:
        break
    }
  }

  while (true) {
    const { done, value } = await reader.read()
    buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done })

    let delimiter = buffer.match(/\r?\n\r?\n/)
    while (delimiter?.index !== undefined) {
      flushEvent(buffer.slice(0, delimiter.index))
      buffer = buffer.slice(delimiter.index + delimiter[0].length)
      delimiter = buffer.match(/\r?\n\r?\n/)
    }

    if (done) break
  }

  if (buffer.trim()) flushEvent(buffer)

  return { conversationId, turnId, answer, outcome }
}

const copilotPath = (suffix: string) => `/copilot${suffix}`

export const copilotApi = {
  getAvailability(signal?: AbortSignal, workspaceId?: string): Promise<CopilotAvailability> {
    return request<CopilotAvailability>(copilotPath('/availability'), {
      method: 'GET',
      signal,
      headers: workspaceId ? { 'X-Workspace-Id': workspaceId } : undefined,
    }, { withSession: true })
  },

  getEmptyState(locale: string | null, signal?: AbortSignal): Promise<CopilotEmptyState> {
    const query = locale ? `?locale=${encodeURIComponent(locale)}` : ''
    return request<CopilotEmptyState>(copilotPath(`/empty-state${query}`), { method: 'GET', signal }, { withSession: true })
  },

  listConversations(signal?: AbortSignal): Promise<{ conversations: CopilotConversationSummary[] }> {
    return request(copilotPath('/conversations'), { method: 'GET', signal }, { withSession: true })
  },

  getConversation(conversationId: string, signal?: AbortSignal): Promise<CopilotConversationDetail> {
    return request(copilotPath(`/conversations/${encodeURIComponent(conversationId)}`), { method: 'GET', signal }, { withSession: true })
  },

  getConversationHead(conversationId: string, signal?: AbortSignal): Promise<CopilotConversationHead> {
    return request(copilotPath(`/conversations/${encodeURIComponent(conversationId)}/head`), { method: 'GET', signal }, { withSession: true })
  },

  getProposal(proposalId: string, signal?: AbortSignal, workspaceId?: string): Promise<CopilotProposalDetail> {
    return request(copilotPath(`/proposals/${encodeURIComponent(proposalId)}`), {
      method: 'GET',
      signal,
      headers: workspaceId ? { 'X-Workspace-Id': workspaceId } : undefined,
    }, { withSession: true })
  },

  /** `excludedItemKeys` names the items of a bundled proposal the operator unticked; only a bundle takes them. */
  applyProposal(proposalId: string, workspaceId?: string, selection?: { excludedItemKeys: string[] }): Promise<CopilotProposalApplyResult> {
    const withSelection = selection && selection.excludedItemKeys.length > 0
    const headers = {
      ...(withSelection ? { 'Content-Type': 'application/json', 'X-Radioso-CSRF': '1' } : {}),
      ...(workspaceId ? { 'X-Workspace-Id': workspaceId } : {}),
    }
    return request(copilotPath(`/proposals/${encodeURIComponent(proposalId)}/apply`), {
      method: 'POST',
      ...(withSelection ? { body: JSON.stringify({ excludedItemKeys: selection.excludedItemKeys }) } : {}),
      headers: Object.keys(headers).length > 0 ? headers : undefined,
    }, { withSession: true })
  },

  approveProposal(proposalId: string, reviewDigest: string, workspaceId?: string): Promise<{ status: 'approved' | 'expired' | 'not_pending' | 'digest_mismatch' }> {
    return request(copilotPath(`/proposals/${encodeURIComponent(proposalId)}/approve`), {
      method: 'POST', body: JSON.stringify({ reviewDigest }), headers: { 'Content-Type': 'application/json', 'X-Radioso-CSRF': '1', ...(workspaceId ? { 'X-Workspace-Id': workspaceId } : {}) },
    }, { withSession: true })
  },

  dismissProposal(proposalId: string, workspaceId?: string, reason?: 'declined'): Promise<{ status: 'dismissed' }> {
    return request(copilotPath(`/proposals/${encodeURIComponent(proposalId)}/dismiss`), {
      method: 'POST',
      body: JSON.stringify(reason ? { reason } : {}),
      headers: { 'Content-Type': 'application/json', 'X-Radioso-CSRF': '1', ...(workspaceId ? { 'X-Workspace-Id': workspaceId } : {}) },
    }, { withSession: true })
  },

  async deleteConversation(conversationId: string): Promise<void> {
    await request<void>(copilotPath(`/conversations/${encodeURIComponent(conversationId)}`), { method: 'DELETE' }, { withSession: true })
  },

  async streamTurn(data: CopilotTurnRequest, handlers: CopilotStreamHandlers = {}): Promise<CopilotStreamResult> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Forwarded-Prefix': '/backend',
    }
    const workspaceId = getStoredActiveWorkspaceId()
    if (workspaceId) {
      headers['X-Workspace-Id'] = workspaceId
    }
    const response = await fetch(`${API_BASE}${copilotPath('/turns')}`, {
      method: 'POST',
      cache: 'no-store',
      credentials: 'include',
      headers,
      body: JSON.stringify(data),
    })

    if (!response.ok) {
      throw await buildError(response)
    }

    return streamCopilotEvents(response, handlers)
  },
}

export const isCopilotApiErrorStatus = (error: unknown, status: number): boolean =>
  Boolean(error && typeof error === 'object' && 'status' in error && error.status === status)
