import type { components } from '../../typescript-sdk/src/generated/types'
import { request } from './api-client'

type ApiSchemas = components['schemas']

export type OnboardingBrief = ApiSchemas['OnboardingBrief']
export type OnboardingBriefSource = OnboardingBrief['sources'][number]
export type SetupOutcome = ApiSchemas['SetupOutcome']

/** The name the operator chose for the assistant, once the brief holds one. */
export const assistantNameOf = (brief: OnboardingBrief): string | null => {
  const value = brief.slots.find((slot) => slot.key === 'name' && slot.status === 'settled')?.value
  const text = typeof value === 'object' && value !== null && 'text' in value ? value.text : null
  return typeof text === 'string' && text.trim() ? text.trim() : null
}

const writeInit = (body: unknown): RequestInit => ({
  method: 'POST',
  body: JSON.stringify(body),
  headers: { 'Content-Type': 'application/json', 'X-Radioso-CSRF': '1' },
})

/** The onboarding brief routes the onboarding view reads; sources and answers arrive as card answers on Ray's thread. */
export const onboardingApi = {
  /** Starts the default agent's brief, or returns the one already open, with its Ray conversation. */
  startBrief(operatorLanguage: string | null): Promise<{ brief: OnboardingBrief }> {
    return request('/onboarding/briefs', writeInit(operatorLanguage ? { operatorLanguage } : {}), { withSession: true })
  },

  /** Reads what the workers finished, starts what can run now, and returns the brief. */
  syncBrief(briefId: string): Promise<{ brief: OnboardingBrief }> {
    return request(`/onboarding/briefs/${encodeURIComponent(briefId)}/sync`, writeInit({}), { withSession: true })
  },
}
