import { mapRoutineOperatorNoticeText } from '@radioso/routine-definition'
import { blockSegmentsToInstruction, instructionToBlockSegments, slugifyVariableKey, type ApprovalDocOption, type RoutineBlockBranch, type RoutineBlockDoc, type RoutineBlockEnding, type RoutineBlockGuard, type RoutineBlockInstructionSegment, type RoutineBlockSlot, type RoutineBlockStep, type RoutineInputBinding } from '@/lib/routine-prose'
import type { RoutineGuardKind, RoutineStepKind, RoutineTerminalKind } from '@/lib/api-types'
import { approvalCaptureFieldRef } from '@/lib/routine-approval'
import { consentsCoveringField, dropFieldFromConsents, renameFieldInConsents } from '@/lib/routine-consent-editor'
import { renameInPresent } from '@/lib/routine-present-edits'

const copy = <T>(value: T): T => structuredClone(value)

const defaultInstruction = (): RoutineBlockInstructionSegment[] => [{ kind: 'text', text: '' }]

const nextId = (prefix: string, ids: Iterable<string>) => {
  const used = new Set(ids)
  let index = 1
  while (used.has(`${prefix}_${index}`)) index += 1
  return `${prefix}_${index}`
}

export const nextApprovalOptionId = (options: ApprovalDocOption[]): string =>
  nextId('option', options.map((option) => option.id))

const createDocumentStep = (kind: RoutineStepKind, existing: RoutineBlockStep[]): RoutineBlockStep => {
  const stableStepId = nextId('step', existing.map((step) => step.stableStepId))
  return {
    stableStepId,
    kind,
    instruction: defaultInstruction(),
    toolRef: kind === 'tool' ? '' : null,
    ...(kind === 'action' ? { actionType: '' } : {}),
    ...(kind === 'approval' ? {
      captureKey: 'decision',
      options: [
        { id: 'approve', label: 'Approve', description: null },
        { id: 'decline', label: 'Decline', description: null },
      ],
    } : {}),
    additionalMetadata: {},
    branches: [],
  }
}

const completeEnding = (doc: RoutineBlockDoc): RoutineBlockEnding | undefined =>
  doc.unreferencedEndings.find((ending) => ending.kind === 'complete')
  ?? doc.steps.flatMap((step) => step.branches)
    .flatMap((branch) => branch.target.kind === 'ending' && branch.target.ending?.kind === 'complete' ? [branch.target.ending] : [])
    .at(0)

// Where the step sequence ends: the ending the last step's onward (default) edge reaches. An
// ending a conditional branch reaches is that branch's outcome, not the sequence's, so a step
// appended after the last one takes this ending over rather than the first finish in the doc.
const sequenceEnding = (doc: RoutineBlockDoc): RoutineBlockEnding | undefined => {
  const onward = doc.steps.at(-1)?.branches.find((branch) => branch.guard.kind === 'default')?.target
  return (onward?.kind === 'ending' ? onward.ending : undefined) ?? completeEnding(doc)
}

const defaultBranch = (target: RoutineBlockBranch['target']): RoutineBlockBranch => ({
  guard: guardFor('default'),
  target,
})

const sequentialTarget = (nextStep: RoutineBlockStep | undefined, ending: RoutineBlockEnding): RoutineBlockBranch['target'] =>
  nextStep
    ? { kind: 'step', stableStepId: nextStep.stableStepId }
    : { kind: 'ending', terminalId: ending.stableStepId, ending: copy(ending) }

const targetRef = (target: RoutineBlockBranch['target']): string =>
  target.kind === 'step' ? target.stableStepId : target.kind === 'ending' ? target.terminalId : target.toRef

// The document shows an ordinary sequence without rendering its default edges. When a blank
// document is first edited, materialize that sequence so the backend receives a real graph.
const connectUnwiredSequence = (doc: RoutineBlockDoc, ending: RoutineBlockEnding | undefined): RoutineBlockDoc => {
  if (!ending) return doc
  const steps = doc.steps.map((step, index) => ({
    ...step,
    branches: step.branches.length === 0
      ? [defaultBranch(sequentialTarget(doc.steps[index + 1], ending))]
      : step.branches,
  }))
  const referencedEndingIds = new Set(steps.flatMap((step) => step.branches.flatMap((branch) =>
    branch.target.kind === 'ending' ? [branch.target.terminalId] : [],
  )))
  return {
    ...doc,
    steps,
    unreferencedEndings: doc.unreferencedEndings.filter((item) => !referencedEndingIds.has(item.stableStepId)),
  }
}

