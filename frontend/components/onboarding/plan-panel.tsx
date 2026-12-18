'use client'

import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'

import { cn } from '@/lib/utils'

/**
 * The plan and the reading strip beside the thread, or above it on a phone when opened. On a phone
 * the open panel is a scroll area of its own that stops at a share of the screen, so it fades its
 * bottom edge while more lies below: the reading strip never ends in a half-drawn line that looks cut off.
 */
export function PlanPanel({ open, label, children }: { open: boolean; label: string; children: ReactNode }) {
  const ref = useRef<HTMLElement | null>(null)
  const [moreBelow, setMoreBelow] = useState(false)
  const measure = useCallback(() => {
    const panel = ref.current
    setMoreBelow(panel !== null && panel.scrollHeight - panel.scrollTop - panel.clientHeight > 4)
  }, [])

  useEffect(() => {
    const panel = ref.current
    if (!panel || !open) return
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(panel)
    for (const child of Array.from(panel.children)) observer?.observe(child)
    return () => observer?.disconnect()
  }, [measure, open, children])

  return (
    <aside
      id="onboarding-plan-panel"
      ref={ref}
      aria-label={label}
      tabIndex={open ? 0 : undefined}
      onScroll={measure}
      data-more-below={moreBelow}
      className={cn(
        'relative shrink-0 overflow-y-auto overscroll-contain border-b border-border bg-muted/20 p-4 lg:order-last lg:block lg:max-h-none lg:w-80 lg:border-b-0 lg:border-l lg:p-5',
        open ? 'block max-h-[48dvh]' : 'hidden',
        // Fades the last lines while more lies below; a mask, so the panel's own background shows through.
        moreBelow && 'max-lg:[mask-image:linear-gradient(to_bottom,#000_calc(100%-2.5rem),transparent)]',
      )}
    >
      <div className="space-y-6 pb-4">{children}</div>
    </aside>
  )
}
