'use client'

import { useCallback, useMemo, useState } from 'react'
import { Info } from 'lucide-react'

import { UndoToast } from '@/components/dashboard/shared/undo-toast'
import type { AudiencePulseHydratedReport, AudiencePulseQuestionAnchor } from '@/lib/api-audience-pulse'
import type { AudiencePulseDraftSeed } from '@/lib/audience-pulse-draft-seed'
import {
  channelRows,
  coverageNotice,
  otherTopicRow,
  pulseTiles,
  topicRows,
  ungroupedNote,
} from '@/lib/audience-pulse-figures'
import { contentQueue, type ContentQueueItem } from '@/lib/audience-pulse-queue'
import { routinesTile } from '@/lib/audience-pulse-routines'
import { useWorkspaceCanManage } from '@/lib/use-workspace-can-manage'

import { ChannelsSection } from './channels-section'
import { ContentQueueSection } from './content-queue-section'
import { DraftControl } from './draft-control'
import { formatDay } from './pulse-dates'
import { PulseTiles } from './pulse-tiles'
import { RoutinesSection } from './routines-section'
import { topicRowElementId, TopicsTable, type TopicsTableState } from './topics-table'
import { useTopicDismissals } from './use-topic-dismissals'

interface Toast {
  id: number
  message: string
  onUndo?: () => void
}

function CoverageNotice({ message }: { message: string }) {
  return (
    <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
      <Info className="size-4 shrink-0" aria-hidden />
      {message}
    </p>
  )
}

function Footer({ caveats }: { caveats: readonly string[] }) {
  return (
    <footer className="border-t border-border pt-5 text-sm text-muted-foreground">
      <details>
        <summary className="cursor-pointer font-medium text-foreground">How this is counted</summary>
        <ul className="mt-2 list-disc space-y-1 pl-5">
          <li className="text-foreground">Rates are shares of assessed questions.</li>
          {caveats.map((caveat, index) => <li key={`caveat-${index}`}>{caveat}</li>)}
        </ul>
      </details>
    </footer>
  )
}

/** A saved report: summary, headline tiles, how questions were answered, topics, routines, channels, and what to write. */
export function PulseReport({
  report,
  onOpenConversation,
  onOpenRun,
  onStartDraft,
  canStartDraft,
}: {
  report: AudiencePulseHydratedReport
  onOpenConversation: (question: AudiencePulseQuestionAnchor) => void
  /** Opens the conversation a routine run stopped in. */
  onOpenRun: (conversationId: string) => void
  onStartDraft: (seed: AudiencePulseDraftSeed) => void
  canStartDraft: boolean
}) {
  const { canManage } = useWorkspaceCanManage()
  const [toast, setToast] = useState<Toast | null>(null)
  const closeToast = useCallback(() => setToast(null), [])
  const showToast = useCallback((message: string, onUndo?: () => void) => {
    setToast({ id: Date.now(), message, onUndo })
  }, [])
  const onSaveFailed = useCallback(() => showToast('Couldn’t save that. Try again.'), [showToast])
  const { choices, choose } = useTopicDismissals(onSaveFailed)
  const [tableState, setTableState] = useState<TopicsTableState>({
    filter: 'all',
    showAll: false,
    expandedTopicId: null,
  })

  const queue = useMemo(() => contentQueue(report, choices), [report, choices])
  const queueByTopic = useMemo(() => new Map(queue.items.map((item) => [item.topicId, item])), [queue])
  const rows = useMemo(() => topicRows(report, new Set(queueByTopic.keys())), [report, queueByTopic])
  const tiles = useMemo(() => pulseTiles(report), [report])
  const routineTile = useMemo(() => routinesTile(report.routines), [report])
  const channels = useMemo(() => channelRows(report), [report])
  const notice = coverageNotice(report)

  // Nothing in this window has been prepared for topic analysis yet — historical questions that
  // predate extraction, or a backfill still draining. Saying "no recurring themes" here would
  // describe the audience when the truth is that nothing has been computed.
  const awaitingTopicAnalysis = report.coverage.populationSize > 0 && report.coverage.facetReadyQuestionCount === 0
  const summary = awaitingTopicAnalysis
    ? 'Topic analysis is still being prepared for this period. Topics appear once its questions have been processed.'
    : report.summary

  const draftControl = (item: ContentQueueItem) => (
    <DraftControl
      item={item}
      onDraft={(target) => onStartDraft(target.draftSeed)}
      canDraft={canStartDraft && canManage}
    />
  )
  const dismiss = (item: ContentQueueItem) => {
    choose(item.topicId, true)
    showToast(`“${item.title}” marked not for us`, () => choose(item.topicId, false))
  }
  const restoreAll = () => {
    for (const topicId of queue.dismissedTopicIds) choose(topicId, false)
  }
  const revealTopic = (topicId: string) => {
    setTableState({ filter: 'all', showAll: true, expandedTopicId: topicId })
    window.requestAnimationFrame(() => {
      document.getElementById(topicRowElementId(topicId))?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    })
  }

  return (
    <div className="flex flex-col gap-10">
      <div className="space-y-6">
        <div className="space-y-2">
          {summary ? <p className="max-w-3xl text-lg leading-relaxed text-foreground">{summary}</p> : null}
          {report.narrativeReuseCount > 0 ? (
            <p className="text-xs text-muted-foreground">Wording unchanged since {formatDay(report.narrativeGeneratedAt)}.</p>
          ) : null}
        </div>
        {notice ? <CoverageNotice message={notice} /> : null}
        {tiles ? <PulseTiles tiles={tiles} routines={routineTile} /> : null}
      </div>

      <TopicsTable
        rows={rows}
        other={otherTopicRow(report)}
        newCount={rows.filter((row) => row.comparison.kind === 'new').length}
        stoppedTopics={report.dissolvedTopics}
        ungroupedNote={ungroupedNote(report)}
        previousGeneratedAt={report.previousGeneratedAt ?? null}
        reportGeneratedAt={report.generatedAt}
        state={tableState}
        onStateChange={setTableState}
        onOpenConversation={onOpenConversation}
        draftControlFor={(topicId) => {
          const item = queueByTopic.get(topicId)
          return item ? draftControl(item) : null
        }}
        emptyMessage={awaitingTopicAnalysis
          ? 'Topics appear here once the questions in this period have been processed.'
          : 'No recurring topics in this period.'}
      />

      {report.routines ? (
        <RoutinesSection
          section={report.routines}
          drillDown={{ reportGeneratedAt: report.generatedAt, onOpenRun }}
        />
      ) : null}

      {channels ? <ChannelsSection rows={channels.rows} overallAnsweredPercent={channels.overallAnsweredPercent} /> : null}

      <ContentQueueSection
        queue={queue}
        totalNoAnswerCount={report.totals?.contentGapEligibleCount ?? null}
        canDismiss={canManage}
        draftControlFor={draftControl}
        onDismiss={dismiss}
        onRestoreAll={restoreAll}
        onRevealTopic={revealTopic}
      />

      <Footer caveats={report.caveats} />

      {toast ? (
        <UndoToast key={toast.id} message={toast.message} onUndo={toast.onUndo} onClose={closeToast} />
      ) : null}
    </div>
  )
}
