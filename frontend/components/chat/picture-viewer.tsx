'use client'

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode, type TouchEvent } from 'react'
import { ChevronLeft, ChevronRight, ExternalLink, ImageOff, Maximize2, Minimize2, X } from 'lucide-react'
import { Spinner } from '@radioso/ui/spinner'

import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog'
import { fullSizePictureUrl, zoomScrollOffset, type ReplyItem } from '@/lib/reply-blocks'
import { cn } from '@/lib/utils'

type ViewerImage = NonNullable<ReplyItem['image']>

/** What the viewer shows for one picture: the image and the full title the tile may truncate. */
interface ViewerPicture {
  key: string
  image: ViewerImage
  caption: string
}

/** The visitor's labels for the viewer's icon buttons, from the chat's copy. */
export interface PictureViewerLabels {
  expand: string
  close: string
  actualSize: string
  fit: string
  original: string
  previous: string
  next: string
}

const SWIPE_DISTANCE = 50

// Over the stage's edges, above it, on a dark chip so they read over any picture.
const ARROW_BUTTON = 'absolute top-1/2 z-20 -translate-y-1/2 bg-black/70 hover:bg-black/90'

const TOOLBAR_BUTTON = 'inline-flex size-10 items-center justify-center rounded-full bg-white/10 text-white outline-none transition-colors hover:bg-white/20 focus-visible:ring-[3px] focus-visible:ring-white/60'

function IconButton({ label, className, children, ...props }: { label: string; className?: string; children: ReactNode; onClick?: () => void }) {
  return (
    <button type="button" aria-label={label} title={label} className={cn(TOOLBAR_BUTTON, className)} {...props}>
      {children}
    </button>
  )
}

interface Natural {
  width: number
  height: number
}

/**
 * One picture, fitted to the viewport, or at its real pixels in a container that scrolls natively.
 * It loads the full-size copy and falls back to the picture's `src` when that fails. Keyed by
 * the picture, so moving to another starts fitted and loading.
 */
