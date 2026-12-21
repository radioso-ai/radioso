import { describe, expect, it } from 'vitest'

import { onboardingCopyFor } from '@/lib/onboarding/copy'
import {
  canUntick,
  excludedKeysFor,
  handOffNote,
  leftOutCount,
  itemLine,
  MAX_EXCLUDED_ITEMS,
  readJobDescription,
  sectionsOf,
  signOutcomeOf,
  toggleUnticked,
} from '@/lib/onboarding/job-description'

const item = (itemKey: string, kind: string, lifecycle: string, extra: Record<string, unknown> = {}) => ({ itemKey, kind, lifecycle, excludable: false, line: null, origin: null, exactText: null, ...extra })

const payload = (published = false) => ({
  name: 'Mira',
  summary: 'Answers guests of Stillwater Retreat.',
  presentation: { agentPublished: published },
  briefId: 'brief-1',
  briefVersion: 4,
  items: [
    item('name', 'name', 'live'),
    item('ai', 'ai_disclosure', 'fixed'),
    item('instruction', 'instruction', 'draft', { line: 'Warm and brief' }),
    item('greeting', 'greeting', 'draft', { excludable: true, exactText: 'Welcome to Stillwater!' }),
    item('rule-1', 'rule', 'draft', { excludable: true, line: 'Never quote prices' }),
    item('rule-2', 'rule', 'draft', { excludable: true, line: 'Never promise a room', nameTaken: true }),
    item('hand-off', 'hand_off', 'fixed', { origin: 'assumed' }),
  ],
})

describe('reading the job description', () => {
  it('reads the payload and drops items it cannot place', () => {
    const description = readJobDescription({ ...payload(), items: [...payload().items, { itemKey: 'x', kind: 'mystery', lifecycle: 'draft' }, 'junk'] })
    expect(description?.name).toBe('Mira')
    expect(description?.items).toHaveLength(7)
  })

  it('reads whether a routine for taking a message was written', () => {
    expect(readJobDescription(payload())?.routineDrafted).toBe(true)
    expect(readJobDescription({ ...payload(), presentation: { agentPublished: false, routineDrafted: false } })?.routineDrafted).toBe(false)
  })

  it('refuses a payload that is not a job description', () => {
    expect(readJobDescription(null)).toBeNull()
    expect(readJobDescription({ name: 'Mira' })).toBeNull()
  })
})

describe('unticking', () => {
  const description = readJobDescription(payload())!

  it('lets the operator untick only what the adapter marks, and not a name already taken', () => {
    const byKey = Object.fromEntries(description.items.map((entry) => [entry.itemKey, canUntick(entry)]))
    expect(byKey).toMatchObject({ name: false, ai: false, greeting: true, 'rule-1': true, 'rule-2': false, 'hand-off': false })
  })

  it('sends only unticked keys the card may exclude, in the card order', () => {
    const unticked = new Set(['rule-1', 'name', 'greeting', 'rule-2'])
    expect(excludedKeysFor(description, unticked)).toEqual(['greeting', 'rule-1'])
  })

  it('never sends more keys than the server takes', () => {
    const many = { ...description, items: Array.from({ length: 30 }, (_, index) => readJobDescription({ ...payload(), items: [item(`rule-${index}`, 'rule', 'draft', { excludable: true })] })!.items[0]) }
    expect(excludedKeysFor(many, new Set(many.items.map((entry) => entry.itemKey)))).toHaveLength(MAX_EXCLUDED_ITEMS)
  })

  it('toggles without changing the set it was given', () => {
    const start = new Set(['a'])
    expect([...toggleUnticked(start, 'b')]).toEqual(['a', 'b'])
    expect([...toggleUnticked(start, 'a')]).toEqual([])
    expect([...start]).toEqual(['a'])
  })
})

describe('what a signing left out', () => {
  it('counts the excluded keys the applied proposal records, and none when it records none', () => {
    expect(leftOutCount({ briefId: 'b', excludedItemKeys: ['greeting', 'rule:1'] })).toBe(2)
    expect(leftOutCount({ briefId: 'b' })).toBe(0)
    expect(leftOutCount({ excludedItemKeys: 'greeting' })).toBe(0)
    expect(leftOutCount(null)).toBe(0)
  })
})

