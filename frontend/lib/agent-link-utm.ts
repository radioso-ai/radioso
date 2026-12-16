'use client'

import { useEffect, useState } from 'react'

import { agentsApi } from './api'
import type { AssistantLinkUtm } from './assistant-link-analytics'

interface LoadedLinkUtm {
  agentId: string
  linkUtm: AssistantLinkUtm | null
}

/**
 * How a conversation's reply links were tagged for its visitors: the agent's own name, or untagged
 * when the agent's operator turned tagging off. Operator views read it so a link there is the link the
 * visitor got. Links stay untagged until the agent is read, when it cannot be read, and for a
 * conversation without an agent.
 */
export const useAgentLinkUtm = (agentId: string | null | undefined): AssistantLinkUtm | null => {
  const [loaded, setLoaded] = useState<LoadedLinkUtm | null>(null)

  useEffect(() => {
    if (!agentId) {
      return
    }

    let cancelled = false
    void agentsApi.getAgent(agentId)
      .then((agent) => {
        if (!cancelled) {
          setLoaded({ agentId, linkUtm: agent.assistantLinkUtmEnabled ? { agentName: agent.name } : null })
        }
      })
      .catch(() => {
        if (!cancelled) {
          setLoaded({ agentId, linkUtm: null })
        }
      })

    return () => {
      cancelled = true
    }
  }, [agentId])

  return loaded && loaded.agentId === agentId ? loaded.linkUtm : null
}
