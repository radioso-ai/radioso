import { describe, expect, it } from 'vitest'

import { chooseLandingAgent } from '@/lib/agent-selection'

const agents = [
  { id: 'stray', isDefault: false },
  { id: 'default', isDefault: true },
  { id: 'other', isDefault: false },
]

describe('chooseLandingAgent', () => {
  it('lands on the default agent, not the first listed, when nothing is remembered', () => {
    expect(chooseLandingAgent(agents)?.id).toBe('default')
    expect(chooseLandingAgent(agents, [null, undefined])?.id).toBe('default')
  })

  it('prefers an agent the operator named that still exists', () => {
    expect(chooseLandingAgent(agents, ['other'])?.id).toBe('other')
    expect(chooseLandingAgent(agents, ['gone', 'other'])?.id).toBe('other')
  })

  it('falls back to the default when the remembered agent was deleted', () => {
    expect(chooseLandingAgent(agents, ['gone'])?.id).toBe('default')
  })

  it('falls back to the first agent when none is default, and to null when empty', () => {
    expect(chooseLandingAgent([{ id: 'a' }, { id: 'b' }])?.id).toBe('a')
    expect(chooseLandingAgent([])).toBeNull()
  })
})
