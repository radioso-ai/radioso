'use client'

import * as Popover from '@radix-ui/react-popover'
import { useId, type ReactNode } from 'react'

import { cn } from '@/lib/utils'

/**
 * A small explanatory popover over Radix: the trigger is any focusable control, Esc or an outside
 * click closes it, and focus returns to the trigger.
 */
export function PulsePopover({
  trigger,
  title,
  children,
  className,
}: {
  trigger: ReactNode
  title: string
  children: ReactNode
  className?: string
}) {
  const titleId = useId()
  return (
    <Popover.Root>
      <Popover.Trigger asChild>{trigger}</Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          align="start"
          aria-labelledby={titleId}
          sideOffset={6}
          collisionPadding={16}
          className={cn(
            'z-50 w-80 max-w-[calc(100vw-2rem)] rounded-lg border border-border bg-popover p-4 text-sm text-popover-foreground shadow-md',
            'focus-visible:outline-none',
            className,
          )}
        >
          <p id={titleId} className="mb-1 text-sm font-semibold text-foreground">{title}</p>
          {children}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
