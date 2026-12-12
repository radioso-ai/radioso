import type {
  AudiencePulseAnswerSummary,
  AudiencePulseHydratedReport,
  AudiencePulseTheme,
  AudiencePulseTopicTransition,
} from '@/lib/api-audience-pulse'
import type { AnswerStatus } from '@/lib/answer-coverage'
import type { SparklinePoint, StatDelta } from '@/lib/stat-tile'

/**
 * Below this many questions a rate, a comparison, a trend, or a channel flag is noise: a topic
 * row prints "X of Y" instead of a percentage and shows no comparison, trend, or flag. Quality's
 * `MIN_RATE_SAMPLE` (20) floors a tile over a day-bucketed window; a topic's share moves a point
 * with every question at that size, so Audience Pulse holds its rows to a larger sample.
 */
export const PULSE_MIN_SAMPLE = 50

/** A topic that gained at least this share of its earlier question count reads as rising. */
const RISING_GROWTH = 0.1

/** A channel answering this many points below the whole window gets flagged. */
const CHANNEL_FLAG_POINTS = 8

export const isAboveSampleFloor = (questionCount: number): boolean => questionCount >= PULSE_MIN_SAMPLE

const countFormat = new Intl.NumberFormat()

export const formatCount = (value: number): string => countFormat.format(value)

/** `part` as a whole percentage of `whole`; 0 when there is no whole. */
export const percentOf = (part: number, whole: number): number =>
  whole > 0 ? Math.round((part / whole) * 100) : 0

/**
 * The questions an answered or no-answer rate is taken over: those whose answer was assessed. A
 * not-assessed question, a greeting or a thanks with no assessment, says nothing either way. The
 * window's tiles, their comparison, each day and each channel take it as the questions less those
 * not assessed, the one base every level of the report carries, so the figures agree. Counts saved
 * before their not-assessed figure existed read every question as assessed.
 */
export const assessedQuestionCount = (questionCount: number, notAssessed: number | undefined): number =>
  Math.max(0, questionCount - (notAssessed ?? 0))

/** A rate where the sample carries one, the raw "X of Y" below the floor; null with nothing assessed. */
export const formatRateOrCount = (part: number, whole: number): string | null => {
  if (whole <= 0) return null
  return isAboveSampleFloor(whole) ? `${percentOf(part, whole)}%` : `${formatCount(part)} of ${formatCount(whole)}`
}

const signed = (value: number): string => `${value > 0 ? '+' : value < 0 ? '−' : ''}${Math.abs(value)}`

/** "+4", "−2", "0": a count's change with its sign. */
export const formatSignedCount = (value: number): string => signed(value)

/** "+3 pts", "−1 pt", "0 pts". */
const formatPoints = (points: number): string =>
  `${signed(points)} ${Math.abs(points) === 1 ? 'pt' : 'pts'}`

/**
 * A topic's assessed questions, from its own answer counts: every status but not assessed. A topic
 * row is never compared with the window's tiles, and its member count can be taken over other
 * questions than its answer counts, so the row rates the answers it carries.
 */
export const assessedAnswerCount = (answers: AudiencePulseAnswerSummary): number =>
  answers.answered + answers.partial + answers.unanswered + answers.unclear + answers.outOfScope

// ── Answer split ────────────────────────────────────────────────────────────

export type AnswerSplitKey = 'answered' | 'noAnswer' | 'partly' | 'outside'

export interface AnswerSplitPart {
  key: AnswerSplitKey
  label: string
  count: number
}

/**
 * How a set of questions was answered, in four parts that add up to its assessed questions: the
 * content gap comes out of the partial, unanswered and unclear questions, since those are where
 * the documents fell short. Not-assessed questions are no part of it; the not-assessed line under
 * the bar carries them. The one rule for the whole window and for each topic.
 */
export const answerSplit = (
  answers: AudiencePulseAnswerSummary,
  contentGapEligible: number,
): AnswerSplitPart[] => [
  { key: 'answered', label: 'Answered', count: answers.answered },
  { key: 'noAnswer', label: 'No answer in your content', count: contentGapEligible },
  {
    key: 'partly',
    label: 'Partly answered or unclear',
    count: Math.max(0, answers.partial + answers.unanswered + answers.unclear - contentGapEligible),
  },
  { key: 'outside', label: 'Outside what the agent covers', count: answers.outOfScope },
]

