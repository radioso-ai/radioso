import { describe, expect, it } from 'vitest'

import type {
  AudiencePulseAnswerSummary,
  AudiencePulseHydratedReport,
  AudiencePulseTheme,
} from '@/lib/api-audience-pulse'
import {
  answerSplit,
  answerStatusLegendLabel,
  assessedAnswerCount,
  channelRows,
  filterTopicRows,
  formatRateOrCount,
  isAboveSampleFloor,
  otherTopicRow,
  PULSE_MIN_SAMPLE,
  pulseTiles,
  sortTopicRows,
  topicComparison,
  topicAnswerBreakdown,
  topicFilterCounts,
  topicRows,
  coverageNotice,
  ungroupedNote,
} from '@/lib/audience-pulse-figures'

const answers = (overrides: Partial<AudiencePulseAnswerSummary> = {}): AudiencePulseAnswerSummary => ({
  answered: 0,
  partial: 0,
  unanswered: 0,
  unclear: 0,
  outOfScope: 0,
  notAssessed: 0,
  ...overrides,
})

const theme = (overrides: Partial<AudiencePulseTheme> = {}): AudiencePulseTheme => ({
  id: 'topic-1',
  title: 'Refund timing',
  description: 'When refunds arrive.',
  memberCount: 100,
  previousMemberCount: 90,
  previousShare: 0.2,
  transition: { kind: 'survived', parentTopicIds: ['topic-1'], viaCentroidFallback: false },
  share: 0.25,
  distinctQuestionCount: 40,
  weeklyPulse: [],
  grounding: { grounded: 0, degraded: 0, noSupport: 0, unknown: 0, contentGapEligible: 10 },
  answers: answers({ answered: 70, partial: 10, unanswered: 10, unclear: 5, outOfScope: 3, notAssessed: 2 }),
  evidence: [],
  ...overrides,
})

const report = (overrides: Partial<AudiencePulseHydratedReport> = {}): AudiencePulseHydratedReport => ({
  period: { start: '2026-10-20T00:00:00.000Z', end: '2026-11-19T00:00:00.000Z' },
  generatedAt: '2026-11-19T06:00:00.000Z',
  isFirstCensus: false,
  narrativeGeneratedAt: '2026-11-19T06:00:00.000Z',
  narrativeReuseCount: 0,
  coverage: { populationSize: 400, sampleSize: 400, sampled: false, facetReadyQuestionCount: 400 },
  weeklyVolume: [],
  dissolvedTopics: [],
  themes: [theme()],
  contentGaps: [],
  recommendations: [],
  caveats: [],
  unclassifiedQuestionCount: 0,
  ...overrides,
})

const totals = (overrides: Partial<NonNullable<AudiencePulseHydratedReport['totals']>> = {}) => ({
  questionCount: 400,
  conversationCount: 160,
  answers: answers({ answered: 284, partial: 40, unanswered: 40, unclear: 8, outOfScope: 20, notAssessed: 8 }),
  contentGapEligibleCount: 36,
  unclassified: { questionCount: 20, answers: answers({ answered: 12, unanswered: 8 }), contentGapEligibleCount: 4 },
  ...overrides,
})

describe('answerSplit', () => {
  it('takes the content gap out of the partial, unanswered and unclear questions', () => {
    const split = answerSplit(
      answers({ answered: 70, partial: 10, unanswered: 10, unclear: 5, outOfScope: 3, notAssessed: 2 }),
      12,
    )

    expect(split.map((part) => [part.key, part.count])).toEqual([
      ['answered', 70],
      ['noAnswer', 12],
      ['partly', 13],
      ['outside', 3],
    ])
    // The not-assessed 2 are no part of it: the parts add up to the 98 assessed questions.
    expect(split.reduce((sum, part) => sum + part.count, 0)).toBe(98)
  })

  it('never reports a negative partly-answered count', () => {
    const split = answerSplit(answers({ answered: 5, unanswered: 2 }), 4)

    expect(split.find((part) => part.key === 'partly')?.count).toBe(0)
    expect(split.find((part) => part.key === 'noAnswer')?.count).toBe(4)
  })
})

