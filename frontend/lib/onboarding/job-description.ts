import type { CopilotProposalApplyResult } from '@/lib/api-copilot'
import type { JobDescriptionItemKind, LaunchCopy } from './copy-launch'

/**
 * The job description as the signing card reads it: the `onboarding_bundle` proposal's payload, a
 * snapshot of the brief, and what an apply of it answers. Pure; the card owns the clicks.
 */

type Lifecycle = 'draft' | 'live' | 'fixed'

export interface JobDescriptionItem {
  itemKey: string
  kind: JobDescriptionItemKind
  lifecycle: Lifecycle
  /** The operator may untick it before signing. */
  excludable: boolean
  line: string | null
  origin: string | null
  exactText: string | null
  /** The assistant has a rule or routine of this name already, so signing leaves it out. */
  nameTaken: boolean
  /** On the hand-off item: whether a test proved where notices go when the description was drafted. */
  handOffTested?: boolean
  /** When that was checked (ISO), so the line stays true after a later edit. */
  handOffCheckedAt?: string
}

export interface JobDescription {
  name: string
  summary: string
  agentPublished: boolean
  /** False when no routine was written, so the card says none takes a message. */
  routineDrafted: boolean
  items: JobDescriptionItem[]
}

const ITEM_KINDS: readonly JobDescriptionItemKind[] = ['name', 'ai_disclosure', 'instruction', 'greeting', 'language', 'rule', 'routine', 'notes', 'hand_off']
const LIFECYCLES: readonly Lifecycle[] = ['draft', 'live', 'fixed']

/** The most keys an apply takes: the server refuses a longer list. */
export const MAX_EXCLUDED_ITEMS = 20

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

const readItem = (value: unknown): JobDescriptionItem | null => {
  if (!isRecord(value) || typeof value.itemKey !== 'string') return null
  const kind = ITEM_KINDS.find((candidate) => candidate === value.kind)
  const lifecycle = LIFECYCLES.find((candidate) => candidate === value.lifecycle)
  if (!kind || !lifecycle) return null
  return {
    itemKey: value.itemKey,
    kind,
    lifecycle,
    excludable: value.excludable === true,
    line: typeof value.line === 'string' ? value.line : null,
    origin: typeof value.origin === 'string' ? value.origin : null,
    exactText: typeof value.exactText === 'string' ? value.exactText : null,
    nameTaken: value.nameTaken === true,
    ...(typeof value.handOffTested === 'boolean' ? { handOffTested: value.handOffTested } : {}),
    ...(typeof value.handOffCheckedAt === 'string' ? { handOffCheckedAt: value.handOffCheckedAt } : {}),
  }
}

/** The payload a proposal's detail carries as `preview.proposed`; null when it is not a job description. */
export const readJobDescription = (proposed: unknown): JobDescription | null => {
  if (!isRecord(proposed) || typeof proposed.name !== 'string' || !Array.isArray(proposed.items)) return null
  return {
    name: proposed.name,
    summary: typeof proposed.summary === 'string' ? proposed.summary : '',
    agentPublished: isRecord(proposed.presentation) && proposed.presentation.agentPublished === true,
    routineDrafted: !isRecord(proposed.presentation) || proposed.presentation.routineDrafted !== false,
    items: proposed.items.map(readItem).filter((item): item is JobDescriptionItem => item !== null),
  }
}

/** How many items a signing left out, as the applied proposal records them; 0 when it records none. */
export const leftOutCount = (appliedRef: Record<string, unknown> | null | undefined): number =>
  Array.isArray(appliedRef?.excludedItemKeys) ? appliedRef.excludedItemKeys.filter((key) => typeof key === 'string').length : 0

/** Whether the operator can untick the item: the adapter marks it, and signing would not leave it out anyway. */
export const canUntick = (item: JobDescriptionItem): boolean => item.excludable && !item.nameTaken

/** The keys an apply sends: the unticked items the adapter allows, in the card's order. */
export const excludedKeysFor = (description: JobDescription, unticked: ReadonlySet<string>): string[] =>
  description.items.filter((item) => canUntick(item) && unticked.has(item.itemKey)).map((item) => item.itemKey).slice(0, MAX_EXCLUDED_ITEMS)

export const toggleUnticked = (unticked: ReadonlySet<string>, itemKey: string): Set<string> => {
  const next = new Set(unticked)
  if (next.has(itemKey)) next.delete(itemKey)
  else next.add(itemKey)
  return next
}

type SectionId = 'now' | 'later' | 'fixed'
interface ItemSection {
  id: SectionId
  items: JobDescriptionItem[]
}

/**
 * Where each item sits. On an unpublished assistant nothing reaches guests yet, so what applies
 * at signing and what ships with go live read as one list; on a published one the live items
 * are split out as applying now.
 */
export const sectionsOf = (description: JobDescription): ItemSection[] => {
  const live = description.items.filter((item) => item.lifecycle === 'live')
  const draft = description.items.filter((item) => item.lifecycle === 'draft')
  const fixed = description.items.filter((item) => item.lifecycle === 'fixed')
  const sections: ItemSection[] = description.agentPublished
    ? [{ id: 'now', items: live }, { id: 'later', items: draft }]
    : [{ id: 'later', items: [...live, ...draft] }]
  return [...sections, { id: 'fixed' as const, items: fixed }].filter((section) => section.items.length > 0)
}

/**
 * The hand-off row's note: whether a test proved where notices go, dated, since the line outlives
 * later edits. Null when the draft recorded nothing (the hand-off could not be read).
 */
export const handOffNote = (item: JobDescriptionItem, copy: Pick<LaunchCopy, 'jdHandOffTested' | 'jdHandOffUntested' | 'jdDate'>): string | null => {
  if (typeof item.handOffTested !== 'boolean') return null
  const date = item.handOffCheckedAt ? copy.jdDate(item.handOffCheckedAt) : ''
  return item.handOffTested ? copy.jdHandOffTested(date || null) : copy.jdHandOffUntested(date || null)
}

/** What the card says about an item: its own line, or the kind's label for an item the card words itself. */
export const itemLine = (item: JobDescriptionItem, description: JobDescription, copy: Pick<LaunchCopy, 'jdKinds' | 'jdLanguageName'>): string => {
  if (item.kind === 'language' && item.line) return copy.jdLanguageName(item.line)
  if (item.line) return item.line
  return item.kind === 'name' ? description.name : copy.jdKinds[item.kind]
}

type SignOutcome =
  | { kind: 'signed'; reason: string | null }
  | { kind: 'stale'; message: string }
  | { kind: 'failed'; message: string }

type StaleReasonCopy = Pick<LaunchCopy, 'jdStale' | 'jdStaleReasons' | 'jdFailed' | 'jdNameTakenFailed'>

/** What an apply answered, in the card's words. A stale answer names what moved by code, never by value. */
export const signOutcomeOf = (result: Pick<CopilotProposalApplyResult, 'status' | 'reason'>, copy: StaleReasonCopy): SignOutcome => {
  if (result.status === 'applied') return { kind: 'signed', reason: result.reason ?? null }
  if (result.status === 'stale') {
    const known = (Object.keys(copy.jdStaleReasons) as Array<keyof StaleReasonCopy['jdStaleReasons']>).find((code) => code === result.reason)
    return { kind: 'stale', message: known ? copy.jdStaleReasons[known] : copy.jdStale }
  }
  return { kind: 'failed', message: result.reason === 'name_taken' ? copy.jdNameTakenFailed : copy.jdFailed }
}
