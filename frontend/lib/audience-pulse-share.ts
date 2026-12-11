import type {
  AudiencePulseShareExpiryDays,
  AudiencePulseShareSnapshot,
} from '@/lib/api-audience-pulse-shares'
import { assessedQuestionCount, percentOf } from '@/lib/audience-pulse-figures'
import { poweredByReferralUrl } from '@/lib/powered-by'

export const SHARE_EXPIRY_OPTIONS: readonly AudiencePulseShareExpiryDays[] = [7, 30, 90]

export const DEFAULT_SHARE_EXPIRY_DAYS: AudiencePulseShareExpiryDays = 30

/** The footer link on a shared report; the page sends no Referer, so the tag is what attributes the visit. */
export const SHARED_REPORT_POWERED_BY_URL = poweredByReferralUrl('pulse_share')

/** The page a share token opens, on the origin the operator is using. */
export const buildShareUrl = (origin: string, token: string): string =>
  `${origin.replace(/\/+$/u, '')}/pulse/${encodeURIComponent(token)}`

interface SharedContentRow {
  topicId: string
  title: string
  /** Questions in the topic with no answer in the workspace's content. */
  unansweredCount: number
}

/** Topics whose questions had no answer, the most first; a gap whose topic is absent is dropped. */
export const sharedContentToWrite = (snapshot: AudiencePulseShareSnapshot): SharedContentRow[] => {
  const themes = new Map(snapshot.themes.map((theme) => [theme.id, theme]))
  return snapshot.contentGaps
    .flatMap((gap) => {
      const theme = themes.get(gap.themeId)
      if (!theme || gap.eligibleEvidenceCount <= 0) return []
      return [{
        topicId: theme.id,
        title: theme.title,
        unansweredCount: gap.eligibleEvidenceCount,
      }]
    })
    .sort((left, right) => right.unansweredCount - left.unansweredCount)
}

interface ShareHeadlineFigures {
  questionCount: number
  conversationCount: number
  answeredPercent: number
}

/** The figures a link preview carries, answered over assessed questions; null for a report saved before whole-window totals existed. */
export const shareHeadlineFigures = (
  snapshot: Pick<AudiencePulseShareSnapshot, 'totals'>,
): ShareHeadlineFigures | null => {
  const totals = snapshot.totals
  if (!totals) return null
  return {
    questionCount: totals.questionCount,
    conversationCount: totals.conversationCount,
    answeredPercent: percentOf(totals.answers.answered, assessedQuestionCount(totals.questionCount, totals.answers.notAssessed)),
  }
}

/** "1 view", "12 views". */
export const formatViews = (count: number): string => `${count} ${count === 1 ? 'view' : 'views'}`
