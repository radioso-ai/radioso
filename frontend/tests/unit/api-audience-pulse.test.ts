import { afterEach, describe, expect, it, vi } from 'vitest'

const requestMock = vi.fn()

vi.mock('@/lib/api-client', () => ({
  request: requestMock,
}))

describe('audiencePulseApi', () => {
  afterEach(() => {
    requestMock.mockReset()
  })

  it('reads via a session-authorized GET to the quality/audience-pulse endpoint', async () => {
    requestMock.mockResolvedValueOnce({ kind: 'not_generated' })

    const { audiencePulseApi } = await import('@/lib/api-audience-pulse')
    const controller = new AbortController()
    const result = await audiencePulseApi.read({ signal: controller.signal })

    expect(result).toEqual({ kind: 'not_generated' })
    expect(requestMock).toHaveBeenCalledWith(
      '/quality/audience-pulse',
      { method: 'GET', signal: controller.signal },
      { withSession: true },
    )
  })

  it('refreshes via a session-authorized POST without a body', async () => {
    requestMock.mockResolvedValueOnce({ kind: 'unavailable', reason: 'provider' })

    const { audiencePulseApi } = await import('@/lib/api-audience-pulse')
    const result = await audiencePulseApi.refresh()

    expect(result).toEqual({ kind: 'unavailable', reason: 'provider' })
    expect(requestMock).toHaveBeenCalledWith(
      '/quality/audience-pulse',
      { method: 'POST', signal: undefined },
      { withSession: true },
    )
  })

  it('loads evidence through a bounded session-authorized POST body', async () => {
    requestMock.mockResolvedValueOnce({
      conversationId: 'conversation-1',
      source: { messageId: 'message-1', role: 'user', source: 'customer', content: 'Question', createdAt: '2026-08-03T00:00:00.000Z' },
      nextAssistant: null,
    })

    const { audiencePulseApi } = await import('@/lib/api-audience-pulse')
    const result = await audiencePulseApi.getEvidenceAnchor({
      conversationId: 'conversation-1',
      messageId: 'message-1',
    })

    expect(result.conversationId).toBe('conversation-1')
    expect(requestMock).toHaveBeenCalledWith(
      '/quality/audience-pulse/evidence-anchor',
      {
        method: 'POST',
        signal: undefined,
        body: JSON.stringify({ conversationId: 'conversation-1', messageId: 'message-1' }),
      },
      { withSession: true },
    )
  })

  it('fills the topic-transition fields an API older than the browser bundle omits', async () => {
    requestMock.mockResolvedValueOnce({
      kind: 'completed',
      report: {
        period: { start: '2026-08-01T00:00:00.000Z', end: '2026-08-31T00:00:00.000Z' },
        generatedAt: '2026-08-31T09:00:00.000Z',
        coverage: { populationSize: 10, sampleSize: 10, sampled: false, facetReadyQuestionCount: 10 },
        weeklyVolume: [],
        summary: 'Most questions were about refunds.',
        themes: [{
          id: 'theme-1',
          title: 'Refund timing',
          description: 'Questions about refund timelines.',
          memberCount: 10,
          share: 1,
          distinctQuestionCount: 1,
          weeklyPulse: [],
          grounding: { grounded: 0, degraded: 0, noSupport: 0, unknown: 0, contentGapEligible: 0 },
          evidence: [],
        }],
        contentGaps: [],
        recommendations: [],
        caveats: [],
        unclassifiedQuestionCount: 0,
      },
    })

    const { audiencePulseApi } = await import('@/lib/api-audience-pulse')
    const result = await audiencePulseApi.read()

    expect(result.kind).toBe('completed')
    if (result.kind !== 'completed') return
    expect(result.report.dissolvedTopics).toEqual([])
    expect(result.report.isFirstCensus).toBe(false)
    expect(result.report.narrativeReuseCount).toBe(0)
    expect(result.report.narrativeGeneratedAt).toBe('2026-08-31T09:00:00.000Z')
    expect(result.report.narrativeReuseMaxDrift).toBeUndefined()
    expect(result.report.themes[0]).toMatchObject({
      previousMemberCount: null,
      previousShare: null,
      transition: null,
    })
  })

  it('leaves topic answers empty when an API older than the browser bundle omits them', async () => {
    requestMock.mockResolvedValueOnce({
      kind: 'completed',
      report: {
        period: { start: '2026-08-01T00:00:00.000Z', end: '2026-08-31T00:00:00.000Z' },
        generatedAt: '2026-08-31T09:00:00.000Z',
        coverage: { populationSize: 5, sampleSize: 5, sampled: false, facetReadyQuestionCount: 5 },
        weeklyVolume: [],
        themes: [{
          id: 'theme-1',
          title: 'Refund timing',
          description: 'Questions about refund timelines.',
          memberCount: 5,
          share: 1,
          distinctQuestionCount: 1,
          weeklyPulse: [],
          grounding: { grounded: 3, degraded: 1, noSupport: 1, unknown: 0, contentGapEligible: 2 },
          evidence: [],
        }],
        contentGaps: [],
        recommendations: [],
        caveats: [],
        unclassifiedQuestionCount: 0,
      },
    })

    const { audiencePulseApi } = await import('@/lib/api-audience-pulse')
    const result = await audiencePulseApi.read()

    expect(result.kind).toBe('completed')
    if (result.kind !== 'completed') return
    expect(result.report.themes[0]?.answers).toBeNull()
  })

  it('keeps the topic-transition fields a current API sends', async () => {
    const transition = { kind: 'survived' as const, parentTopicIds: ['prior-1'], viaCentroidFallback: false }
    const answers = { answered: 7, partial: 1, unanswered: 1, unclear: 0, outOfScope: 1, notAssessed: 0 }
    requestMock.mockResolvedValueOnce({
      kind: 'completed',
      report: {
        period: { start: '2026-08-01T00:00:00.000Z', end: '2026-08-31T00:00:00.000Z' },
        generatedAt: '2026-08-31T09:00:00.000Z',
        isFirstCensus: true,
        narrativeGeneratedAt: '2026-08-24T09:00:00.000Z',
        narrativeReuseCount: 2,
        narrativeReuseMaxDrift: 0.2,
        coverage: { populationSize: 10, sampleSize: 10, sampled: false, facetReadyQuestionCount: 10 },
        weeklyVolume: [],
        dissolvedTopics: [{ id: 'gone-1', title: 'Shipping delays' }],
        themes: [{
          id: 'theme-1',
          title: 'Refund timing',
          description: 'Questions about refund timelines.',
          memberCount: 10,
          previousMemberCount: 8,
          previousShare: 0.8,
          transition,
          share: 1,
          distinctQuestionCount: 1,
          weeklyPulse: [],
          grounding: { grounded: 0, degraded: 0, noSupport: 0, unknown: 0, contentGapEligible: 0 },
          answers,
          evidence: [],
        }],
        contentGaps: [],
        recommendations: [],
        caveats: [],
        unclassifiedQuestionCount: 0,
      },
    })

    const { audiencePulseApi } = await import('@/lib/api-audience-pulse')
    const result = await audiencePulseApi.refresh()

    expect(result.kind).toBe('completed')
    if (result.kind !== 'completed') return
    expect(result.report.dissolvedTopics).toEqual([{ id: 'gone-1', title: 'Shipping delays' }])
    expect(result.report.isFirstCensus).toBe(true)
    expect(result.report.narrativeReuseCount).toBe(2)
    expect(result.report.narrativeReuseMaxDrift).toBe(0.2)
    expect(result.report.themes[0]).toMatchObject({
      previousMemberCount: 8,
      previousShare: 0.8,
      transition,
      answers,
    })
  })

  it('dismisses, restores, and links a draft to a topic through session-authorized calls', async () => {
    requestMock.mockResolvedValue(undefined)

    const { audiencePulseApi } = await import('@/lib/api-audience-pulse')
    await audiencePulseApi.dismissTopic('topic/1')
    await audiencePulseApi.restoreTopic('topic/1')
    await audiencePulseApi.linkTopicDraft({ topicId: 'topic-1', documentId: 'document-1' })

    expect(requestMock.mock.calls).toEqual([
      ['/quality/audience-pulse/topics/topic%2F1/dismissal', { method: 'PUT' }, { withSession: true }],
      ['/quality/audience-pulse/topics/topic%2F1/dismissal', { method: 'DELETE' }, { withSession: true }],
      [
        '/quality/audience-pulse/topics/topic-1/drafts',
        { method: 'POST', body: JSON.stringify({ documentId: 'document-1' }) },
        { withSession: true },
      ],
    ])
  })

  it("pages a topic's questions through a session-authorized GET that names the topic, its report, and the page", async () => {
    const page = { questions: [], total: 0, nextOffset: null }
    requestMock.mockResolvedValue(page)

    const { audiencePulseApi } = await import('@/lib/api-audience-pulse')
    const controller = new AbortController()
    const reportGeneratedAt = '2026-07-31T00:00:05.000Z'
    await expect(audiencePulseApi.listTopicQuestions({ topicId: 'topic/1', reportGeneratedAt, offset: 25, limit: 25, signal: controller.signal }))
      .resolves.toEqual(page)
    await audiencePulseApi.listTopicQuestions({ topicId: 'topic-1', reportGeneratedAt, offset: 0 })

    expect(requestMock.mock.calls).toEqual([
      ['/quality/audience-pulse/topics/topic%2F1/questions?reportGeneratedAt=2026-07-31T00%3A00%3A05.000Z&offset=25&limit=25', { method: 'GET', signal: controller.signal }, { withSession: true }],
      ['/quality/audience-pulse/topics/topic-1/questions?reportGeneratedAt=2026-07-31T00%3A00%3A05.000Z&offset=0', { method: 'GET', signal: undefined }, { withSession: true }],
    ])
  })

  it("pages a routine's stopped runs through a session-authorized GET that names the routine, its report, a step, and the page", async () => {
    const page = { runs: [], total: 0, nextOffset: null }
    requestMock.mockResolvedValue(page)

    const { audiencePulseApi } = await import('@/lib/api-audience-pulse')
    const reportGeneratedAt = '2026-07-31T00:00:05.000Z'
    await expect(audiencePulseApi.listRoutineStoppedRuns({ routineId: 'routine/1', reportGeneratedAt, stepId: 'ask_email', offset: 25, limit: 25 }))
      .resolves.toEqual(page)
    await audiencePulseApi.listRoutineStoppedRuns({ routineId: 'booking', reportGeneratedAt, offset: 0 })

    expect(requestMock.mock.calls).toEqual([
      ['/quality/audience-pulse/routines/routine%2F1/stopped-runs?reportGeneratedAt=2026-07-31T00%3A00%3A05.000Z&offset=25&stepId=ask_email&limit=25', { method: 'GET', signal: undefined }, { withSession: true }],
      ['/quality/audience-pulse/routines/booking/stopped-runs?reportGeneratedAt=2026-07-31T00%3A00%3A05.000Z&offset=0', { method: 'GET', signal: undefined }, { withSession: true }],
    ])
  })

  it('exposes error codes from ErrorResponse-shaped throws', async () => {
    const { getAudiencePulseErrorCode } = await import('@/lib/api-audience-pulse')

    expect(getAudiencePulseErrorCode({ status: 409, error: { code: 'AUDIENCE_PULSE_REFRESH_IN_PROGRESS', message: 'busy' } }))
      .toBe('AUDIENCE_PULSE_REFRESH_IN_PROGRESS')
    expect(getAudiencePulseErrorCode(null)).toBeUndefined()
    expect(getAudiencePulseErrorCode(new Error('boom'))).toBeUndefined()
  })
})

describe('evidenceAnchorContent', () => {
  it('shows a visitor message as its typed words and photo count, and a reply as it is', async () => {
    const { evidenceAnchorContent } = await import('@/lib/api-audience-pulse')

    expect(evidenceAnchorContent({ content: 'Something like this', photoCount: 2 })).toBe('Something like this · 2 photos')
    expect(evidenceAnchorContent({ content: '', photoCount: 1 })).toBe('1 photo')
    expect(evidenceAnchorContent({ content: 'Which plan includes exports?', photoCount: 0 })).toBe('Which plan includes exports?')
    expect(evidenceAnchorContent({ content: 'Which plan includes exports?' })).toBe('Which plan includes exports?')
    expect(evidenceAnchorContent({ content: 'The Pro plan does.' })).toBe('The Pro plan does.')
  })
})
