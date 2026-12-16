/* @vitest-environment jsdom */

import { act, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ getAgent: vi.fn() }))
vi.mock('@/lib/api', () => ({ agentsApi: api }))

import { useAgentLinkUtm } from '@/lib/agent-link-utm'
import type { AssistantLinkUtm } from '@/lib/assistant-link-analytics'

let linkUtm: AssistantLinkUtm | null | undefined
function Probe({ agentId }: { agentId: string | null }) {
  const value = useAgentLinkUtm(agentId)
  useEffect(() => { linkUtm = value })
  return null
}

const deferred = <T,>() => {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

const flush = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })

beforeAll(() => {
  ;(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})

describe('useAgentLinkUtm', () => {
  let container: HTMLDivElement
  let root: Root
  const render = (agentId: string | null) => act(async () => { root.render(<Probe agentId={agentId} />) })

  beforeEach(() => {
    api.getAgent.mockReset()
    linkUtm = undefined
    container = document.createElement('div')
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
  })

  it('attributes links to the agent that wrote the conversation', async () => {
    api.getAgent.mockResolvedValue({ id: 'agent-sales', name: 'Sales Desk', assistantLinkUtmEnabled: true })

    await render('agent-sales')
    await flush()

    expect(api.getAgent).toHaveBeenCalledWith('agent-sales')
    expect(linkUtm).toEqual({ agentName: 'Sales Desk' })
  })

  it('leaves links untagged for an agent whose operator turned link tagging off', async () => {
    api.getAgent.mockResolvedValue({ id: 'agent-quiet', name: 'Quiet Desk', assistantLinkUtmEnabled: false })

    await render('agent-quiet')
    await flush()

    expect(linkUtm).toBeNull()
  })

  it('leaves links untagged until the agent is known, and when it cannot be read', async () => {
    const pending = deferred<never>()
    api.getAgent.mockReturnValue(pending.promise)

    await render('agent-sales')
    expect(linkUtm).toBeNull()

    api.getAgent.mockRejectedValue(new Error('forbidden'))
    await render('agent-other')
    await flush()
    expect(linkUtm).toBeNull()
  })

  it('never shows one agent attribution on another agent conversation', async () => {
    const slow = deferred<{ id: string; name: string; assistantLinkUtmEnabled: boolean }>()
    api.getAgent.mockImplementation((agentId: string) =>
      agentId === 'agent-sales'
        ? slow.promise
        : Promise.resolve({ id: 'agent-billing', name: 'Billing Desk', assistantLinkUtmEnabled: true }))

    await render('agent-sales')
    await render('agent-billing')
    await flush()
    await act(async () => { slow.resolve({ id: 'agent-sales', name: 'Sales Desk', assistantLinkUtmEnabled: true }) })
    await flush()

    expect(linkUtm).toEqual({ agentName: 'Billing Desk' })
  })

  it('reads nothing for a conversation without an agent', async () => {
    await render(null)
    await flush()

    expect(api.getAgent).not.toHaveBeenCalled()
    expect(linkUtm).toBeNull()
  })
})