/** A topic's answers over its own assessed questions, with the questions left out of that base. */
interface TopicAnswerBreakdown {
  parts: AnswerSplitPart[]
  assessedCount: number
  notAssessedCount: number
  /** Assessed plus not assessed, taken from the same answer counts so the line agrees with its base. */
  questionCount: number
}

export const topicAnswerBreakdown = (
  answers: AudiencePulseAnswerSummary,
  contentGapEligible: number,
): TopicAnswerBreakdown => {
  const assessedCount = assessedAnswerCount(answers)
  return {
    parts: answerSplit(answers, contentGapEligible),
    assessedCount,
    notAssessedCount: answers.notAssessed,
    questionCount: assessedCount + answers.notAssessed,
  }
}

/** One question's status in the words of the legend its topic's bar is read with. */
const STATUS_LEGEND_LABEL: Record<AnswerStatus, string> = {
  answered: 'Answered',
  unanswered: 'No answer',
  partial: 'Partly answered or unclear',
  unclear: 'Partly answered or unclear',
  out_of_scope: 'Outside what the agent covers',
  not_assessed: 'Not assessed',
}

/**
 * A shortfall reads as "No answer" when the legend counts it there, whatever its status: the
 * server's `contentGapEligible` is the flag the bar counts by. Without it (an API that predates the
 * flag) the status alone decides.
 */
export const answerStatusLegendLabel = (status: AnswerStatus, contentGapEligible?: boolean): string => {
  if (contentGapEligible !== undefined && (status === 'partial' || status === 'unanswered')) {
    return contentGapEligible ? STATUS_LEGEND_LABEL.unanswered : STATUS_LEGEND_LABEL.partial
  }
  return STATUS_LEGEND_LABEL[status]
}

// ── Tiles ───────────────────────────────────────────────────────────────────

export interface PulseTile {
  id: 'conversations' | 'questions'
  label: string
  value: string
  subtext: string
  /** Null when there is nothing to compare against. */
  delta: StatDelta | null
  /** One point per whole UTC day in the window. */
  series: SparklinePoint[]
}

/** The answered rate, its base, and the split of the assessed questions it is taken over. */
export interface AnsweredCard {
  value: string
  /** "132 of 181 assessed questions"; null when nothing was assessed. */
  base: string | null
  /** Null when there is nothing to compare against. */
  delta: StatDelta | null
  /** The no-answer share's change in points; null when there is nothing to compare or it did not move. */
  noAnswerDelta: StatDelta | null
  /** One rate per whole UTC day, as a fraction of 1. */
  series: SparklinePoint[]
  parts: AnswerSplitPart[]
  assessedCount: number
  /** False below the sample floor, where the headline shows a count and the legend must too. */
  showShares: boolean
  notAssessedCount: number
  questionCount: number
}

export interface PulseTiles {
  conversations: PulseTile
  questions: PulseTile
  answered: AnsweredCard
}

const DAY_MS = 86_400_000

const isUtcMidnight = (iso: string): boolean => Date.parse(iso) % DAY_MS === 0

/**
 * The window's whole UTC days. `dailyVolume` has an entry for every day the rolling window touches,
 * so a window that starts or ends mid-day has a partial day at that end, which would read as a dip.
 */
const wholeDays = (report: Pick<AudiencePulseHydratedReport, 'dailyVolume' | 'period'>) => {
  const days = report.dailyVolume ?? []
  const { start, end } = report.period
  const utcDay = (iso: string) => new Date(iso).toISOString().slice(0, 10)
  const first = isUtcMidnight(start) || days[0]?.day !== utcDay(start) ? 0 : 1
  const last = isUtcMidnight(end) || days.at(-1)?.day !== utcDay(end) ? days.length : days.length - 1
  return days.slice(first, Math.max(first, last))
}

const deltaOf = (change: number, text: string, label: string, upIsGood: boolean | null): StatDelta => {
  if (change === 0) return { text: `No change ${label}`.trim(), trend: 'flat', tone: 'neutral' }
  const tone: StatDelta['tone'] = upIsGood === null ? 'neutral' : (change > 0) === upIsGood ? 'good' : 'bad'
  return { text: `${text} ${label}`.trim(), trend: change > 0 ? 'up' : 'down', tone }
}

/** A count's change in percent of the previous window. Volume is neither good nor bad. */
export const countDelta = (current: number, previous: number, label: string): StatDelta | null => {
  if (previous <= 0) return null
  const percent = Math.round((current / previous - 1) * 100)
  return deltaOf(percent, `${signed(percent)}%`, label, null)
}

