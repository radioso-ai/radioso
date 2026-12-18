import { describe, expect, it } from 'vitest'

import {
  appendNotificationDeliveryPage,
  canResendConfirmation,
  notificationDeliveryRecipientLabel,
  parseNotificationDeliveryPage,
  type EmailNotificationDelivery,
  type WebhookNotificationDelivery,
} from '@/lib/notification-deliveries'

const delivery = (overrides: Partial<EmailNotificationDelivery> = {}): EmailNotificationDelivery => ({
  id: '44444444-4444-4444-8444-444444444444',
  agentId: '22222222-2222-4222-8222-222222222222',
  conversationId: '33333333-3333-4333-8333-333333333333',
  kind: 'handoff',
  channel: 'email',
  recipientEmail: 'front-desk@example.com',
  webhookHost: null,
  outcome: 'skipped_unconfirmed',
  receivedAt: null,
  createdAt: '2026-11-07T10:00:00.000Z',
  updatedAt: '2026-11-07T10:00:05.000Z',
  ...overrides,
})

const webhookDelivery = (overrides: Partial<WebhookNotificationDelivery> = {}): WebhookNotificationDelivery => ({
  ...delivery(),
  channel: 'webhook',
  recipientEmail: null,
  webhookHost: 'hooks.example',
  outcome: 'sent',
  ...overrides,
})

describe('parseNotificationDeliveryPage', () => {
  it('reads a page and its cursor', () => {
    expect(parseNotificationDeliveryPage({ items: [delivery()], nextCursor: 'next' }))
      .toEqual({ items: [delivery()], nextCursor: 'next' })
    expect(parseNotificationDeliveryPage({ items: [], nextCursor: null })).toEqual({ items: [], nextCursor: null })
  })

  it('reads a test notice with no conversation and the time its copy was confirmed', () => {
    const received = delivery({ kind: 'test', conversationId: null, outcome: 'sent', receivedAt: '2026-11-07T10:03:00.000Z' })
    const waiting = delivery({ id: 'b', kind: 'test', conversationId: null, outcome: 'sent' })

    expect(parseNotificationDeliveryPage({ items: [received, waiting], nextCursor: null }).items).toEqual([received, waiting])
  })

  it('reads a row from a backend that predates receipts as not confirmed, and drops one with a malformed time', () => {
    const legacy: Record<string, unknown> = { ...delivery() }
    delete legacy.receivedAt

    expect(parseNotificationDeliveryPage({ items: [legacy, { ...delivery({ id: 'b' }), receivedAt: 5 }], nextCursor: null }).items)
      .toEqual([delivery()])
  })

  it('reads a webhook row by its host', () => {
    const webhook = webhookDelivery()

    expect(parseNotificationDeliveryPage({ items: [webhook], nextCursor: null }).items).toEqual([webhook])
  })

  it('accepts a delivery with no conversation', () => {
    expect(parseNotificationDeliveryPage({ items: [delivery({ conversationId: null })], nextCursor: null }).items[0]?.conversationId).toBeNull()
  })

  it('drops a row it cannot show instead of blanking the page', () => {
    const webhookWithoutHost = { ...delivery({ id: 'b' }), channel: 'webhook', recipientEmail: null }
    const emailWithoutAddress = { ...delivery({ id: 'c' }), recipientEmail: null }
    const unknownChannel = { ...delivery({ id: 'd' }), channel: 'fax' }
    const laterKind = { ...delivery({ id: 'e' }), kind: 'newsletter' }
    const laterOutcome = { ...delivery({ id: 'f' }), outcome: 'delivered' }
    const notAnObject = 'row'
    const rows = [delivery({ id: 'a' }), webhookWithoutHost, emailWithoutAddress, unknownChannel, laterKind, laterOutcome, notAnObject, webhookDelivery({ id: 'g' })]

    expect(parseNotificationDeliveryPage({ items: rows, nextCursor: null }).items.map((item) => item.id)).toEqual(['a', 'g'])
  })

  it('accepts a delivery whose agent is gone', () => {
    expect(parseNotificationDeliveryPage({ items: [delivery({ agentId: null })], nextCursor: null }).items[0]?.agentId).toBeNull()
  })

  it('rejects a payload the dashboard cannot show truthfully', () => {
    expect(() => parseNotificationDeliveryPage(null)).toThrow()
    expect(() => parseNotificationDeliveryPage({ items: 'none', nextCursor: null })).toThrow()
    expect(() => parseNotificationDeliveryPage({ items: [], nextCursor: 3 })).toThrow()
  })
})

describe('appendNotificationDeliveryPage', () => {
  it('adds a further page without repeating a row the list already holds', () => {
    const first = delivery({ id: 'a' })
    const second = delivery({ id: 'b' })
    const third = delivery({ id: 'c' })

    expect(appendNotificationDeliveryPage([first, second], [second, third]).map((item) => item.id)).toEqual(['a', 'b', 'c'])
  })
})

describe('notificationDeliveryRecipientLabel', () => {
  it('names an address, or the webhook by its host', () => {
    expect(notificationDeliveryRecipientLabel(delivery())).toBe('front-desk@example.com')
    expect(notificationDeliveryRecipientLabel(webhookDelivery()))
      .toBe('Webhook hooks.example')
  })
})

describe('canResendConfirmation', () => {
  it('offers a resend only for an address that has not confirmed', () => {
    expect(canResendConfirmation(delivery({ outcome: 'skipped_unconfirmed' }))).toBe(true)
    for (const outcome of ['sent', 'skipped_revoked', 'skipped_suppressed', 'skipped_cap', 'not_dispatched', 'failed'] as const) {
      expect(canResendConfirmation(delivery({ outcome }))).toBe(false)
    }
  })

  it('never offers one for a webhook', () => {
    expect(canResendConfirmation(webhookDelivery({ outcome: 'failed' }))).toBe(false)
  })
})