// Only default edges that previously followed the displayed row order are implicit. Moving or
// inserting a row rewires those hidden edges, while conditional branches and explicit jumps keep
// their authored destinations.
const rewireImplicitSequence = (before: RoutineBlockDoc, after: RoutineBlockDoc, ending: RoutineBlockEnding | undefined): RoutineBlockDoc => {
  if (!ending) return after
  const implicitTargetByStepId = new Map(before.steps.map((step, index) => [
    step.stableStepId,
    targetRef(sequentialTarget(before.steps[index + 1], ending)),
  ]))
  return {
    ...after,
    // Rewiring the old final default edge can temporarily leave its terminal unreferenced.
    // Keep a copy until `connectUnwiredSequence` installs the new final edge.
    unreferencedEndings: after.unreferencedEndings.some((item) => item.stableStepId === ending.stableStepId)
      ? after.unreferencedEndings
      : [...after.unreferencedEndings, copy(ending)],
    steps: after.steps.map((step, index) => {
      const previousTarget = implicitTargetByStepId.get(step.stableStepId)
      if (!previousTarget) return step
      return {
        ...step,
        branches: step.branches.map((branch) =>
          branch.guard.kind === 'default' && targetRef(branch.target) === previousTarget
            ? { ...branch, target: sequentialTarget(after.steps[index + 1], ending) }
            : branch,
        ),
      }
    }),
  }
}

const isPristineSeedStep = (doc: RoutineBlockDoc, step: RoutineBlockStep) =>
  step.stableStepId === 'step_1'
  && step.kind === 'chat'
  && step.instruction.every((segment) => segment.kind === 'text' && segment.text === '')
  && (step.branches.length === 0 || (step.branches.length === 1
    && step.branches[0].guard.kind === 'default'
    && step.branches[0].target.kind === 'ending'
    && step.branches[0].target.terminalId === 'complete'
  && step.branches[0].target.ending?.kind === 'complete'
    && !doc.unreferencedEndings.some((ending) => ending.stableStepId === 'complete')))
  && step.captureKey == null
  && Object.keys(step.inputBindings ?? {}).length === 0
  && Object.keys(step.outputAssignments ?? {}).length === 0
  && step.toolRef == null
  && step.actionType == null

export const addStep = (doc: RoutineBlockDoc, kind: RoutineStepKind): RoutineBlockDoc => {
  const next = copy(doc)
  const step = createDocumentStep(kind, next.steps)
  if (next.steps.length === 1 && isPristineSeedStep(next, next.steps[0])) {
    const ending = completeEnding(next)
    next.steps = [step]
    // `routineToBlockDoc` stores a referenced terminal inside the branch. Retain the seed's
    // completion when replacing that only branch, otherwise the new first step has no end.
    if (ending && !next.unreferencedEndings.some((item) => item.stableStepId === ending.stableStepId)) {
      next.unreferencedEndings.push(copy(ending))
    }
  } else next.steps.push(step)
  const withApprovalBranches = kind === 'approval' ? syncApprovalBranches(next, step.stableStepId) : next
  const ending = sequenceEnding(doc)
  return connectUnwiredSequence(rewireImplicitSequence(doc, withApprovalBranches, ending), ending)
}

// Splices a new step right after `afterStepId` instead of appending, so an author can put
// a step in the middle without adding it at the end and moving it up by hand. Ordinal and
// every branch target are positional or id-based respectively, so a mid-array splice needs
// no further repair.
export const insertStep = (doc: RoutineBlockDoc, afterStepId: string, kind: RoutineStepKind): RoutineBlockDoc => {
  const next = copy(doc)
  const index = next.steps.findIndex((step) => step.stableStepId === afterStepId)
  if (index === -1) return next
  const step = createDocumentStep(kind, next.steps)
  next.steps.splice(index + 1, 0, step)
  const withApprovalBranches = kind === 'approval' ? syncApprovalBranches(next, step.stableStepId) : next
  const ending = sequenceEnding(doc)
  return connectUnwiredSequence(rewireImplicitSequence(doc, withApprovalBranches, ending), ending)
}

const referencedEndingIds = (steps: readonly RoutineBlockStep[]): Set<string> =>
  new Set(steps.flatMap((step) => step.branches.flatMap((branch) => branch.target.kind === 'ending' ? [branch.target.terminalId] : [])))

