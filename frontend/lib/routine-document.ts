import { formatConditionLabel, formatSlotFilledLabel, instructionToBlockSegments, type ProseParagraph, type RoutineBlockBranch, type RoutineBlockEnding, type RoutineBlockGuard, type RoutineBlockInstructionSegment, type RoutineInputBinding } from '@/lib/routine-prose'

import { mapRoutineOperatorNoticeText, ROUTINE_DEFINITION_LIMITS } from '@radioso/routine-definition'
import type { RoutineDefinitionDraft, RoutineValidationDiagnostic } from '@/lib/api-types'
import { contextVariableLabel } from '@/lib/routine-context-variables'

const TARGET_MESSAGE_LIMIT = 40

// A default edge into the very next step says only what the numbering already says, so the
// document does not render it. A default edge to an ending, a jump to a step further along,
// and every conditional edge all carry information and still render.
export function branchIsImplicitFallThrough(branch: Pick<RoutineBlockBranch, 'guard' | 'target'>, nextStepId: string | null): boolean {
  return branch.guard.kind === 'default'
    && branch.target.kind === 'step'
    && nextStepId !== null
    && branch.target.stableStepId === nextStepId
}

export function documentTextToSegments(text: string): RoutineBlockInstructionSegment[] {
  return instructionToBlockSegments(text)
}

// A step instruction is stored as one string, and the editor writes it as prose paragraphs.
// A return the author pressed is a newline in that string, so both directions have to carry
// it: opening splits the stored text into a paragraph per line, and reading joins the lines
// back with the newline between them. Dropping either half loses every line but the first.
export function instructionToProseParagraphs(segments: RoutineBlockInstructionSegment[]): ProseParagraph[] {
  const paragraphs: ProseParagraph[] = [{ segments: [] }]
  const currentSegments = () => paragraphs[paragraphs.length - 1].segments
  for (const segment of segments) {
    if (segment.kind === 'slotReference') {
      currentSegments().push({ kind: 'chip', chipKind: 'variable', refId: segment.key, label: segment.key })
      continue
    }
    if (segment.kind === 'contextReference') {
      currentSegments().push({ kind: 'chip', chipKind: 'context', refId: segment.key, label: contextVariableLabel(segment.key) })
      continue
    }
    const lines = segment.text.split('\n')
    lines.forEach((line, index) => {
      if (index > 0) paragraphs.push({ segments: [] })
      if (line) currentSegments().push({ kind: 'text', text: line })
    })
  }
  return paragraphs.map((paragraph) => paragraph.segments.length > 0 ? paragraph : { segments: [{ kind: 'text', text: '' }] })
}

// A step instruction persists as text plus `{{slot.<key>}}` and `{{context.<name>}}`
// references only (RoutineBlockInstructionSegment) — a skill is called by a tool step, not by
// step text. A `variable` chip carries a slot the routine has declared and a `context` chip a
// context variable the agent has, so only those kinds become references here; any other chip
// kind (a skill, handoff, decision, condition, or end chip — e.g. arriving via paste) writes
// back as the text its author typed (`#skill`, `@handoff`) instead of silently turning into
// an undeclared slot reference.
export function proseParagraphsToInstruction(paragraphs: ProseParagraph[]): RoutineBlockInstructionSegment[] {
  const instruction = paragraphs.flatMap((paragraph, index): RoutineBlockInstructionSegment[] => [
    ...(index > 0 ? [{ kind: 'text' as const, text: '\n' }] : []),
    ...paragraph.segments.map((segment): RoutineBlockInstructionSegment => {
      if (segment.kind === 'text') return segment
      if (segment.chipKind === 'variable') return { kind: 'slotReference', key: segment.refId, source: `{{slot.${segment.refId}}}` }
      if (segment.chipKind === 'context') return { kind: 'contextReference', key: segment.refId, source: `{{context.${segment.refId}}}` }
      return { kind: 'text', text: `${segment.chipKind === 'skill' ? '#' : '@'}${segment.refId}` }
    }),
  ])
  return instruction.length > 0 ? instruction : [{ kind: 'text', text: '' }]
}

export function formatBranchTargetLabel(ending: Pick<RoutineBlockEnding, 'kind' | 'instruction' | 'stableStepId'>): string {
  const kind = ending.kind === 'complete' ? 'Finish' : 'Hand off'
  // A fresh ending has no message yet; its stable id would only leak an internal name.
  if (!ending.instruction) return `${kind} (no message yet)`
  const message = ending.instruction
  const truncatedMessage = message.length > TARGET_MESSAGE_LIMIT ? `${message.slice(0, TARGET_MESSAGE_LIMIT - 1)}…` : message
  return `${kind}: ${truncatedMessage}`
}

