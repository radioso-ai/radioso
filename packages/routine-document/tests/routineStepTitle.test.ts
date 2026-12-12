import { describe, expect, it } from 'vitest'

import { routineStepTitle } from '../src/index.js'

describe('routineStepTitle', () => {
  it('names a step by its heading when it has one', () => {
    expect(routineStepTitle({ stableStepId: 'ask_email', metadata: { outlineLabel: '  Ask for email  ' } })).toBe('Ask for email')
  })

  it('makes a title from the id when the step has no heading', () => {
    expect(routineStepTitle({ stableStepId: 'resolve_billing', metadata: {} })).toBe('Resolve Billing')
    expect(routineStepTitle({ stableStepId: 'resolve_billing' })).toBe('Resolve Billing')
    expect(routineStepTitle({ stableStepId: 'ask_email', metadata: { outlineLabel: '   ' } })).toBe('Ask Email')
  })

  it('titles an id that starts with a digit the way the slug reads it back', () => {
    expect(routineStepTitle({ stableStepId: '_2nd_choice' })).toBe('2nd Choice')
  })

  it('has no title for an id that is not a clean slug', () => {
    expect(routineStepTitle({ stableStepId: 'Ask-Email' })).toBeNull()
  })
})
