'use client'

import { DeltaChip } from '@/components/dashboard/shared/delta-chip'
import { Sparkline } from '@/components/dashboard/shared/sparkline'
import { formatCount, type PulseTile, type PulseTiles as PulseTilesFigures } from '@/lib/audience-pulse-figures'
import type { RoutinesTile as RoutinesTileFigures } from '@/lib/audience-pulse-routines'

import { AnswerBreakdown } from './answer-split-bar'
import { NotAssessedNote } from './not-assessed-note'

const formatRatePoint = (value: number) => `${Math.round(value * 100)}%`

/** A volume figure with its comparison on the left and its daily line on the right. */
function VolumeTile({ tile }: { tile: PulseTile }) {
  return (
    <div
      className="flex items-end justify-between gap-3 rounded-lg border border-border bg-card p-4"
      data-testid={`audience-pulse-tile-${tile.id}`}
    >
      <div className="min-w-0">
        <p className="text-sm text-muted-foreground">{tile.label}</p>
        <p className="mt-1.5 text-2xl font-semibold tracking-tight text-foreground">{tile.value}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">{tile.subtext}</p>
        <div className="mt-2"><DeltaChip delta={tile.delta} /></div>
      </div>
      <div className="w-20 shrink-0">
        <Sparkline
          points={tile.series}
          formatValue={formatCount}
          ariaLabel={`${tile.label}, daily over the ${tile.series.length} whole days in the period`}
          height={32}
        />
      </div>
    </div>
  )
}

/** The answered rate on its base, how the assessed questions split, and the questions left out. */
function AnsweredCard({ card }: { card: PulseTilesFigures['answered'] }) {
  return (
    <div className="flex flex-col gap-4 rounded-lg border border-border bg-card p-4" data-testid="audience-pulse-tile-answered">
      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-sm text-muted-foreground">Questions answered</p>
          <div className="mt-1.5 flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <p className="text-2xl font-semibold tracking-tight text-foreground">{card.value}</p>
            {card.base ? <p className="text-xs text-muted-foreground">{card.base}</p> : null}
            {card.base ? <DeltaChip delta={card.delta} /> : null}
          </div>
        </div>
        <div className="hidden w-32 shrink-0 sm:block">
          <Sparkline
            points={card.series}
            formatValue={formatRatePoint}
            ariaLabel={`Questions answered, daily over the ${card.series.length} whole days in the period`}
            height={32}
          />
        </div>
      </div>
      {card.assessedCount > 0 ? (
        <AnswerBreakdown
          parts={card.parts}
          assessed={card.assessedCount}
          showShares={card.showShares}
          extras={card.noAnswerDelta ? { noAnswer: <DeltaChip delta={card.noAnswerDelta} /> } : undefined}
        />
      ) : null}
      <NotAssessedNote notAssessedCount={card.notAssessedCount} questionCount={card.questionCount} />
    </div>
  )
}

/** How many routine runs reached an ending their author wrote, of those started. */
function RoutinesTile({ tile }: { tile: RoutinesTileFigures }) {
  return (
    <div className="rounded-lg border border-border bg-card p-4" data-testid="audience-pulse-tile-routines">
      <p className="text-sm text-muted-foreground">Routines completed</p>
      <div className="mt-1.5 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <p className="text-2xl font-semibold tracking-tight text-foreground">{tile.value}</p>
        {tile.base ? <p className="text-xs text-muted-foreground">{tile.base}</p> : null}
        <DeltaChip delta={tile.delta} />
      </div>
      {tile.noAnswerStarts > 0 ? (
        <p className="mt-1 text-xs text-muted-foreground">{formatCount(tile.noAnswerStarts)} started after a no-answer</p>
      ) : null}
    </div>
  )
}

export function PulseTiles({ tiles, routines }: { tiles: PulseTilesFigures; routines?: RoutinesTileFigures | null }) {
  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]" data-testid="audience-pulse-tiles">
      <div className="grid gap-4">
        <VolumeTile tile={tiles.conversations} />
        <VolumeTile tile={tiles.questions} />
      </div>
      <div className="grid gap-4">
        <AnsweredCard card={tiles.answered} />
        {routines ? <RoutinesTile tile={routines} /> : null}
      </div>
    </div>
  )
}
