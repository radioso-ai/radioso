import { afterEach, describe, expect, it, vi } from 'vitest'

const requestMock = vi.fn()
const buildErrorMock = vi.fn()

vi.mock('@/lib/api-client', () => ({
  API_BASE: '/backend/api/v1',
  buildError: buildErrorMock,
  request: requestMock,
  getStoredActiveWorkspaceId: () => 'workspace-1',
}))

describe('copilotApi', () => {
  afterEach(() => {
    requestMock.mockReset()
    buildErrorMock.mockReset()
    vi.restoreAllMocks()
  })

  it('uses dashboard session authorization for all CRUD adapters', async () => {
    requestMock
      .mockResolvedValueOnce({ available: true, reason: 'ok', canManage: true })
      .mockResolvedValueOnce({ conversations: [] })
      .mockResolvedValueOnce({ id: 'conversation-1', title: null, status: 'idle', createdAt: 'now', updatedAt: 'now', messages: [] })
      .mockResolvedValueOnce({ id: 'proposal-1', targetType: 'directive', targetLabel: 'Refund policy', summary: 'Add a refund rule', status: 'pending', preview: { current: null, proposed: { name: 'Refund policy' } }, currentVersionMatches: true })
      .mockResolvedValueOnce({ status: 'applied', appliedRef: { directiveId: 'directive-1' } })
      .mockResolvedValueOnce({ status: 'dismissed' })
      .mockResolvedValueOnce(undefined)

    const { copilotApi } = await import('@/lib/api-copilot')

    await copilotApi.getAvailability()
    await copilotApi.listConversations()
    await copilotApi.getConversation('conversation-1')
    await copilotApi.getProposal('proposal-1')
    await copilotApi.applyProposal('proposal-1')
    await copilotApi.dismissProposal('proposal-1')
    await copilotApi.deleteConversation('conversation-1')

    expect(requestMock).toHaveBeenNthCalledWith(
      1,
      '/copilot/availability',
      { method: 'GET', signal: undefined },
      { withSession: true },
    )
    expect(requestMock).toHaveBeenNthCalledWith(
      2,
      '/copilot/conversations',
      { method: 'GET', signal: undefined },
      { withSession: true },
    )
    expect(requestMock).toHaveBeenNthCalledWith(
      3,
      '/copilot/conversations/conversation-1',
      { method: 'GET', signal: undefined },
      { withSession: true },
    )
    expect(requestMock).toHaveBeenNthCalledWith(
      4,
      '/copilot/proposals/proposal-1',
      { method: 'GET', signal: undefined },
      { withSession: true },
    )
    expect(requestMock).toHaveBeenNthCalledWith(
      5,
      '/copilot/proposals/proposal-1/apply',
      { method: 'POST' },
      { withSession: true },
    )
    expect(requestMock).toHaveBeenNthCalledWith(
      6,
      '/copilot/proposals/proposal-1/dismiss',
      { method: 'POST', body: JSON.stringify({}), headers: { 'Content-Type': 'application/json', 'X-Radioso-CSRF': '1' } },
      { withSession: true },
    )
    expect(requestMock).toHaveBeenNthCalledWith(
      7,
      '/copilot/conversations/conversation-1',
      { method: 'DELETE' },
      { withSession: true },
    )
  })

  it('reads the empty state in the operator\'s language with the dashboard session', async () => {
    requestMock.mockResolvedValue({ phase: 'open', greeting: null, suggestions: [] })

    const { copilotApi } = await import('@/lib/api-copilot')
    await copilotApi.getEmptyState('pt-BR')
    await copilotApi.getEmptyState(null)

    expect(requestMock).toHaveBeenNthCalledWith(1, '/copilot/empty-state?locale=pt-BR', { method: 'GET', signal: undefined }, { withSession: true })
    expect(requestMock).toHaveBeenNthCalledWith(2, '/copilot/empty-state', { method: 'GET', signal: undefined }, { withSession: true })
  })

  it('sends the CSRF header when approving a reviewed proposal', async () => {
    requestMock.mockResolvedValueOnce({ status: 'approved' })

    const { copilotApi } = await import('@/lib/api-copilot')

    await copilotApi.approveProposal('proposal-1', 'a'.repeat(43))

    expect(requestMock).toHaveBeenCalledWith(
      '/copilot/proposals/proposal-1/approve',
      { method: 'POST', body: JSON.stringify({ reviewDigest: 'a'.repeat(43) }), headers: { 'Content-Type': 'application/json', 'X-Radioso-CSRF': '1' } },
      { withSession: true },
    )
  })

  it('sends the CSRF header when declining a reviewed proposal on the approval page', async () => {
    requestMock.mockResolvedValueOnce({ status: 'dismissed' })

    const { copilotApi } = await import('@/lib/api-copilot')

    await copilotApi.dismissProposal('proposal-1', 'workspace-1', 'declined')

    expect(requestMock).toHaveBeenCalledWith(
      '/copilot/proposals/proposal-1/dismiss',
      { method: 'POST', body: JSON.stringify({ reason: 'declined' }), headers: { 'Content-Type': 'application/json', 'X-Radioso-CSRF': '1', 'X-Workspace-Id': 'workspace-1' } },
      { withSession: true },
    )
  })

  it('posts the fixed turn body without a bearer token', async () => {
    const response = new Response(
      'event: conversation\ndata: {"conversationId":"conversation-1","turnId":"turn-1"}\n\n' +
      'event: outcome\ndata: {"status":"completed"}\n\n' +
      'event: done\ndata: {}\n\n',
      { headers: { 'content-type': 'text/event-stream' } },
    )
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response))

    const { copilotApi } = await import('@/lib/api-copilot')
    await copilotApi.streamTurn({
      conversationId: null,
      message: 'Why did this answer refuse?',
      pageContext: { view: 'history', agentId: 'agent-1', conversationId: 'customer-1', selection: null, entities: [] },
    })

    expect(fetch).toHaveBeenCalledWith('/backend/api/v1/copilot/turns', expect.objectContaining({
      method: 'POST',
      credentials: 'include',
      body: JSON.stringify({
        conversationId: null,
        message: 'Why did this answer refuse?',
        pageContext: { view: 'history', agentId: 'agent-1', conversationId: 'customer-1', selection: null, entities: [] },
      }),
    }))
    const headers = (vi.mocked(fetch).mock.calls[0]?.[1] as RequestInit).headers as Record<string, string>
    expect(headers.Authorization).toBeUndefined()
    expect(headers['X-Workspace-Id']).toBe('workspace-1')
  })
})