export const removeStep = (doc: RoutineBlockDoc, stableStepId: string): RoutineBlockDoc => {
  const next = copy(doc)
  const removed = next.steps.find((step) => step.stableStepId === stableStepId)
  next.steps = next.steps.filter((step) => step.stableStepId !== stableStepId)
  // Where the removed step continued: a branch that led to it now leads there, so the step before
  // it continues to the step after, or to the same authored finish.
  const onward = removed?.branches.find((branch) => branch.guard.kind === 'default'
    && !(branch.target.kind === 'step' && branch.target.stableStepId === stableStepId))?.target
  // A removed target would make the block document non-projectable. Without an onward target,
  // retain the branch but send it to a new complete ending, so the author can choose another.
  const terminalIds = new Set([...next.unreferencedEndings.map((ending) => ending.stableStepId), ...referencedEndingIds(next.steps)])
  let endingOrdinal = terminalIds.size
  const blankEnding = (): RoutineBlockBranch['target'] => {
    const terminalId = nextId('complete', terminalIds)
    terminalIds.add(terminalId)
    return { kind: 'ending', terminalId, ending: { stableStepId: terminalId, kind: 'complete', instruction: '', ordinal: endingOrdinal++ } }
  }
  next.steps = next.steps.map((step) => ({
    ...step,
    branches: step.branches.map((branch) => branch.target.kind === 'step' && branch.target.stableStepId === stableStepId
      ? { ...branch, target: onward ? copy(onward) : blankEnding() }
      : branch),
  }))
  // A finish only the removed step reached stays in the document, authored as it was.
  if (onward?.kind === 'ending' && onward.ending && !referencedEndingIds(next.steps).has(onward.terminalId)
    && !next.unreferencedEndings.some((ending) => ending.stableStepId === onward.terminalId)) {
    next.unreferencedEndings = [...next.unreferencedEndings, copy(onward.ending)]
  }
  return next
}

export const moveStep = (doc: RoutineBlockDoc, stableStepId: string, direction: -1 | 1): RoutineBlockDoc => {
  const next = copy(doc)
  const index = next.steps.findIndex((step) => step.stableStepId === stableStepId)
  const destination = index + direction
  if (index < 0 || destination < 0 || destination >= next.steps.length) return next
  ;[next.steps[index], next.steps[destination]] = [next.steps[destination], next.steps[index]]
  const ending = sequenceEnding(doc)
  return connectUnwiredSequence(rewireImplicitSequence(doc, next, ending), ending)
}

export const replaceInstruction = (doc: RoutineBlockDoc, stableStepId: string, instruction: RoutineBlockInstructionSegment[]): RoutineBlockDoc => ({
  ...copy(doc),
  steps: doc.steps.map((step) => step.stableStepId === stableStepId ? { ...copy(step), instruction: copy(instruction) } : copy(step)),
})

const guardFor = (kind: RoutineGuardKind): RoutineBlockGuard => {
  const base = {
    guardText: kind === 'llm' ? '' : null,
    provenance: kind === 'llm' ? ('judgment' as const) : ('exact' as const),
    outcomeStatus: null,
    counterLimit: null,
    fieldRef: null,
    fieldOp: null,
    fieldValue: null,
    fieldValues: null,
    fieldUnit: null,
  }
  if (kind === 'slot_filled') return { ...base, kind, slotKeys: [] }
  return { ...base, kind }
}

const createEndingTarget = (doc: RoutineBlockDoc, kind: RoutineTerminalKind): RoutineBlockBranch['target'] => {
  const ids = [
    ...doc.unreferencedEndings.map((ending) => ending.stableStepId),
    ...doc.steps.flatMap((step) => step.branches.flatMap((branch) => branch.target.kind === 'ending' ? [branch.target.terminalId] : [])),
  ]
  const stableStepId = nextId(kind === 'complete' ? 'complete' : 'handoff', ids)
  const ending: RoutineBlockEnding = { stableStepId, kind, instruction: '', ordinal: ids.length }
  // A hand-off always notifies, so creating one creates its notice. It carries a notice of its
  // own only when there is a reply-to to start it with; otherwise the default notice stands.
  const notice = kind === 'handoff' ? newEndingNotice(doc.information) : null
  if (notice?.replyToSlot) ending.operatorNotice = notice
  return { kind: 'ending', terminalId: stableStepId, ending }
}

export const addBranch = (doc: RoutineBlockDoc, stableStepId: string, guardKind: RoutineGuardKind = 'default'): RoutineBlockDoc => {
  const next = copy(doc)
  next.steps = next.steps.map((step) => step.stableStepId === stableStepId
    ? { ...step, branches: [...step.branches, { guard: guardFor(guardKind), target: createEndingTarget(next, 'complete') }] }
    : step)
  return next
}

export const updateBranch = (doc: RoutineBlockDoc, stepId: string, branchIndex: number, patch: Partial<RoutineBlockBranch>): RoutineBlockDoc => ({
  ...copy(doc),
  steps: doc.steps.map((step) => step.stableStepId === stepId ? {
    ...copy(step),
    branches: step.branches.map((branch, index) => index === branchIndex ? { ...copy(branch), ...copy(patch) } : copy(branch)),
  } : copy(step)),
})

export const updateBranchGuard = (doc: RoutineBlockDoc, stepId: string, branchIndex: number, patch: Partial<RoutineBlockGuard>): RoutineBlockDoc => {
  const branch = doc.steps.find((step) => step.stableStepId === stepId)?.branches[branchIndex]
  return branch ? updateBranch(doc, stepId, branchIndex, { guard: { ...branch.guard, ...copy(patch) } as RoutineBlockGuard }) : copy(doc)
}

export const changeBranchGuardKind = (doc: RoutineBlockDoc, stepId: string, branchIndex: number, kind: RoutineGuardKind): RoutineBlockDoc =>
  updateBranch(doc, stepId, branchIndex, { guard: guardFor(kind) })

