'use client'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { workspaceApi } from '@/lib/api'

export interface WorkspaceOnboardingState {
  isLoading: boolean
  refresh: () => Promise<void>
  hasReadyDocuments: boolean
  websiteCrawlerEnabled: boolean
  /** The server's word on setup: open or still to start, so the dashboard shows the onboarding thread. */
  shouldShowOnboarding: boolean
  /** The agent setup is about: its open brief's, else the default agent; null until read. */
  setupAgentId: string | null
  /** Reopens setup after it was dismissed; resolves true once the server took the change. */
  markActive: () => Promise<boolean>
}

/**
 * What the dashboard needs to know about setup: whether to show the onboarding thread, and the
 * workspace's document facts its empty states read. The setup state itself is the server's, derived
 * from the workspace summary.
 */
export const useWorkspaceOnboarding = (
  workspaceId: string | null,
): WorkspaceOnboardingState => {
  const [isLoading, setIsLoading] = useState(true)
  const [hasReadyDocuments, setHasReadyDocuments] = useState(false)
  const [websiteCrawlerEnabled, setWebsiteCrawlerEnabled] = useState(true)
  const [shouldShowOnboarding, setShouldShowOnboarding] = useState(false)
  const [setupAgentId, setSetupAgentId] = useState<string | null>(null)
  const loadedWorkspaceIdRef = useRef<string | null>(null)

  const refresh = useCallback(async () => {
    if (!workspaceId) {
      setHasReadyDocuments(false)
      setShouldShowOnboarding(false)
      setSetupAgentId(null)
      loadedWorkspaceIdRef.current = null
      setIsLoading(false)
      return
    }

    if (loadedWorkspaceIdRef.current !== workspaceId) {
      loadedWorkspaceIdRef.current = workspaceId
      setIsLoading(true)
    }

    try {
      const summary = await workspaceApi.getSummary()
      setHasReadyDocuments(summary.hasReadyDocuments)
      setWebsiteCrawlerEnabled(summary.websiteCrawlerEnabled)
      // During a rolling deploy, an older backend has no server-owned setup state: do not infer that setup is open.
      setShouldShowOnboarding(summary.setup?.shouldShowFirstRun === true)
      setSetupAgentId(summary.setup?.agentId ?? null)
    } catch {
      // The summary only enriches onboarding state. It fails legitimately while the
      // stored workspace and the session cookie disagree during an account switch
      // (the route page redirects on its own), so a rejection here has nothing to
      // surface and must not escape as an unhandled promise.
    } finally {
      setIsLoading(false)
    }
  }, [workspaceId])

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Initial onboarding refresh synchronizes API state for the active workspace.
    void refresh()
  }, [refresh])

  const markActive = useCallback(async () => {
    if (!workspaceId) {
      return false
    }

    try {
      await workspaceApi.updateSetupState({ dismissed: false })
      await refresh()
      return true
    } catch {
      return false
    }
  }, [refresh, workspaceId])

  return useMemo<WorkspaceOnboardingState>(() => ({
    isLoading,
    refresh,
    hasReadyDocuments,
    websiteCrawlerEnabled,
    shouldShowOnboarding,
    setupAgentId,
    markActive,
  }), [hasReadyDocuments, isLoading, markActive, refresh, setupAgentId, shouldShowOnboarding, websiteCrawlerEnabled])
}
