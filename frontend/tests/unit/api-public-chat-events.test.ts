import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api-client', async (importActual) => ({
  ...(await importActual<typeof import('@/lib/api-client')>()),
  attachAnonymousSessionHeader: (_token: string, headers: Record<string, string>) => headers,
  persistAnonymousSessionHeader: () => undefined,
}))

import { publicChatApi } from '@/lib/api-public-chat'

const eventStream = (body: string) =>
  new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })

describe('reading a visitor conversation event stream', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('passes on the events and the reconnect delay the server sends as it ends the stream', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => eventStream([
      'event: ready\ndata: {"conversationId":"conversation-1"}\n\n',
      ': heartbeat\n\n',
      'event: message.created\ndata: {"conversationId":"conversation-1","messageId":"message-1","createdAt":"2026-06-01T10:00:00.000Z"}\n\n',
      'event: end\nretry: 2500\ndata: {"conversationId":"conversation-1"}\n\n',
    ].join(''))))
    const onEvent = vi.fn()
    const onRetry = vi.fn()

    await publicChatApi.streamConversationEvents('chat-token', 'conversation-1', { onEvent, onRetry })

    expect(onEvent.mock.calls.map(([event]) => event)).toEqual([
      { type: 'ready', conversationId: 'conversation-1' },
      { type: 'message.created', conversationId: 'conversation-1', messageId: 'message-1', createdAt: '2026-06-01T10:00:00.000Z' },
    ])
    expect(onRetry).toHaveBeenCalledExactlyOnceWith(2_500)
  })

  it('ignores a reconnect delay that is not a whole number of milliseconds', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => eventStream('retry: soon\n\nretry: -5\n\n')))
    const onRetry = vi.fn()

    await publicChatApi.streamConversationEvents('chat-token', 'conversation-1', { onRetry })

    expect(onRetry).not.toHaveBeenCalled()
  })
})