export const removeBranch = (doc: RoutineBlockDoc, stepId: string, branchIndex: number): RoutineBlockDoc => ({
  ...copy(doc),
  steps: doc.steps.map((step) => step.stableStepId === stepId
    ? { ...copy(step), branches: step.branches.filter((_, index) => index !== branchIndex).map(copy) }
    : copy(step)),
})

export const targetBranchAtStep = (doc: RoutineBlockDoc, stepId: string, branchIndex: number, targetStepId: string): RoutineBlockDoc =>
  updateBranch(doc, stepId, branchIndex, { target: { kind: 'step', stableStepId: targetStepId } })

export const createEndingForBranch = (doc: RoutineBlockDoc, stepId: string, branchIndex: number, kind: RoutineTerminalKind): RoutineBlockDoc => {
  const next = copy(doc)
  return updateBranch(next, stepId, branchIndex, { target: createEndingTarget(next, kind) })
}

export const referenceEnding = (doc: RoutineBlockDoc, stepId: string, branchIndex: number, terminalId: string): RoutineBlockDoc => {
  const ending = doc.unreferencedEndings.find((item) => item.stableStepId === terminalId)
    ?? doc.steps.flatMap((step) => step.branches)
      .map((branch) => branch.target.kind === 'ending' ? branch.target : undefined)
      .find((target) => target?.terminalId === terminalId)?.ending
  return ending ? updateBranch(doc, stepId, branchIndex, { target: { kind: 'ending', terminalId, ending: copy(ending) } }) : copy(doc)
}

export const addEnding = (doc: RoutineBlockDoc, kind: RoutineTerminalKind): RoutineBlockDoc => {
  const next = copy(doc)
  const target = createEndingTarget(next, kind)
  if (target.kind === 'ending' && target.ending) next.unreferencedEndings.push(target.ending)
  return next
}

/** The operator notice an ending carries, as the document editor holds it. */
export type EndingNotice = NonNullable<RoutineBlockEnding['operatorNotice']>

/** The email fields a notice may reply to: a sensitive address never leaves the conversation. */
export const replyToCandidates = <T extends { type: string; sensitivity?: string }>(fields: ReadonlyArray<T>): T[] =>
  fields.filter((field) => field.type === 'email' && field.sensitivity !== 'sensitive')

/**
 * The notice the editor starts when the author creates one. With exactly one email field there is
 * only one address to reply to, so replies start going there, in plain sight in the editor. With
 * none or several the author picks; nothing chooses by a field's name. An ending that already has
 * a notice never gets one filled in.
 */
export const newEndingNotice = (fields: ReadonlyArray<{ key: string; type: string; sensitivity?: string }>): EndingNotice => {
  const emailFields = replyToCandidates(fields)
  return { subject: null, intro: null, ...(emailFields.length === 1 ? { replyToSlot: emailFields[0].key } : {}) }
}

// An ending is defined once but copied onto every branch that targets it, so an edit to one
// ending rewrites each copy.
const mapEnding = (doc: RoutineBlockDoc, terminalId: string, edit: (ending: RoutineBlockEnding) => RoutineBlockEnding): RoutineBlockDoc => {
  const next = copy(doc)
  next.unreferencedEndings = next.unreferencedEndings.map((ending) => ending.stableStepId === terminalId ? edit(ending) : ending)
  next.steps = next.steps.map((step) => ({
    ...step,
    branches: step.branches.map((branch) => branch.target.kind === 'ending' && branch.target.ending?.stableStepId === terminalId
      ? { ...branch, target: { ...branch.target, ending: edit(branch.target.ending) } }
      : branch),
  }))
  return next
}

// What operators are told when the routine ends here. `null` removes the notice: a finish then
// tells no one, and a hand-off falls back to its default notice.
export const setEndingNotice = (doc: RoutineBlockDoc, terminalId: string, notice: EndingNotice | null): RoutineBlockDoc =>
  mapEnding(doc, terminalId, (ending) => {
    if (notice) return { ...ending, operatorNotice: copy(notice) }
    const withoutNotice = { ...ending }
    delete withoutNotice.operatorNotice
    return withoutNotice
  })

export const updateEnding = (doc: RoutineBlockDoc, terminalId: string, patch: Partial<RoutineBlockEnding>): RoutineBlockDoc => {
  const next = copy(doc)
  next.unreferencedEndings = next.unreferencedEndings.map((ending) => ending.stableStepId === terminalId ? { ...ending, ...copy(patch) } : ending)
  next.steps = next.steps.map((step) => ({
    ...step,
    branches: step.branches.map((branch) => branch.target.kind === 'ending' && branch.target.ending?.stableStepId === terminalId
      ? { ...branch, target: { ...branch.target, ending: { ...branch.target.ending, ...copy(patch) } } }
      : branch),
  }))
  return next
}

