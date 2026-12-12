'use client'

import { useMemo, useState } from 'react'
import { ChevronRight } from 'lucide-react'

import { DeltaChip } from '@/components/dashboard/shared/delta-chip'
import type { AudiencePulseRoutinesSection } from '@/lib/api-audience-pulse'
import { formatCount } from '@/lib/audience-pulse-figures'
import { routineRows, unlistedRoutinesNote, type RoutineRow } from '@/lib/audience-pulse-routines'
import { cn } from '@/lib/utils'

import { RoutineDetail, type RoutineDrillDown } from './routine-detail'

const NUMBER_CELL = 'px-3 py-2.5 text-right tabular-nums'

const routineRowElementId = (routineId: string) => `audience-pulse-routine-${encodeURIComponent(routineId)}`

function RoutineTableRow({
  row,
  expanded,
  onToggle,
  drillDown,
}: {
  row: RoutineRow
  expanded: boolean
  onToggle: () => void
  drillDown?: RoutineDrillDown
}) {
  const detailId = `${routineRowElementId(row.routineId)}-detail`
  return (
    <>
      <tr id={routineRowElementId(row.routineId)} className="border-t border-border" data-testid="audience-pulse-routine-row">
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
            {row.name}
          </button>
        </td>
        <td className={NUMBER_CELL}>{formatCount(row.started)}</td>
        <td className={NUMBER_CELL}>
          {row.completed}
          {row.completedRate ? <span className="text-muted-foreground"> · {row.completedRate}</span> : null}
        </td>
        <td className={NUMBER_CELL}>{row.change ? <DeltaChip delta={row.change} /> : null}</td>
        <td className="px-3 py-2.5 text-sm text-muted-foreground">{row.mostStoppedStep ?? '—'}</td>
      </tr>
      {expanded ? (
        <tr>
          <td colSpan={5}>
            <RoutineDetail id={detailId} row={row} drillDown={drillDown} />
          </td>
        </tr>
      ) : null}
    </>
  )
}

/**
 * How routines did in the period: one row per listed routine, the busiest first, opening onto its
 * steps and, signed in, the runs that dropped or got stuck. Absent when no routine ran.
 */
export function RoutinesSection({
  section,
  drillDown,
}: {
  section: AudiencePulseRoutinesSection
  /** Absent on a shared report, which lists no conversation. */
  drillDown?: RoutineDrillDown
}) {
  const rows = useMemo(() => routineRows(section), [section])
  const [expandedRoutineId, setExpandedRoutineId] = useState<string | null>(null)
  if (rows.length === 0) return null
  const note = unlistedRoutinesNote(section)
  const { totals } = section
  return (
    <section aria-labelledby="audience-pulse-routines" className="space-y-3" data-testid="audience-pulse-routines">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 id="audience-pulse-routines" className="text-base font-semibold text-foreground">Routines</h2>
        <span className="text-sm text-muted-foreground">
          {formatCount(totals.started)} {totals.started === 1 ? 'run' : 'runs'} started
          {totals.startedAfterNoAnswer > 0 ? <> · {formatCount(totals.startedAfterNoAnswer)} after a no-answer</> : null}
          {note ? <> · {note}</> : null}
        </span>
      </div>
      <div className="overflow-x-auto rounded-lg border border-border">
        <table className="w-full min-w-[680px] border-collapse text-sm">
          <thead className="bg-muted/40 text-xs text-muted-foreground">
            <tr>
              <th scope="col" className="px-3 py-2 text-left font-normal">Routine</th>
              <th scope="col" className="px-3 py-2 text-right font-normal">Started</th>
              <th scope="col" className="px-3 py-2 text-right font-normal">Completed</th>
              <th scope="col" className="px-3 py-2 text-right font-normal">Change</th>
              <th scope="col" className="px-3 py-2 text-left font-normal">Most stop at</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <RoutineTableRow
                key={row.routineId}
                row={row}
                expanded={expandedRoutineId === row.routineId}
                onToggle={() => setExpandedRoutineId((current) => (current === row.routineId ? null : row.routineId))}
                drillDown={drillDown}
              />
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}