describe('answerStatusLegendLabel', () => {
  it('follows the legend line a shortfall is counted in, not its status', () => {
    expect(answerStatusLegendLabel('partial', true)).toBe('No answer')
    expect(answerStatusLegendLabel('unanswered', false)).toBe('Partly answered or unclear')
    expect(answerStatusLegendLabel('unanswered', true)).toBe('No answer')
    expect(answerStatusLegendLabel('answered', true)).toBe('Answered')
  })

  it('names a question\'s status in the words of the legend, joining partly answered and unclear', () => {
    expect(['answered', 'unanswered', 'partial', 'unclear', 'out_of_scope', 'not_assessed'].map((status) =>
      answerStatusLegendLabel(status as Parameters<typeof answerStatusLegendLabel>[0]))).toEqual([
      'Answered', 'No answer', 'Partly answered or unclear', 'Partly answered or unclear',
      'Outside what the agent covers', 'Not assessed',
    ])
  })
})

describe('topicAnswerBreakdown', () => {
  it('takes the assessed base and the not-assessed line from the topic\'s own answer counts', () => {
    const breakdown = topicAnswerBreakdown(
      answers({ answered: 11, unanswered: 11, outOfScope: 1, notAssessed: 6 }),
      11,
    )

    expect(breakdown).toMatchObject({ assessedCount: 23, notAssessedCount: 6, questionCount: 29 })
    expect(breakdown.parts.map((part) => [part.key, part.count])).toEqual([
      ['answered', 11], ['noAnswer', 11], ['partly', 0], ['outside', 1],
    ])
  })
})

describe('sample floor', () => {
  it('reports a rate at the floor and the raw count below it', () => {
    expect(isAboveSampleFloor(PULSE_MIN_SAMPLE)).toBe(true)
    expect(isAboveSampleFloor(PULSE_MIN_SAMPLE - 1)).toBe(false)
    expect(formatRateOrCount(45, 50)).toBe('90%')
    expect(formatRateOrCount(32, 38)).toBe('32 of 38')
  })

  it('has no rate or count for a set with no assessed question', () => {
    expect(formatRateOrCount(0, 0)).toBeNull()
  })
})

describe('assessedAnswerCount', () => {
  it('counts every answer status but not assessed', () => {
    expect(assessedAnswerCount(answers({ answered: 10, partial: 2, unanswered: 3, unclear: 1, outOfScope: 1, notAssessed: 5 }))).toBe(17)
  })
})

