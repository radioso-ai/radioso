export const POWERED_BY_URL = 'https://radioso.ai'

export const POWERED_BY_HOST = new URL(POWERED_BY_URL).host

/** Tags the Radioso link a shared surface carries, so the visits it sends are attributable without a Referer. */
export const poweredByReferralUrl = (source: string): string => {
  const url = new URL(POWERED_BY_URL)
  url.searchParams.set('utm_source', source)
  url.searchParams.set('utm_medium', 'referral')
  return url.toString()
}
