import { describe, expect, it, vi } from 'vitest'

import { ApiError } from '@/lib/api-client'
import { goLive, goLiveIdempotencyKey, turnLinkOn, type GoLivePorts, type GoLiveStep } from '@/lib/onboarding/go-live'

const url = 'https://app.example/chat/tok-1'

const ports = (overrides: Partial<GoLivePorts> = {}): GoLivePorts & { calls: string[] } => {
  const calls: string[] = []
  const record = <T,>(name: string, value: T) => vi.fn(async (..._args: unknown[]) => { calls.push(name); return value })
  return {
    calls,
    readRevisionState: record('state', { draftGeneration: 7, publishedRevisionId: null }),
    createCandidate: record('candidate', { revisionId: 'rev-1' }),
    publish: record('publish', undefined),
    turnLinkOn: record('link', undefined),
    readLinkUrl: record('url', url),
    ...overrides,
  }
}

const refusal = (status: number) => new ApiError({ status, error: { code: 'refused', message: 'refused' } })

describe('going live', () => {
  it('publishes the draft, then turns the link on, then reads the address', async () => {
    const fake = ports()
    const steps: GoLiveStep[] = []
    const result = await goLive({ agentId: 'agent-1', briefId: 'brief-1', linkSwitch: true, alreadyPublished: false }, fake, (step) => steps.push(step))
    expect(result).toEqual({ kind: 'live', linkUrl: url })
    expect(fake.calls).toEqual(['state', 'candidate', 'publish', 'link', 'url'])
    expect(steps).toEqual(['publishing', 'linking'])
    expect(fake.publish).toHaveBeenCalledWith('agent-1', 'rev-1', {
      expectedDraftGeneration: 7,
      expectedPublishedRevisionId: null,
      idempotencyKey: 'onboarding-go-live:brief-1:7',
    })
    expect(fake.createCandidate).toHaveBeenCalledWith('agent-1', 7)
  })

  it('keys the publish by the brief and the draft it read, so a retried click publishes once', () => {
    expect(goLiveIdempotencyKey('brief-1', 7)).toBe(goLiveIdempotencyKey('brief-1', 7))
    expect(goLiveIdempotencyKey('brief-1', 7)).not.toBe(goLiveIdempotencyKey('brief-1', 8))
  })

  it('leaves the link alone when the switch is off', async () => {
    const fake = ports()
    const result = await goLive({ agentId: 'agent-1', briefId: 'brief-1', linkSwitch: false, alreadyPublished: false }, fake)
    expect(result).toEqual({ kind: 'live', linkUrl: null })
    expect(fake.calls).toEqual(['state', 'candidate', 'publish'])
  })

  it('skips the publish for an assistant that is published already, and goes on to the link', async () => {
    const fake = ports()
    const result = await goLive({ agentId: 'agent-1', briefId: 'brief-1', linkSwitch: true, alreadyPublished: true }, fake)
    expect(result).toEqual({ kind: 'live', linkUrl: url })
    expect(fake.calls).toEqual(['link', 'url'])
  })

  it('does not turn the link on when the publish is refused, and says the draft moved on for a conflict', async () => {
    const conflict = ports({ publish: vi.fn(async () => { throw refusal(409) }) })
    expect(await goLive({ agentId: 'agent-1', briefId: 'brief-1', linkSwitch: true, alreadyPublished: false }, conflict)).toEqual({ kind: 'publish_failed', reason: 'draft_changed' })
    expect(conflict.turnLinkOn).not.toHaveBeenCalled()

    const broken = ports({ createCandidate: vi.fn(async () => { throw refusal(500) }) })
    expect(await goLive({ agentId: 'agent-1', briefId: 'brief-1', linkSwitch: true, alreadyPublished: false }, broken)).toEqual({ kind: 'publish_failed', reason: 'failed' })
    expect(broken.publish).not.toHaveBeenCalled()
  })

  it('reports a published assistant whose link did not turn on, so only the link is retried', async () => {
    const fake = ports({ turnLinkOn: vi.fn(async () => { throw refusal(500) }) })
    const result = await goLive({ agentId: 'agent-1', briefId: 'brief-1', linkSwitch: true, alreadyPublished: false }, fake)
    expect(result).toEqual({ kind: 'link_failed' })
    expect(fake.publish).toHaveBeenCalledTimes(1)

    const retry = ports()
    expect(await turnLinkOn('agent-1', retry)).toEqual({ kind: 'live', linkUrl: url })
    expect(retry.calls).toEqual(['link', 'url'])
    expect(retry.publish).not.toHaveBeenCalled()
  })

  it('counts a link with no address as a link that is not on', async () => {
    expect(await turnLinkOn('agent-1', ports({ readLinkUrl: vi.fn(async () => null) }))).toEqual({ kind: 'link_failed' })
  })
})
