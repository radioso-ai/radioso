import { describe, expect, it, vi } from 'vitest'

const acceptLanguage = vi.hoisted(() => ({ current: null as string | null }))

vi.mock('next/headers', () => ({
  headers: async () => ({ get: (name: string) => (name === 'accept-language' ? acceptLanguage.current : null) }),
}))
vi.mock('@/components/chat/embedded-chat-frame', () => ({
  EmbeddedChatFrame: () => null,
}))

import EmbeddedChatPage from '@/app/embed-frame/page'

const localeFor = async (locale: string | undefined, header: string | null) => {
  acceptLanguage.current = header
  const element = await EmbeddedChatPage({ searchParams: Promise.resolve({ locale }) })
  return (element.props.children as { props: { localeOverride?: string } }).props.localeOverride
}

describe('embed-frame page locale', () => {
  it('falls back to Accept-Language when ?locale is absent', async () => {
    expect(await localeFor(undefined, 'de-DE,de;q=0.9')).toBe('de')
  })

  it('lets an explicit ?locale win over Accept-Language', async () => {
    expect(await localeFor('fr', 'de-DE')).toBe('fr')
  })
})
