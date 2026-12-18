import { describe, expect, it } from 'vitest'

import {
  firstAnswerCardAnswer,
  isAcceptedFileName,
  questionCardAnswer,
  sourcesCardAnswer,
  uploadFailureOf,
} from '@/lib/onboarding/card-answers'
import { onboardingCopyFor } from '@/lib/onboarding/copy'

const copy = onboardingCopyFor('en')
const apiError = (status: number, code: string) => ({ status, error: { code, message: 'refused' } })

describe('onboarding card answers', () => {
  it('sends a site as the operator typed it, and names it without its scheme in the receipt', () => {
    expect(sourcesCardAnswer({ kind: 'website', url: ' https://www.stillwater.example/ ' }, copy)).toEqual({
      answer: { url: 'https://www.stillwater.example/' },
      label: copy.readSiteLabel('stillwater.example'),
    })
  })

  it('sends uploaded files by their document ids and counts them in the receipt', () => {
    const documentIds = ['5f1c2a7e-0000-4000-8000-000000000001', '5f1c2a7e-0000-4000-8000-000000000002']
    expect(sourcesCardAnswer({ kind: 'files', documentIds }, copy)).toEqual({ answer: { documentIds }, label: copy.filesUploadedLabel(2) })
  })

  it('sends pasted text with its title only when one was given', () => {
    expect(sourcesCardAnswer({ kind: 'text', text: ' Check-in is at 3 pm. ', title: '  ' }, copy)).toEqual({
      answer: { text: 'Check-in is at 3 pm.' },
      label: copy.pastedTextLabel(null),
    })
    expect(sourcesCardAnswer({ kind: 'text', text: 'Check-in is at 3 pm.', title: 'House rules' }, copy).answer).toEqual({ text: 'Check-in is at 3 pm.', title: 'House rules' })
  })

  it('sends "I\'ll tell you myself" as the tell-myself answer', () => {
    expect(sourcesCardAnswer({ kind: 'tell_myself' }, copy).answer).toEqual({ tellMyself: true })
  })

  it('sends a guess by its place with its words, and the words become the operator\'s message', () => {
    expect(questionCardAnswer({ kind: 'chip', index: 1, text: 'How do I get there from the station?' }, copy)).toEqual({
      answer: { chip: 1, text: 'How do I get there from the station?' },
      label: 'How do I get there from the station?',
    })
  })

  it('sends a skip as a skip', () => {
    expect(questionCardAnswer({ kind: 'skip' }, copy)).toEqual({ answer: { skip: true }, label: copy.skippedLabel })
  })

  it('sends a verdict, with the correction only when the operator wrote one', () => {
    expect(firstAnswerCardAnswer({ verdict: 'right' }, copy).answer).toEqual({ verdict: 'right' })
    expect(firstAnswerCardAnswer({ verdict: 'not_quite', correction: ' Parking is free for guests. ' }, copy)).toEqual({
      answer: { verdict: 'not_quite', correction: 'Parking is free for guests.' },
      label: copy.notQuiteLabel('Parking is free for guests.'),
    })
    expect(firstAnswerCardAnswer({ verdict: 'not_quite', correction: '  ' }, copy).answer).toEqual({ verdict: 'not_quite' })
  })

  it('takes only the file types the parser reads', () => {
    expect(['brochure.PDF', 'menu.docx', 'prices.xlsx', 'notes.txt', 'faq.md'].every(isAcceptedFileName)).toBe(true)
    expect(['photo.jpg', 'archive.zip', 'README'].some(isAcceptedFileName)).toBe(false)
  })

  it('reads why an upload was refused from its status and code', () => {
    expect(uploadFailureOf(apiError(413, 'payload_too_large'))).toBe('too_large')
    expect(uploadFailureOf(apiError(429, 'usage_limit_exceeded'))).toBe('usage_limit')
    expect(uploadFailureOf(apiError(429, 'rate_limited'))).toBe('failed')
    expect(uploadFailureOf(new TypeError('Failed to fetch'))).toBe('failed')
  })

  it('answers in German for a German operator and in English otherwise', () => {
    expect(onboardingCopyFor('de-AT')).toBe(onboardingCopyFor('de'))
    expect(onboardingCopyFor('fr')).toBe(onboardingCopyFor('en'))
    expect(onboardingCopyFor(null)).toBe(onboardingCopyFor('en'))
  })
})
