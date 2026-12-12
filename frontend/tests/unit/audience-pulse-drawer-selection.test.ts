import { describe, expect, it } from 'vitest'

import {
  followDrawerSelection,
  openOnConversation,
  openOnQuestion,
} from '@/components/dashboard/audience-pulse/drawer-selection'

const question = { conversationId: 'conversation-a', messageId: 'question-a' }

describe('Audience Pulse drawer selection', () => {
  it('opens a report question anchored on that question', () => {
    expect(openOnQuestion(question)).toEqual({ conversationId: 'conversation-a', anchorMessageId: 'question-a' })
  })

  it('opens a routine run on its whole, live conversation, anchored on no question', () => {
    expect(openOnConversation('conversation-r')).toEqual({ conversationId: 'conversation-r', anchorMessageId: null })
  })

  it('closes when the drawer clears its selection', () => {
    expect(followDrawerSelection(openOnQuestion(question), null)).toBeNull()
  })

  it("opens another of the visitor's conversations whole, without the question's anchor", () => {
    expect(followDrawerSelection(openOnQuestion(question), { kind: 'chat', id: 'conversation-b' }))
      .toEqual({ conversationId: 'conversation-b', anchorMessageId: null })
  })

  it('keeps the anchor when the drawer reselects the conversation already open', () => {
    const open = openOnQuestion(question)

    expect(followDrawerSelection(open, { kind: 'chat', id: 'conversation-a' })).toBe(open)
  })

  it('keeps the open conversation for a selection the report has no place for', () => {
    const open = openOnQuestion(question)

    expect(followDrawerSelection(open, { kind: 'contact', id: 'contact-a' })).toBe(open)
  })
})
