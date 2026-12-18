'use client'

import type { OnboardingBrief, OnboardingBriefSource } from '@/lib/api-onboarding'
import { pagePath, siteLabel } from '@/lib/onboarding/card-answers'
import type { OnboardingCopy } from '@/lib/onboarding/copy'
import { cn } from '@/lib/utils'

/** The most page bars the strip draws; the rest are counted as "n more". */
const STRIP_CAP = 120
/** Past this many bars they narrow so a long site still fits the column. */
const DENSE_FROM = 90

type Bar = 'read' | 'read_early' | 'early_pending' | 'reading' | 'queued' | 'failed'

/** How many of a site's pages ranked for the operator's question the first answer still waits on. */
const pendingRankedPages = (brief: OnboardingBrief, sourceId: string): number =>
  brief.firstAnswer.waitingFor?.find((item) => item.kind === 'ranked_pages' && item.sourceId === sourceId)?.pending ?? 0

const repeat = (bar: Bar, count: number): Bar[] => Array.from({ length: Math.max(0, count) }, () => bar)

/**
 * One bar per page the crawl knows. The ranked pages are seeded first, so they lead the strip:
 * read early when read, outlined while the first answer still waits on them.
 */
const siteBars = (brief: OnboardingBrief, source: OnboardingBriefSource): Bar[] => {
  const site = source.website
  const ranked = site?.rankedUrls?.length ?? 0
  const ready = site?.pagesReady ?? 0
  const known = Math.max(site?.pagesKnown ?? 0, ready, ranked)
  const pending = Math.min(pendingRankedPages(brief, source.id), ranked)
  const earlyRead = Math.min(ranked - pending, ready)
  const rankedQueued = ranked - pending - earlyRead
  const otherRead = Math.min(Math.max(0, ready - earlyRead), known - ranked)
  const queued = known - ranked - otherRead
  const reading = source.state === 'reading' && queued > 0 ? 1 : 0
  return [
    ...repeat('read_early', earlyRead),
    ...repeat('early_pending', pending),
    ...repeat('queued', rankedQueued),
    ...repeat('read', otherRead),
    ...repeat('reading', reading),
    ...repeat('queued', queued - reading),
  ]
}

const documentBar = (source: OnboardingBriefSource): Bar => {
  if (source.document?.status === 'ready' || source.state === 'read') return 'read'
  if (source.document?.status === 'failed' || source.state === 'failed') return 'failed'
  return 'reading'
}

const sourceTitle = (source: OnboardingBriefSource, copy: OnboardingCopy): string => {
  if (source.kind === 'website') return source.website?.url ? siteLabel(source.website.url) : copy.websiteLabel
  if (source.kind === 'tell_myself') return copy.notesFromYou
  if (source.kind === 'text') return source.document?.title || copy.pastedText
  return source.document?.title ?? copy.uploadFiles
}

const sourceStateLine = (source: OnboardingBriefSource, copy: OnboardingCopy): string => {
  const failure = source.document?.failure
  if (failure) return copy.fileFailures[failure]
  if (source.kind === 'website' && source.website && source.website.pagesKnown > 0 && source.state === 'reading') {
    return `${copy.sourceStates.reading} · ${source.website.pagesReady}/${source.website.pagesKnown}`
  }
  return copy.sourceStates[source.state]
}

/** Each source's bars in order, cut off once the strip holds its cap, and how many were left out. */
const stripGroups = (brief: OnboardingBrief) => brief.sources.reduce<{ groups: Array<{ source: OnboardingBriefSource; bars: Bar[]; wide: boolean }>; more: number; room: number }>(
  (strip, source) => {
    const all = source.kind === 'website' ? siteBars(brief, source) : source.document ? [documentBar(source)] : []
    const bars = all.slice(0, strip.room)
    return {
      groups: [...strip.groups, { source, bars, wide: source.kind !== 'website' }],
      more: strip.more + all.length - bars.length,
      room: strip.room - bars.length,
    }
  },
  { groups: [], more: 0, room: STRIP_CAP },
)

function BarMark({ bar, wide, dense }: { bar: Bar; wide: boolean; dense: boolean }) {
  return (
    <span
      className={cn(
        'inline-block shrink-0 rounded-[1px]',
        wide ? 'w-3' : dense ? 'w-0.5' : 'w-1',
        bar === 'read_early' || bar === 'early_pending' ? 'h-[18px]' : 'h-3',
        (bar === 'read' || bar === 'read_early') && 'bg-foreground',
        bar === 'reading' && 'bg-amber-600 dark:bg-amber-500',
        bar === 'queued' && 'bg-border',
        (bar === 'early_pending' || bar === 'failed') && 'bg-transparent ring-1 ring-inset ring-orange-700 dark:ring-orange-400',
      )}
    />
  )
}

/**
 * What is being read: one bar per known page of a site and one wide bar per file, capped at 120
 * bars with the rest counted, the pages read early for the operator's question marked, and each
 * source's state, failures included, in words below.
 */
export function ReadingStrip({ brief, copy }: { brief: OnboardingBrief; copy: OnboardingCopy }) {
  const sources = brief.sources
  if (sources.length === 0) return null

  const { groups, more } = stripGroups(brief)
  const dense = groups.reduce((total, group) => total + group.bars.length, 0) > DENSE_FROM
  const heading = sources.length === 1 ? copy.reading(sourceTitle(sources[0], copy)) : copy.readingSources(sources.length)

  return (
    <section aria-labelledby="onboarding-reading-heading" className="space-y-3">
      <h2 id="onboarding-reading-heading" className="text-sm font-medium break-words">{heading}</h2>
      <div className="flex flex-wrap items-end gap-y-1.5" aria-hidden>
        {groups.filter((group) => group.bars.length > 0).map((group) => (
          <span key={group.source.id} className={cn('mr-1.5 inline-flex flex-wrap items-end', dense ? 'gap-px' : 'gap-0.5')}>
            {group.bars.map((bar, index) => <BarMark key={index} bar={bar} wide={group.wide} dense={dense} />)}
          </span>
        ))}
        {more > 0 ? <span className="text-xs text-muted-foreground">{copy.morePages(more)}</span> : null}
      </div>
      <ul className="space-y-2 text-[13px] leading-5">
        {sources.map((source) => {
          const rankedUrls = source.website?.rankedUrls ?? []
          const pending = pendingRankedPages(brief, source.id)
          const failed = Boolean(source.document?.failure) || source.state === 'failed' || source.state === 'limited_by_plan' || source.state === 'nothing_read'
          return (
            <li key={source.id} data-source-kind={source.kind} data-source-state={source.state}>
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="min-w-0 break-words font-mono text-xs">{sourceTitle(source, copy)}</span>
                <span className={cn('text-xs', failed ? 'text-orange-700 dark:text-orange-400' : 'text-muted-foreground')}>{sourceStateLine(source, copy)}</span>
              </div>
              {rankedUrls.length > 0 ? (
                <div className="mt-1.5 space-y-1 border-l-2 border-border pl-2.5">
                  <p className="text-xs text-muted-foreground">{copy.forYourQuestion}</p>
                  <ul className="space-y-0.5">
                    {rankedUrls.map((url) => <li key={url} className="break-all font-mono text-xs">{pagePath(url)}</li>)}
                  </ul>
                  {pending > 0 ? <p className="text-xs text-orange-700 dark:text-orange-400" data-reading="ranked_pages_pending">{copy.notReadYet(pending)}</p> : null}
                </div>
              ) : null}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
