import type { Metadata } from 'next'
import { headers } from 'next/headers'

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

export async function generateMetadata(): Promise<Metadata> {
  const description = 'What visitors asked an agent, and how well it answered.'
  return {
    metadataBase: await requestOrigin(),
    title: 'Audience Pulse',
    description,
    robots: { index: false, follow: false },
    referrer: 'no-referrer',
    openGraph: { title: 'Audience Pulse', description, type: 'website' },
    twitter: { card: 'summary_large_image', title: 'Audience Pulse', description },
  }
}

export default function SharedPulseLayout({ children }: { children: React.ReactNode }) {
  return children
}