const replaceSlotReferences = (segments: RoutineBlockInstructionSegment[], from: string, to: string) => segments.map((segment) =>
  segment.kind === 'slotReference' && segment.key === from ? { ...segment, key: to, source: `{{slot.${to}}}` } : segment,
)

export const renameSlot = (doc: RoutineBlockDoc, stableSlotId: string, key: string): RoutineBlockDoc => {
  const previous = doc.information.find((slot) => slot.stableSlotId === stableSlotId)
  if (!previous || !key.trim()) return copy(doc)
  const nextKey = slugifyVariableKey(key)
  const next = copy(doc)
  next.information = next.information.map((slot) => slot.stableSlotId === stableSlotId ? { ...slot, key: nextKey } : slot)
  next.steps = next.steps.map((step) => ({
    ...step,
    instruction: replaceSlotReferences(step.instruction, previous.key, nextKey),
    inputBindings: Object.fromEntries(Object.entries(step.inputBindings ?? {}).map(([input, binding]) => [input,
      binding.kind === 'variableRef' && binding.ref === previous.key
        ? { ...binding, ref: nextKey }
        : binding.kind === 'variableRefs'
          ? { ...binding, refs: binding.refs.map((ref) => ref === previous.key ? nextKey : ref) }
          : binding,
    ])),
    outputAssignments: Object.fromEntries(Object.entries(step.outputAssignments ?? {}).map(([output, assignment]) => [output, assignment === previous.key ? nextKey : assignment])),
    branches: step.branches.map((branch) => ({ ...branch, guard: renameGuardRef(branch.guard, previous.key, nextKey) })),
    ...(step.present ? { present: renameInPresent(step.present, { slot: { from: previous.key, to: nextKey } }) } : {}),
  }))
  return endingsOf(next).filter((ending) => ending.operatorNotice).reduce(
    (renamed, ending) => mapEnding(renamed, ending.stableStepId, (current) => current.operatorNotice
      ? { ...current, operatorNotice: renameNoticeSlot(current.operatorNotice, previous.key, nextKey) }
      : current),
    renameFieldInConsents(next, previous.key, nextKey),
  )
}

const renameSlotInText = (text: string | null, from: string, to: string): string | null =>
  text === null ? null : blockSegmentsToInstruction(replaceSlotReferences(instructionToBlockSegments(text), from, to))

const renameNoticeSlot = (notice: EndingNotice, from: string, to: string): EndingNotice => {
  const renamed = mapRoutineOperatorNoticeText(notice, (text) => renameSlotInText(text ?? null, from, to))
  return renamed.replyToSlot === from ? { ...renamed, replyToSlot: to } : renamed
}

const noticeReferencesSlot = (notice: EndingNotice | undefined, key: string): boolean =>
  notice?.replyToSlot === key || [notice?.subject, notice?.intro].some((text) => text
    ? instructionToBlockSegments(text).some((segment) => segment.kind === 'slotReference' && segment.key === key)
    : false)

const renameGuardRef = (guard: RoutineBlockGuard, from: string, to: string): RoutineBlockGuard => {
  if (guard.kind === 'slot_filled') return { ...guard, slotKeys: guard.slotKeys.map((key) => key === from ? to : key) }
  return guard.kind === 'field' && guard.fieldRef === from ? { ...guard, fieldRef: to } : guard
}

// Every step and ending shares one name space, because a branch target names either
// without saying which. A rename therefore checks both, and refuses rather than creating a
// collision — two rows answering to one name is the single state no view can render, and
// it is far easier to decline than to unpick afterwards.
const nameIsTaken = (doc: RoutineBlockDoc, name: string, exceptId: string): boolean =>
  doc.steps.some((step) => step.stableStepId !== exceptId && step.stableStepId === name)
  || endingsOf(doc).some((ending) => ending.stableStepId !== exceptId && ending.stableStepId === name)

const endingsOf = (doc: RoutineBlockDoc): RoutineBlockEnding[] => [
  ...doc.unreferencedEndings,
  ...doc.steps.flatMap((step) => step.branches.flatMap((branch) => branch.target.kind === 'ending' && branch.target.ending ? [branch.target.ending] : [])),
]

