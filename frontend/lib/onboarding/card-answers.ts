import { getApiErrorCode, getApiErrorStatus } from '@/lib/api-error'
import type { OnboardingCopy } from './copy'

/**
 * What a click on an onboarding card sends: the answer in the shape the card's type takes, and
 * the label that becomes the operator's message and the card's receipt. Typed words never come
 * through here; they go through the composer to Ray.
 */
export interface OnboardingCardAnswer {
  answer: Record<string, unknown>
  label: string
}

type SourcesChoice =
  | { kind: 'website'; url: string }
  | { kind: 'files'; documentIds: string[] }
  | { kind: 'text'; text: string; title?: string }
  | { kind: 'tell_myself' }

/** A site as the operator recognises it: no scheme, no `www.`, no trailing slash. */
export const siteLabel = (url: string): string =>
  url.trim().replace(/^[a-z][a-z0-9+.-]*:\/\//iu, '').replace(/^www\./iu, '').replace(/\/+$/u, '')

/** A page as the reading list and the first answer show it: its path, or the address when it is not a URL. */
export const pagePath = (url: string): string => {
  try {
    const parsed = new URL(url)
    return `${parsed.pathname}${parsed.search}` || '/'
  } catch {
    return url
  }
}

export const sourcesCardAnswer = (choice: SourcesChoice, copy: OnboardingCopy): OnboardingCardAnswer => {
  if (choice.kind === 'website') return { answer: { url: choice.url.trim() }, label: copy.readSiteLabel(siteLabel(choice.url)) }
  if (choice.kind === 'files') return { answer: { documentIds: choice.documentIds }, label: copy.filesUploadedLabel(choice.documentIds.length) }
  if (choice.kind === 'text') {
    const title = choice.title?.trim() || null
    return { answer: { text: choice.text.trim(), ...(title ? { title } : {}) }, label: copy.pastedTextLabel(title) }
  }
  return { answer: { tellMyself: true }, label: copy.tellMyselfLabel }
}

/** A guess rides with its words, so a list the first read rewrote since cannot record another guess. */
/**
 * Whether a question card is answered: its own data says so, or the brief the view keeps read
 * does. An answer typed to Ray settles the brief's slot without answering the card, so the
 * brief is what turns the card's controls off at once; the card's data catches up on the next read.
 */
export const isQuestionAnswered = (card: { slot?: string; status: string }, brief: { slots: ReadonlyArray<{ key: string; status: string }> }): boolean => {
  const settled = (status: string | undefined) => status === 'settled' || status === 'skipped'
  return settled(card.status) || (card.slot !== undefined && settled(brief.slots.find((slot) => slot.key === card.slot)?.status))
}

export const questionCardAnswer = (
  choice: { kind: 'chip'; index: number; text: string } | { kind: 'skip' },
  copy: OnboardingCopy,
): OnboardingCardAnswer => (
  choice.kind === 'skip'
    ? { answer: { skip: true }, label: copy.skippedLabel }
    : { answer: { chip: choice.index, text: choice.text }, label: choice.text }
)

export const firstAnswerCardAnswer = (
  choice: { verdict: 'right' } | { verdict: 'not_quite'; correction: string },
  copy: OnboardingCopy,
): OnboardingCardAnswer => {
  if (choice.verdict === 'right') return { answer: { verdict: 'right' }, label: copy.thatsRight }
  const correction = choice.correction.trim()
  return correction
    ? { answer: { verdict: 'not_quite', correction }, label: copy.notQuiteLabel(correction) }
    : { answer: { verdict: 'not_quite' }, label: copy.notQuite }
}

/** Why a file on the sources card was not uploaded: its type, checked before upload, or the server's status and code (a deployment sets its own size limit). */
type UploadFailure = 'too_large' | 'wrong_type' | 'usage_limit' | 'failed'

/** The file types the parser reads, by extension. */
const ACCEPTED_EXTENSIONS = ['pdf', 'docx', 'xlsx', 'txt', 'md'] as const
export const ACCEPTED_FILE_INPUT = ACCEPTED_EXTENSIONS.map((extension) => `.${extension}`).join(',')
export const isAcceptedFileName = (name: string): boolean =>
  (ACCEPTED_EXTENSIONS as readonly string[]).includes(name.split('.').pop()?.toLowerCase() ?? '')

export const uploadFailureOf = (error: unknown): UploadFailure => {
  if (getApiErrorStatus(error) === 413 || getApiErrorCode(error) === 'payload_too_large') return 'too_large'
  return getApiErrorCode(error) === 'usage_limit_exceeded' ? 'usage_limit' : 'failed'
}

export const uploadFailureMessage = (failure: UploadFailure, fileName: string, copy: OnboardingCopy): string => {
  if (failure === 'too_large') return copy.uploadTooLarge(fileName)
  if (failure === 'wrong_type') return copy.uploadWrongType(fileName)
  if (failure === 'usage_limit') return copy.uploadLimited(fileName)
  return copy.uploadFailed(fileName)
}

/** The voice card: the voice at its place, with the operator's own words on it, or the first voice assumed. */
export const voiceCardAnswer = (
  choice: { kind: 'voice'; index: number; label: string; adjustment?: string } | { kind: 'skip' },
  copy: OnboardingCopy,
): OnboardingCardAnswer => {
  if (choice.kind === 'skip') return { answer: { skip: true }, label: copy.voiceSkippedLabel }
  const adjustment = choice.adjustment?.trim() || null
  return {
    answer: { index: choice.index, ...(adjustment ? { adjustment } : {}) },
    label: copy.voiceChosenLabel(choice.label, adjustment),
  }
}

/** The name card: a name from the card, or one typed; a skip leaves the choice to the brief, marked assumed. */
export const nameCardAnswer = (choice: { kind: 'chose' | 'typed'; name: string } | { kind: 'skip' }, copy: OnboardingCopy): OnboardingCardAnswer => {
  if (choice.kind === 'skip') return { answer: { skip: true }, label: copy.nameSkippedLabel }
  const name = choice.name.trim()
  return { answer: { name, how: choice.kind }, label: copy.nameChosenLabel(name) }
}

/** The go-live click, sent after the publish and the link switch took effect; the server checks it against the agent's real state. */
export const goLiveCardAnswer = (linkEnabled: boolean, copy: OnboardingCopy): OnboardingCardAnswer => ({
  answer: { published: true, linkEnabled },
  label: copy.glAnswerLabel(linkEnabled),
})

export const firstConversationCardAnswer = (by: 'operator' | 'visitor', copy: OnboardingCopy): OnboardingCardAnswer => ({
  answer: { by },
  label: by === 'operator' ? copy.fcThatWasMeLabel : copy.fcNoGuestLabel,
})
