import { ImageResponse } from 'next/og'
import { headers } from 'next/headers'

import type { AudiencePulsePublicShare } from '@/lib/api-audience-pulse-shares'
import { formatCount } from '@/lib/audience-pulse-figures'
import { shareHeadlineFigures } from '@/lib/audience-pulse-share'
import { buildEdgeFactsHeaders } from '@/lib/server/edge-facts'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const alt = 'Audience Pulse'
export const size = { width: 1200, height: 630 }
export const contentType = 'image/png'

const BACKEND_BASE =
  process.env.RADIOSO_API_INTERNAL_URL ??
  process.env.BACKEND_INTERNAL_URL ??
  'http://localhost:8080'

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/u

const periodFormat = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short', timeZone: 'UTC' })
const formatOgPeriod = (period: { start: string; end: string }) =>
  `${periodFormat.format(new Date(period.start))} – ${periodFormat.format(new Date(period.end))}`

// A preview read: it never counts as a view, and a failure of any kind falls back to a generic card.
async function readPreview(token: string): Promise<AudiencePulsePublicShare | null> {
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

function Figure({ value, label }: { value: string; label: string }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ display: 'flex', fontSize: 96, fontWeight: 700, color: '#142317', letterSpacing: -2 }}>{value}</div>
      <div style={{ display: 'flex', fontSize: 30, color: '#5f6560' }}>{label}</div>
    </div>
  )
}

export default async function Image({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  const share = await readPreview(token)
  const figures = share ? shareHeadlineFigures(share.report) : null

  return new ImageResponse(
    (
      <div
        style={{
          width: '100%',
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          background: '#f9f9f7',
          padding: 72,
          fontFamily: 'sans-serif',
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div style={{ display: 'flex', fontSize: 28, color: '#5096e7', fontWeight: 700, letterSpacing: 4 }}>
            AUDIENCE PULSE
          </div>
          <div style={{ display: 'flex', fontSize: 52, color: '#142317', fontWeight: 600 }}>
            {share ? formatOgPeriod(share.report.period) : 'What visitors asked, and how it was answered'}
          </div>
        </div>
        {figures ? (
          <div style={{ display: 'flex', gap: 96 }}>
            <Figure value={formatCount(figures.questionCount)} label="questions" />
            <Figure value={`${figures.answeredPercent}%`} label="answered" />
            <Figure value={formatCount(figures.conversationCount)} label="conversations" />
          </div>
        ) : (
          <div style={{ display: 'flex' }} />
        )}
        <div style={{ display: 'flex', alignItems: 'center', gap: 14, fontSize: 30, color: '#142317' }}>
          <div style={{ display: 'flex', width: 18, height: 18, borderRadius: 9, background: '#ffc720' }} />
          Made with Radioso
        </div>
      </div>
    ),
    size,
  )
}