/** A rate's change in percentage points. */
export const rateDelta = (current: number, previous: number, label: string, upIsGood: boolean): StatDelta => {
  const points = Math.round((current - previous) * 100)
  return deltaOf(points, formatPoints(points), label, upIsGood)
}

const rateValue = (part: number, whole: number): string =>
  isAboveSampleFloor(whole) ? `${percentOf(part, whole)}%` : formatCount(part)

const dailyRate = (part: number, whole: number): number | null => (whole > 0 ? part / whole : null)

/**
 * The two volume tiles and the answered card, or null for a report saved before whole-window totals
 * existed. Every rate is over assessed questions. A comparison needs both windows to clear the
 * sample floor, and a rate's needs the previous window's assessed count.
 */
export const pulseTiles = (
  report: Pick<AudiencePulseHydratedReport, 'totals' | 'dailyVolume' | 'period' | 'previousPeriod'>,
): PulseTiles | null => {
  const totals = report.totals
  if (!totals) return null
  const days = wholeDays(report)
  const previous = report.previousPeriod ?? null
  const comparable = previous !== null
    && isAboveSampleFloor(previous.questionCount)
    && isAboveSampleFloor(totals.questionCount)
  const previousDays = previous
    ? Math.round((Date.parse(previous.period.end) - Date.parse(previous.period.start)) / DAY_MS)
    : 0
  const label = `vs previous ${previousDays} days`
  const questions = totals.questionCount
  const assessed = assessedQuestionCount(questions, totals.answers.notAssessed)
  const previousAssessed = previous?.notAssessedCount === undefined
    ? 0
    : assessedQuestionCount(previous.questionCount, previous.notAssessedCount)
  // A previous window saved without its not-assessed count has no assessed questions to compare a rate with.
  const previousRates = previous && isAboveSampleFloor(previousAssessed) && isAboveSampleFloor(assessed)
    ? { answered: previous.answeredCount / previousAssessed, noAnswer: previous.contentGapEligibleCount / previousAssessed }
    : null
  const answered = totals.answers.answered
  const noAnswer = totals.contentGapEligibleCount
  const dailyAssessed = (day: (typeof days)[number]) => assessedQuestionCount(day.questionCount, day.notAssessedCount)
  const perConversation = totals.conversationCount > 0 ? questions / totals.conversationCount : 0
  const noAnswerPoints = previousRates ? Math.round((noAnswer / assessed - previousRates.noAnswer) * 100) : 0

  return {
    conversations: {
      id: 'conversations',
      label: 'Conversations',
      value: formatCount(totals.conversationCount),
      subtext: 'with at least one question',
      delta: comparable ? countDelta(totals.conversationCount, previous.conversationCount, label) : null,
      series: days.map((day) => ({ date: day.day, value: day.conversationCount })),
    },
    questions: {
      id: 'questions',
      label: 'Questions',
      value: formatCount(questions),
      subtext: `${perConversation.toFixed(1)} per conversation`,
      delta: comparable ? countDelta(questions, previous.questionCount, label) : null,
      series: days.map((day) => ({ date: day.day, value: day.questionCount })),
    },
    answered: {
      value: assessed > 0 ? rateValue(answered, assessed) : '—',
      base: assessed > 0 ? `${formatCount(answered)} of ${formatCount(assessed)} assessed questions` : null,
      delta: previousRates ? rateDelta(answered / assessed, previousRates.answered, label, true) : null,
      noAnswerDelta: noAnswerPoints === 0 ? null : deltaOf(noAnswerPoints, formatPoints(noAnswerPoints), '', false),
      series: days.map((day) => ({ date: day.day, value: dailyRate(day.answeredCount, dailyAssessed(day)) })),
      parts: answerSplit(totals.answers, noAnswer),
      assessedCount: assessed,
      showShares: isAboveSampleFloor(assessed),
      notAssessedCount: totals.answers.notAssessed,
      questionCount: questions,
    },
  }
}

/**
 * The one muted line about how much of the window the topics cover, or null when they cover it
 * all. A sampled window and a partly processed one never hold together.
 */
export const coverageNotice = (report: Pick<AudiencePulseHydratedReport, 'coverage'>): string | null => {
  const { sampled, sampleSize, populationSize, facetReadyQuestionCount } = report.coverage
  if (sampled) {
    return `Read ${formatCount(sampleSize)} of ${formatCount(populationSize)} questions. Counts reflect the questions we read, not total demand.`
  }
  if (facetReadyQuestionCount > 0 && facetReadyQuestionCount < populationSize) {
    return `Processed ${formatCount(facetReadyQuestionCount)} of ${formatCount(populationSize)} questions so far. Topics and their counts cover those.`
  }
  return null
}