// Addressed by position, not by name: when two rows share a name, renaming one of them is
// the repair, so the edit has to be able to say which one.
export const renameStep = (doc: RoutineBlockDoc, stepIndex: number, name: string): RoutineBlockDoc => {
  const stableStepId = doc.steps[stepIndex]?.stableStepId
  const nextId = slugifyVariableKey(name)
  if (!stableStepId || !nextId || nextId === stableStepId) return copy(doc)
  if (nameIsTaken(doc, nextId, stableStepId)) return copy(doc)
  const isDuplicated = doc.steps.filter((step) => step.stableStepId === stableStepId).length > 1
  const next = copy(doc)
  next.steps = next.steps.map((step, index) => ({
    ...step,
    stableStepId: index === stepIndex ? nextId : step.stableStepId,
    ...(step.present && !isDuplicated ? { present: renameInPresent(step.present, { step: { from: stableStepId, to: nextId } }) } : {}),
    // A branch that named the old id follows the rename — unless the name was shared, in
    // which case it never resolved to this row and must not be silently pointed at it.
    branches: step.branches.map((branch) => isDuplicated
      ? branch
      : branch.target.kind === 'step' && branch.target.stableStepId === stableStepId
        ? { ...branch, target: { kind: 'step' as const, stableStepId: nextId } }
        : branch.target.kind === 'unresolved' && branch.target.toRef === stableStepId
          ? { ...branch, target: { kind: 'step' as const, stableStepId: nextId } }
          : branch),
  }))
  return next
}

export const renameEnding = (doc: RoutineBlockDoc, terminalId: string, name: string): RoutineBlockDoc => {
  const nextId = slugifyVariableKey(name)
  if (!nextId || nextId === terminalId) return copy(doc)
  if (!endingsOf(doc).some((ending) => ending.stableStepId === terminalId)) return copy(doc)
  if (nameIsTaken(doc, nextId, terminalId)) return copy(doc)
  const next = copy(doc)
  next.unreferencedEndings = next.unreferencedEndings.map((ending) => ending.stableStepId === terminalId ? { ...ending, stableStepId: nextId } : ending)
  next.steps = next.steps.map((step) => ({
    ...step,
    branches: step.branches.map((branch) => {
      if (branch.target.kind === 'ending' && branch.target.terminalId === terminalId) {
        const ending = branch.target.ending ? { ...branch.target.ending, stableStepId: nextId } : undefined
        return { ...branch, target: { kind: 'ending' as const, terminalId: nextId, ...(ending ? { ending } : {}) } }
      }
      if (branch.target.kind === 'unresolved' && branch.target.toRef === terminalId) {
        return { ...branch, target: { kind: 'ending' as const, terminalId: nextId } }
      }
      return branch
    }),
  }))
  return next
}

// An ending a branch still points at cannot go: removing it would leave that branch aimed
// at nothing, which is exactly the breakage the document exists to surface.
export const endingReferences = (doc: RoutineBlockDoc, terminalId: string): string[] =>
  doc.steps.flatMap((step) => step.branches.some((branch) => branch.target.kind === 'ending' && branch.target.terminalId === terminalId)
    ? [step.stableStepId]
    : [])

export const removeEnding = (doc: RoutineBlockDoc, terminalId: string): RoutineBlockDoc => {
  if (endingReferences(doc, terminalId).length > 0) return copy(doc)
  const next = copy(doc)
  next.unreferencedEndings = next.unreferencedEndings.filter((ending) => ending.stableStepId !== terminalId)
  return next
}

export const addSlot = (doc: RoutineBlockDoc): RoutineBlockDoc => {
  const next = copy(doc)
  const key = nextId('slot', next.information.map((slot) => slot.key))
  next.information.push({ stableSlotId: key, key, type: 'text', required: true, description: null, mutable: false })
  return next
}

export const updateSlot = (doc: RoutineBlockDoc, stableSlotId: string, patch: Partial<RoutineBlockSlot>): RoutineBlockDoc => ({
  ...copy(doc), information: doc.information.map((slot) => slot.stableSlotId === stableSlotId ? { ...copy(slot), ...copy(patch) } : copy(slot)),
})

// Whether a field's value may leave the conversation (#1543). Normal is the absence of the field,
// as a saved slot reads back, so a field set back to normal leaves the document as it was. A
// consent covers sensitive fields only (#1544), so a field set back to normal leaves every consent
// that covered it; marking it sensitive again leaves the choice of consent to the operator.
export const setSlotSensitivity = (doc: RoutineBlockDoc, stableSlotId: string, sensitive: boolean): RoutineBlockDoc => {
  const next: RoutineBlockDoc = {
    ...copy(doc),
    information: doc.information.map((slot) => {
      const field = copy(slot)
      if (slot.stableSlotId !== stableSlotId) return field
      delete field.sensitivity
      return sensitive ? { ...field, sensitivity: 'sensitive' as const } : field
    }),
  }
  const key = doc.information.find((slot) => slot.stableSlotId === stableSlotId)?.key
  return sensitive || key === undefined ? next : dropFieldFromConsents(next, key)
}

// The attribute a field's value is saved to when the routine ends (#1884), or none. No save target
// is the absence of the field, as a saved slot reads back, so clearing it leaves the document as it was.
export const setSlotSaveTo = (doc: RoutineBlockDoc, stableSlotId: string, saveTo: RoutineBlockSlot['saveTo'] | null): RoutineBlockDoc => ({
  ...copy(doc),
  information: doc.information.map((slot) => {
    const field = copy(slot)
    if (slot.stableSlotId !== stableSlotId) return field
    delete field.saveTo
    return saveTo ? { ...field, saveTo: { ...saveTo } } : field
  }),
})