function ViewerBody({
  picture,
  onSwipe,
  onClose,
  onZoomChange,
  position,
  labels,
}: {
  picture: ViewerPicture
  onSwipe: (direction: -1 | 1) => void
  onClose: () => void
  /** Told when the picture is zoomed to its real size or back, so arrow keys can pan instead of step. */
  onZoomChange: (zoomed: boolean) => void
  /** The picture's place among those the viewer steps through, shown when there are several. */
  position: { index: number; count: number }
  labels: PictureViewerLabels
}) {
  const { image } = picture
  const [url, setUrl] = useState(fullSizePictureUrl(image))
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>('loading')
  const [natural, setNatural] = useState<Natural | null>(null)
  const [fitted, setFitted] = useState<Natural | null>(null)
  const [zoomed, setZoomed] = useState(false)
  const scroller = useRef<HTMLDivElement>(null)
  const img = useRef<HTMLImageElement>(null)
  const pendingScroll = useRef<{ left: number; top: number } | null>(null)
  const touchStart = useRef<{ x: number; y: number } | null>(null)

  // The fitted size follows the viewport; the picture can be zoomed only while it is larger than that.
  useEffect(() => {
    const element = img.current
    if (!element || zoomed || status !== 'ready' || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setFitted({ width: entry.contentRect.width, height: entry.contentRect.height })
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [zoomed, status])

  const canZoom = natural !== null && fitted !== null && natural.width > fitted.width + 1

  useLayoutEffect(() => {
    const target = pendingScroll.current
    if (!target || !scroller.current) return
    pendingScroll.current = null
    scroller.current.scrollTo(target)
  }, [zoomed])

  // At real size the scroller takes focus, so the arrow keys and Space pan the picture.
  useLayoutEffect(() => {
    onZoomChange(zoomed)
    if (zoomed) scroller.current?.focus({ preventScroll: true })
  }, [zoomed, onZoomChange])

  const zoomAt = (pointer?: { x: number; y: number }) => {
    const container = scroller.current
    const element = img.current
    if (zoomed) {
      setZoomed(false)
      return
    }
    if (!canZoom || !natural || !container || !element) return
    const bounds = element.getBoundingClientRect()
    const area = container.getBoundingClientRect()
    const client = pointer ?? { x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2 }
    pendingScroll.current = zoomScrollOffset(
      { x: (client.x - bounds.left) / bounds.width, y: (client.y - bounds.top) / bounds.height },
      { x: client.x - area.left, y: client.y - area.top },
      natural,
    )
    setZoomed(true)
  }

  const onPictureClick = (event: MouseEvent) => zoomAt({ x: event.clientX, y: event.clientY })

  const onTouchEnd = (event: TouchEvent) => {
    const start = touchStart.current
    touchStart.current = null
    const touch = event.changedTouches[0]
    if (zoomed || !start || !touch) return
    const dx = touch.clientX - start.x
    const dy = touch.clientY - start.y
    if (Math.abs(dx) >= SWIPE_DISTANCE && Math.abs(dx) > Math.abs(dy) * 1.5) onSwipe(dx < 0 ? 1 : -1)
  }

  return (
    <>
      <div className="flex shrink-0 items-center gap-2 bg-black px-3 py-2">
        {position.count > 1 ? (
          <span className="mr-auto rounded-full bg-white/10 px-3 py-2 text-sm tabular-nums" aria-live="polite">
            {position.index + 1} / {position.count}
          </span>
        ) : <span className="mr-auto" />}
        {canZoom || zoomed ? (
          <IconButton label={zoomed ? labels.fit : labels.actualSize} onClick={() => zoomAt()}>
            {zoomed ? <Minimize2 aria-hidden="true" className="size-5" /> : <Maximize2 aria-hidden="true" className="size-5" />}
          </IconButton>
        ) : null}
        <a href={url} target="_blank" rel="noopener noreferrer" aria-label={labels.original} title={labels.original} className={TOOLBAR_BUTTON}>
          <ExternalLink aria-hidden="true" className="size-5" />
        </a>
        <IconButton label={labels.close} onClick={onClose}>
          <X aria-hidden="true" className="size-5" />
        </IconButton>
      </div>
      <div className="relative flex min-h-0 flex-1">
        <div
          ref={scroller}
          data-testid="picture-viewer-stage"
          data-zoom={zoomed ? 'actual' : 'fit'}
          tabIndex={zoomed ? 0 : undefined}
          onTouchStart={(event) => { touchStart.current = { x: event.touches[0]?.clientX ?? 0, y: event.touches[0]?.clientY ?? 0 } }}
          onTouchEnd={onTouchEnd}
          className={cn('flex min-h-0 min-w-0 flex-1 outline-none', zoomed ? 'overflow-auto' : 'overflow-hidden px-2 sm:px-16')}
        >
          {status === 'failed' ? (
            <ImageOff aria-hidden="true" className="m-auto size-10 text-white/60" />
          ) : (
            // eslint-disable-next-line @next/next/no-img-element -- the server serves each picture at the widths in its srcSet
            <img
              ref={img}
              src={url}
              alt={image.alt}
              onLoad={(event) => {
                setNatural({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })
                setStatus('ready')
              }}
              onError={() => {
                if (url !== image.src) setUrl(image.src)
                else setStatus('failed')
              }}
              onClick={onPictureClick}
              draggable={false}
              style={zoomed && natural ? { width: natural.width, height: natural.height } : undefined}
              className={cn(
                'm-auto select-none transition-opacity',
                status === 'ready' ? 'opacity-100' : 'opacity-0',
                zoomed ? 'max-w-none cursor-zoom-out' : cn('max-h-full max-w-full object-contain', canZoom && 'cursor-zoom-in'),
              )}
            />
          )}
        </div>
        {status === 'loading' ? (
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 flex items-center justify-center text-white">
            <Spinner className="size-8" />
          </div>
        ) : null}
      </div>
      <DialogTitle className="max-h-24 shrink-0 overflow-auto bg-black px-16 pt-2 pb-4 text-center font-sans text-sm leading-snug font-medium text-white">
        {picture.caption}
      </DialogTitle>
    </>
  )
}

/**
 * A full-viewport viewer for a block's pictures that are shown smaller than they are. The
 * pictures given are the ones it steps through; the one at `index` is shown.
 */
export function PictureViewer({
  pictures,
  index,
  onIndexChange,
  onClose,
  onCloseAutoFocus,
  labels,
}: {
  pictures: readonly ViewerPicture[]
  index: number
  onIndexChange: (index: number) => void
  onClose: () => void
  onCloseAutoFocus: (event: Event) => void
  labels: PictureViewerLabels
}) {
  const picture = pictures[index]
  const zoomed = useRef(false)
  const setZoomed = useCallback((value: boolean) => { zoomed.current = value }, [])
  const go = useCallback((direction: -1 | 1) => {
    const next = index + direction
    if (next >= 0 && next < pictures.length) onIndexChange(next)
  }, [index, pictures.length, onIndexChange])

  if (!picture) return null

  const onKeyDown = (event: KeyboardEvent) => {
    if (zoomed.current) return
    if (event.key === 'ArrowLeft') go(-1)
    else if (event.key === 'ArrowRight') go(1)
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent
        showCloseButton={false}
        onKeyDown={onKeyDown}
        onCloseAutoFocus={onCloseAutoFocus}
        className="top-0 left-0 flex h-dvh max-h-dvh w-screen max-w-none translate-x-0 translate-y-0 flex-col gap-0 rounded-none border-0 bg-black p-0 font-sans text-white shadow-none sm:max-w-none"
      >
        <DialogDescription className="sr-only">{picture.image.alt}</DialogDescription>
        <ViewerBody key={picture.key} picture={picture} onSwipe={go} onClose={onClose} onZoomChange={setZoomed} position={{ index, count: pictures.length }} labels={labels} />
        {pictures.length > 1 ? (
          <>
            <IconButton label={labels.previous} onClick={() => go(-1)} className={cn(ARROW_BUTTON, 'left-2', index === 0 && 'invisible')}>
              <ChevronLeft aria-hidden="true" className="size-6" />
            </IconButton>
            <IconButton label={labels.next} onClick={() => go(1)} className={cn(ARROW_BUTTON, 'right-2', index === pictures.length - 1 && 'invisible')}>
              <ChevronRight aria-hidden="true" className="size-6" />
            </IconButton>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  )
}
