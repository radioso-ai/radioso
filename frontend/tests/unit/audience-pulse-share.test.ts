import { describe, expect, it } from 'vitest'

import type { AudiencePulseShareSnapshot } from '@/lib/api-audience-pulse-shares'
import {
  buildShareUrl,
  formatViews,
  SHARED_REPORT_POWERED_BY_URL,
  sharedContentToWrite,
  shareHeadlineFigures,
} from '@/lib/audience-pulse-share'

const theme = (id: string, title: string) => ({ id, title }) as AudiencePulseShareSnapshot['themes'][number]

describe('buildShareUrl', () => {
  it('puts the token under /pulse on the given origin', () => {
    expect(buildShareUrl('https://app.example/', 'abc_DEF-1')).toBe('https://app.example/pulse/abc_DEF-1')
  })
})

describe('sharedContentToWrite', () => {
  it('orders by unanswered questions and drops empty gaps and gaps without a topic', () => {
    const snapshot = {
      themes: [theme('a', 'Refunds'), theme('b', 'Shipping'), theme('c', 'Sizing')],
      contentGaps: [
        { themeId: 'a', eligibleEvidenceCount: 3, distinctConversationCount: 2 },
        { themeId: 'b', eligibleEvidenceCount: 9, distinctConversationCount: 5 },
        { themeId: 'c', eligibleEvidenceCount: 0, distinctConversationCount: 0 },
        { themeId: 'gone', eligibleEvidenceCount: 20, distinctConversationCount: 8 },
      ],
    } as AudiencePulseShareSnapshot

    expect(sharedContentToWrite(snapshot)).toEqual([
      { topicId: 'b', title: 'Shipping', unansweredCount: 9 },
      { topicId: 'a', title: 'Refunds', unansweredCount: 3 },
    ])
  })
})

describe('shareHeadlineFigures', () => {
  it('derives the answered percentage from the totals, over the questions assessed', () => {
    const totals = {
      questionCount: 250,
      conversationCount: 80,
      answers: { answered: 150, partial: 20, unanswered: 25, unclear: 3, outOfScope: 2, notAssessed: 50 },
    } as NonNullable<AudiencePulseShareSnapshot['totals']>

    expect(shareHeadlineFigures({ totals })).toEqual({ questionCount: 250, conversationCount: 80, answeredPercent: 75 })
  })

  it('is null for a report without totals', () => {
    expect(shareHeadlineFigures({ totals: undefined })).toBeNull()
  })
})

describe('formatViews', () => {
  it('pluralises', () => {
    expect([formatViews(0), formatViews(1), formatViews(2)]).toEqual(['0 views', '1 view', '2 views'])
  })
})

describe('SHARED_REPORT_POWERED_BY_URL', () => {
  it('tags the footer link as a referral from a shared Pulse report', () => {
    const url = new URL(SHARED_REPORT_POWERED_BY_URL)
    expect(url.origin).toBe('https://radioso.ai')
    expect(url.searchParams.get('utm_source')).toBe('pulse_share')
    expect(url.searchParams.get('utm_medium')).toBe('referral')
  })
})