// A place a field is named, and whether a Sets variable of the same name can stand in for the field
// there: an instruction, an input binding and a field guard read any routine variable by name, and
// a Sets row is that variable's own declaration.
interface FieldNameUse {
  reference: string
  readsAnyVariable: boolean
}

const fieldNameUses = (doc: RoutineBlockDoc, key: string): FieldNameUse[] => {
  const uses: FieldNameUse[] = []
  const record = (reference: string, readsAnyVariable: boolean) => uses.push({ reference, readsAnyVariable })
  for (const step of doc.steps) {
    if (step.instruction.some((segment) => segment.kind === 'slotReference' && segment.key === key)) record(`instruction in ${step.stableStepId}`, true)
    if (Object.values(step.inputBindings ?? {}).some((binding) => binding.kind === 'variableRef' ? binding.ref === key : binding.kind === 'variableRefs' && binding.refs.includes(key))) record(`binding in ${step.stableStepId}`, true)
    if (Object.values(step.outputAssignments ?? {}).includes(key)) record(`output in ${step.stableStepId}`, true)
    // A field guard reads any variable; a slot-filled gate waits on a field the visitor gives.
    const gatesOnField = step.branches.some((branch) => branch.guard.kind === 'slot_filled' && branch.guard.slotKeys.includes(key))
    if (gatesOnField || step.branches.some((branch) => branch.guard.kind === 'field' && branch.guard.fieldRef === key)) record(`guard in ${step.stableStepId}`, !gatesOnField)
    if (step.present?.slot === key) record(`cards in ${step.stableStepId}`, false)
  }
  const noticeEndings = new Set(endingsOf(doc).filter((ending) => noticeReferencesSlot(ending.operatorNotice, key)).map((ending) => ending.stableStepId))
  for (const endingId of noticeEndings) record(`notice in ${endingId}`, false)
  return uses
}

const isSetsVariable = (doc: RoutineBlockDoc, key: string): boolean =>
  doc.steps.some((step) => Object.values(step.outputAssignments ?? {}).includes(key))

// Every place a field is named. A consent that covers it is one of them, but never a reason to
// keep the field: removing the field takes it out of the consent (`slotRemovalBlockers`).
export const slotReferences = (doc: RoutineBlockDoc, key: string): string[] => [
  ...fieldNameUses(doc, key).map((use) => use.reference),
  ...consentsCoveringField(doc, key).map((consentKey) => `consent ${consentKey}`),
]

// The references removing a field would leave pointing at nothing, so the operator removes them
// first. A field that collides with a Sets variable of its name, as a draft saved while a Sets row
// also created a field could, goes without them: the row keeps declaring the name, so the row and
// what reads the name by it still resolve. Cards and ending notices need a field.
export const slotRemovalBlockers = (doc: RoutineBlockDoc, key: string): string[] => {
  const setsVariable = isSetsVariable(doc, key)
  return fieldNameUses(doc, key).filter((use) => !(setsVariable && use.readsAnyVariable)).map((use) => use.reference)
}

export const removeSlot = (doc: RoutineBlockDoc, stableSlotId: string): RoutineBlockDoc => {
  const next = { ...copy(doc), information: doc.information.filter((slot) => slot.stableSlotId !== stableSlotId).map(copy) }
  const key = doc.information.find((slot) => slot.stableSlotId === stableSlotId)?.key
  return key === undefined ? next : dropFieldFromConsents(next, key)
}

export const updateBindings = (doc: RoutineBlockDoc, stepId: string, state: { inputBindings?: Record<string, RoutineInputBinding>; outputAssignments?: Record<string, string>; mode?: 'typed' | 'untyped' }): RoutineBlockDoc => ({
  ...copy(doc), steps: doc.steps.map((step) => step.stableStepId === stepId ? { ...copy(step), ...copy(state) } : copy(step)),
})

// An approval's options are its decision edges: the backend requires one
// `<captureKey>.id == <optionId>` transition per option, so the document keeps a branch per
// option. Targets stay editable through the ordinary branch rows.
const approvalOptionGuard = (captureKey: string, optionId: string): RoutineBlockGuard => ({
  kind: 'field',
  provenance: 'exact',
  guardText: null,
  outcomeStatus: null,
  counterLimit: null,
  fieldRef: approvalCaptureFieldRef(captureKey),
  fieldOp: 'equals',
  fieldValue: optionId,
  fieldValues: null,
  fieldUnit: null,
})

const isApprovalOptionBranch = (branch: RoutineBlockBranch, fieldRefs: string[]) =>
  branch.guard.kind === 'field' && branch.guard.fieldOp === 'equals' && branch.guard.fieldRef !== null && branch.guard.fieldRef !== undefined && fieldRefs.includes(branch.guard.fieldRef)