describe('pulseTiles', () => {
  it('is absent for a report saved before whole-window totals existed', () => {
    expect(pulseTiles(report())).toBeNull()
  })

  it('compares counts in percent with a neutral tone and rates in points by direction', () => {
    const tiles = pulseTiles(report({
      totals: totals(),
      previousPeriod: {
        period: { start: '2026-09-20T00:00:00.000Z', end: '2026-10-20T00:00:00.000Z' },
        questionCount: 320,
        conversationCount: 160,
        answeredCount: 208,
        contentGapEligibleCount: 32,
        notAssessedCount: 16,
      },
    }))

    // 284 of 392 assessed questions against 208 of 304; 36 of 392 against 32 of 304.
    expect(tiles?.conversations).toMatchObject({ value: '160', delta: { text: 'No change vs previous 30 days', trend: 'flat', tone: 'neutral' } })
    expect(tiles?.questions).toMatchObject({ value: '400', delta: { text: '+25% vs previous 30 days', trend: 'up', tone: 'neutral' } })
    expect(tiles?.answered).toMatchObject({
      value: '72%',
      delta: { text: '+4 pts vs previous 30 days', trend: 'up', tone: 'good' },
      noAnswerDelta: { text: '−1 pt', trend: 'down', tone: 'good' },
    })
    expect(tiles?.questions.subtext).toBe('2.5 per conversation')
    expect(tiles?.answered.base).toBe('284 of 392 assessed questions')
  })

  it('rates answered and no-answer over the questions assessed, leaving the not-assessed ones out', () => {
    const tiles = pulseTiles(report({
      totals: totals({
        questionCount: 264,
        answers: answers({ answered: 132, partial: 20, unanswered: 15, unclear: 4, outOfScope: 10, notAssessed: 83 }),
        contentGapEligibleCount: 18,
      }),
    }))

    expect(tiles?.answered).toMatchObject({
      value: '73%',
      base: '132 of 181 assessed questions',
      assessedCount: 181,
      notAssessedCount: 83,
      questionCount: 264,
    })
    expect(tiles?.answered.parts.map((part) => [part.key, part.count])).toEqual([
      ['answered', 132], ['noAnswer', 18], ['partly', 21], ['outside', 10],
    ])
  })

  it('takes the answered tile, its comparison and the channels\' overall over one base: questions less not assessed', () => {
    // The answer counts here add up to 330 assessed; the window's questions less not assessed say 340.
    const window = report({
      totals: totals({
        questionCount: 400,
        answers: answers({ answered: 300, partial: 20, unanswered: 10, notAssessed: 60 }),
        contentGapEligibleCount: 34,
      }),
      previousPeriod: {
        period: { start: '2026-09-20T00:00:00.000Z', end: '2026-10-20T00:00:00.000Z' },
        questionCount: 300,
        conversationCount: 120,
        answeredCount: 208,
        contentGapEligibleCount: 26,
        notAssessedCount: 40,
      },
      channels: [
        { channel: 'website_embed', questionCount: 300, answeredCount: 240, contentGapEligibleCount: 24, notAssessedCount: 40 },
        { channel: 'voice', questionCount: 100, answeredCount: 60, contentGapEligibleCount: 10, notAssessedCount: 20 },
      ],
    })

    const tiles = pulseTiles(window)

    // 300 of 340 against 208 of 260; 34 of 340 against 26 of 260.
    expect(tiles?.answered).toMatchObject({
      value: '88%',
      base: '300 of 340 assessed questions',
      delta: { text: '+8 pts vs previous 30 days' },
      noAnswerDelta: null,
    })
    expect(channelRows(window)?.overallAnsweredPercent).toBe(88)
  })

  it('shows no rate and no base when nothing was assessed, and keeps the not-assessed count', () => {
    const tiles = pulseTiles(report({
      totals: totals({ questionCount: 30, answers: answers({ notAssessed: 30 }), contentGapEligibleCount: 0 }),
    }))

    expect(tiles?.answered).toMatchObject({ value: '—', base: null, assessedCount: 0, notAssessedCount: 30, questionCount: 30 })
  })

  it('keeps showing the no-answer change when the share fell to zero questions', () => {
    const tiles = pulseTiles(report({
      totals: totals({ questionCount: 300, answers: answers({ answered: 300 }), contentGapEligibleCount: 0 }),
      previousPeriod: {
        period: { start: '2026-09-20T00:00:00.000Z', end: '2026-10-20T00:00:00.000Z' },
        questionCount: 300,
        conversationCount: 100,
        answeredCount: 285,
        contentGapEligibleCount: 15,
        notAssessedCount: 0,
      },
    }))

    expect(tiles?.answered.noAnswerDelta).toMatchObject({ text: '−5 pts', trend: 'down', tone: 'good' })
  })

  it('shares only above the sample floor, where the headline shows a rate', () => {
    expect(pulseTiles(report({ totals: totals() }))?.answered.showShares).toBe(true)
    expect(pulseTiles(report({
      totals: totals({ questionCount: 60, answers: answers({ answered: 30, unanswered: 5, notAssessed: 25 }), contentGapEligibleCount: 5 }),
    }))?.answered.showShares).toBe(false)
  })

  it('shows a count, not a rate, when too few questions were assessed', () => {
    const tiles = pulseTiles(report({
      totals: totals({ questionCount: 60, answers: answers({ answered: 30, unanswered: 5, notAssessed: 25 }), contentGapEligibleCount: 5 }),
    }))

    expect(tiles?.answered).toMatchObject({ value: '30', base: '30 of 35 assessed questions' })
  })

  it('compares no rate with a previous period saved before its not-assessed count existed', () => {
    const tiles = pulseTiles(report({
      totals: totals(),
      previousPeriod: {
        period: { start: '2026-09-20T00:00:00.000Z', end: '2026-10-20T00:00:00.000Z' },
        questionCount: 320,
        conversationCount: 160,
        answeredCount: 208,
        contentGapEligibleCount: 32,
      },
    }))

    expect(tiles?.conversations.delta?.text).toBe('No change vs previous 30 days')
    expect(tiles?.questions.delta?.text).toBe('+25% vs previous 30 days')
    expect(tiles?.answered).toMatchObject({ delta: null, noAnswerDelta: null })
  })

  it('marks a falling answered rate as bad and a rising no-answer rate as bad', () => {
    const tiles = pulseTiles(report({
      totals: totals(),
      previousPeriod: {
        period: { start: '2026-09-20T00:00:00.000Z', end: '2026-10-20T00:00:00.000Z' },
        questionCount: 400,
        conversationCount: 200,
        answeredCount: 320,
        contentGapEligibleCount: 12,
        notAssessedCount: 0,
      },
    }))

    expect(tiles?.conversations.delta).toMatchObject({ text: '−20% vs previous 30 days', trend: 'down', tone: 'neutral' })
    expect(tiles?.answered.delta).toMatchObject({ trend: 'down', tone: 'bad' })
    expect(tiles?.answered.noAnswerDelta).toMatchObject({ trend: 'up', tone: 'bad' })
  })

  it('has nothing to compare without a previous period or with too few questions in either window', () => {
    const noDeltas = (tiles: ReturnType<typeof pulseTiles>) =>
      [tiles?.conversations.delta, tiles?.questions.delta, tiles?.answered.delta, tiles?.answered.noAnswerDelta].every((delta) => delta === null)
    expect(noDeltas(pulseTiles(report({ totals: totals(), previousPeriod: null })))).toBe(true)
    const thinPrevious = pulseTiles(report({
      totals: totals(),
      previousPeriod: {
        period: { start: '2026-09-20T00:00:00.000Z', end: '2026-10-20T00:00:00.000Z' },
        questionCount: PULSE_MIN_SAMPLE - 1,
        conversationCount: 20,
        answeredCount: 30,
        contentGapEligibleCount: 2,
        notAssessedCount: 0,
      },
    }))
    expect(noDeltas(thinPrevious)).toBe(true)
  })

  it('draws only the whole UTC days of a window that starts and ends mid-day', () => {
    const day = (date: string) => ({ day: date, questionCount: 4, conversationCount: 2, answeredCount: 3, contentGapEligibleCount: 1 })
    const midDay = pulseTiles(report({
      period: { start: '2026-10-20T06:00:00.000Z', end: '2026-10-23T06:00:00.000Z' },
      totals: totals(),
      dailyVolume: [day('2026-10-20'), day('2026-10-21'), day('2026-10-22'), day('2026-10-23')],
    }))
    const midnight = pulseTiles(report({
      period: { start: '2026-10-20T00:00:00.000Z', end: '2026-10-23T00:00:00.000Z' },
      totals: totals(),
      dailyVolume: [day('2026-10-20'), day('2026-10-21'), day('2026-10-22')],
    }))

    expect(midDay?.questions.series.map((point) => point.date)).toEqual(['2026-10-21', '2026-10-22'])
    expect(midnight?.questions.series.map((point) => point.date)).toEqual(['2026-10-20', '2026-10-21', '2026-10-22'])
  })

  it('draws daily rates over the questions assessed that day, leaving a day with none undefined', () => {
    const tiles = pulseTiles(report({
      totals: totals(),
      dailyVolume: [
        { day: '2026-10-20', questionCount: 6, conversationCount: 2, answeredCount: 3, contentGapEligibleCount: 1, notAssessedCount: 2 },
        { day: '2026-10-21', questionCount: 0, conversationCount: 0, answeredCount: 0, contentGapEligibleCount: 0, notAssessedCount: 0 },
        { day: '2026-10-22', questionCount: 2, conversationCount: 1, answeredCount: 0, contentGapEligibleCount: 0, notAssessedCount: 2 },
      ],
    }))

    expect(tiles?.conversations.series).toEqual([
      { date: '2026-10-20', value: 2 }, { date: '2026-10-21', value: 0 }, { date: '2026-10-22', value: 1 },
    ])
    expect(tiles?.answered.series).toEqual([
      { date: '2026-10-20', value: 0.75 }, { date: '2026-10-21', value: null }, { date: '2026-10-22', value: null },
    ])
  })

  it('draws a day saved before its not-assessed count existed over all its questions', () => {
    const tiles = pulseTiles(report({
      totals: totals(),
      dailyVolume: [{ day: '2026-10-20', questionCount: 4, conversationCount: 2, answeredCount: 3, contentGapEligibleCount: 1 }],
    }))

    expect(tiles?.answered.series).toEqual([{ date: '2026-10-20', value: 0.75 }])
  })
})

