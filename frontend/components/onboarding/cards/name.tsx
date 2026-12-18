'use client'

import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { nameCardAnswer } from '@/lib/onboarding/card-answers'
import { CardReceipt } from './card-receipt'
import type { OnboardingCardProps } from './registry'

interface NameChoice {
  index: number
  text: string
  reason: string
}

interface NameCardData {
  status: string
  names: NameChoice[]
  businessName: string | null
  chosen: string | null
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

const readNameData = (data: Record<string, unknown>): NameCardData | null => {
  if (typeof data.status !== 'string' || !Array.isArray(data.names)) return null
  const names = data.names.flatMap((value): NameChoice[] => (
    isRecord(value) && typeof value.index === 'number' && typeof value.text === 'string' && typeof value.reason === 'string'
      ? [{ index: value.index, text: value.text, reason: value.reason }]
      : []
  ))
  return {
    status: data.status,
    names,
    businessName: typeof data.businessName === 'string' ? data.businessName : null,
    chosen: typeof data.chosen === 'string' ? data.chosen : null,
  }
}

/** Three names, each with the reason it was suggested, and a field for the operator's own. */
export function NameCard({ card, receipt, answerable, copy, onAnswer }: OnboardingCardProps) {
  const [typed, setTyped] = useState('')
  const data = readNameData(card.data)
  if (receipt) return <CardReceipt text={receipt.content} copy={copy} />
  if (!data) return null
  if (data.status === 'settled' || data.status === 'skipped') {
    return <CardReceipt text={data.chosen ? copy.nameChosenLabel(data.chosen) : copy.nameSkippedLabel} copy={copy} />
  }

  return (
    <div className="space-y-4">
      {data.businessName ? <p className="text-sm text-muted-foreground">{copy.nameForBusiness(data.businessName)}</p> : null}
      <ul className="space-y-2">
        {data.names.map((name) => (
          <li key={name.index}>
            <Button
              type="button"
              variant="outline"
              className="h-auto w-full min-w-0 flex-col items-start gap-0.5 whitespace-normal py-2 text-left sm:max-w-md"
              disabled={!answerable}
              aria-label={copy.nameUseLabel(name.text)}
              onClick={() => onAnswer(nameCardAnswer({ kind: 'chose', name: name.text }, copy))}
            >
              <span className="text-sm font-medium">{name.text}</span>
              <span className="text-xs font-normal text-muted-foreground">{name.reason}</span>
            </Button>
          </li>
        ))}
      </ul>
      <form
        className="flex flex-wrap items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          if (typed.trim()) onAnswer(nameCardAnswer({ kind: 'typed', name: typed }, copy))
        }}
      >
        <Input value={typed} onChange={(event) => setTyped(event.target.value)} placeholder={copy.nameTypePlaceholder} aria-label={copy.nameTypeLabel} maxLength={200} className="min-w-0 flex-1 basis-56" />
        <Button type="submit" variant="outline" disabled={!answerable || !typed.trim()}>{copy.nameUseTyped}</Button>
        <Button type="button" variant="link" size="sm" className="h-auto px-0 text-xs" disabled={!answerable} onClick={() => onAnswer(nameCardAnswer({ kind: 'skip' }, copy))}>
          {copy.chooseForMe}
        </Button>
      </form>
    </div>
  )
}
