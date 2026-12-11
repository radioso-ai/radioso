import { Badge } from '@/components/ui/badge'
import { TopicTrend } from '@/components/dashboard/audience-pulse/topic-trend'
import type { AudiencePulseShareSnapshot } from '@/lib/api-audience-pulse-shares'
import {
  formatCount,
  formatPoints,
  isAboveSampleFloor,
  topicComparison,
  type TopicComparison,
} from '@/lib/audience-pulse-figures'
import { sharedContentToWrite } from '@/lib/audience-pulse-share'

const TOP_TOPIC_LIMIT = 10

const SECTION = 'space-y-3 break-inside-avoid'
const HEADING = 'text-base font-semibold text-foreground'

function Comparison({ comparison }: { comparison: TopicComparison }) {
  if (comparison.kind === 'new') return <Badge variant="outline" className="rounded-full font-normal">New</Badge>
  if (comparison.kind === 'none') return <span className="text-muted-foreground">—</span>
  return <>{formatPoints(comparison.points)}</>
}

/** The largest topics: question count, share of the window, change, and weekly trend. */
export function SharedTopTopics({ report }: { report: AudiencePulseShareSnapshot }) {
  const themes = [...report.themes].sort((left, right) => right.memberCount - left.memberCount).slice(0, TOP_TOPIC_LIMIT)
  const largest = themes[0]?.memberCount ?? 0
  return (
    <section aria-labelledby="shared-pulse-topics" className={SECTION}>
      <h2 id="shared-pulse-topics" className={HEADING}>Top topics</h2>
      {themes.length === 0 ? (
        <p className="text-sm text-muted-foreground">No recurring topics in this period.</p>
      ) : (
        <table className="w-full border-collapse text-sm">
          <thead className="text-xs text-muted-foreground">
            <tr className="border-b border-border">
              <th scope="col" className="py-2 pr-3 text-left font-normal">Topic</th>
              <th scope="col" className="px-3 py-2 text-left font-normal"><span className="sr-only">Share</span></th>
              <th scope="col" className="px-3 py-2 text-right font-normal">Questions</th>
              <th scope="col" className="px-3 py-2 text-right font-normal">Share</th>
              <th scope="col" className="px-3 py-2 text-right font-normal">Change</th>
              <th scope="col" className="py-2 pl-3 text-left font-normal"><span className="sr-only">Trend</span></th>
            </tr>
          </thead>
          <tbody>
            {themes.map((theme) => (
              <tr key={theme.id} className="border-b border-border break-inside-avoid" data-testid="shared-pulse-topic-row">
                <td className="py-2.5 pr-3 font-medium text-foreground">{theme.title}</td>
                <td className="w-32 px-3 py-2.5">
                  <div className="h-1.5 rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-chart-1"
                      style={{ width: `${largest > 0 ? Math.max(4, Math.round((theme.memberCount / largest) * 100)) : 0}%` }}
                    />
                  </div>
                </td>
                <td className="px-3 py-2.5 text-right tabular-nums">{formatCount(theme.memberCount)}</td>
                <td className="px-3 py-2.5 text-right tabular-nums text-muted-foreground">{Math.round(theme.share * 100)}%</td>
                <td className="px-3 py-2.5 text-right tabular-nums">
                  <Comparison comparison={topicComparison(theme, !report.isFirstCensus)} />
                </td>
                <td className="py-2.5 pl-3">
                  {isAboveSampleFloor(theme.memberCount) ? <TopicTrend title={theme.title} weeks={theme.weeklyPulse} /> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}

/** Topics whose questions the workspace's content could not answer. Read-only: nothing to act on here. */
export function SharedContentToWrite({ report }: { report: AudiencePulseShareSnapshot }) {
  const rows = sharedContentToWrite(report)
  if (rows.length === 0) return null
  return (
    <section aria-labelledby="shared-pulse-content" className={SECTION}>
      <h2 id="shared-pulse-content" className={HEADING}>Content to write</h2>
      <ul className="divide-y divide-border border-y border-border text-sm">
        {rows.map((row) => (
          <li key={row.topicId} className="flex items-baseline justify-between gap-4 py-2.5 break-inside-avoid">
            <span className="font-medium text-foreground">{row.title}</span>
            <span className="shrink-0 tabular-nums text-muted-foreground">
              {formatCount(row.unansweredCount)} unanswered {row.unansweredCount === 1 ? 'question' : 'questions'}
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

/** Fixed method copy plus this report's coverage. Nothing model-written. */
export function SharedHowCounted({ report }: { report: AudiencePulseShareSnapshot }) {
  const { sampled, sampleSize, populationSize, facetReadyQuestionCount } = report.coverage
  return (
    <section aria-labelledby="shared-pulse-method" className={`${SECTION} text-sm text-muted-foreground`}>
      <h2 id="shared-pulse-method" className={HEADING}>How this is counted</h2>
      <ul className="list-disc space-y-1 pl-5">
        <li>
          Questions are the things visitors asked in conversations with the agent. Test chats, and the details visitors
          give when a routine asks for them, are left out.
        </li>
        <li>
          Answered means the agent&apos;s reply covered the question from its documents or skills. Rates count only
          the questions whose answer was assessed.
        </li>
        <li>Topics group questions by meaning, across languages.</li>
        <li>
          {sampled
            ? `Read ${formatCount(sampleSize)} of ${formatCount(populationSize)} questions in this period.`
            : `Covers all ${formatCount(populationSize)} questions in this period.`}
          {facetReadyQuestionCount < populationSize
            ? ` ${formatCount(facetReadyQuestionCount)} had been grouped into topics when this report was made.`
            : null}
        </li>
      </ul>
    </section>
  )
}
