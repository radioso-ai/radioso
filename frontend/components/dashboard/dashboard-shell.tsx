'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'

import { SidebarInset, SidebarProvider, SidebarTrigger } from '@/components/ui/sidebar'
import { AccountUsageBanner } from './account-usage-banner'
import { AppSidebar } from './app-sidebar'
import { AgentAreaSubNav, KnowledgeSubNav, QualitySubNav, SettingsSubNav } from './area-subnavs'
import { AgentView } from './agent-view'
import { AccountView } from './account-view'
import { AllConversationsView } from './inbox/all-conversations-view'
import { NeedsAttentionView } from './needs-attention-view'
import { KnowledgeView } from './knowledge-view'
import { SettingsView } from './settings-view'
import { QualityView } from './quality-view'
import { AudiencePulseView } from './audience-pulse-view'
import { EvalView } from './eval-view'
import { CopilotView } from './copilot-view'
import { AskRayTag, CopilotPanel, CopilotSelectionAffordance } from './copilot-panel'
import { OnboardingView } from '@/components/onboarding/onboarding-view'
import {
  buildDashboardHref,
  retargetDashboardRouteToWorkspace,
  type DashboardRouteState,
} from '@/lib/dashboard-routes'
import { activeArea, agentSectionFromRoute } from '@/lib/dashboard-areas'
import {
  shouldRewriteToActiveWorkspace,
  shouldWaitForRouteWorkspace,
} from '@/lib/dashboard-workspace-sync'
import { useWorkspace } from '@/lib/workspace-context'
import { activateAgentRevisionTestChatSessionScope } from '@/lib/agent-revision-test-chat-session'
import { useWorkspaceOnboarding } from '@/lib/onboarding'
import { LogoSpinner } from '@/components/ui/spinner'
import { copilotApi, isCopilotApiErrorStatus, type CopilotAvailability } from '@/lib/api-copilot'
import { CopilotContextProvider } from '@/lib/copilot-context'

interface DashboardShellProps {
  accountId: string
  routeState: DashboardRouteState
}

