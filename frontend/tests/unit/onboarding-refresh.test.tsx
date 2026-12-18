// @vitest-environment jsdom

import { act, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '@/lib/api-client'
import { workspaceApi } from '@/lib/api-workspace'
import { useWorkspaceOnboarding, type WorkspaceOnboardingState } from '@/lib/onboarding'

;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('@/lib/api-workspace', async () => {
  const actual = await vi.importActual<typeof import('@/lib/api-workspace')>('@/lib/api-workspace')
  return {
    ...actual,
    workspaceApi: {
      ...actual.workspaceApi,
      getSummary: vi.fn(),
      updateSetupState: vi.fn(),
    },
  }
})

const flush = async () => {
  await act(async () => {
    await Promise.resolve()
  })
}

const mountOnboarding = () => {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  const states: WorkspaceOnboardingState[] = []

  const Probe = () => {
    const state = useWorkspaceOnboarding('workspace-1')
    useEffect(() => { states.push(state) }, [state])
    return null
  }

  return {
    states,
    latest: () => states.at(-1),
    render: async () => {
      await act(async () => { root.render(<Probe />) })
    },
    unmount: async () => {
      await act(async () => root.unmount())
      container.remove()
    },
  }
}

const summary = (shouldShowFirstRun: boolean | undefined): Awaited<ReturnType<typeof workspaceApi.getSummary>> => ({
  documentCount: 0,
  readyDocumentCount: 0,
  pendingDocumentCount: 0,
  sampleDocumentCount: 0,
  sampleDocumentSlugs: [],
  conversationCount: 0,
  hasDocuments: false,
  hasPendingDocuments: false,
  hasReadyDocuments: false,
  hasCompletedChat: false,
  sampleDocumentsImported: false,
  websiteCrawlerEnabled: true,
  llmConfigured: true,
  ...(shouldShowFirstRun === undefined ? {} : {
    setup: {
      purpose: null,
      dismissed: false,
      skippedSteps: [],
      skippedOutcomes: [],
      shouldShowFirstRun,
      hasDirectivesOrRoutines: false,
      hasNotifyDestination: false,
      hasNotifyDeliveryConfirmed: false,
      hasCredential: false,
      agentId: null,
      outcomes: [],
      onboarding: { state: shouldShowFirstRun ? ('eligible' as const) : ('ineligible' as const), briefId: null },
    },
  }),
})

// A rejected summary request must not escape `refresh()`: Vitest fails the run on
// any unhandled rejection, which is exactly the production symptom under test.
describe('useWorkspaceOnboarding refresh', () => {
  afterEach(() => {
    vi.mocked(workspaceApi.getSummary).mockReset()
    vi.mocked(workspaceApi.updateSetupState).mockReset()
    vi.unstubAllGlobals()
  })

  it('keeps the default state and settles loading when the summary request is rejected', async () => {
    vi.mocked(workspaceApi.getSummary).mockRejectedValue(
      new ApiError({ status: 404, error: { code: 'not_found', message: 'Workspace not found' } }),
    )
    const mounted = mountOnboarding()

    await mounted.render()
    await flush()
    await flush()

    expect(mounted.latest()?.isLoading).toBe(false)
    expect(mounted.latest()?.shouldShowOnboarding).toBe(false)
    expect(mounted.latest()?.hasReadyDocuments).toBe(false)

    await mounted.unmount()
  })

  it('treats a summary from an older backend without setup state as no server decision', async () => {
    vi.mocked(workspaceApi.getSummary).mockResolvedValue(summary(undefined))
    const mounted = mountOnboarding()

    await mounted.render()
    await flush()
    await flush()

    expect(mounted.latest()?.shouldShowOnboarding).toBe(false)
    await mounted.unmount()
  })

  it('shows onboarding exactly while the server says setup is open or still to start', async () => {
    vi.mocked(workspaceApi.getSummary).mockResolvedValue(summary(true))
    const mounted = mountOnboarding()

    await mounted.render()
    await flush()
    await flush()
    expect(mounted.latest()?.shouldShowOnboarding).toBe(true)

    vi.mocked(workspaceApi.getSummary).mockResolvedValue(summary(false))
    await act(async () => { await mounted.latest()!.refresh() })
    expect(mounted.latest()?.shouldShowOnboarding).toBe(false)
    await mounted.unmount()
  })

  it('reopens setup by asking the server again, and reports a refusal without changing the screen', async () => {
    vi.mocked(workspaceApi.getSummary).mockResolvedValue(summary(false))
    vi.mocked(workspaceApi.updateSetupState)
      .mockRejectedValueOnce(new ApiError({ status: 404, error: { code: 'not_found', message: 'Route not found' } }))
      .mockResolvedValueOnce(undefined as never)
    const mounted = mountOnboarding()
    await mounted.render()
    await flush()
    await flush()

    let persisted = true
    await act(async () => { persisted = await mounted.latest()!.markActive() })
    expect(persisted).toBe(false)
    expect(mounted.latest()?.shouldShowOnboarding).toBe(false)

    vi.mocked(workspaceApi.getSummary).mockResolvedValue(summary(true))
    await act(async () => { persisted = await mounted.latest()!.markActive() })
    expect(persisted).toBe(true)
    expect(vi.mocked(workspaceApi.updateSetupState)).toHaveBeenLastCalledWith({ dismissed: false })
    expect(mounted.latest()?.shouldShowOnboarding).toBe(true)
    await mounted.unmount()
  })
})
