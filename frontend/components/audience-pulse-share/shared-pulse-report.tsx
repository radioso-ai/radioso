'use client'

import { useEffect, useMemo, useState } from 'react'
import { Printer } from 'lucide-react'

import { AnswerSplitSummary } from '@/components/dashboard/audience-pulse/answer-split-bar'
import { ChannelsSection } from '@/components/dashboard/audience-pulse/channels-section'
import { formatDay, formatPeriod } from '@/components/dashboard/audience-pulse/pulse-dates'
import { PulseTiles } from '@/components/dashboard/audience-pulse/pulse-tiles'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import {
  audiencePulseSharesApi,
  publicShareLogoUrl,
  type AudiencePulsePublicShare,
} from '@/lib/api-audience-pulse-shares'
import { getApiErrorStatus } from '@/lib/api-error'
import { answerSplit, channelRows, pulseTiles } from '@/lib/audience-pulse-figures'
import { SHARED_REPORT_POWERED_BY_URL } from '@/lib/audience-pulse-share'
import { POWERED_BY_HOST } from '@/lib/powered-by'

import { SharedContentToWrite, SharedHowCounted, SharedTopTopics } from './shared-pulse-sections'

type LoadState =
  | { kind: 'loading' }
  | { kind: 'unavailable'; reason: 'gone' | 'failed' }
  | { kind: 'ready'; share: AudiencePulsePublicShare }

function Footer() {
  return (
    <footer className="border-t border-border pt-5 text-sm text-muted-foreground break-inside-avoid">
      <a
        href={SHARED_REPORT_POWERED_BY_URL}
        target="_blank"
        rel="nofollow noopener noreferrer"
        className="inline-flex items-center gap-2 underline-offset-2 hover:underline"
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/radioso-icon.svg" alt="" aria-hidden="true" className="h-4 w-4" />
        Made with Radioso
        <span aria-hidden="true">·</span>
        <span>{POWERED_BY_HOST}</span>
      </a>
    </footer>
  )
}

function Unavailable({ reason }: { reason: 'gone' | 'failed' }) {
  return (
    <div className="mx-auto flex min-h-[60vh] max-w-md flex-col items-center justify-center gap-2 text-center">
      <h1 className="text-xl font-semibold text-foreground">
        {reason === 'gone' ? 'This link has expired or was turned off' : 'This report could not be loaded'}
      </h1>
      <p className="text-sm text-muted-foreground">
        {reason === 'gone' ? 'Ask the person who shared it for a new link.' : 'Reload the page to try again.'}
      </p>
    </div>
  )
}

function Report({ token, share }: { token: string; share: AudiencePulsePublicShare }) {
  const { report } = share
  const tiles = useMemo(() => pulseTiles(report), [report])
  const channels = useMemo(() => channelRows(report), [report])
  const totals = report.totals
  const [logoFailed, setLogoFailed] = useState(false)

  return (
    <article className="mx-auto flex w-full max-w-5xl flex-col gap-10 px-5 py-10 sm:px-8 print:gap-6 print:py-0">
      <header className="flex flex-wrap items-start justify-between gap-4 break-inside-avoid">
        <div className="flex items-center gap-3">
          {report.brand?.hasLogo && !logoFailed ? (
            // eslint-disable-next-line @next/next/no-img-element -- the logo is served by the API, not optimised by Next
            <img
              src={publicShareLogoUrl(token)}
              alt=""
              className="size-10 rounded-md object-cover"
              onError={() => setLogoFailed(true)}
            />
          ) : null}
          <div>
            {report.brand ? <p className="text-sm text-muted-foreground">{report.brand.name}</p> : null}
            <h1 className="text-2xl font-semibold tracking-tight text-foreground">Audience Pulse</h1>
            <p className="text-sm text-muted-foreground">
              {formatPeriod(report.period)} · Updated {formatDay(report.generatedAt)}
            </p>
          </div>
        </div>
        <Button type="button" variant="outline" size="sm" className="print:hidden" onClick={() => window.print()}>
          <Printer className="mr-2 h-4 w-4" aria-hidden />
          Save as PDF
        </Button>
      </header>

      <div className="space-y-6">
        {report.summary ? (
          <p className="max-w-3xl text-lg leading-relaxed text-foreground break-inside-avoid">{report.summary}</p>
        ) : null}
        {tiles ? <div className="break-inside-avoid"><PulseTiles tiles={tiles} /></div> : null}
        {totals ? (
          <div className="break-inside-avoid">
            <AnswerSplitSummary
              parts={answerSplit(totals.answers, totals.contentGapEligibleCount)}
              total={totals.questionCount}
            />
          </div>
        ) : null}
      </div>

      <SharedTopTopics report={report} />
      {channels ? (
        <div className="break-inside-avoid">
          <ChannelsSection rows={channels.rows} overallAnsweredPercent={channels.overallAnsweredPercent} />
        </div>
      ) : null}
      <SharedContentToWrite report={report} />
      <SharedHowCounted report={report} />
      <Footer />
    </article>
  )
}

/** A shared Audience Pulse report, read once by whoever holds the link. */
export function SharedPulseReport({ token }: { token: string }) {
  const [state, setState] = useState<LoadState>({ kind: 'loading' })

  useEffect(() => {
    const controller = new AbortController()
    audiencePulseSharesApi.readPublic(token, { signal: controller.signal })
      .then((share) => setState({ kind: 'ready', share }))
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        setState({ kind: 'unavailable', reason: getApiErrorStatus(error) === 404 ? 'gone' : 'failed' })
      })
    return () => controller.abort()
  }, [token])

  return (
    <main className="min-h-screen bg-background text-foreground">
      {state.kind === 'loading' ? (
        <div className="flex min-h-[60vh] items-center justify-center" role="status" aria-label="Loading report">
          <Spinner className="h-5 w-5" />
        </div>
      ) : state.kind === 'unavailable' ? (
        <Unavailable reason={state.reason} />
      ) : (
        <Report token={token} share={state.share} />
      )}
    </main>
  )
}
