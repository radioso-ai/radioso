import type { HandOffResultKind, LaunchCopy, NoticeRefusalReason, RoutineRunOutcome, VisitorChannel } from './copy-launch'

/**
 * What the first-conversation card reads from its data: when and where the conversation began, the
 * routine that ran, and what came of the hand-off. Rows and enums only; nothing a visitor wrote.
 */

interface FirstConversationData {
  conversationId: string | null
  startedAt: string
  channel: VisitorChannel | null
  routine: { outcome: RoutineRunOutcome | null } | null
  result: { kind: HandOffResultKind; reason: NoticeRefusalReason | null }
  /** Whose the conversation was once the operator said so; null while the question is open. */
  answeredBy: 'operator' | 'visitor' | null
  /** The operator's own notice destination, when the notice went out. */
  recipient: string | null
}

const RESULT_KINDS: readonly HandOffResultKind[] = ['handoff_sent', 'mail_not_sent', 'notice_refused', 'notice_queued', 'routine_running', 'answered']
const REFUSALS: readonly NoticeRefusalReason[] = ['skipped_unconfirmed', 'skipped_revoked', 'skipped_suppressed', 'skipped_cap', 'failed']
const OUTCOMES: readonly RoutineRunOutcome[] = ['complete', 'handoff', 'action', 'stuck', 'consent_declined', 'abandoned']
const CHANNELS: readonly VisitorChannel[] = ['anonymous', 'website_embed']

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

export const readFirstConversation = (data: Record<string, unknown>): FirstConversationData | null => {
  const { result, routine } = data
  if (typeof data.startedAt !== 'string' || !isRecord(result)) return null
  const kind = RESULT_KINDS.find((candidate) => candidate === result.kind)
  if (!kind) return null
  return {
    conversationId: typeof data.conversationId === 'string' ? data.conversationId : null,
    startedAt: data.startedAt,
    channel: CHANNELS.find((candidate) => candidate === data.channel) ?? null,
    routine: isRecord(routine) ? { outcome: OUTCOMES.find((candidate) => candidate === routine.outcome) ?? null } : null,
    result: { kind, reason: REFUSALS.find((candidate) => candidate === result.reason) ?? null },
    recipient: typeof data.recipient === 'string' && data.recipient ? data.recipient : null,
    answeredBy: data.answeredBy === 'operator' || data.answeredBy === 'visitor' ? data.answeredBy : null,
  }
}

/**
 * The hand-off's result as one line. A notice the mail driver recorded without sending, the common
 * state of a new server, points at the mail-setup page; a refused notice names its reason.
 */
export const resultLine = (result: FirstConversationData['result'], copy: Pick<LaunchCopy, 'fcResults' | 'fcRefusals' | 'fcNoticeSentTo'>, recipient: string | null = null): { text: string; mailSetupHelp: boolean } => {
  const base = result.kind === 'handoff_sent' && recipient ? copy.fcNoticeSentTo(recipient) : copy.fcResults[result.kind]
  const text = result.kind === 'notice_refused' && result.reason ? `${base}: ${copy.fcRefusals[result.reason]}` : base
  return { text, mailSetupHelp: result.kind === 'mail_not_sent' }
}

export const routineLine = (routine: FirstConversationData['routine'], copy: Pick<LaunchCopy, 'fcRoutineRan' | 'fcRoutineOutcomes'>): string | null =>
  routine ? copy.fcRoutineRan(routine.outcome ? copy.fcRoutineOutcomes[routine.outcome] : null) : null
