/* @vitest-environment jsdom */

import { createElement } from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const getConnector = vi.hoisted(() => vi.fn())
const discardSession = vi.hoisted(() => vi.fn())
vi.mock('@/lib/api-connectors', () => ({
  ConnectorConflictError: class extends Error {},
  ConnectorValidationError: class extends Error {},
  connectorsApi: { get: getConnector },
}))
vi.mock('@/lib/auth-context', () => ({ useAuth: () => ({ discardSession }) }))

import { ConnectorSetupDialog } from '@/components/dashboard/documents/connector-setup-dialog'

const detail = { id: 'site', name: 'Site', enabled: false, schema: [], config: {}, supportsManualSync: false, webhookUrl: '', syncState: { backfillCompletedAt: null, syncRequestedAt: null, syncStartedAt: null, lastRunAt: null, lastModifiedAt: null, lastIngestedCount: null, lastError: null }, errorStatus: null }
const httpError = (status: number) => Object.assign(new Error(`status ${status}`), { status, error: { code: 'HTTP_ERROR', message: 'x' } })

describe('ConnectorSetupDialog detail refresh', () => {
  let container: HTMLDivElement
  let root: Root

  beforeAll(() => {
    ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  })
  beforeEach(() => {
    vi.useFakeTimers()
    vi.resetAllMocks()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.useRealTimers()
  })

  const render = (open: boolean) => act(async () => {
    root.render(createElement(ConnectorSetupDialog, { open, connectorId: 'site', onOpenChange: () => {} }))
    await Promise.resolve()
  })
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

  it('stops refreshing and ends the session when a refresh answers 401', async () => {
    getConnector.mockResolvedValueOnce(detail).mockRejectedValue(httpError(401))
    await render(true)
    await advance(15_000)
    expect(getConnector).toHaveBeenCalledTimes(2)
    await advance(120_000)
    expect(getConnector).toHaveBeenCalledTimes(2)
    expect(discardSession).toHaveBeenCalledTimes(1)
  })

  it('stops refreshing when the connector no longer exists', async () => {
    getConnector.mockResolvedValueOnce(detail).mockRejectedValue(httpError(404))
    await render(true)
    await advance(15_000)
    await advance(120_000)
    expect(getConnector).toHaveBeenCalledTimes(2)
    expect(discardSession).not.toHaveBeenCalled()
  })

  it('backs off after a server failure', async () => {
    getConnector.mockResolvedValueOnce(detail).mockRejectedValue(httpError(503))
    await render(true)
    await advance(15_000)
    expect(getConnector).toHaveBeenCalledTimes(2)
    await advance(14_999)
    expect(getConnector).toHaveBeenCalledTimes(2)
    await advance(1)
    expect(getConnector).toHaveBeenCalledTimes(3)
    await advance(29_999)
    expect(getConnector).toHaveBeenCalledTimes(3)
    await advance(1)
    expect(getConnector).toHaveBeenCalledTimes(4)
  })

  it('schedules nothing when the dialog closes during an in-flight refresh', async () => {
    let rejectRefresh: (error: unknown) => void = () => {}
    getConnector.mockResolvedValueOnce(detail).mockImplementationOnce(
      () => new Promise((_, reject) => { rejectRefresh = reject }),
    )
    await render(true)
    await advance(15_000)
    expect(getConnector).toHaveBeenCalledTimes(2)
    await render(false)
    await act(async () => { rejectRefresh(httpError(401)) })
    await advance(120_000)
    expect(getConnector).toHaveBeenCalledTimes(2)
    expect(discardSession).not.toHaveBeenCalled()
  })
})
