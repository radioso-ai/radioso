import { headers } from 'next/headers'

import type { AudiencePulsePublicShare } from '@/lib/api-audience-pulse-shares'
import { buildEdgeFactsHeaders } from '@/lib/server/edge-facts'

const BACKEND_BASE =
  process.env.RADIOSO_API_INTERNAL_URL ??
  process.env.BACKEND_INTERNAL_URL ??
  'http://localhost:8080'

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/u

/** A server-side preview read: it never counts as a view, and any failure answers null. */
export async function readSharePreview(token: string): Promise<AudiencePulsePublicShare | null> {
  if (!TOKEN_PATTERN.test(token)) return null
  const path = `/api/v1/public/audience-pulse-shares/${token}`
  try {
    const response = await fetch(`${BACKEND_BASE}${path}?preview=true`, {
      cache: 'no-store',
      headers: buildEdgeFactsHeaders({ headers: await headers() }, { method: 'GET', path }),
      signal: AbortSignal.timeout(5_000),
    })
    return response.ok ? (await response.json() as AudiencePulsePublicShare) : null
  } catch {
    return null
  }
}
