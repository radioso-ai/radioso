'use client'

import { useEffect, useState } from 'react'

import { agentsApi } from './api'
import { assistantLinkUtmFor, type AssistantLinkUtm } from './assistant-link-analytics'

interface LoadedLinkUtm {
  agentId: string
  linkUtm: AssistantLinkUtm | null
}

/**
 * How the agent tags reply links now: its current name, or untagged when its operator turned tagging
 * off. Operator views read it so a reply link there matches the agent's web chat. Pass `null` to skip
 * the read, such as for a channel that does not tag links. Links stay untagged until the agent is
 * read, and when it cannot be read.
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
          setLoaded({ agentId, linkUtm: assistantLinkUtmFor(agent) })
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
