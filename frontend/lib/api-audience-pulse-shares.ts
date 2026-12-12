import { API_BASE, request } from './api-client'
import type {
  AudiencePulseAnswerSummary,
  AudiencePulseContentGap,
  AudiencePulseHydratedReport,
  AudiencePulsePeriod,
  AudiencePulseTheme,
  AudiencePulseTopicTransition,
} from './api-audience-pulse'

/** Hand-typed to the share HTTP contract; the public snapshot is a strict allow-list of the report. */
export type AudiencePulseShareExpiryDays = 7 | 30 | 90

export interface AudiencePulseShareSummary {
  id: string
  /** The last four characters of the token: enough to tell links apart, not enough to use one. */
  tokenHint: string
  createdAt: string
  expiresAt: string
  viewCount: number
  lastViewedAt: string | null
  reportPeriod: AudiencePulsePeriod
  reportGeneratedAt: string
  summaryIncluded: boolean
}

interface AudiencePulseShareCreated {
  /** The only time the token is returned. */
  token: string
  share: AudiencePulseShareSummary
}

export type AudiencePulseSharedTheme =
  Omit<AudiencePulseTheme, 'evidence' | 'coverage' | 'transition' | 'answers' | 'description'>
  & {
    transition: Pick<AudiencePulseTopicTransition, 'kind' | 'viaCentroidFallback'> | null
    answers: AudiencePulseAnswerSummary | null
  }

export type AudiencePulseSharedContentGap =
  Pick<AudiencePulseContentGap, 'themeId' | 'eligibleEvidenceCount' | 'distinctConversationCount'>

export interface AudiencePulseShareSnapshot extends Pick<
  AudiencePulseHydratedReport,
  | 'period'
  | 'generatedAt'
  | 'isFirstCensus'
  | 'coverage'
  | 'unclassifiedQuestionCount'
  | 'weeklyVolume'
  | 'totals'
  | 'dailyVolume'
  | 'previousPeriod'
  | 'channels'
  | 'previousGeneratedAt'
  | 'routines'
> {
  version: 1
  /** The workspace's default agent; null when it has none. */
  brand: { name: string; hasLogo: boolean } | null
  /** Present only when it passed the privacy audit. */
  summary?: string
  themes: AudiencePulseSharedTheme[]
  contentGaps: AudiencePulseSharedContentGap[]
}

export interface AudiencePulsePublicShare {
  sharedAt: string
  expiresAt: string
  report: AudiencePulseShareSnapshot
}

const BASE_PATH = '/quality/audience-pulse/shares'
const PUBLIC_PATH = '/public/audience-pulse-shares'

export const audiencePulseSharesApi = {
  async create(input: { expiresInDays: AudiencePulseShareExpiryDays }): Promise<AudiencePulseShareCreated> {
    return request<AudiencePulseShareCreated>(
      BASE_PATH,
      { method: 'POST', body: JSON.stringify({ expiresInDays: input.expiresInDays }) },
      { withSession: true },
    )
  },

  async list(): Promise<AudiencePulseShareSummary[]> {
    const response = await request<{ shares: AudiencePulseShareSummary[] }>(
      BASE_PATH,
      { method: 'GET' },
      { withSession: true },
    )
    return response.shares
  },

  async revoke(shareId: string): Promise<void> {
    await request<void>(
      `${BASE_PATH}/${encodeURIComponent(shareId)}`,
      { method: 'DELETE' },
      { withSession: true },
    )
  },

  /** Read by whoever holds the link, so it carries no session. */
  async readPublic(token: string, options: { signal?: AbortSignal } = {}): Promise<AudiencePulsePublicShare> {
    return request<AudiencePulsePublicShare>(
      `${PUBLIC_PATH}/${encodeURIComponent(token)}`,
      { method: 'GET', signal: options.signal },
      { withSession: false },
    )
  },
}

/** The public logo URL of a share's brand agent, for an `<img src>`. */
export const publicShareLogoUrl = (token: string): string =>
  `${API_BASE}${PUBLIC_PATH}/${encodeURIComponent(token)}/logo`
