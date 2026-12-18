// What happened to each address and to the webhook of each notice, as GET /notification-deliveries reports it.

const notificationDeliveryKinds = ['contact_request', 'approval', 'handoff', 'completion', 'test'] as const
const notificationDeliveryOutcomes = [
  'sent',
  'skipped_unconfirmed',
  'skipped_revoked',
  'skipped_suppressed',
  'skipped_cap',
  'not_dispatched',
  'failed',
] as const

type NotificationDeliveryKind = (typeof notificationDeliveryKinds)[number]
export type NotificationDeliveryOutcome = (typeof notificationDeliveryOutcomes)[number]

interface NotificationDeliveryBase {
  id: string
  agentId: string | null
  /** Null for a notice that has no conversation. */
  conversationId: string | null
  kind: NotificationDeliveryKind
  outcome: NotificationDeliveryOutcome
  /** When a person confirmed a test notice's copy through its link; null until then, and for every other row. */
  receivedAt: string | null
  /** When the notice was first handled. */
  createdAt: string
  updatedAt: string
}

/** One address of a notice, or its webhook, which is named by its host and never by its URL. */
export type EmailNotificationDelivery = NotificationDeliveryBase & { channel: 'email'; recipientEmail: string; webhookHost: null }
export type WebhookNotificationDelivery = NotificationDeliveryBase & { channel: 'webhook'; recipientEmail: null; webhookHost: string }
export type NotificationDelivery = EmailNotificationDelivery | WebhookNotificationDelivery

export const notificationDeliveryRecipientLabel = (delivery: NotificationDelivery): string =>
  delivery.channel === 'webhook' ? `Webhook ${delivery.webhookHost}` : delivery.recipientEmail

export interface NotificationDeliveryPage {
  items: NotificationDelivery[]
  nextCursor: string | null
}

export const NOTIFICATION_DELIVERY_KIND_LABELS: Record<NotificationDeliveryKind, string> = {
  contact_request: 'Contact request',
  approval: 'Approval',
  handoff: 'Hand-off',
  completion: 'Completion',
  test: 'Test notice',
}

export const NOTIFICATION_DELIVERY_OUTCOME_LABELS: Record<NotificationDeliveryOutcome, string> = {
  sent: 'Sent',
  skipped_unconfirmed: 'Not sent: not confirmed',
  skipped_revoked: 'Not sent: stopped by the recipient',
  skipped_suppressed: 'Not sent: bounced or reported as spam',
  skipped_cap: 'Not sent: limit reached',
  not_dispatched: 'Not sent: email delivery is off',
  failed: 'Failed',
}

/** Only an address that has not confirmed can be asked again; the other skips are the recipient's or the platform's. */
export const canResendConfirmation = (delivery: NotificationDelivery): delivery is EmailNotificationDelivery =>
  delivery.channel === 'email' && delivery.outcome === 'skipped_unconfirmed'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/** One row, or null when it is not a shape this dashboard can show truthfully. */
const parseDelivery = (value: unknown): NotificationDelivery | null => {
  if (!isRecord(value)) return null
  const { id, agentId, conversationId, kind, channel, recipientEmail, webhookHost, outcome, receivedAt, createdAt, updatedAt } = value
  if (typeof id !== 'string' || (conversationId !== null && typeof conversationId !== 'string')) return null
  if (agentId !== null && typeof agentId !== 'string') return null
  if (!notificationDeliveryKinds.includes(kind as NotificationDeliveryKind)) return null
  if (!notificationDeliveryOutcomes.includes(outcome as NotificationDeliveryOutcome)) return null
  if (typeof createdAt !== 'string' || typeof updatedAt !== 'string') return null
  // A row from a backend that predates receipts has no receivedAt, which reads the same as not confirmed.
  if (receivedAt !== undefined && receivedAt !== null && typeof receivedAt !== 'string') return null
  const base = {
    id,
    agentId,
    conversationId,
    kind: kind as NotificationDeliveryKind,
    outcome: outcome as NotificationDeliveryOutcome,
    receivedAt: receivedAt ?? null,
    createdAt,
    updatedAt,
  }
  if (channel === 'email' && typeof recipientEmail === 'string' && webhookHost === null) {
    return { ...base, channel, recipientEmail, webhookHost }
  }
  if (channel === 'webhook' && recipientEmail === null && typeof webhookHost === 'string') {
    return { ...base, channel, recipientEmail, webhookHost }
  }
  return null
}

/**
 * A page of the log. A row this dashboard cannot show (a stale tab meeting a newer row shape) is
 * left out, so one row never blanks the list; a payload that is not a page at all is an error.
 */
export const parseNotificationDeliveryPage = (payload: unknown): NotificationDeliveryPage => {
  if (!isRecord(payload) || !Array.isArray(payload.items)) throw new Error('Notification deliveries must be a page of items.')
  const { nextCursor } = payload
  if (nextCursor !== null && typeof nextCursor !== 'string') throw new Error('Notification deliveries have an invalid cursor.')
  return { items: payload.items.flatMap((item) => parseDelivery(item) ?? []), nextCursor }
}

/** Appends a further page, dropping any row the first page already holds. */
export const appendNotificationDeliveryPage = (
  current: readonly NotificationDelivery[],
  next: readonly NotificationDelivery[],
): NotificationDelivery[] => {
  const seen = new Set(current.map((item) => item.id))
  return [...current, ...next.filter((item) => !seen.has(item.id))]
}
