import { ImageResponse } from 'next/og'

import { formatCount } from '@/lib/audience-pulse-figures'
import { shareHeadlineFigures } from '@/lib/audience-pulse-share'
import { POWERED_BY_HOST } from '@/lib/powered-by'
import { readSharePreview } from '@/lib/server/audience-pulse-share-preview'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const alt = 'Audience Pulse'
export const size = { width: 1200, height: 630 }
export const contentType = 'image/png'

const periodFormat = new Intl.DateTimeFormat('en', { day: 'numeric', month: 'short', timeZone: 'UTC' })
const formatOgPeriod = (period: { start: string; end: string }) =>
  `${periodFormat.format(new Date(period.start))} – ${periodFormat.format(new Date(period.end))}`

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
  const share = await readSharePreview(token)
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
          {`Made with Radioso · ${POWERED_BY_HOST}`}
        </div>
      </div>
    ),
    { ...size, headers: { 'cache-control': 'private, no-store', 'x-robots-tag': 'noindex, nofollow' } },
  )
}
