'use client'

import { useEffect, useState } from 'react'
import { useParams, useRouter } from 'next/navigation'

import { AuthPage } from '@/components/auth/auth-page'
import { OnboardingView } from '@/components/onboarding/onboarding-view'
import { LogoSpinner } from '@/components/ui/spinner'
import { seedWorkspaceSession, workspaceApi } from '@/lib/api'
import { useAuth } from '@/lib/auth-context'

const spinner = (
  <div className="flex min-h-svh items-center justify-center">
    <LogoSpinner imageClassName="h-7 w-7" />
  </div>
)

/**
 * The onboarding view on its own address, `/w/<workspace>/onboarding`, until the dashboard shows it
 * to a workspace whose setup is open. A workspace of another account opens through the dashboard,
 * which switches accounts.
 */
export default function WorkspaceOnboardingPage() {
  const params = useParams()
  const router = useRouter()
  const { isAuthenticated, isBootstrapping, user } = useAuth()
  const workspaceKey = typeof params.workspaceKey === 'string' ? params.workspaceKey : null
  const [workspaceId, setWorkspaceId] = useState<string | null>(null)
  const accountId = user?.accountId ?? null

  useEffect(() => {
    if (isBootstrapping || !accountId || !workspaceKey) return
    let live = true
    workspaceApi.resolve(workspaceKey)
      .then((resolved) => {
        if (!live) return
        if (resolved.accountId !== accountId) {
          router.replace(`/w/${encodeURIComponent(workspaceKey)}`)
          return
        }
        seedWorkspaceSession(resolved.workspaceId, resolved.workspaceKey)
        setWorkspaceId(resolved.workspaceId)
      })
      .catch(() => { if (live) router.replace('/') })
    return () => { live = false }
  }, [accountId, isBootstrapping, router, workspaceKey])

  if (isBootstrapping) return spinner
  if (!isAuthenticated || !user) return <AuthPage />
  if (!workspaceKey || !workspaceId) return spinner

  return (
    <div className="flex h-svh min-h-0 flex-col overflow-hidden">
      <OnboardingView key={workspaceId} accountId={user.accountId} workspaceId={workspaceId} workspaceKey={workspaceKey} />
    </div>
  )
}