describe('streamCopilotEvents', () => {
  it('parses the fixed event vocabulary and accumulates answer chunks', async () => {
    const activity = {
      toolCallId: 'tool-call-1',
      tool: 'Reading conversation trace',
      stage: 'started',
    } as const
    const response = new Response(
      'event: conversation\r\ndata: {"conversationId":"conversation-1","turnId":"turn-1"}\r\n\r\n' +
      `event: activity\r\ndata: ${JSON.stringify(activity)}\r\n\r\n` +
      'event: chunk\r\ndata: {"text":"The trace shows "}\r\n\r\n' +
      'event: chunk\r\ndata: {"text":"retrieval was skipped."}\r\n\r\n' +
      'event: outcome\r\ndata: {"status":"budget_exhausted"}\r\n\r\n' +
      'event: done\r\ndata: {}\r\n\r\n',
      { headers: { 'content-type': 'text/event-stream' } },
    )
    const events: string[] = []
    const { streamCopilotEvents } = await import('@/lib/api-copilot')

    const result = await streamCopilotEvents(response, {
      onConversation: () => events.push('conversation'),
      onActivity: (event) => events.push(`${event.tool}:${event.stage}`),
      onChunk: () => events.push('chunk'),
      onOutcome: (event) => events.push(event.status),
      onDone: () => events.push('done'),
    })

    expect(events).toEqual([
      'conversation',
      'Reading conversation trace:started',
      'chunk',
      'chunk',
      'budget_exhausted',
      'done',
    ])
    expect(result).toEqual({
      conversationId: 'conversation-1',
      turnId: 'turn-1',
      answer: 'The trace shows retrieval was skipped.',
      outcome: 'budget_exhausted',
    })
  })

  it('keeps entity references on streamed activity events', async () => {
    const entity = { type: 'conversation', id: 'customer-1' } as const
    const response = new Response(
      `event: activity\ndata: ${JSON.stringify({ toolCallId: 'tool-1', tool: 'Reading conversation trace', stage: 'completed', entity })}\n\n` +
      'event: outcome\ndata: {"status":"completed"}\n\n' +
      'event: done\ndata: {}\n\n',
      { headers: { 'content-type': 'text/event-stream' } },
    )
    const { streamCopilotEvents } = await import('@/lib/api-copilot')
    let received: unknown
    await streamCopilotEvents(response, { onActivity: (event) => { received = event.entity } })
    expect(received).toEqual(entity)
  })

  it('parses proposal events and leaves them pending until the server reports a status', async () => {
    const response = new Response(
      'event: conversation\ndata: {"conversationId":"conversation-1","turnId":"turn-1"}\n\n' +
      'event: proposal\ndata: {"proposalId":"proposal-1","targetType":"directive","targetLabel":"Refund policy","summary":"Add a refund rule"}\n\n' +
      'event: outcome\ndata: {"status":"completed"}\n\n' +
      'event: done\ndata: {}\n\n',
      { headers: { 'content-type': 'text/event-stream' } },
    )
    const { streamCopilotEvents } = await import('@/lib/api-copilot')
    let proposal: unknown
    await streamCopilotEvents(response, { onProposal: (event) => { proposal = event } })
    expect(proposal).toEqual({ proposalId: 'proposal-1', targetType: 'directive', targetLabel: 'Refund policy', summary: 'Add a refund rule' })
  })
})

