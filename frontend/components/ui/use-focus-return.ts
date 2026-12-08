import * as React from 'react'

type FocusHandlers = {
  onOpenAutoFocus?: (event: Event) => void
  onCloseAutoFocus?: (event: Event) => void
}

/**
 * Radix returns focus on close only to the overlay's own `*Trigger`. Overlays here are
 * usually controlled from elsewhere (a menu item, a row button), so without this focus
 * falls to <body> and a keyboard user loses their place. This remembers the element that
 * had focus when the overlay opened and refocuses it on close if it is still in the page.
 */
export function useFocusReturn({ onOpenAutoFocus, onCloseAutoFocus }: FocusHandlers) {
  const origin = React.useRef<HTMLElement | null>(null)

  return {
    onOpenAutoFocus: (event: Event) => {
      origin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
      onOpenAutoFocus?.(event)
    },
    onCloseAutoFocus: (event: Event) => {
      onCloseAutoFocus?.(event)
      // A caller that placed focus itself (and prevented the default) wins.
      if (event.defaultPrevented) {
        origin.current = null
        return
      }
      const element = origin.current
      origin.current = null
      if (element?.isConnected) element.focus({ preventScroll: true })
    },
  }
}
