'use client'

import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { useEffect, useState } from 'react'
import { LogoSpinner } from '@/components/ui/spinner'
import { useRuntimeConfig } from '@/hooks/use-runtime-config'
import { authApi } from '@/lib/api'
import { normalizeSameOriginReturnPath } from '@/lib/auth-return-url'
import { AuthShell } from './auth-shell'
import { LoginForm } from './login-form'
import { RegionSwitcher } from './region-switcher'
import { RegisterForm } from './register-form'

export type AuthMode = 'login' | 'register'

export function AuthPage({
  returnTo,
  mode = 'login',
  offerRegionChoice = false,
}: {
  returnTo?: string
  mode?: AuthMode
  /** Set by the plain sign-in entry points; a page reached through a link into this region keeps it. */
  offerRegionChoice?: boolean
}) {
  const searchParams = useSearchParams()
  const normalizedReturnTo = normalizeSameOriginReturnPath(returnTo)
  const authHref = (path: '/login' | '/signup') => normalizedReturnTo
    ? `${path}?${new URLSearchParams({ returnTo: normalizedReturnTo }).toString()}`
    : path
  // Registration can end in "check your inbox" instead of a session.
  const [verificationPending, setVerificationPending] = useState(false)
  const [registrationAvailable, setRegistrationAvailable] = useState<boolean | null>(null)
  const [registrationAvailabilityFailed, setRegistrationAvailabilityFailed] = useState(false)
  const [registrationRetryKey, setRegistrationRetryKey] = useState(0)
  // A return path belongs to a flow this region started, such as an MCP
  // consent, so the region is already decided.
  const regionChoiceOffered = offerRegionChoice && !normalizedReturnTo
  const runtimeConfig = useRuntimeConfig()

  useEffect(() => {
    let active = true
    let retryTimeout: ReturnType<typeof setTimeout> | null = null
    let automaticRetries = 0

    const loadAvailability = async () => {
      try {
        const { available } = await authApi.getRegistrationAvailability()
        if (active) {
          setRegistrationAvailable(available)
          setRegistrationAvailabilityFailed(false)
        }
      } catch {
        if (active) {
          setRegistrationAvailable(null)
          setRegistrationAvailabilityFailed(true)
          if (automaticRetries < 2) {
            automaticRetries += 1
            retryTimeout = setTimeout(() => {
              void loadAvailability()
            }, 1_500)
          }
        }
      }
    }

    void loadAvailability()

    return () => {
      active = false
      if (retryTimeout) clearTimeout(retryTimeout)
    }
  }, [registrationRetryKey])

  // The switch leads the card; arriving late it would push the form down under
  // the visitor's pointer, so the card waits for the regions instead.
  if (regionChoiceOffered && runtimeConfig.status === 'loading') return <AuthPageLoading />

  const heading = mode === 'login'
    ? { title: 'Back in the light', subtitle: 'Sign in to pick up where you left off.' }
    : verificationPending
      ? { title: 'Check your inbox', subtitle: 'Verify your email before signing in.' }
      : { title: 'Step into the light', subtitle: 'Create an account to get started.' }

  const footer = verificationPending ? null : mode === 'register' ? (
    <>
      Already have an account? <Link href={authHref('/login')} className="font-medium text-primary hover:underline">Sign in</Link>
    </>
  ) : registrationAvailable === true ? (
    <>
      New here? <Link href={authHref('/signup')} className="font-medium text-primary hover:underline">Create an account</Link>
    </>
  ) : registrationAvailable === false ? (
    'Registration is invitation-only. Ask an organization administrator for an invitation.'
  ) : registrationAvailabilityFailed ? (
    <>
      Unable to check registration availability. <Link href={authHref('/signup')} className="font-medium text-primary hover:underline">Try signup</Link> or{' '}
      <button
        type="button"
        className="font-medium text-primary hover:underline"
        onClick={() => {
          setRegistrationAvailabilityFailed(false)
          setRegistrationRetryKey((key) => key + 1)
        }}
      >
        Retry registration check
      </button>
    </>
  ) : null

  return (
    <AuthShell title={heading.title} subtitle={heading.subtitle} footer={footer}>
      {regionChoiceOffered && !verificationPending ? (
        <RegionSwitcher regions={runtimeConfig.regions} path={mode === 'login' ? '/login' : '/signup'} />
      ) : null}
      {/* A failed Google sign-in lands back here with the error in the
          query string and no other trace of what happened. */}
      {searchParams?.get('error') === 'google_login_failed' ? (
        <p className="text-sm text-destructive">Google sign-in did not complete. Try again.</p>
      ) : null}
      {mode === 'login' ? (
        <LoginForm returnTo={normalizedReturnTo} />
      ) : (
        <RegisterForm
          returnTo={normalizedReturnTo}
          onSwitchToLogin={() => window.location.assign(authHref('/login'))}
          onVerificationPending={() => setVerificationPending(true)}
        />
      )}
    </AuthShell>
  )
}

export function AuthPageLoading() {
  return (
    <div className="flex min-h-screen items-center justify-center">
      <LogoSpinner imageClassName="h-7 w-7" />
    </div>
  )
}
