'use client'

import { type ReactNode, useState } from 'react'
import { Check } from 'lucide-react'

import type { OnboardingCopy } from '@/lib/onboarding/copy'

/**
 * A spent card: the operator's answer as one line, with the card itself behind Show. The answer is
 * the label they clicked, as their message to Ray recorded it.
 */
export function CardReceipt({ text, copy, children }: { text: string; copy: OnboardingCopy; children?: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm">
        <span className="inline-flex min-w-0 items-baseline gap-2 text-foreground">
          <Check className="size-3.5 shrink-0 translate-y-0.5 text-emerald-600 dark:text-emerald-400" aria-hidden />
          <span className="min-w-0 break-words">{text}</span>
        </span>
        {children ? (
          <button type="button" className="text-xs text-muted-foreground underline-offset-4 hover:underline" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
            {open ? copy.hide : copy.show}
          </button>
        ) : null}
      </div>
      {open ? <div className="pointer-events-none opacity-60" inert>{children}</div> : null}
    </div>
  )
}
