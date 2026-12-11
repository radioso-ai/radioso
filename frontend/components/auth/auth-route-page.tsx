'use client'

import { useEffect } from 'react'
import { useRouter } from 'next/navigation'

import { useAuth } from '@/lib/auth-context'
import { normalizeSameOriginReturnPath } from '@/lib/auth-return-url'
import { AuthPage, AuthPageLoading, type AuthMode } from './auth-page'

export function AuthRoutePage({ mode, returnTo }: { mode: AuthMode; returnTo?: string }) {
  const router = useRouter()
  const { isAuthenticated, isBootstrapping } = useAuth()
  const normalizedReturnTo = normalizeSameOriginReturnPath(returnTo)

  useEffect(() => {
    if (!isBootstrapping && isAuthenticated) {
      router.replace(normalizedReturnTo ?? '/')
    }
  }, [isAuthenticated, isBootstrapping, normalizedReturnTo, router])

  if (isBootstrapping || isAuthenticated) return <AuthPageLoading />

  return <AuthPage mode={mode} returnTo={returnTo} offerRegionChoice />
}
