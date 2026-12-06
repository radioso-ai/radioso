import { afterEach, describe, expect, it, vi } from 'vitest'

const requestMock = vi.fn()

vi.mock('@/lib/api-client', () => ({
  API_BASE: '/backend/api/v1',
  request: requestMock,
}))

describe('audiencePulseSharesApi', () => {
  afterEach(() => {
    requestMock.mockReset()
  })

  it('creates with the chosen expiry under the session', async () => {
    requestMock.mockResolvedValueOnce({ token: 't', share: { id: 's' } })
    const { audiencePulseSharesApi } = await import('@/lib/api-audience-pulse-shares')

    await audiencePulseSharesApi.create({ expiresInDays: 7 })

    expect(requestMock).toHaveBeenCalledWith(
      '/quality/audience-pulse/shares',
      { method: 'POST', body: JSON.stringify({ expiresInDays: 7 }) },
      { withSession: true },
    )
  })

  it('unwraps the list', async () => {
    requestMock.mockResolvedValueOnce({ shares: [{ id: 'a' }] })
    const { audiencePulseSharesApi } = await import('@/lib/api-audience-pulse-shares')

    await expect(audiencePulseSharesApi.list()).resolves.toEqual([{ id: 'a' }])
  })

  it('revokes by encoded id', async () => {
    requestMock.mockResolvedValueOnce(undefined)
    const { audiencePulseSharesApi } = await import('@/lib/api-audience-pulse-shares')

    await audiencePulseSharesApi.revoke('a/b')

    expect(requestMock).toHaveBeenCalledWith(
      '/quality/audience-pulse/shares/a%2Fb',
      { method: 'DELETE' },
      { withSession: true },
    )
  })

  it('reads a public share without a session', async () => {
    requestMock.mockResolvedValueOnce({})
    const { audiencePulseSharesApi } = await import('@/lib/api-audience-pulse-shares')

    await audiencePulseSharesApi.readPublic('tok-en_1')

    expect(requestMock).toHaveBeenCalledWith(
      '/public/audience-pulse-shares/tok-en_1',
      { method: 'GET', signal: undefined },
      { withSession: false },
    )
  })

  it('builds the logo URL from the API base', async () => {
    const { publicShareLogoUrl } = await import('@/lib/api-audience-pulse-shares')

    expect(publicShareLogoUrl('tok')).toBe('/backend/api/v1/public/audience-pulse-shares/tok/logo')
  })
})