describe('deriveCopilotPageContext', () => {
  it('derives the customer conversation id from parsed history selection state', async () => {
    const { deriveCopilotPageContext } = await import('@/lib/api-copilot')

    expect(deriveCopilotPageContext({
      section: 'activity',
      activityTab: 'all',
      historyItemKind: 'chat',
      historyItemId: 'customer-conversation-1',
      agentId: 'agent-1',
    })).toEqual({
      view: 'history',
      agentId: 'agent-1',
      conversationId: 'customer-conversation-1',
      selection: null,
      entities: [],
    })
  })

  it('derives the customer conversation id from a stable Needs-you row route', async () => {
    const { deriveCopilotPageContext } = await import('@/lib/api-copilot')

    expect(deriveCopilotPageContext({
      section: 'activity',
      activityTab: 'needs-attention',
      historyItemKind: 'inbox',
      historyItemId: 'inbox:handoff:customer-conversation-1:handoff',
      agentId: 'agent-1',
    })).toEqual({
      view: 'activity',
      agentId: 'agent-1',
      conversationId: 'customer-conversation-1',
      selection: null,
      entities: [],
    })
  })

  it('maps dashboard sections to the contract enum without inspecting URL text', async () => {
    const { deriveCopilotPageContext } = await import('@/lib/api-copilot')

    expect(deriveCopilotPageContext({ section: 'knowledge', agentId: undefined })).toEqual({
      view: 'documents',
      agentId: null,
      conversationId: null,
      selection: null,
      entities: [],
    })
    expect(deriveCopilotPageContext({ section: 'agents', agentId: 'agent-1', agentTab: 'chat' })).toEqual({
      view: 'workbench',
      agentId: 'agent-1',
      conversationId: null,
      selection: null,
      entities: [],
    })
    // An agent opens on Build, so a route with no tab is the editor, not the Test chat.
    expect(deriveCopilotPageContext({ section: 'agents', agentId: 'agent-1' })).toEqual({
      view: 'agent',
      agentId: 'agent-1',
      conversationId: null,
      selection: null,
      entities: [],
    })
    expect(deriveCopilotPageContext({ section: 'settings', agentId: undefined })).toEqual({
      view: 'other',
      agentId: null,
      conversationId: null,
      selection: null,
      entities: [],
    })
    expect(deriveCopilotPageContext({ section: 'copilot', agentId: 'agent-1', agentTab: 'behavior' })).toEqual({
      view: 'copilot',
      agentId: 'agent-1',
      conversationId: null,
      selection: null,
      entities: [],
    })
  })

  it('sends the unticked items of a bundle with the apply, and nothing when none are unticked', async () => {
    requestMock.mockResolvedValue({ status: 'applied' })
    const { copilotApi } = await import('@/lib/api-copilot')
    requestMock.mockClear()

    await copilotApi.applyProposal('proposal-1', undefined, { excludedItemKeys: [] })
    await copilotApi.applyProposal('proposal-2', 'workspace-1', { excludedItemKeys: ['greeting', 'rule-1'] })

    expect(requestMock).toHaveBeenNthCalledWith(1, '/copilot/proposals/proposal-1/apply', { method: 'POST', headers: undefined }, { withSession: true })
    expect(requestMock).toHaveBeenNthCalledWith(2, '/copilot/proposals/proposal-2/apply', {
      method: 'POST',
      body: JSON.stringify({ excludedItemKeys: ['greeting', 'rule-1'] }),
      headers: { 'Content-Type': 'application/json', 'X-Radioso-CSRF': '1', 'X-Workspace-Id': 'workspace-1' },
    }, { withSession: true })
  })

  it('assembles bounded v2 page context', async () => {
    const { buildCopilotPageContext } = await import('@/lib/api-copilot')
    expect(buildCopilotPageContext(
      { section: 'activity', activityTab: 'needs-attention', agentId: 'agent-1' },
      [{ type: 'conversation', id: 'conversation-1', label: 'A'.repeat(200), focused: true }],
      '  selected text  ',
    )).toEqual({
      view: 'activity',
      agentId: 'agent-1',
      conversationId: null,
      selection: 'selected text',
      entities: [{ type: 'conversation', id: 'conversation-1', label: 'A'.repeat(120), focused: true }],
    })
  })
})