const syncApprovalBranches = (doc: RoutineBlockDoc, stepId: string, previousCaptureKey?: string | null): RoutineBlockDoc => {
  const next = copy(doc)
  const step = next.steps.find((candidate) => candidate.stableStepId === stepId)
  if (!step || step.kind !== 'approval' || !step.captureKey) return next
  const captureKey = step.captureKey
  const fieldRef = approvalCaptureFieldRef(captureKey)
  const knownRefs = previousCaptureKey ? [fieldRef, approvalCaptureFieldRef(previousCaptureKey)] : [fieldRef]
  const options = step.options ?? []
  const optionIds = new Set(options.map((option) => option.id))
  const kept: RoutineBlockBranch[] = []
  const existingByOption = new Map<string, RoutineBlockBranch>()
  for (const branch of step.branches) {
    if (!isApprovalOptionBranch(branch, knownRefs)) {
      kept.push(branch)
      continue
    }
    const optionId = String(branch.guard.fieldValue ?? '')
    if (optionIds.has(optionId)) existingByOption.set(optionId, branch)
  }
  step.branches = [
    ...options.map((option) => {
      const existing = existingByOption.get(option.id)
      return existing
        ? { ...existing, guard: approvalOptionGuard(captureKey, option.id) }
        : { guard: approvalOptionGuard(captureKey, option.id), target: createEndingTarget(next, 'complete') }
    }),
    ...kept,
  ]
  return next
}

export const updateApproval = (doc: RoutineBlockDoc, stepId: string, patch: { instruction?: RoutineBlockInstructionSegment[]; captureKey?: string | null; options?: ApprovalDocOption[] }): RoutineBlockDoc => {
  const { options, ...rest } = patch
  const normalized = {
    ...copy(rest),
    ...(options ? { options: options.map((option) => ({ ...option, description: option.description ?? null })) } : {}),
  }
  const previousCaptureKey = doc.steps.find((step) => step.stableStepId === stepId)?.captureKey
  const next = { ...copy(doc), steps: doc.steps.map((step) => step.stableStepId === stepId ? { ...copy(step), ...normalized } : copy(step)) }
  return syncApprovalBranches(next, stepId, previousCaptureKey)
}

export const updateActivation = (doc: RoutineBlockDoc, patch: Partial<RoutineBlockDoc['activation']>): RoutineBlockDoc => ({ ...copy(doc), activation: { ...doc.activation, ...copy(patch) } })

// The block starts empty when exposure is first switched on, and switching it off keeps the
// name: a tool name is frozen once the agent is published with it, so clearing it here would
// only turn the next publish into a refused rename.
export const updateExposure = (doc: RoutineBlockDoc, patch: Partial<NonNullable<RoutineBlockDoc['exposure']>>): RoutineBlockDoc => ({
  ...copy(doc),
  exposure: { enabled: false, toolName: '', description: '', ...copy(doc.exposure ?? {}), ...copy(patch) },
})

// Convert a step in place. A kind owns its catalog reference and its decision fields, so
// switching kinds clears the ones the new kind cannot carry — leaving them behind would save
// fields the validator rejects. The instruction and any branch the author wrote are theirs,
// not the kind's, so both survive the change.
export const changeStepKind = (doc: RoutineBlockDoc, stepId: string, kind: RoutineStepKind): RoutineBlockDoc => {
  const next = copy(doc)
  const step = next.steps.find((candidate) => candidate.stableStepId === stepId)
  if (!step || step.kind === kind) return next

  const wasApproval = step.kind === 'approval'
  const previousCaptureKey = step.captureKey ?? null

  step.kind = kind
  // Only a chat step shows results as cards (#1763).
  if (kind !== 'chat') delete step.present
  step.toolRef = kind === 'tool' ? step.toolRef ?? '' : null
  step.actionType = kind === 'action' ? step.actionType ?? '' : null

  if (kind === 'approval') {
    // Seed a usable decision so the step is savable without the author hunting for the
    // fields a decision needs.
    step.captureKey = step.captureKey?.trim() ? step.captureKey : 'decision'
    if (!step.options || step.options.length === 0) {
      step.options = [
        { id: 'approve', label: 'Approve', description: null },
        { id: 'decline', label: 'Decline', description: null },
      ]
    }
    return syncApprovalBranches(next, stepId)
  }

  step.captureKey = null
  step.options = undefined
  if (wasApproval && previousCaptureKey) {
    // The option edges guard on `<captureKey>.id`, which no step captures any more.
    const staleRefs = [approvalCaptureFieldRef(previousCaptureKey)]
    step.branches = step.branches.filter((branch) => !isApprovalOptionBranch(branch, staleRefs))
  }
  return next
}

export const updateStep = (doc: RoutineBlockDoc, stepId: string, patch: Partial<RoutineBlockStep>): RoutineBlockDoc => ({
  ...copy(doc), steps: doc.steps.map((step) => step.stableStepId === stepId ? { ...copy(step), ...copy(patch) } : copy(step)),
})