describe('topic rows', () => {
  it('compares share in points for a topic seen before and above the floor', () => {
    expect(topicComparison(theme({ share: 0.25, previousShare: 0.2 }), true)).toEqual({ kind: 'points', points: 5 })
    expect(topicComparison(theme({ share: 0.2, previousShare: 0.2 }), true)).toEqual({ kind: 'points', points: 0 })
  })

  it('calls an emerged topic new, whatever its size, but not on the first census', () => {
    const emerged = theme({
      memberCount: 12,
      previousShare: null,
      transition: { kind: 'emerged', parentTopicIds: [], viaCentroidFallback: false },
    })

    expect(topicComparison(emerged, true)).toEqual({ kind: 'new' })
    expect(topicComparison(emerged, false)).toEqual({ kind: 'none' })
  })

  it('has no comparison without a previous share, under the floor, or for an estimated match', () => {
    expect(topicComparison(theme({ previousShare: null }), true)).toEqual({ kind: 'none' })
    expect(topicComparison(theme({
      transition: { kind: 'survived', parentTopicIds: ['topic-0'], viaCentroidFallback: true },
    }), true)).toEqual({ kind: 'none' })
    expect(topicComparison(theme({ memberCount: PULSE_MIN_SAMPLE - 1 }), true)).toEqual({ kind: 'none' })
  })

  it('shows the questions a topic gained or lost against the earlier report, where the comparison holds', () => {
    const rows = topicRows(report({
      themes: [
        theme({ id: 'up', memberCount: 100, previousMemberCount: 96 }),
        theme({ id: 'down', memberCount: 80, previousMemberCount: 82 }),
        theme({ id: 'small', memberCount: 20, previousMemberCount: 10 }),
        theme({ id: 'unmatched', previousMemberCount: null, previousShare: null }),
      ],
    }), new Set())

    expect(rows.map((row) => [row.theme.id, row.countChange])).toEqual([
      ['up', 4], ['down', -2], ['small', null], ['unmatched', null],
    ])
  })

  it('counts and filters new, rising and content-to-write topics', () => {
    const rows = topicRows(report({
      themes: [
        theme({ id: 'rising', share: 0.3, previousShare: 0.27, previousMemberCount: 80 }),
        theme({ id: 'flat', share: 0.2, previousShare: 0.19, previousMemberCount: 98 }),
        theme({ id: 'small-rising', memberCount: 20, share: 0.3, previousShare: 0.1 }),
        theme({
          id: 'new',
          previousShare: null,
          transition: { kind: 'emerged', parentTopicIds: [], viaCentroidFallback: false },
        }),
      ],
    }), new Set(['flat', 'new']))

    expect(topicFilterCounts(rows)).toEqual({ all: 4, content: 2, new: 1, rising: 1 })
    expect(filterTopicRows(rows, 'rising').map((row) => row.theme.id)).toEqual(['rising'])
    expect(filterTopicRows(rows, 'content').map((row) => row.theme.id)).toEqual(['flat', 'new'])
    expect(filterTopicRows(rows, 'new').map((row) => row.theme.id)).toEqual(['new'])
  })

  it('reads the no-answer count from the topic grounding and leaves answered empty for an older API', () => {
    const [row] = topicRows(report({ themes: [theme({ answers: null })] }), new Set())

    expect(row.noAnswerCount).toBe(10)
    expect(row.answeredCount).toBeNull()
    expect(row.assessedCount).toBeNull()
  })

  it('takes a topic\'s assessed questions from its answer counts, whatever its member count says', () => {
    const [row] = topicRows(
      report({ themes: [theme({ memberCount: 30, answers: answers({ answered: 10, partial: 2, unanswered: 3, unclear: 1, outOfScope: 1, notAssessed: 5 }) })] }),
      new Set(),
    )

    expect(row.assessedCount).toBe(17)
  })

  it('rates the answers of a topic over its assessed questions, and sorts by that rate', () => {
    const rows = topicRows(report({
      themes: [
        theme({ id: 'mostly-unassessed', memberCount: 100, answers: answers({ answered: 45, unanswered: 5, notAssessed: 50 }) }),
        theme({ id: 'all-assessed', memberCount: 100, answers: answers({ answered: 80, unanswered: 20 }) }),
      ],
    }), new Set())

    expect(rows.map((row) => [row.theme.id, row.answeredCount, row.assessedCount])).toEqual([
      ['mostly-unassessed', 45, 50],
      ['all-assessed', 80, 100],
    ])
    expect(sortTopicRows(rows, { key: 'answered', direction: 'desc' }).map((row) => row.theme.id))
      .toEqual(['mostly-unassessed', 'all-assessed'])
  })

  it('calls a topic rising by the questions it gained, the number the Change column shows', () => {
    const rows = topicRows(report({
      themes: [
        // Its share grew ten points while it lost ten questions: the column reads −10, so it is not rising.
        theme({ id: 'shrinking', memberCount: 90, previousMemberCount: 100, share: 0.3, previousShare: 0.2 }),
        theme({ id: 'growing', memberCount: 120, previousMemberCount: 100, share: 0.2, previousShare: 0.2 }),
        theme({ id: 'steady', memberCount: 102, previousMemberCount: 100, share: 0.2, previousShare: 0.2 }),
      ],
    }), new Set())

    expect(rows.find((row) => row.theme.id === 'shrinking')?.countChange).toBe(-10)
    expect(filterTopicRows(rows, 'rising').map((row) => row.theme.id)).toEqual(['growing'])
  })

  it('sorts the Change column by the questions gained, not the share points, and a blank change as none', () => {
    const rows = topicRows(report({
      themes: [
        theme({ id: 'points-only', memberCount: 100, previousMemberCount: 99, share: 0.3, previousShare: 0.2 }),
        theme({ id: 'questions', memberCount: 200, previousMemberCount: 150, share: 0.25, previousShare: 0.249 }),
        theme({ id: 'unknown-before', memberCount: 150, previousMemberCount: null, share: 0.9, previousShare: 0.1 }),
        theme({
          id: 'emerged',
          memberCount: 60,
          previousMemberCount: null,
          previousShare: null,
          transition: { kind: 'emerged', parentTopicIds: [], viaCentroidFallback: false },
        }),
      ],
    }), new Set())

    expect(sortTopicRows(rows, { key: 'comparison', direction: 'desc' }).map((row) => row.theme.id))
      .toEqual(['emerged', 'questions', 'points-only', 'unknown-before'])
  })

  it('sorts by any column and breaks ties by questions', () => {
    const rows = topicRows(report({
      themes: [
        theme({ id: 'a', memberCount: 100, share: 0.3, previousShare: 0.31 }),
        theme({ id: 'b', memberCount: 200, share: 0.3, previousShare: 0.2 }),
        theme({
          id: 'c',
          memberCount: 60,
          previousShare: null,
          transition: { kind: 'emerged', parentTopicIds: [], viaCentroidFallback: false },
        }),
        theme({ id: 'd', memberCount: 80, previousShare: null }),
      ],
    }), new Set())

    expect(sortTopicRows(rows, { key: 'questions', direction: 'desc' }).map((row) => row.theme.id)).toEqual(['b', 'a', 'd', 'c'])
    expect(sortTopicRows(rows, { key: 'comparison', direction: 'desc' }).map((row) => row.theme.id)).toEqual(['c', 'b', 'a', 'd'])
    expect(sortTopicRows(rows, { key: 'comparison', direction: 'asc' }).map((row) => row.theme.id)).toEqual(['d', 'a', 'b', 'c'])
  })

  it('builds the Other row from the unclassified questions', () => {
    expect(otherTopicRow(report())).toBeNull()
    // The answer counts decide the assessed questions: 17, where 20 questions less 2 not assessed would say 18.
    const unclassified = { questionCount: 20, answers: answers({ answered: 12, unanswered: 5, notAssessed: 2 }), contentGapEligibleCount: 4 }
    expect(otherTopicRow(report({ totals: totals({ unclassified }) }))).toEqual({
      questionCount: 20,
      answeredCount: 12,
      assessedCount: 17,
      noAnswerCount: 4,
      share: 0.05,
    })
  })
})

