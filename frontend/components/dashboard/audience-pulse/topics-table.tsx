'use client'

import { useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, ChevronRight } from 'lucide-react'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import type { AudiencePulseDissolvedTopic, AudiencePulseQuestionAnchor } from '@/lib/api-audience-pulse'
import {
  filterTopicRows,
  formatCount,
  formatSignedCount,
  sortTopicRows,
  topicFilterCounts,
  type OtherTopicRow,
  type TopicFilter,
  type TopicRow,
  type TopicSort,
  type TopicSortKey,
} from '@/lib/audience-pulse-figures'
import { cn } from '@/lib/utils'

import { NO_ANSWER_FILL } from './answer-split-bar'
import { formatDayMonth } from './pulse-dates'
import { PulsePopover } from './pulse-popover'
import { TopicDetail } from './topic-detail'

const ROW_LIMIT = 10

const FILTERS: ReadonlyArray<{ id: TopicFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'content', label: 'Content to write' },
  { id: 'new', label: 'New' },
  { id: 'rising', label: 'Rising' },
]

export const topicRowElementId = (topicId: string) => `audience-pulse-topic-${topicId}`

const NUMBER_CELL = 'px-3 py-2.5 text-right tabular-nums'

function FilterChips({
  counts,
  active,
  onChange,
}: {
  counts: Record<TopicFilter, number>
  active: TopicFilter
  onChange: (filter: TopicFilter) => void
}) {
  return (
    <div role="group" aria-label="Filter topics" className="flex flex-wrap gap-2">
      {FILTERS.map((filter) => {
        const pressed = filter.id === active
        // A filter with nothing in it is no choice, unless it is the one in force.
        if (counts[filter.id] === 0 && !pressed && filter.id !== 'all') return null
        return (
          <button
            key={filter.id}
            type="button"
            aria-pressed={pressed}
            onClick={() => onChange(filter.id)}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm transition-colors',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
              pressed ? 'border-foreground bg-foreground text-background' : 'border-border text-foreground hover:bg-muted/60',
            )}
          >
            {filter.label}
            <span className={cn('tabular-nums', pressed ? 'text-background/70' : 'text-muted-foreground')}>
              {counts[filter.id]}
            </span>
          </button>
        )
      })}
    </div>
  )
}

function SortHeader({
  sortKey,
  sort,
  onSort,
  hint,
  children,
}: {
  sortKey: TopicSortKey
  sort: TopicSort
  onSort: (key: TopicSortKey) => void
  /** What the column is measured over or against, shown on hover and focus. */
  hint?: string
  children: ReactNode
}) {
  const active = sort.key === sortKey
  const Arrow = sort.direction === 'desc' ? ArrowDown : ArrowUp
  return (
    <th
      scope="col"
      aria-sort={active ? (sort.direction === 'desc' ? 'descending' : 'ascending') : undefined}
      className="px-3 py-2 text-right font-normal"
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={() => onSort(sortKey)}
            className={cn('inline-flex items-center gap-1 hover:text-foreground', active && 'text-foreground')}
          >
            {children}
            {active ? <Arrow className="size-3" aria-hidden /> : null}
          </button>
        </TooltipTrigger>
        {hint ? <TooltipContent>{hint}</TooltipContent> : null}
      </Tooltip>
    </th>
  )
}

function ShareCell({
  questionCount,
  noAnswerCount,
  share,
  largestQuestionCount,
}: {
  questionCount: number
  noAnswerCount: number
  share: number
  largestQuestionCount: number
}) {
  const width = largestQuestionCount > 0 ? (questionCount / largestQuestionCount) * 100 : 0
  const noAnswerWidth = questionCount > 0 ? (noAnswerCount / questionCount) * 100 : 0
  return (
    <div className="flex items-center gap-3">
      <div className="w-28 shrink-0">
        <Tooltip>
          <TooltipTrigger asChild>
            <div className="flex h-1.5 gap-px overflow-hidden rounded-full" style={{ width: `${Math.min(100, Math.max(width, 2))}%` }}>
              <span className="h-full flex-1 bg-muted-foreground/35" />
              {noAnswerCount > 0 ? (
                <span className={cn('h-full shrink-0', NO_ANSWER_FILL)} style={{ width: `max(2px, ${noAnswerWidth}%)` }} />
              ) : null}
            </div>
          </TooltipTrigger>
          <TooltipContent>
            {formatCount(questionCount)} questions
            {noAnswerCount > 0 ? ` · ${formatCount(noAnswerCount)} with no answer in your content` : ''}
          </TooltipContent>
        </Tooltip>
      </div>
      <span className="text-xs tabular-nums text-muted-foreground">{Math.round(share * 100)}%</span>
    </div>
  )
}