export function DashboardShell({
  accountId,
  routeState,
}: DashboardShellProps) {
  const router = useRouter()
  const routeWorkspaceSyncKeyRef = useRef<string | null>(null)
  const pendingRouteWorkspaceIdRef = useRef<string | null>(null)
  const { activeWorkspaceId, workspaces, isLoading: isWorkspaceLoading, switchWorkspace } = useWorkspace()
  const [copilotAvailability, setCopilotAvailability] = useState<CopilotAvailability | null>(null)
  const [copilotPermissionDenied, setCopilotPermissionDenied] = useState(false)
  const onboarding = useWorkspaceOnboarding(activeWorkspaceId)
  const requestedWorkspaceId = routeState.workspaceId
  const requestedWorkspaceExists = requestedWorkspaceId
    ? workspaces.some((workspace) => workspace.id === requestedWorkspaceId)
    : false
  const activeWorkspacePublicRouteKey = activeWorkspaceId
    ? workspaces.find((workspace) => workspace.id === activeWorkspaceId)?.publicRouteKey
    : undefined
  const currentView = routeState.section
  // Setting up with Ray takes over Test chat and nothing else: it is the one agent page it renders
  // into. An agent opens on Build, so the bare agent URL is a Build page and belongs to the page itself;
  // the home redirect names the chat tab for a workspace whose setup is not complete.
  const isAgentChatView = currentView === 'agents' && agentSectionFromRoute(routeState) === 'chat'
  // The labeled sidebar is the single nav surface: the active section's sub-nav
  // nests under its rail row instead of occupying a second column. The onboarding
  // takeover still shows full-width content.
  // Only the agent setup is about: another agent's Test chat is the ordinary one.
  const isSetupAgent = !routeState.agentId || onboarding.setupAgentId === null || routeState.agentId === onboarding.setupAgentId
  const showOnboarding = isAgentChatView && onboarding.shouldShowOnboarding && isSetupAgent
  const area = activeArea(routeState)
  const hasSubNav = area !== null && !showOnboarding

  useEffect(() => {
    if (!activeWorkspaceId) return
    activateAgentRevisionTestChatSessionScope(accountId, activeWorkspaceId)
  }, [accountId, activeWorkspaceId])

  useEffect(() => {
    if (!activeWorkspaceId) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- Reset workspace-scoped Copilot access before loading the next workspace.
      setCopilotAvailability(null)
      setCopilotPermissionDenied(false)
      return
    }

    const controller = new AbortController()
    setCopilotAvailability(null)
    setCopilotPermissionDenied(false)
    void copilotApi.getAvailability(controller.signal)
      .then((availability) => setCopilotAvailability(availability))
      .catch((error: unknown) => {
        if (isCopilotApiErrorStatus(error, 403)) {
          setCopilotPermissionDenied(true)
        }
      })

    return () => controller.abort()
  }, [activeWorkspaceId])

  useEffect(() => {
    const syncKey = requestedWorkspaceExists ? (requestedWorkspaceId ?? null) : null
    if (routeWorkspaceSyncKeyRef.current === syncKey) {
      return
    }

    routeWorkspaceSyncKeyRef.current = syncKey

    if (!requestedWorkspaceId || !requestedWorkspaceExists || activeWorkspaceId === requestedWorkspaceId) {
      pendingRouteWorkspaceIdRef.current = null
      return
    }

    pendingRouteWorkspaceIdRef.current = requestedWorkspaceId
    void switchWorkspace(requestedWorkspaceId)
  }, [activeWorkspaceId, requestedWorkspaceExists, requestedWorkspaceId, switchWorkspace])

  useEffect(() => {
    if (!activeWorkspaceId) {
      return
    }

    const pendingRouteWorkspaceId = pendingRouteWorkspaceIdRef.current
    if (pendingRouteWorkspaceId && activeWorkspaceId === pendingRouteWorkspaceId) {
      pendingRouteWorkspaceIdRef.current = null
    }

    if (
      pendingRouteWorkspaceId &&
      requestedWorkspaceId === pendingRouteWorkspaceId &&
      requestedWorkspaceExists &&
      requestedWorkspaceId !== activeWorkspaceId
    ) {
      return
    }

    if (!shouldRewriteToActiveWorkspace({
      activeWorkspaceId,
      requestedWorkspaceExists,
      requestedWorkspaceId,
    })) {
      return
    }

    router.replace(buildDashboardHref(
      accountId,
      retargetDashboardRouteToWorkspace(routeState, activeWorkspaceId, activeWorkspacePublicRouteKey),
    ))
  }, [
    accountId,
    activeWorkspaceId,
    activeWorkspacePublicRouteKey,
    requestedWorkspaceExists,
    requestedWorkspaceId,
    routeState,
    router,
  ])

  // Memoized so consumers relying on identity stability (e.g. useEffect deps in
  // documents-view's selected-document sync) do not re-run on every parent render.
  const openDocument = useCallback((documentId: string | null) => {
    router.push(buildDashboardHref(accountId, {
      ...routeState,
      section: 'knowledge',
      knowledgeTab: 'documents',
      documentId: documentId ?? undefined,
      workspaceId: activeWorkspaceId ?? undefined,
      workspacePublicRouteKey: activeWorkspacePublicRouteKey,
    }))
  }, [accountId, activeWorkspaceId, activeWorkspacePublicRouteKey, routeState, router])

  if (
    isWorkspaceLoading ||
    (isAgentChatView && onboarding.isLoading) ||
    shouldWaitForRouteWorkspace({
      activeWorkspaceId,
      requestedWorkspaceExists,
      requestedWorkspaceId,
    })
  ) {
    return (
      <CopilotContextProvider key={activeWorkspaceId ?? 'workspace-loading'}>
        <SidebarProvider open onOpenChange={() => {}} className="h-svh min-h-0 overflow-hidden">
          <AppSidebar
            accountId={accountId}
            currentView={currentView}
            routeState={routeState}
          />
          <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
            {/* Mobile-only chrome: the desktop sidebar is pinned open (single nav
                surface), so this top strip only exists on mobile, where the nav is
                offcanvas and needs a trigger to open it. */}
            <header className="sticky top-0 z-40 flex h-12 shrink-0 items-center border-b border-border bg-background/95 px-4 backdrop-blur supports-[backdrop-filter]:bg-background/80 md:hidden">
              <SidebarTrigger />
            </header>
            <div className="flex min-h-0 flex-1 items-center justify-center">
              <LogoSpinner imageClassName="h-7 w-7" />
            </div>
          </SidebarInset>
        </SidebarProvider>
      </CopilotContextProvider>
    )
  }

  // The active section's sub-nav renders in exactly one place — nested inside the
  // sidebar, under its rail row (desktop column and mobile drawer share it).
  // Computing it once keeps stateful containers (e.g. the agent switcher) from
  // mounting twice.
  const subNav = showOnboarding ? null : area === 'agents' ? (
    <AgentAreaSubNav accountId={accountId} routeState={routeState} />
  ) : area === 'knowledge' ? (
    <KnowledgeSubNav accountId={accountId} routeState={routeState} />
  ) : area === 'settings' ? (
    <SettingsSubNav accountId={accountId} routeState={routeState} />
  ) : (currentView === 'quality' && routeState.qualityView !== 'audience-pulse') || currentView === 'eval' ? (
    // Likewise Quality nests its two surfaces (Review / Evals) under its rail row.
    // Audience Pulse is its own top-level item and has no nested sub-nav.
    <QualitySubNav accountId={accountId} routeState={routeState} />
  ) : null

  const areaContent = area === 'agents' ? (
    <AgentView accountId={accountId} routeState={routeState} />
  ) : area === 'knowledge' ? (
    <KnowledgeView
      routeState={routeState}
      accountId={accountId}
      selectedDocumentId={routeState.documentId ?? null}
      onSelectedDocumentChange={openDocument}
      onboarding={onboarding}
    />
  ) : area === 'settings' ? (
    <SettingsView accountId={accountId} routeState={routeState} />
  ) : (
    <AccountView accountId={accountId} routeState={routeState} />
  )

  return (
    <CopilotContextProvider key={activeWorkspaceId ?? 'workspace-loading'}>
      <SidebarProvider open onOpenChange={() => {}} className="h-svh min-h-0 overflow-hidden">
        <AppSidebar
          accountId={accountId}
          currentView={currentView}
          routeState={routeState}
          areaSubNav={subNav}
        />
        <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
          {/* Mobile-only chrome: the desktop sidebar is pinned open (single nav
              surface), so this top strip only exists on mobile, where the nav is
              offcanvas and needs a trigger to open it. */}
          <header className="sticky top-0 z-40 flex h-12 shrink-0 items-center border-b border-border bg-background/95 px-4 backdrop-blur supports-[backdrop-filter]:bg-background/80 md:hidden">
            <SidebarTrigger />
          </header>
          <AccountUsageBanner accountId={accountId} routeState={routeState} />
          <div key={activeWorkspaceId} data-dashboard-surface className="flex min-h-0 flex-1 flex-col">
          {showOnboarding && activeWorkspaceId && activeWorkspacePublicRouteKey ? (
            <OnboardingView key={activeWorkspaceId} accountId={accountId} workspaceId={activeWorkspaceId} workspaceKey={activeWorkspacePublicRouteKey} onSetupClosed={() => void onboarding.refresh()} onSkipped={() => void onboarding.refresh()} />
          ) : hasSubNav ? (
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">{areaContent}</div>
          ) : currentView === 'activity' ? (
            routeState.activityTab === 'all' ? (
              <AllConversationsView accountId={accountId} routeState={routeState} />
            ) : (
              <NeedsAttentionView accountId={accountId} routeState={routeState} />
            )
          ) : currentView === 'quality' ? (
            routeState.qualityView === 'audience-pulse' ? (
              <AudiencePulseView accountId={accountId} routeState={routeState} />
            ) : (
              <QualityView accountId={accountId} routeState={routeState} />
            )
          ) : currentView === 'eval' ? (
            <EvalView accountId={accountId} routeState={routeState} />
          ) : currentView === 'copilot' && !copilotPermissionDenied ? (
            <CopilotView
              key={activeWorkspaceId ?? 'copilot'}
              accountId={accountId}
              routeState={routeState}
              availability={copilotAvailability}
            />
          ) : null}
          </div>
        </SidebarInset>
        {!copilotPermissionDenied ? <CopilotPanel accountId={accountId} routeState={routeState} availability={copilotAvailability} /> : null}
        {!copilotPermissionDenied ? <AskRayTag /> : null}
        {!copilotPermissionDenied ? <CopilotSelectionAffordance /> : null}
      </SidebarProvider>
    </CopilotContextProvider>
  )
}
