'use client'

import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { pagePath, voiceCardAnswer } from '@/lib/onboarding/card-answers'
import { CardReceipt } from './card-receipt'
import type { OnboardingCardProps } from './registry'

interface Voice {
  index: number
  label: string
  line: string
  greeting: string
  sample: string | null
  sourceUrl: string | null
}

interface VoiceCardData {
  status: string
  noVoiceInSource: boolean
  voices: Voice[]
  chosen: { index: number; adjustment: string | null } | null
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

const readVoice = (value: unknown): Voice | null => {
  if (!isRecord(value) || typeof value.index !== 'number' || typeof value.label !== 'string' || typeof value.line !== 'string' || typeof value.greeting !== 'string') return null
  const source = isRecord(value.sourceRef) && value.sourceRef.kind === 'page' && typeof value.sourceRef.url === 'string' ? value.sourceRef.url : null
  return { index: value.index, label: value.label, line: value.line, greeting: value.greeting, sample: typeof value.sample === 'string' ? value.sample : null, sourceUrl: source }
}

const readVoiceData = (data: Record<string, unknown>): VoiceCardData | null => {
  if (typeof data.status !== 'string' || !Array.isArray(data.voices)) return null
  const chosen = isRecord(data.chosen) && typeof data.chosen.index === 'number'
    ? { index: data.chosen.index, adjustment: typeof data.chosen.adjustment === 'string' ? data.chosen.adjustment : null }
    : null
  return {
    status: data.status,
    noVoiceInSource: data.noVoiceInSource === true,
    voices: data.voices.map(readVoice).filter((voice): voice is Voice => voice !== null),
    chosen,
  }
}

/**
 * Three ways the assistant could talk, each with its opening words and a sample answer in the
 * visitors' language. The operator picks one, may adjust it in a few words, or leaves the choice
 * to the brief. Ray's line above the card says why these three.
 */
export function VoiceCard({ card, receipt, answerable, copy, onAnswer }: OnboardingCardProps) {
  const [adjustment, setAdjustment] = useState('')
  const data = readVoiceData(card.data)
  if (receipt) return <CardReceipt text={receipt.content} copy={copy} />
  if (!data) return null
  if (data.status === 'settled' || data.status === 'skipped') {
    const voice = data.voices.find((candidate) => candidate.index === data.chosen?.index)
    return <CardReceipt text={voice ? copy.voiceChosenLabel(voice.label, data.chosen?.adjustment ?? null) : copy.voiceSkippedLabel} copy={copy} />
  }

  return (
    <div className="space-y-4">
      {data.noVoiceInSource ? <p className="text-sm text-muted-foreground">{copy.voiceSuggestion}</p> : null}
      <div className="space-y-3">
        {data.voices.map((voice) => (
          <section key={voice.index} className="space-y-2 rounded-md border border-border p-4" data-voice-index={voice.index}>
            <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <h3 className="text-sm font-medium">{voice.label}</h3>
              {voice.sourceUrl ? <span className="break-all text-xs text-muted-foreground">{copy.voiceFollows(pagePath(voice.sourceUrl))}</span> : null}
            </div>
            <p className="text-sm text-muted-foreground">{voice.line}</p>
            <div className="space-y-1 text-sm">
              <p className="text-xs text-muted-foreground">{copy.voiceGreetingHeading}</p>
              <p className="font-display text-[15px] leading-6">{voice.greeting}</p>
            </div>
            {voice.sample ? (
              <div className="space-y-1 text-sm">
                <p className="text-xs text-muted-foreground">{copy.voiceSampleHeading}</p>
                <p className="font-display text-[15px] leading-6">{voice.sample}</p>
              </div>
            ) : null}
            <Button type="button" size="sm" disabled={!answerable} onClick={() => onAnswer(voiceCardAnswer({ kind: 'voice', index: voice.index, label: voice.label, adjustment }, copy))}>
              {copy.useThisVoice}
            </Button>
          </section>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Input
          value={adjustment}
          onChange={(event) => setAdjustment(event.target.value)}
          placeholder={copy.voiceAdjustPlaceholder}
          aria-label={copy.voiceAdjustLabel}
          maxLength={300}
          className="min-w-0 flex-1 basis-64"
        />
        <Button type="button" variant="link" size="sm" className="h-auto px-0 text-xs" disabled={!answerable} onClick={() => onAnswer(voiceCardAnswer({ kind: 'skip' }, copy))}>
          {copy.chooseForMe}
        </Button>
      </div>
    </div>
  )
}