/** "150 of 240 questions not grouped" when most of the window sits outside any topic, else null. */
export const ungroupedNote = (
  report: Pick<AudiencePulseHydratedReport, 'coverage' | 'unclassifiedQuestionCount'>,
): string | null => {
  const { sampled, sampleSize, populationSize, facetReadyQuestionCount } = report.coverage
  const awaiting = populationSize > 0 && facetReadyQuestionCount === 0
  const partial = !sampled && facetReadyQuestionCount > 0 && facetReadyQuestionCount < populationSize
  const denominator = sampled ? sampleSize : populationSize
  if (awaiting || partial || report.unclassifiedQuestionCount <= denominator / 2) return null
  return `${formatCount(report.unclassifiedQuestionCount)} of ${formatCount(denominator)} questions not grouped`
}

// ── Topics ──────────────────────────────────────────────────────────────────

export type TopicComparison =
  | { kind: 'new' }
  | { kind: 'points'; points: number }
  | { kind: 'none' }

/** The topic fields a comparison reads, which a shared snapshot's topic carries too. */
type TopicComparisonSource =
  Pick<AudiencePulseTheme, 'previousShare' | 'memberCount' | 'share'>
  & { transition: Pick<AudiencePulseTopicTransition, 'kind' | 'viaCentroidFallback'> | null }

/**
 * How a topic's share moved since the report its previous share comes from. An emerged topic is
 * new at any size, except on the first census, where every topic emerged. A topic matched to its
 * predecessor only by estimate is not proven to be the same topic, so it claims no change.
 */
export const topicComparison = (theme: TopicComparisonSource, markEmergedAsNew: boolean): TopicComparison => {
  if (theme.transition?.kind === 'emerged' && markEmergedAsNew) return { kind: 'new' }
  if (theme.previousShare === null || theme.transition?.viaCentroidFallback) return { kind: 'none' }
  if (!isAboveSampleFloor(theme.memberCount)) return { kind: 'none' }
  return { kind: 'points', points: Math.round((theme.share - theme.previousShare) * 100) }
}

/**
 * The questions a topic gained or lost since the earlier report: the number the Change column
 * shows and Rising and the sort read. Null where the comparison does not hold or the earlier count
 * is unknown.
 */
export const topicCountChange = (
  theme: Pick<AudiencePulseTheme, 'memberCount' | 'previousMemberCount'>,
  comparison: TopicComparison,
): number | null =>
  comparison.kind === 'points' && theme.previousMemberCount !== null
    ? theme.memberCount - theme.previousMemberCount
    : null

export interface TopicRow {
  theme: AudiencePulseTheme
  comparison: TopicComparison
  /** Questions with no answer in your content. */
  noAnswerCount: number
  /** Questions asked beyond (or short of) the earlier report's count; null when the comparison does not hold. */
  countChange: number | null
  /** Null when an older API sent no answer summary. */
  answeredCount: number | null
  /** The questions the answered rate is taken over; null when an older API sent no answer summary. */
  assessedCount: number | null
  inQueue: boolean
  rising: boolean
}

export type TopicFilter = 'all' | 'content' | 'new' | 'rising'

export const topicRows = (
  report: AudiencePulseHydratedReport,
  queueTopicIds: ReadonlySet<string>,
): TopicRow[] =>
  report.themes.map((theme) => {
    const comparison = topicComparison(theme, !report.isFirstCensus)
    const countChange = topicCountChange(theme, comparison)
    return {
      theme,
      comparison,
      noAnswerCount: theme.grounding.contentGapEligible,
      countChange,
      answeredCount: theme.answers?.answered ?? null,
      assessedCount: theme.answers ? assessedAnswerCount(theme.answers) : null,
      inQueue: queueTopicIds.has(theme.id),
      rising: countChange !== null && (theme.previousMemberCount ?? 0) > 0
        && countChange / (theme.previousMemberCount ?? 1) >= RISING_GROWTH,
    }
  })

const TOPIC_FILTERS: Record<TopicFilter, (row: TopicRow) => boolean> = {
  all: () => true,
  content: (row) => row.inQueue,
  new: (row) => row.comparison.kind === 'new',
  rising: (row) => row.rising,
}

export const filterTopicRows = (rows: readonly TopicRow[], filter: TopicFilter): TopicRow[] =>
  rows.filter(TOPIC_FILTERS[filter])