describe('channelRows', () => {
  const channels = [
    { channel: 'website_embed', questionCount: 200, answeredCount: 150, contentGapEligibleCount: 10 },
    { channel: 'voice', questionCount: 100, answeredCount: 60, contentGapEligibleCount: 10 },
    { channel: 'slack', questionCount: 80, answeredCount: 40, contentGapEligibleCount: 10 },
    { channel: null, questionCount: 20, answeredCount: 2, contentGapEligibleCount: 1 },
  ]

  it('is hidden with fewer than two channels', () => {
    expect(channelRows(report())).toBeNull()
    expect(channelRows(report({ channels: channels.slice(0, 1) }))).toBeNull()
  })

  it('flags only the channel furthest below overall that clears the floor', () => {
    const result = channelRows(report({ channels }))

    // 252 of 400 answered overall.
    expect(result?.overallAnsweredPercent).toBe(63)
    expect(result?.rows.map((row) => [row.channel, row.flagged])).toEqual([
      ['website_embed', false],
      ['voice', false],
      ['slack', true],
      [null, false],
    ])
    expect(result?.rows.map((row) => row.sharePercent)).toEqual([50, 25, 20, 5])
  })

  it('rates each channel over its assessed questions, and holds the floor to them', () => {
    const result = channelRows(report({
      channels: [
        { channel: 'website_embed', questionCount: 200, answeredCount: 150, contentGapEligibleCount: 10, notAssessedCount: 0 },
        // Over all 100 questions this channel reads 54% and would be flagged; over its 60 assessed, 90%.
        { channel: 'voice', questionCount: 100, answeredCount: 54, contentGapEligibleCount: 2, notAssessedCount: 40 },
        { channel: 'slack', questionCount: 60, answeredCount: 20, contentGapEligibleCount: 2, notAssessedCount: 20 },
      ],
    }))

    // 224 answered of 300 assessed.
    expect(result?.overallAnsweredPercent).toBe(75)
    expect(result?.rows.map((row) => [row.channel, row.answeredPercent, row.assessedCount, row.aboveFloor, row.flagged])).toEqual([
      ['website_embed', 75, 200, true, false],
      ['voice', 90, 60, true, false],
      ['slack', 50, 40, false, false],
    ])
    expect(result?.rows.map((row) => row.sharePercent)).toEqual([56, 28, 17])
  })

  it('flags nothing when no channel is eight points below overall', () => {
    const even = channels.map((row) => ({ ...row, answeredCount: Math.round(row.questionCount * 0.6) }))

    expect(channelRows(report({ channels: even }))?.rows.some((row) => row.flagged)).toBe(false)
  })
})