describe('sections', () => {
  it('lists one set of items while nothing is published, with the fixed ones apart', () => {
    const ids = sectionsOf(readJobDescription(payload(false))!).map((section) => [section.id, section.items.length])
    expect(ids).toEqual([['later', 5], ['fixed', 2]])
  })

  it('splits out what applies now once the assistant is published', () => {
    const sections = sectionsOf(readJobDescription(payload(true))!)
    expect(sections.map((section) => section.id)).toEqual(['now', 'later', 'fixed'])
    expect(sections[0].items.map((entry) => entry.itemKey)).toEqual(['name'])
  })
})

describe('what the card says about an item', () => {
  const copy = onboardingCopyFor('en')
  const description = readJobDescription(payload())!

  it('uses the line the server wrote, the name for the name, and the kind otherwise', () => {
    const [name, ai, instruction] = description.items
    expect(itemLine(instruction, description, copy)).toBe('Warm and brief')
    expect(itemLine(name, description, copy)).toBe('Mira')
    expect(itemLine(ai, description, copy)).toBe('Says it is an AI assistant')
  })

  it('names the visitors’ language in the card’s language, and keeps a tag it cannot name', () => {
    const language = { ...description.items[0], kind: 'language' as const, line: 'de' }
    expect(itemLine(language, description, copy)).toBe('German')
    expect(itemLine(language, description, onboardingCopyFor('de'))).toBe('Deutsch')
    expect(itemLine({ ...language, line: 'not a tag!' }, description, copy)).toBe('not a tag!')
  })
})

describe('what an apply answers', () => {
  const copy = onboardingCopyFor('de')

  it('reads a signing, with a follow-up the server reports', () => {
    expect(signOutcomeOf({ status: 'applied', reason: 'side_effects_incomplete' }, copy)).toEqual({ kind: 'signed', reason: 'side_effects_incomplete' })
    expect(signOutcomeOf({ status: 'applied' }, copy)).toEqual({ kind: 'signed', reason: null })
  })

  it('names what moved on a stale answer, and falls back for a code it does not know', () => {
    expect(signOutcomeOf({ status: 'stale', reason: 'brief_changed' }, copy)).toEqual({ kind: 'stale', message: copy.jdStaleReasons.brief_changed })
    expect(signOutcomeOf({ status: 'stale', reason: 'something_new' }, copy)).toEqual({ kind: 'stale', message: copy.jdStale })
  })

  it('tells a taken name from any other failure', () => {
    expect(signOutcomeOf({ status: 'failed', reason: 'name_taken' }, copy)).toEqual({ kind: 'failed', message: copy.jdNameTakenFailed })
    expect(signOutcomeOf({ status: 'failed', reason: null }, copy)).toEqual({ kind: 'failed', message: copy.jdFailed })
  })
})

describe('the hand-off row', () => {
  const read = (extra: Record<string, unknown>) => readJobDescription({ ...payload(), items: [item('hand-off', 'hand_off', 'fixed', extra)] })?.items[0]
  const copy = onboardingCopyFor('en')

  it('keeps what the draft recorded about the test, and nothing when it recorded none', () => {
    expect(read({ line: 'maya@stillwater.example', handOffTested: true, handOffCheckedAt: '2026-12-21T10:00:00.000Z' })).toMatchObject({ handOffTested: true, handOffCheckedAt: '2026-12-21T10:00:00.000Z' })
    expect(read({})).not.toHaveProperty('handOffTested')
    expect(read({ handOffTested: 'yes', handOffCheckedAt: 5 })).not.toHaveProperty('handOffCheckedAt')
  })

  it('words the test as of the day it was checked, so it stays true after a later edit', () => {
    const checkedAt = '2026-12-21T12:00:00.000Z'
    const tested = read({ handOffTested: true, handOffCheckedAt: checkedAt })!
    const untested = read({ handOffTested: false, handOffCheckedAt: checkedAt })!
    expect(handOffNote(tested, copy)).toBe('Tested on Dec 21, 2026')
    expect(handOffNote(untested, copy)).toBe('Not tested as of Dec 21, 2026')
  })

  it('says a plain tested or not tested yet without a date, and nothing when the draft recorded no test', () => {
    expect(handOffNote(read({ handOffTested: true })!, copy)).toBe('Tested')
    expect(handOffNote(read({ handOffTested: true })!, onboardingCopyFor('de'))).toBe('Getestet')
    expect(handOffNote(read({ handOffTested: false })!, copy)).toBe('Not tested yet')
    expect(handOffNote(read({})!, copy)).toBeNull()
  })

  it('formats the day in the operator\'s own time zone', () => {
    const iso = '2026-12-21T23:30:00.000Z'
    const local = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short', year: 'numeric' }).format(Date.parse(iso))
    expect(copy.jdDate(iso)).toBe(local)
  })
})
