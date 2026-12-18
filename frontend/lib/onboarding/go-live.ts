import { agentsApi } from '@/lib/api-settings'
import { agentRevisionsApi, type PublishRevisionCommand } from '@/lib/api-agent-revisions'
import { getApiErrorStatus } from '@/lib/api-error'
import { agentToGeneralSettings } from '@/lib/api-types'

/**
 * Going live from the onboarding thread: the operator's click publishes the assistant's draft
 * through the routes Review & publish uses, then turns the chat link on, in that order, so a link
 * is never on for an assistant that is not published. The link's address comes from the agent
 * itself and goes to the browser only; it is never part of a message to Ray.
 */

/** What the orchestration needs from the API; the default ports are the real routes. */
export interface GoLivePorts {
  readRevisionState(agentId: string): Promise<{ draftGeneration: number; publishedRevisionId: string | null }>
  createCandidate(agentId: string, draftGeneration: number): Promise<{ revisionId: string }>
  publish(agentId: string, revisionId: string, command: PublishRevisionCommand): Promise<void>
  turnLinkOn(agentId: string): Promise<void>
  /** The chat link's address once the link is on and minted; null while it is not. */
  readLinkUrl(agentId: string): Promise<string | null>
}

export const goLiveIdempotencyKey = (briefId: string, draftGeneration: number): string => `onboarding-go-live:${briefId}:${draftGeneration}`

export type GoLiveStep = 'publishing' | 'linking'

/** The candidate a click made and the draft it read: kept across a failed publish, so a retry replays the same publication. */
export interface PublishAttempt {
  revisionId: string
  draftGeneration: number
}

export type GoLiveResult =
  /** Published; `linkUrl` is the chat link when the switch was on, null when it was off. */
  | { kind: 'live'; linkUrl: string | null }
  /**
   * Nothing is live: the draft moved on since the card was read (`draft_changed`), or the publish was refused or failed.
   * `attempt` is what a retry replays; null when the next try starts from the draft again.
   */
  | { kind: 'publish_failed'; reason: 'draft_changed' | 'failed'; attempt: PublishAttempt | null }
  /** Published, but the link did not turn on; only the link is left to retry. */
  | { kind: 'link_failed' }

export const defaultGoLivePorts: GoLivePorts = {
  async readRevisionState(agentId) {
    const state = await agentRevisionsApi.getState(agentId)
    return { draftGeneration: state.draft.generation, publishedRevisionId: state.publishedRevision?.id ?? null }
  },
  async createCandidate(agentId, draftGeneration) {
    const { candidate } = await agentRevisionsApi.createCandidate(agentId, draftGeneration)
    return { revisionId: candidate.id }
  },
  async publish(agentId, revisionId, command) {
    await agentRevisionsApi.publish(agentId, revisionId, command)
  },
  async turnLinkOn(agentId) {
    await agentsApi.updateAgent(agentId, { surfaceSettings: { anonymousChat: { enabled: true } } })
  },
  async readLinkUrl(agentId) {
    return agentToGeneralSettings(await agentsApi.getAgent(agentId)).anonymousChatUrl
  },
}

/** A stale generation or a moved published revision is a 409; any other refusal or failure is just a failure. */
const failureReason = (error: unknown): 'draft_changed' | 'failed' => (getApiErrorStatus(error) === 409 ? 'draft_changed' : 'failed')

/** Whether the agent has a published revision, read again after a failure: the publish may have committed with its response lost. */
const isPublished = async (agentId: string, ports: GoLivePorts): Promise<boolean> => {
  try {
    return (await ports.readRevisionState(agentId)).publishedRevisionId !== null
  } catch {
    return false
  }
}

/** Turns the link on and reads its address. Retried alone after a failure, since the publish already took effect. */
export async function turnLinkOn(agentId: string, ports: GoLivePorts = defaultGoLivePorts): Promise<GoLiveResult> {
  try {
    await ports.turnLinkOn(agentId)
    const linkUrl = await ports.readLinkUrl(agentId)
    return linkUrl ? { kind: 'live', linkUrl } : { kind: 'link_failed' }
  } catch {
    return { kind: 'link_failed' }
  }
}

/**
 * The click: create the candidate from the draft the card read, publish it under an idempotency
 * key of the brief and that draft, then, only if the switch is on, turn the link on. The first
 * publish expects no published revision. A failed publish hands back its candidate and draft, and
 * a retry replays exactly that publication, so a publish whose response was lost is answered as
 * the replay it is instead of by a second candidate. After any failure the agent's state is read
 * again, and an agent that is published counts as published: the click goes on to the link.
 */
export async function goLive(
  input: { agentId: string; briefId: string; linkSwitch: boolean; alreadyPublished: boolean; attempt?: PublishAttempt | null },
  ports: GoLivePorts = defaultGoLivePorts,
  onStep: (step: GoLiveStep) => void = () => undefined,
): Promise<GoLiveResult> {
  let published = input.alreadyPublished
  if (!published) {
    onStep('publishing')
    let attempt = input.attempt ?? null
    try {
      if (attempt === null) {
        const state = await ports.readRevisionState(input.agentId)
        if (state.publishedRevisionId !== null) {
          published = true
        } else {
          const { revisionId } = await ports.createCandidate(input.agentId, state.draftGeneration)
          attempt = { revisionId, draftGeneration: state.draftGeneration }
        }
      }
      if (!published && attempt !== null) {
        await ports.publish(input.agentId, attempt.revisionId, {
          expectedDraftGeneration: attempt.draftGeneration,
          expectedPublishedRevisionId: null,
          idempotencyKey: goLiveIdempotencyKey(input.briefId, attempt.draftGeneration),
        })
      }
    } catch (error) {
      if (!(await isPublished(input.agentId, ports))) {
        const reason = failureReason(error)
        // A draft that really moved on cannot be replayed: the next click starts from the draft again.
        return { kind: 'publish_failed', reason, attempt: reason === 'draft_changed' ? null : attempt }
      }
    }
  }
  if (!input.linkSwitch) return { kind: 'live', linkUrl: null }
  onStep('linking')
  return turnLinkOn(input.agentId, ports)
}