const Muted = ({ children }: { children: ReactNode }) => <span className="text-muted-foreground">{children}</span>

/** "19 of 21", with "· 2 no answer" after it when any question went unanswered; a dash with no assessed question. */
function AnsweredCell({
  answered,
  assessed,
  noAnswer,
}: {
  answered: number | null
  assessed: number | null
  noAnswer: number
}) {
  if (answered === null || !assessed) return <Muted>—</Muted>
  return (
    <>
      {formatCount(answered)} of {formatCount(assessed)}
      {noAnswer > 0 ? <Muted> · {formatCount(noAnswer)} no answer</Muted> : null}
    </>
  )
}

/** The New badge, or the questions gained or lost since the earlier report; blank when nothing moved. */
function ChangeCell({ row }: { row: TopicRow }) {
  if (row.comparison.kind === 'new') return <Badge variant="outline" className="rounded-full font-normal">New</Badge>
  if (!row.countChange) return null
  return <Muted>{formatSignedCount(row.countChange)}</Muted>
}

function TopicTableRow({
  row,
  largestQuestionCount,
  expanded,
  onToggle,
  reportGeneratedAt,
  onOpenConversation,
  draftControl,
}: {
  row: TopicRow
  largestQuestionCount: number
  expanded: boolean
  onToggle: () => void
  reportGeneratedAt: string
  onOpenConversation: (question: AudiencePulseQuestionAnchor) => void
  draftControl: ReactNode
}) {
  const { theme } = row
  const detailId = `${topicRowElementId(theme.id)}-detail`
  return (
    <>
      <tr id={topicRowElementId(theme.id)} className="border-t border-border" data-testid="audience-pulse-topic-row">
        <td className="py-1.5 pl-2 pr-3">
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={detailId}
            onClick={onToggle}
            className="flex w-full items-center gap-1.5 rounded-md px-1 py-1 text-left text-sm font-medium text-foreground hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <ChevronRight
              className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform', expanded && 'rotate-90')}
              aria-hidden
            />
            {theme.title}
          </button>
        </td>
        <td className="px-3 py-2.5">
          <ShareCell
            questionCount={theme.memberCount}
            noAnswerCount={row.noAnswerCount}
            share={theme.share}
            largestQuestionCount={largestQuestionCount}
          />
        </td>
        <td className={NUMBER_CELL}>{formatCount(theme.memberCount)}</td>
        <td className={NUMBER_CELL}><ChangeCell row={row} /></td>
        <td className={NUMBER_CELL}>
          <AnsweredCell answered={row.answeredCount} assessed={row.assessedCount} noAnswer={row.noAnswerCount} />
        </td>
      </tr>
      {expanded ? (
        <tr>
          <td colSpan={5}>
            <TopicDetail
              id={detailId}
              theme={theme}
              reportGeneratedAt={reportGeneratedAt}
              onOpenConversation={onOpenConversation}
              draftControl={draftControl}
            />
          </td>
        </tr>
      ) : null}
    </>
  )
}

function OtherRow({ other, largestQuestionCount }: { other: OtherTopicRow; largestQuestionCount: number }) {
  return (
    <tr className="border-t border-border text-muted-foreground">
      <td className="py-2.5 pl-8 pr-3 text-sm">Other</td>
      <td className="px-3 py-2.5">
        <ShareCell
          questionCount={other.questionCount}
          noAnswerCount={other.noAnswerCount}
          share={other.share}
          largestQuestionCount={largestQuestionCount}
        />
      </td>
      <td className={NUMBER_CELL}>{formatCount(other.questionCount)}</td>
      <td />
      <td className={NUMBER_CELL}>
        <AnsweredCell answered={other.answeredCount} assessed={other.assessedCount} noAnswer={other.noAnswerCount} />
      </td>
    </tr>
  )
}

/** "2 stopped appearing", opening the names of those topics when there are any. */
function StoppedAppearing({ topics }: { topics: readonly AudiencePulseDissolvedTopic[] }) {
  const label = `${topics.length} stopped appearing`
  if (topics.length === 0) return <>{label}</>
  return (
    <PulsePopover
      title="Stopped appearing"
      className="w-64"
      trigger={(
        <button
          type="button"
          className="rounded-sm underline decoration-muted-foreground/50 underline-offset-4 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {label}
        </button>
      )}
    >
      <ul className="space-y-0.5 text-muted-foreground">
        {topics.map((topic) => <li key={topic.id}>{topic.title}</li>)}
      </ul>
    </PulsePopover>
  )
}