export const topicFilterCounts = (rows: readonly TopicRow[]): Record<TopicFilter, number> => ({
  all: rows.length,
  content: filterTopicRows(rows, 'content').length,
  new: filterTopicRows(rows, 'new').length,
  rising: filterTopicRows(rows, 'rising').length,
})

export type TopicSortKey = 'questions' | 'comparison' | 'answered'

export interface TopicSort {
  key: TopicSortKey
  direction: 'asc' | 'desc'
}

/** New topics first, then by the questions gained or lost; a blank Change counts as no change. */
const comparisonRank = (row: TopicRow): number =>
  row.comparison.kind === 'new' ? Number.POSITIVE_INFINITY : row.countChange ?? 0

const SORT_VALUE: Record<TopicSortKey, (row: TopicRow) => number> = {
  questions: (row) => row.theme.memberCount,
  comparison: comparisonRank,
  answered: (row) =>
    row.answeredCount === null || !row.assessedCount ? -1 : row.answeredCount / row.assessedCount,
}

/** Sorted by the chosen column, ties broken by questions, most first. */
export const sortTopicRows = (rows: readonly TopicRow[], sort: TopicSort): TopicRow[] => {
  const value = SORT_VALUE[sort.key]
  const sign = sort.direction === 'desc' ? -1 : 1
  return [...rows].sort((left, right) => {
    const a = value(left)
    const b = value(right)
    const order = a === b ? 0 : a < b ? -1 : 1
    return order * sign || right.theme.memberCount - left.theme.memberCount
  })
}

export interface OtherTopicRow {
  questionCount: number
  answeredCount: number
  /** The questions the answered rate is taken over. */
  assessedCount: number
  noAnswerCount: number
  /** Of the whole window, 0..1. */
  share: number
}

/** The questions no topic took, or null when the report has no totals or none were left over. */
export const otherTopicRow = (report: Pick<AudiencePulseHydratedReport, 'totals'>): OtherTopicRow | null => {
  const totals = report.totals
  if (!totals || totals.unclassified.questionCount === 0) return null
  return {
    questionCount: totals.unclassified.questionCount,
    answeredCount: totals.unclassified.answers.answered,
    assessedCount: assessedAnswerCount(totals.unclassified.answers),
    noAnswerCount: totals.unclassified.contentGapEligibleCount,
    share: totals.questionCount > 0 ? totals.unclassified.questionCount / totals.questionCount : 0,
  }
}

// ── Channels ────────────────────────────────────────────────────────────────

export interface ChannelRow {
  channel: string | null
  questionCount: number
  answeredCount: number
  /** The questions the answered rate is taken over. */
  assessedCount: number
  answeredPercent: number
  sharePercent: number
  aboveFloor: boolean
  /** The one channel answering far enough below the whole window to call out. */
  flagged: boolean
}

/**
 * The window by channel, or null with fewer than two channels. Rates are over assessed questions.
 * Only the channel furthest below the overall answered rate is flagged, and only when its assessed
 * questions clear the sample floor.
 */
export const channelRows = (
  report: Pick<AudiencePulseHydratedReport, 'channels'>,
): { overallAnsweredPercent: number; rows: ChannelRow[] } | null => {
  const channels = report.channels ?? []
  if (channels.length < 2) return null
  const questions = channels.reduce((sum, row) => sum + row.questionCount, 0)
  const answered = channels.reduce((sum, row) => sum + row.answeredCount, 0)
  const assessedOf = (row: (typeof channels)[number]) => assessedQuestionCount(row.questionCount, row.notAssessedCount)
  const overallAnsweredPercent = percentOf(answered, channels.reduce((sum, row) => sum + assessedOf(row), 0))
  const rows = channels.map((row) => ({
    channel: row.channel,
    questionCount: row.questionCount,
    answeredCount: row.answeredCount,
    assessedCount: assessedOf(row),
    answeredPercent: percentOf(row.answeredCount, assessedOf(row)),
    sharePercent: percentOf(row.questionCount, questions),
    aboveFloor: isAboveSampleFloor(assessedOf(row)),
    flagged: false,
  }))
  let flagged: ChannelRow | null = null
  for (const row of rows) {
    const shortfall = overallAnsweredPercent - row.answeredPercent
    if (row.aboveFloor && shortfall >= CHANNEL_FLAG_POINTS
      && (flagged === null || shortfall > overallAnsweredPercent - flagged.answeredPercent)) {
      flagged = row
    }
  }
  return { overallAnsweredPercent, rows: rows.map((row) => (row === flagged ? { ...row, flagged: true } : row)) }
}
