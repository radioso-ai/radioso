import type {
  AnswerSegment,
  ChatResponse,
  ChatStreamBlock,
  ChatStreamChunk,
  ChatStreamCancelled,
  ChatStreamCompletion,
  ChatStreamConversation,
  ChatStreamHandlers,
  ChatStreamSkill,
  ChatStreamSuggestions,
  ChatSuggestion,
  Citation,
  ActivitySummary,
  ActivityTrace,
  ReplyBlock,
} from './api-types'

export const parseSseEvent = (rawEvent: string) => {
  const normalized = rawEvent.replaceAll('\r', '')
  const lines = normalized.split('\n')
  let eventName = 'message'
  const dataLines: string[] = []
  let retryMs: number | null = null

  for (const line of lines) {
    if (line.startsWith('event:')) {
      eventName = line.slice(6).trim()
      continue
    }

    if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trim())
      continue
    }

    // The server's reconnect delay in milliseconds; the SSE spec ignores a value that is not all digits.
    const retry = line.startsWith('retry:') ? line.slice(6).trim() : ''
    if (/^\d+$/.test(retry)) {
      retryMs = Number(retry)
    }
  }

  return {
    eventName,
    data: dataLines.join('\n'),
    retryMs,
  }
}

/** The reply's blocks with one more: a block sent again under the same id takes its first place. */
const withReplyBlock = (blocks: ReplyBlock[], block: ReplyBlock): ReplyBlock[] =>
  blocks.some(({ id }) => id === block.id)
    ? blocks.map((shown) => (shown.id === block.id ? block : shown))
    : [...blocks, block]

export const streamChatEvents = async (
  response: Response,
  handlers: ChatStreamHandlers,
): Promise<ChatResponse> => {
  if (!response.body) {
    throw new Error('Streaming response body was unavailable.')
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let answer = ''
  let conversationId = ''
  let citations: Citation[] | undefined
  let answerSegments: AnswerSegment[] | undefined
  let suggestions: ChatSuggestion[] | undefined
  // Each `block` event carries one reply block, kept once per id; `done.blocks` repeats them all and wins.
  let blocks: ReplyBlock[] | undefined
  let assistantMessageId: string | undefined
  let agentId: string | undefined
  let agentName: string | undefined
  let activitySummary: ActivitySummary | undefined
  let activityTrace: ActivityTrace | undefined
  let route: ChatResponse['route'] | undefined
  let ownership: ChatResponse['ownership'] | undefined
  let debug: ChatResponse['debug'] | undefined

  const flushEvent = (rawEvent: string) => {
    if (!rawEvent.trim()) {
      return
    }

    const { eventName, data } = parseSseEvent(rawEvent)

    if (!data) {
      return
    }

    const payload = JSON.parse(data) as
      | (ChatStreamConversation & { type?: 'conversation' })
      | (ChatStreamChunk & { type?: 'chunk' })
      | (ChatStreamCancelled & { type?: 'cancelled' })
      | (ChatStreamSuggestions & { type?: 'suggestions' })
      | (ChatStreamSkill & { type?: 'skill' })
      | (ChatStreamBlock & { type?: 'block' })
      | (ChatStreamCompletion & { type?: 'done' })

    const normalizedEventName =
      eventName === 'message' && 'type' in payload && typeof payload.type === 'string'
        ? payload.type
        : eventName

    if (normalizedEventName === 'conversation') {
      const conversationPayload = payload as ChatStreamConversation
      conversationId = conversationPayload.conversationId
      handlers.onConversation?.(conversationPayload)
      return
    }

    if (normalizedEventName === 'chunk') {
      const chunkPayload = payload as ChatStreamChunk
      answer = `${answer}${chunkPayload.text}`
      handlers.onChunk?.(chunkPayload)
      return
    }

    if (normalizedEventName === 'cancelled') {
      const cancelledPayload = payload as ChatStreamCancelled
      conversationId = cancelledPayload.conversationId ?? conversationId
      handlers.onCancelled?.({
        conversationId,
        reason: cancelledPayload.reason,
        stage: cancelledPayload.stage,
      })
      return
    }

    if (normalizedEventName === 'block') {
      const blockPayload = payload as ChatStreamBlock
      conversationId = blockPayload.conversationId ?? conversationId
      assistantMessageId = blockPayload.assistantMessageId ?? assistantMessageId
      blocks = withReplyBlock(blocks ?? [], blockPayload.block)
      handlers.onBlock?.({ conversationId, assistantMessageId, block: blockPayload.block, blocks })
      return
    }

    if (normalizedEventName === 'done') {
      const completionPayload = payload as ChatStreamCompletion
      conversationId = completionPayload.conversationId ?? conversationId
      assistantMessageId = completionPayload.assistantMessageId ?? assistantMessageId
      agentId = completionPayload.agentId ?? agentId
      agentName = completionPayload.agentName ?? agentName
      answer = completionPayload.answer ?? answer
      citations = completionPayload.citations
      answerSegments = completionPayload.answerSegments
      suggestions = completionPayload.suggestions
      blocks = completionPayload.blocks ?? blocks
      activitySummary = completionPayload.debug?.activitySummary
      activityTrace = completionPayload.debug?.activityTrace
      route = completionPayload.debug?.route
      ownership = completionPayload.ownership
      debug = completionPayload.debug
      handlers.onDone?.({
        conversationId,
        assistantMessageId,
        agentId,
        agentName,
        answer,
        citations,
        answerSegments,
        suggestions,
        blocks,
        ownership,
        debug: completionPayload.debug,
        skill: completionPayload.skill,
      })
      return
    }

    if (normalizedEventName === 'suggestions') {
      const suggestionsPayload = payload as ChatStreamSuggestions
      conversationId = suggestionsPayload.conversationId ?? conversationId
      suggestions = suggestionsPayload.suggestions
      handlers.onSuggestions?.({
        conversationId,
        suggestions,
      })
      return
    }

    if (normalizedEventName === 'skill') {
      const skillPayload = payload as ChatStreamSkill
      conversationId = skillPayload.conversationId ?? conversationId
      handlers.onSkill?.({
        conversationId,
        skillName: skillPayload.skillName,
        phase: skillPayload.phase,
        display: skillPayload.display,
        localizedTitle: skillPayload.localizedTitle,
        receipt: skillPayload.receipt,
      })
    }
  }

  while (true) {
    const { done, value } = await reader.read()
    buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done })

    let delimiterIndex = buffer.indexOf('\n\n')

    while (delimiterIndex !== -1) {
      flushEvent(buffer.slice(0, delimiterIndex))
      buffer = buffer.slice(delimiterIndex + 2)
      delimiterIndex = buffer.indexOf('\n\n')
    }

    if (done) {
      break
    }
  }

  if (buffer.trim()) {
    flushEvent(buffer)
  }

  return {
    conversationId,
    assistantMessageId,
    agentId,
    agentName,
    route,
    answer,
    citations,
    answerSegments,
    suggestions,
    ...(blocks ? { blocks } : {}),
    ownership,
    ...(debug ? { debug } : {}),
    ...(activitySummary ? { activitySummary } : {}),
    ...(activityTrace ? { activityTrace } : {}),
  }
}