/**
 * How a branch's decision is named wherever a routine is shown. Its sibling below says
 * what the condition is; together they are the whole wording of a branch, so they live
 * together and the Document view and the Map cannot drift into two vocabularies.
 *
 * A `default` guard states no condition, so it reads as the plain onward path.
 */
export function branchDecisionLabel(guardKind: RoutineBlockGuard['kind']): string {
  if (guardKind === 'llm') return 'AI decides'
  if (guardKind === 'default') return 'Continue'
  return 'Rule'
}

export function guardToSentence(guard: Pick<RoutineBlockGuard, 'kind' | 'guardText' | 'outcomeStatus' | 'counterLimit' | 'fieldRef' | 'fieldOp' | 'fieldValue' | 'fieldValues' | 'fieldUnit'> & { slotKeys?: string[] }, slotNames: Map<string, string>): string {
  switch (guard.kind) {
    case 'llm':
      return guard.guardText ?? 'AI decides'
    case 'default':
      return 'otherwise'
    case 'slot_filled':
      return formatSlotFilledLabel(guard.slotKeys ?? [], slotNames)
    case 'outcome':
      return `when the skill reports ${guard.outcomeStatus ?? guard.guardText ?? 'unknown'}`
    case 'counter':
      return `after ${guard.counterLimit ?? 0} repeats`
    case 'field': {
      if (!guard.fieldRef) return 'choose a rule…'
      const fieldRef = guard.fieldRef
      return formatConditionLabel(
        slotNames.get(fieldRef) ?? fieldRef,
        guard.fieldOp ?? 'equals',
        guard.fieldValue ?? null,
        guard.fieldValues ?? null,
        guard.fieldUnit ?? null,
      )
    }
  }
}

const bindingValue = (binding: RoutineInputBinding): string => {
  if (binding.kind === 'literal') return String(binding.value)
  if (binding.kind === 'contextVariableRef') return `context.${binding.contextVariable}`
  if (binding.kind === 'variableRefs') return binding.refs.join(' + ')
  return binding.ref
}

export function formatBindingLine(
  inputBindings: Record<string, RoutineInputBinding> | undefined,
  outputAssignments: Record<string, string> | undefined,
): string | null {
  const inputs = Object.entries(inputBindings ?? {}).map(([key, binding]) => `${key} = ${bindingValue(binding)}`)
  const outputs = Object.entries(outputAssignments ?? {}).map(([key, value]) => `${key} = ${value}`)
  if (inputs.length === 0 && outputs.length === 0) return null
  return `uses ${inputs.length > 0 ? inputs.join(', ') : 'nothing'} → sets ${outputs.length > 0 ? outputs.join(', ') : 'nothing'}`
}

// The field an input switched to variable mode starts bound to. A sensitive field's value reaches
// a skill only when its author binds it on purpose (#1543), so the default skips sensitive fields
// and binds nothing when no other field exists.
export function defaultVariableBindingRef(availableVariables: readonly string[], sensitiveVariables: readonly string[]): string {
  const sensitive = new Set(sensitiveVariables)
  return availableVariables.find((variable) => !sensitive.has(variable)) ?? ''
}

// The fields an input switched to joining several fields starts with (#1821): the first two that
// are not sensitive, for the same reason as above. Fewer when fewer exist, and then the picker does
// not offer joining, since a joined binding needs two.
export function defaultJoinedBindingRefs(availableVariables: readonly string[], sensitiveVariables: readonly string[]): string[] {
  const sensitive = new Set(sensitiveVariables)
  return availableVariables.filter((variable) => !sensitive.has(variable)).slice(0, 2)
}

/**
 * Checks or unchecks one variable of a joined binding (#1821). A checked variable goes last and
 * the others keep their places, so an order the author wrote (`@region @style`) survives an edit;
 * unchecking and checking again is how a variable moves to the end.
 */
export function toggleJoinedBindingRef(refs: readonly string[], variable: string, checked: boolean): string[] {
  const others = refs.filter((ref) => ref !== variable)
  return checked ? [...others, variable] : others
}

/**
 * Whether a variable's checkbox in a joined binding is locked (#1821). A joined binding holds two
 * variables up to the schema's limit, so the last two stay checked until a third replaces one, and
 * no more can be checked at the limit; one variable alone is a single-variable binding instead.
 */
