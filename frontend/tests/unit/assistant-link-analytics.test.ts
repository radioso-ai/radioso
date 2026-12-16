import { describe, expect, it } from 'vitest'

import { assistantLinkUtmFor, webChatTagsReplyLinks } from '@/lib/assistant-link-analytics'

describe('assistantLinkUtmFor', () => {
  it('attributes links to the agent when its operator keeps link tagging on', () => {
    expect(assistantLinkUtmFor({ name: 'Sales Desk', assistantLinkUtmEnabled: true })).toEqual({ agentName: 'Sales Desk' })
  })

  it('leaves links untagged when the operator turned link tagging off', () => {
    expect(assistantLinkUtmFor({ name: 'Sales Desk', assistantLinkUtmEnabled: false })).toBeNull()
  })

  it('leaves links untagged without an agent', () => {
    expect(assistantLinkUtmFor(null)).toBeNull()
  })
})

describe('webChatTagsReplyLinks', () => {
  it.each(['website_embed', 'anonymous', 'authenticated_chat'])('is true for %s, whose replies the web chat renders and tags', (sourceChannel) => {
    expect(webChatTagsReplyLinks(sourceChannel)).toBe(true)
  })

  it.each(['email', 'whatsapp', 'slack', 'mcp', 'a2a', 'voice', 'api', null, undefined])('is false for %s, which delivers reply links as written', (sourceChannel) => {
    expect(webChatTagsReplyLinks(sourceChannel)).toBe(false)
  })
})