export interface TopicsTableState {
  filter: TopicFilter
  showAll: boolean
  expandedTopicId: string | null
}

export function TopicsTable({
  rows,
  other,
  newCount,
  stoppedTopics,
  ungroupedNote,
  previousGeneratedAt,
  reportGeneratedAt,
  state,
  onStateChange,
  onOpenConversation,
  draftControlFor,
  emptyMessage,
}: {
  emptyMessage: string
  rows: readonly TopicRow[]
  other: OtherTopicRow | null
  newCount: number
  stoppedTopics: readonly AudiencePulseDissolvedTopic[]
  /** How many questions sit outside any topic, when that is most of them. */
  ungroupedNote: string | null
  previousGeneratedAt: string | null
  /** The shown report's `generatedAt`, which names the report a topic's full list is read from. */
  reportGeneratedAt: string
  state: TopicsTableState
  onStateChange: (next: TopicsTableState) => void
  onOpenConversation: (question: AudiencePulseQuestionAnchor) => void
  draftControlFor: (topicId: string) => ReactNode
}) {
  const [sort, setSort] = useState<TopicSort>({ key: 'questions', direction: 'desc' })
  const visible = sortTopicRows(filterTopicRows(rows, state.filter), sort)
  const shown = state.showAll ? visible : visible.slice(0, ROW_LIMIT)
  const largestQuestionCount = Math.max(other?.questionCount ?? 0, ...rows.map((row) => row.theme.memberCount))
  const onSort = (key: TopicSortKey) =>
    setSort((current) => ({
      key,
      direction: current.key === key && current.direction === 'desc' ? 'asc' : 'desc',
    }))

  const heading = (
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <h2 id="audience-pulse-topics" className="text-base font-semibold text-foreground">Topics</h2>
      <span className="text-sm text-muted-foreground">
        {rows.length} {rows.length === 1 ? 'topic' : 'topics'} · {newCount} new ·{' '}
        <StoppedAppearing topics={stoppedTopics} />
        {ungroupedNote ? <> · {ungroupedNote}</> : null}
      </span>
    </div>
  )
  if (rows.length === 0) {
    return (
      <section aria-labelledby="audience-pulse-topics" className="space-y-3">
        {heading}
        <p className="text-sm text-muted-foreground">{emptyMessage}</p>
      </section>
    )
  }

  return (
    <section aria-labelledby="audience-pulse-topics" className="space-y-3">
      {heading}
      <FilterChips
        counts={topicFilterCounts(rows)}
        active={state.filter}
        onChange={(filter) => onStateChange({ ...state, filter, showAll: false })}
      />
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full min-w-[680px] border-collapse text-sm">
          <thead className="bg-muted/40 text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="px-3 py-2 text-left font-normal">Topic</th>
              <th scope="col" className="px-3 py-2 text-left font-normal">Share of questions</th>
              <SortHeader sortKey="questions" sort={sort} onSort={onSort}>Questions</SortHeader>
              <SortHeader
                sortKey="comparison"
                sort={sort}
                onSort={onSort}
                hint={previousGeneratedAt ? `Compared with the report of ${formatDayMonth(previousGeneratedAt)}` : 'Compared with the previous report'}
              >
                Change
              </SortHeader>
              <SortHeader sortKey="answered" sort={sort} onSort={onSort} hint="Of assessed questions">
                Answered <span className="font-normal">of assessed</span>
              </SortHeader>
            </tr>
          </thead>
          <tbody>
            {shown.map((row) => (
              <TopicTableRow
                key={row.theme.id}
                row={row}
                largestQuestionCount={largestQuestionCount}
                expanded={state.expandedTopicId === row.theme.id}
                onToggle={() => onStateChange({
                  ...state,
                  expandedTopicId: state.expandedTopicId === row.theme.id ? null : row.theme.id,
                })}
                reportGeneratedAt={reportGeneratedAt}
                onOpenConversation={onOpenConversation}
                draftControl={row.inQueue ? draftControlFor(row.theme.id) : null}
              />
            ))}
            {state.filter === 'all' && other ? <OtherRow other={other} largestQuestionCount={largestQuestionCount} /> : null}
          </tbody>
        </table>
      </div>
      {visible.length > ROW_LIMIT ? (
        <Button
          type="button"
          variant="link"
          className="h-auto px-0 text-foreground"
          onClick={() => onStateChange({ ...state, showAll: !state.showAll })}
        >
          {state.showAll ? 'Show fewer' : `Show all ${visible.length}`}
        </Button>
      ) : null}
    </section>
  )
}
