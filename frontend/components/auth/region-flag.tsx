import type { ReactNode } from 'react'

import { cn } from '@/lib/utils'

// Drawn rather than emoji: Windows renders flag emoji as two bare letters.
// Both flags share a 3:2 box so a row of them lines up at icon size.
const WIDTH = 30
const HEIGHT = 20

const starPoints = (cx: number, cy: number, outer: number): string =>
  Array.from({ length: 10 }, (_, index) => {
    const radius = index % 2 === 0 ? outer : outer * 0.4
    const angle = (index * Math.PI) / 5
    return `${(cx + radius * Math.sin(angle)).toFixed(2)},${(cy - radius * Math.cos(angle)).toFixed(2)}`
  }).join(' ')

const EU_STARS = Array.from({ length: 12 }, (_, index) => {
  const angle = (index * Math.PI) / 6
  return starPoints(WIDTH / 2 + (HEIGHT / 3) * Math.sin(angle), HEIGHT / 2 - (HEIGHT / 3) * Math.cos(angle), HEIGHT / 18)
})

const US_STRIPE_HEIGHT = HEIGHT / 13
const US_CANTON = { width: WIDTH * 0.4, height: US_STRIPE_HEIGHT * 7 }

const FLAGS: Record<string, ReactNode> = {
  eu: (
    <>
      <rect width={WIDTH} height={HEIGHT} fill="#039" />
      {EU_STARS.map((points) => (
        <polygon key={points} points={points} fill="#fc0" />
      ))}
    </>
  ),
  us: (
    <>
      <rect width={WIDTH} height={HEIGHT} fill="#fff" />
      {Array.from({ length: 7 }, (_, index) => (
        <rect key={index} y={index * 2 * US_STRIPE_HEIGHT} width={WIDTH} height={US_STRIPE_HEIGHT} fill="#b22234" />
      ))}
      <rect width={US_CANTON.width} height={US_CANTON.height} fill="#3c3b6e" />
      {Array.from({ length: 20 }, (_, index) => (
        <circle
          key={index}
          cx={((index % 5) + 0.5) * (US_CANTON.width / 5)}
          cy={(Math.floor(index / 5) + 0.5) * (US_CANTON.height / 4)}
          r={0.45}
          fill="#fff"
        />
      ))}
    </>
  ),
}

/** The flag for a region's two-letter code, or nothing for a code without artwork. */
export function RegionFlag({ flag, className }: { flag?: string; className?: string }) {
  const art = flag ? FLAGS[flag] : undefined
  if (!art) return null

  return (
    <svg
      aria-hidden
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      className={cn('h-3.5 w-5 shrink-0 overflow-hidden rounded-[2px] ring-1 ring-black/10 dark:ring-white/15', className)}
    >
      {art}
    </svg>
  )
}
