import type { Metadata } from 'next'
import { headers } from 'next/headers'

import { readSharePreview } from '@/lib/server/audience-pulse-share-preview'

// The origin comes from the request, so no deploy needs a new setting for it.
async function requestOrigin(): Promise<URL | undefined> {
  const requestHeaders = await headers()
  const host = requestHeaders.get('x-forwarded-host') ?? requestHeaders.get('host')
  if (!host) return undefined
  const protocol = requestHeaders.get('x-forwarded-proto')?.split(',')[0]?.trim() || 'https'
  try {
    return new URL(`${protocol}://${host}`)
  } catch {
    return undefined
  }
}

export async function generateMetadata({ params }: { params: Promise<{ token: string }> }): Promise<Metadata> {
  const { token } = await params
  const brandName = (await readSharePreview(token))?.report.brand?.name
  const title = brandName ? `${brandName} · Audience Pulse` : 'Audience Pulse'
  const description = 'What visitors asked an agent, and how well it answered.'
  return {
    metadataBase: await requestOrigin(),
    title,
    description,
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
    openGraph: { title, description, type: 'website' },
    twitter: { card: 'summary_large_image', title, description },
  }
}

export default function SharedPulseLayout({ children }: { children: React.ReactNode }) {
  return children
}
