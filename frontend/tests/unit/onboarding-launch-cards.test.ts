import { describe, expect, it } from 'vitest'

import { firstConversationCardAnswer, isQuestionAnswered, goLiveCardAnswer, nameCardAnswer, voiceCardAnswer } from '@/lib/onboarding/card-answers'
import { onboardingCopyFor } from '@/lib/onboarding/copy'
import { readFirstConversation, resultLine, routineLine } from '@/lib/onboarding/first-conversation'

const copy = onboardingCopyFor('en')

describe('answers to the voice and the name', () => {
  it('sends the voice by its place, with the operator’s words only when there are some', () => {
    expect(voiceCardAnswer({ kind: 'voice', index: 1, label: 'Warm host' }, copy)).toEqual({ answer: { index: 1 }, label: 'Voice: Warm host' })
    expect(voiceCardAnswer({ kind: 'voice', index: 2, label: 'Plain', adjustment: '  shorter  ' }, copy)).toEqual({ answer: { index: 2, adjustment: 'shorter' }, label: 'Voice: Plain, shorter' })
    expect(voiceCardAnswer({ kind: 'voice', index: 0, label: 'Plain', adjustment: '   ' }, copy).answer).toEqual({ index: 0 })
  })

  it('sends a name as chosen or typed, trimmed, and a skip alone', () => {
    expect(nameCardAnswer({ kind: 'chose', name: 'Mira' }, copy)).toEqual({ answer: { name: 'Mira', how: 'chose' }, label: 'Name: Mira' })
    expect(nameCardAnswer({ kind: 'typed', name: ' Juniper ' }, copy).answer).toEqual({ name: 'Juniper', how: 'typed' })
    expect(nameCardAnswer({ kind: 'skip' }, copy).answer).toEqual({ skip: true })
    expect(voiceCardAnswer({ kind: 'skip' }, copy).answer).toEqual({ skip: true })
  })
})

describe('a question card that was answered', () => {
  const brief = (status: string) => ({ slots: [{ key: 'procedure', status }, { key: 'first_question', status: 'settled' }] })

  it('is answered by its own data, or by the brief once the slot is settled or skipped', () => {
    expect(isQuestionAnswered({ slot: 'procedure', status: 'pending' }, brief('proposed'))).toBe(false)
    expect(isQuestionAnswered({ slot: 'procedure', status: 'pending' }, brief('settled'))).toBe(true)
    expect(isQuestionAnswered({ slot: 'procedure', status: 'pending' }, brief('skipped'))).toBe(true)
    expect(isQuestionAnswered({ slot: 'procedure', status: 'settled' }, { slots: [] })).toBe(true)
    // Another question's answer does not answer this one.
    expect(isQuestionAnswered({ slot: 'procedure', status: 'pending' }, { slots: [{ key: 'first_question', status: 'settled' }] })).toBe(false)
    expect(isQuestionAnswered({ status: 'pending' }, brief('settled'))).toBe(false)
  })
})

describe('answers that close the interview', () => {
  it('reports going live with the link switch as it ended, never the link itself', () => {
    expect(goLiveCardAnswer(true, copy).answer).toEqual({ published: true, linkEnabled: true })
    expect(goLiveCardAnswer(false, copy).answer).toEqual({ published: true, linkEnabled: false })
    expect(JSON.stringify(goLiveCardAnswer(true, copy))).not.toMatch(/https?:/u)
  })

  it('answers whose the first conversation was', () => {
    expect(firstConversationCardAnswer('operator', copy).answer).toEqual({ by: 'operator' })
    expect(firstConversationCardAnswer('visitor', copy).answer).toEqual({ by: 'visitor' })
  })
})

describe('the first conversation card’s facts', () => {
  const base = { conversationId: 'c1', startedAt: '2026-12-18T10:41:00.000Z', channel: 'anonymous', routine: { routineId: 'r1', outcome: 'handoff' }, answeredBy: null }

  it('reads the typed facts and drops what it does not know', () => {
    expect(readFirstConversation({ ...base, result: { kind: 'handoff_sent' } })).toEqual({
      conversationId: 'c1',
      startedAt: base.startedAt,
      channel: 'anonymous',
      routine: { outcome: 'handoff' },
      result: { kind: 'handoff_sent', reason: null },
      recipient: null,
      answeredBy: null,
    })
    expect(readFirstConversation({ ...base, channel: 'phone', routine: null, result: { kind: 'notice_refused', reason: 'skipped_cap' }, answeredBy: 'visitor' })).toMatchObject({ channel: null, routine: null, result: { reason: 'skipped_cap' }, answeredBy: 'visitor' })
    expect(readFirstConversation({ ...base, result: { kind: 'something_new' } })).toBeNull()
  })

  it('words every result of the hand-off table from the copy, with the mail-setup help only for a notice not sent', () => {
    const line = (kind: string, reason: string | null = null, recipient: string | null = null) => resultLine({ kind: kind as 'answered', reason: reason as null }, copy, recipient)
    expect(line('handoff_sent')).toEqual({ text: copy.fcResults.handoff_sent, mailSetupHelp: false })
    expect(line('handoff_sent', null, 'maya@stillwater.example').text).toBe(copy.fcNoticeSentTo('maya@stillwater.example'))
    expect(resultLine({ kind: 'handoff_sent', reason: null }, onboardingCopyFor('de'), 'maya@stillwater.example').text).toBe(onboardingCopyFor('de').fcNoticeSentTo('maya@stillwater.example'))
    expect(readFirstConversation({ ...base, result: { kind: 'handoff_sent' }, recipient: 'maya@stillwater.example' })?.recipient).toBe('maya@stillwater.example')
    // The address is named only for a notice that went out.
    expect(line('mail_not_sent', null, 'maya@stillwater.example')).toEqual({ text: copy.fcResults.mail_not_sent, mailSetupHelp: true })
    expect(line('notice_queued').text).toBe(copy.fcResults.notice_queued)
    expect(line('notice_refused', 'skipped_unconfirmed')).toEqual({ text: `${copy.fcResults.notice_refused}: ${copy.fcRefusals.skipped_unconfirmed}`, mailSetupHelp: false })
    expect(line('answered').mailSetupHelp).toBe(false)
  })

  it('says what the routine did, or that it is running', () => {
    expect(routineLine({ outcome: 'handoff' }, copy)).toBe(copy.fcRoutineRan(copy.fcRoutineOutcomes.handoff))
    expect(routineLine({ outcome: null }, copy)).toBe(copy.fcRoutineRan(null))
    expect(routineLine(null, copy)).toBeNull()
  })

  it('speaks German to a German operator', () => {
    const german = onboardingCopyFor('de-AT')
    expect(resultLine({ kind: 'mail_not_sent', reason: null }, german).text).toBe(german.fcResults.mail_not_sent)
    expect(german.fcResults.mail_not_sent).not.toBe(copy.fcResults.mail_not_sent)
  })
})