export function joinedBindingRefLocked(refs: readonly string[], variable: string): boolean {
  return refs.includes(variable) ? refs.length <= 2 : refs.length >= ROUTINE_DEFINITION_LIMITS.joinedSlotRefs
}

// The editing schema accepts empty strings for content still being written (an unnamed
// ending message, an untyped AI condition), but the persistence schema requires present
// text to be non-empty. Saving therefore translates "still empty" back to "absent" so a
// half-finished row never turns into a rejected request.
const emptyToNull = (value: string | null | undefined): string | null => {
  const trimmed = value?.trim()
  return trimmed ? trimmed : null
}

export function sanitizeDraftContentForSave(draft: RoutineDefinitionDraft): RoutineDefinitionDraft {
  return {
    ...draft,
    slots: draft.slots.map((slot) => ({ ...slot, description: emptyToNull(slot.description) })),
    steps: draft.steps.map((step) => ({
      ...step,
      toolRef: emptyToNull(step.toolRef),
      actionType: emptyToNull(step.actionType),
      captureKey: emptyToNull(step.captureKey),
      ...(step.options ? { options: step.options.map((option) => ({ ...option, description: emptyToNull(option.description) })) } : {}),
    })),
    transitions: draft.transitions.map((transition) => ({
      ...transition,
      guardText: emptyToNull(transition.guardText),
      outcomeStatus: emptyToNull(transition.outcomeStatus),
      fieldValue: typeof transition.fieldValue === 'string' ? emptyToNull(transition.fieldValue) : transition.fieldValue ?? null,
      fieldValues: transition.fieldValues && transition.fieldValues.length > 0 ? transition.fieldValues : null,
    })),
    terminals: draft.terminals.map((terminal) => ({
      ...terminal,
      instruction: emptyToNull(terminal.instruction),
      ...(terminal.operatorNotice
        ? { operatorNotice: mapRoutineOperatorNoticeText(terminal.operatorNotice, emptyToNull) }
        : {}),
    })),
  }
}

// Validator diagnostics arrive phrased for the graph ("structured guard missing
// parameter: field guard from \"step_3\"…"). Anchored to its row, a diagnostic no longer
// needs to name its location, so the typed code maps to a plain sentence; codes without a
// mapping fall back to the validator's own message rather than hiding.
const DOCUMENT_DIAGNOSTIC_COPY: Partial<Record<RoutineValidationDiagnostic['code'], string>> = {
  structured_guard_missing_parameter: 'This rule needs a variable and a comparison.',
  slot_filled_guard_waits_for_nothing: 'This rule waits for fields, but this step collects no required field.',
  field_guard_unknown_reference: 'This rule points at information the routine does not collect.',
  field_guard_incompatible_type: "This rule's comparison does not fit the variable's type.",
  unreachable_step: 'Nothing leads to this step.',
  dangling_step_reference: 'This points at a step that no longer exists.',
  unbounded_back_edge: 'This jump back needs a repeat limit.',
  declared_unused_slot: 'This information is collected but never used.',
  referenced_undeclared_slot: 'This step uses information the routine does not collect.',
  unknown_skill: 'This skill is not available to the agent.',
  operator_notice_skill_unavailable: 'This notify skill is not available to the agent. Pick another or send with the default.',
  operator_notice_reply_to_slot_invalid: 'Replies can only go to an email field. Pick one or choose No reply-to.',
  outcome_guard_on_non_tool_step: 'An outcome rule only works after a skill step.',
  present_step_not_chat: 'Only a message step can show results as cards.',
  present_source_not_earlier_tool: 'Show cards from a skill step that comes before this one.',
  present_source_unreachable: 'A step that waits for the visitor sits between this step and its skill step.',
  present_slot_not_item: 'A pick can only fill an item field.',
  present_selection_mismatch: 'Choose the item field the pick fills, or show the cards without a pick.',
  item_slot_without_presenting_step: 'No step fills this item field. Pick it in a step that shows cards.',
  referenced_variable_not_guaranteed: 'This can run before the skill step that sets this value.',
  referenced_list_variable: 'A list cannot go into step text. Show it as cards or check it in a rule.',
}

export function documentDiagnosticText(diagnostic: RoutineValidationDiagnostic): string {
  return DOCUMENT_DIAGNOSTIC_COPY[diagnostic.code] ?? diagnostic.message
}