describe('coverageNotice', () => {
  const coverage = (overrides: Partial<AudiencePulseHydratedReport['coverage']>) =>
    ({ coverage: { populationSize: 410, sampleSize: 410, sampled: false, facetReadyQuestionCount: 410, ...overrides } })

  it('says nothing when the topics cover the whole window', () => {
    expect(coverageNotice(coverage({}))).toBeNull()
  })

  it('names how many questions were read when the window was sampled', () => {
    expect(coverageNotice(coverage({ sampled: true, sampleSize: 80, facetReadyQuestionCount: 80 })))
      .toMatch(/^Read 80 of 410 questions\./)
  })

  it('names how many questions are processed when the window is partly prepared', () => {
    expect(coverageNotice(coverage({ facetReadyQuestionCount: 264 }))).toMatch(/^Processed 264 of 410 questions so far\./)
  })

  it('says nothing when nothing is processed yet: the page says so in the summary', () => {
    expect(coverageNotice(coverage({ facetReadyQuestionCount: 0 }))).toBeNull()
  })
})

describe('ungroupedNote', () => {
  const source = (unclassifiedQuestionCount: number, coverage: Partial<AudiencePulseHydratedReport['coverage']> = {}) => ({
    unclassifiedQuestionCount,
    coverage: { populationSize: 240, sampleSize: 240, sampled: false, facetReadyQuestionCount: 240, ...coverage },
  })

  it('counts the ungrouped questions once most of the window sits outside a topic', () => {
    expect(ungroupedNote(source(150))).toBe('150 of 240 questions not grouped')
    expect(ungroupedNote(source(120))).toBeNull()
  })

  it('stays quiet while the window is still being processed', () => {
    expect(ungroupedNote(source(104, { facetReadyQuestionCount: 0 }))).toBeNull()
    expect(ungroupedNote(source(150, { facetReadyQuestionCount: 90 }))).toBeNull()
  })

  it('counts over the questions read when the window was sampled', () => {
    expect(ungroupedNote(source(60, { sampled: true, sampleSize: 80, facetReadyQuestionCount: 80 })))
      .toBe('60 of 80 questions not grouped')
  })
})
