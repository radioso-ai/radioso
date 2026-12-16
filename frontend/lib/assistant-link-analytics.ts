// Outbound links in an assistant reply: tag them with the assistant as the UTM
// medium, and reduce a clicked destination to the origin and path analytics keeps.

/** How a surface tags reply links: for the agent named. Absent means untagged. */
export interface AssistantLinkUtm {
  agentName: string | null
}

/** The agent's links carry its name, unless its operator turned link tagging off. */
export const assistantLinkUtmFor = (
  agent: { name: string | null; assistantLinkUtmEnabled: boolean } | null | undefined,
): AssistantLinkUtm | null => (agent?.assistantLinkUtmEnabled ? { agentName: agent.name } : null)

// The web chat tags reply links in the browser as it renders them: the website embed, the hosted chat
// link, and the dashboard's test chat. Every other channel delivers a reply's links as the agent wrote them.
const WEB_CHAT_SOURCE_CHANNELS: ReadonlySet<string> = new Set(['website_embed', 'anonymous', 'authenticated_chat'])

export const webChatTagsReplyLinks = (sourceChannel: string | null | undefined): boolean =>
  sourceChannel != null && WEB_CHAT_SOURCE_CHANNELS.has(sourceChannel)

const toAssistantUtmMedium = (assistantName?: string | null) => {
  const normalized = assistantName
    ?.trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_+/g, '_')

  return `${normalized || 'assistant'}_agent`
}

export const appendAssistantLinkUtm = (href: string, assistantName?: string | null) => {
  try {
    const url = new URL(href)
    if (!['http:', 'https:'].includes(url.protocol)) {
      return href
    }

    url.searchParams.set('utm_source', 'radioso')
    url.searchParams.set('utm_medium', toAssistantUtmMedium(assistantName))
    return url.toString()
  } catch {
    return href
  }
}

export const sanitizeDestinationForAnalytics = (destinationUrl?: string) => {
  if (!destinationUrl) {
    return {}
  }

  try {
    const url = new URL(destinationUrl)
    if (!['http:', 'https:', 'mailto:'].includes(url.protocol)) {
      return {}
    }

    return {
      destinationOrigin: url.protocol === 'mailto:' ? 'mailto:' : url.origin,
      destinationPath: url.protocol === 'mailto:' ? '' : url.pathname,
    }
  } catch {
    return {}
  }
}
