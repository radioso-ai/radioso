import { describe, expect, it } from 'vitest'

import {
  voiceConnectionFailureMessage,
  voiceVendorKeyProblemOfError,
} from '@/lib/voice-connection-failures'

const apiError = (code: string) => ({ status: 409, error: { code, message: 'Switch failed' } })

describe('which failed voice switch asks for the vendor key', () => {
  it('asks for every failure a working key fixes', () => {
    expect(voiceVendorKeyProblemOfError(apiError('voice_vendor_key_missing'))).toBe('missing')
    expect(voiceVendorKeyProblemOfError(apiError('voice_vendor_key_unreadable'))).toBe('unreadable')
    expect(voiceVendorKeyProblemOfError(apiError('voice_vendor_key_rejected'))).toBe('rejected')
    expect(voiceVendorKeyProblemOfError(apiError('voice_vendor_key_lacks_agents_permission'))).toBe('lacks_agents_permission')
  })

  it('names any other failure inline instead', () => {
    expect(voiceVendorKeyProblemOfError(apiError('voice_connection_busy'))).toBeNull()
    expect(voiceVendorKeyProblemOfError(new Error('offline'))).toBeNull()
    expect(voiceConnectionFailureMessage(apiError('voice_vendor_unreachable'), 'ElevenLabs', 'Failed to turn voice on.'))
      .toBe('ElevenLabs didn’t answer. Try again in a moment.')
    expect(voiceConnectionFailureMessage({}, 'ElevenLabs', 'Failed to turn voice on.')).toBe('Failed to turn voice on.')
  })

  it('points to Plan & usage when the plan no longer includes voice on Radioso’s account', () => {
    expect(voiceVendorKeyProblemOfError(apiError('voice_platform_unavailable'))).toBeNull()
    expect(voiceConnectionFailureMessage(apiError('voice_platform_unavailable'), 'ElevenLabs', 'Failed to turn voice on.'))
      .toBe('Your plan doesn’t include voice minutes. Check Plan & usage.')
  })
})
