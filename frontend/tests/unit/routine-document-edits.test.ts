import { describe, expect, it } from 'vitest'

import {
  addBranch,
  addEnding,
  addSlot,
  addStep,
  changeBranchGuardKind,
  changeStepKind,
  createEndingForBranch,
  insertStep,
  moveStep,
  newEndingNotice,
  nextApprovalOptionId,
  referenceEnding,
  removeBranch,
  removeEnding,
  removeStep,
  renameEnding,
  renameSlot,
  renameStep,
  replaceInstruction,
  setEndingNotice,
  removeSlot,
  setSlotSaveTo,
  setSlotSensitivity,
  slotReferences,
  slotRemovalBlockers,
  targetBranchAtStep,
  updateApproval,
  updateBindings,
  updateBranch,
  updateBranchGuard,
  updateEnding,
  updateExposure,
  updateSlot,
  updateStep,
} from '@/lib/routine-document-edits'
import { routineToForm } from '@/lib/routine-form'
import { draftFromBlockDoc, routineToBlockDoc, type RoutineBlockBranch, type RoutineBlockDoc } from '@/lib/routine-prose'
import type { RoutineDefinition, RoutineDefinitionDraft } from '@/lib/api'

const source = () => {
  const result = routineToBlockDoc({
    name: 'Account recovery',
    activation: { triggerDescription: 'A customer cannot access their account', priority: 0 },
    slots: [{ stableSlotId: 'email', key: 'email', type: 'email', required: true, description: 'Customer email', ordinal: 0 }],
    steps: [{ stableStepId: 'ask_email', kind: 'chat', instruction: 'Ask for {{slot.email}}.', toolRef: null, actionType: null, ordinal: 0, metadata: {} }],
    transitions: [],
    terminals: [{ stableStepId: 'complete', kind: 'complete', instruction: 'All set.', ordinal: 0 }],
  })
  if (!result.ok) throw new Error(result.diagnostics.map((item) => item.message).join(', '))
  return result.doc
}

const pristineSeed = () => {
  const result = routineToBlockDoc({
    name: '',
    activation: { triggerDescription: '', priority: 0 },
    slots: [],
    steps: [{ stableStepId: 'step_1', kind: 'chat', instruction: '', toolRef: null, actionType: null, ordinal: 0, metadata: {} }],
    transitions: [],
    terminals: [{ stableStepId: 'complete', kind: 'complete', instruction: '', ordinal: 0 }],
  })
  if (!result.ok) throw new Error(result.diagnostics.map((item) => item.message).join(', '))
  return result.doc
}

describe('routine document edits', () => {
  describe('implicit sequential flow', () => {
    const transitionTargets = (doc: RoutineBlockDoc) =>
      draftFromBlockDoc(doc).transitions.map((transition) => `${transition.fromStep}->${transition.toRef}:${transition.guardKind}`)
    const branchTarget = (branch: RoutineBlockBranch) =>
      branch.target.kind === 'step' ? branch.target.stableStepId : branch.target.kind === 'ending' ? branch.target.terminalId : branch.target.toRef

    it('materializes a complete path when the first document step replaces the blank seed', () => {
      const edited = addStep(pristineSeed(), 'chat')

      expect(transitionTargets(edited)).toEqual(['step_2->complete:default'])
    })

    it('replaces the real one-step seed while retaining its hidden completion edge', () => {
      const result = routineToBlockDoc({
        name: '',
        activation: { triggerDescription: '', priority: 0 },
        slots: [],
        steps: [{ stableStepId: 'step_1', kind: 'chat', instruction: '', toolRef: null, actionType: null, ordinal: 0, metadata: {} }],
        transitions: [{ fromStep: 'step_1', toRef: 'complete', guardKind: 'default', guardText: null, outcomeStatus: null, counterLimit: null, fieldRef: null, fieldOp: null, fieldValue: null, fieldValues: null, fieldUnit: null, ordinal: 0 }],
        terminals: [{ stableStepId: 'complete', kind: 'complete', instruction: '', ordinal: 0 }],
      })
      if (!result.ok) throw new Error(result.diagnostics.map((item) => item.message).join(', '))

      const edited = addStep(result.doc, 'chat')

      expect(edited.steps.map((step) => step.stableStepId)).toEqual(['step_2'])
      expect(transitionTargets(edited)).toEqual(['step_2->complete:default'])
    })

    it('rewires the hidden default chain when inserting and reordering a step', () => {
      const first = addStep(pristineSeed(), 'chat')
      const inserted = insertStep(first, 'step_2', 'chat')
      const appended = addStep(inserted, 'chat')
      const reordered = moveStep(appended, 'step_1', -1)

      expect(transitionTargets(inserted)).toEqual([
        'step_2->step_1:default',
        'step_1->complete:default',
      ])
      expect(transitionTargets(appended)).toEqual([
        'step_2->step_1:default',
        'step_1->step_3:default',
        'step_3->complete:default',
      ])
      expect(transitionTargets(reordered)).toEqual([
        'step_1->step_2:default',
        'step_2->step_3:default',
        'step_3->complete:default',
      ])
    })

    it('does not rewrite an explicit default jump or conditional branch while reordering', () => {
      const first = addStep(pristineSeed(), 'chat')
      const withSecond = addStep(first, 'chat')
      const withExplicitJump = addBranch(withSecond, 'step_1', 'default')
      const withConditional = targetBranchAtStep(addBranch(withExplicitJump, 'step_2', 'llm'), 'step_2', 1, 'step_1')

      const reordered = moveStep(withConditional, 'step_2', -1)
      const firstStep = reordered.steps.find((step) => step.stableStepId === 'step_1')!
      const secondStep = reordered.steps.find((step) => step.stableStepId === 'step_2')!

      expect(firstStep.branches.map((branch) => `${branch.guard.kind}:${branchTarget(branch)}`)).toEqual([
        'default:complete',
        'default:complete_1',
      ])
      expect(secondStep.branches.map((branch) => `${branch.guard.kind}:${branchTarget(branch)}`)).toEqual([
        'default:step_1',
        'llm:step_1',
      ])
    })

    it('appends a step after the last one, taking over its ending rather than an earlier branch’s', () => {
      // A product finder: a search whose "nothing found" rule finishes early, then a step that
      // shows the results and finishes with a confirmation.
      const result = routineToBlockDoc({
        name: 'Product finder',
        activation: { triggerDescription: 'The visitor looks for a product', priority: 0 },
        slots: [{ stableSlotId: 'query', key: 'query', type: 'text', required: true, description: null, ordinal: 0 }],
        steps: [
          { stableStepId: 'step_1', kind: 'chat', instruction: 'Ask what they want {{slot.query}}.', toolRef: null, actionType: null, ordinal: 0, metadata: {} },
          { stableStepId: 'step_2', kind: 'tool', instruction: 'Search.', toolRef: 'search_products', actionType: null, ordinal: 1, metadata: { outputAssignments: { products: 'found_products' } } },
          { stableStepId: 'step_3', kind: 'chat', instruction: 'Show the products.', toolRef: null, actionType: null, ordinal: 2, metadata: {} },
        ],
        transitions: [
          { fromStep: 'step_1', toRef: 'step_2', guardKind: 'default', guardText: null, ordinal: 0 },
          { fromStep: 'step_2', toRef: 'no_products', guardKind: 'field', guardText: null, fieldRef: 'found_products', fieldOp: 'is_absent', ordinal: 1 },
          { fromStep: 'step_2', toRef: 'step_3', guardKind: 'default', guardText: null, ordinal: 2 },
          { fromStep: 'step_3', toRef: 'confirm', guardKind: 'default', guardText: null, ordinal: 3 },
        ],
        terminals: [
          { stableStepId: 'no_products', kind: 'complete', instruction: 'Suggest a different search.', ordinal: 0 },
          { stableStepId: 'confirm', kind: 'complete', instruction: 'Confirm completion.', ordinal: 1 },
        ],
      })
      if (!result.ok) throw new Error(result.diagnostics.map((item) => item.message).join(', '))

      const appended = addStep(result.doc, 'chat')

      expect(transitionTargets(appended)).toEqual([
        'step_1->step_2:default',
        'step_2->no_products:field',
        'step_2->step_3:default',
        'step_3->step_4:default',
        'step_4->confirm:default',
      ])
      expect(draftFromBlockDoc(appended).terminals.map((terminal) => terminal.stableStepId)).toEqual(['no_products', 'confirm'])
    })

    // A search whose "nothing found" rule finishes early, then two steps, then an authored finish.
    const finder = () => {
      const result = routineToBlockDoc({
        name: 'Product finder',
        activation: { triggerDescription: 'The visitor looks for a product', priority: 0 },
        slots: [{ stableSlotId: 'query', key: 'query', type: 'text', required: true, description: null, ordinal: 0 }],
        steps: [
          { stableStepId: 'step_1', kind: 'chat', instruction: 'Ask what they want {{slot.query}}.', toolRef: null, actionType: null, ordinal: 0, metadata: {} },
          { stableStepId: 'step_2', kind: 'tool', instruction: 'Search.', toolRef: 'search_products', actionType: null, ordinal: 1, metadata: { outputAssignments: { products: 'found_products' } } },
          { stableStepId: 'step_3', kind: 'chat', instruction: 'Show the products.', toolRef: null, actionType: null, ordinal: 2, metadata: {} },
          { stableStepId: 'step_4', kind: 'chat', instruction: 'Ask which one they like.', toolRef: null, actionType: null, ordinal: 3, metadata: {} },
        ],
        transitions: [
          { fromStep: 'step_1', toRef: 'step_2', guardKind: 'default', guardText: null, ordinal: 0 },
          { fromStep: 'step_2', toRef: 'no_products', guardKind: 'field', guardText: null, fieldRef: 'found_products', fieldOp: 'is_absent', ordinal: 1 },
          { fromStep: 'step_2', toRef: 'step_3', guardKind: 'default', guardText: null, ordinal: 2 },
          { fromStep: 'step_3', toRef: 'step_4', guardKind: 'default', guardText: null, ordinal: 3 },
          { fromStep: 'step_4', toRef: 'confirm', guardKind: 'default', guardText: null, ordinal: 4 },
        ],
        terminals: [
          { stableStepId: 'no_products', kind: 'complete', instruction: 'Suggest a different search.', ordinal: 0 },
          { stableStepId: 'confirm', kind: 'handoff', instruction: 'Tell them a specialist will follow up on the product.', ordinal: 1 },
        ],
      })
      if (!result.ok) throw new Error(result.diagnostics.map((item) => item.message).join(', '))
      return result.doc
    }

    it('removes the last step before a finish, the step before it continuing to that same finish', () => {
      const removed = removeStep(finder(), 'step_4')

      expect(transitionTargets(removed)).toEqual([
        'step_1->step_2:default',
        'step_2->no_products:field',
        'step_2->step_3:default',
        'step_3->confirm:default',
      ])
      expect(draftFromBlockDoc(removed).terminals).toEqual(draftFromBlockDoc(finder()).terminals)
    })

    it('removes a middle step, the step before it continuing to the step after', () => {
      const removed = removeStep(finder(), 'step_3')

      expect(transitionTargets(removed)).toEqual([
        'step_1->step_2:default',
        'step_2->no_products:field',
        'step_2->step_4:default',
        'step_4->confirm:default',
      ])
      expect(draftFromBlockDoc(removed).terminals).toEqual(draftFromBlockDoc(finder()).terminals)
    })

    it('keeps the finish of a removed step nothing else reaches', () => {
      const single = removeStep(removeStep(removeStep(finder(), 'step_4'), 'step_3'), 'step_2')
      const removed = removeStep(single, 'step_1')

      expect(draftFromBlockDoc(removed).terminals.map((terminal) => [terminal.stableStepId, terminal.kind, terminal.instruction])).toEqual(
        expect.arrayContaining([['confirm', 'handoff', 'Tell them a specialist will follow up on the product.']]),
      )
    })
  })

  describe('renaming the names the compiler uses', () => {
    it('renames a step and moves every branch that pointed at it', () => {
      const withBranch = targetBranchAtStep(addBranch(source(), 'ask_email', 'llm'), 'ask_email', 0, 'ask_email')

      const edited = renameStep(withBranch, 0, 'collect_email')

      expect(edited.steps[0]?.stableStepId).toBe('collect_email')
      expect(edited.steps[0]?.branches[0]?.target).toEqual({ kind: 'step', stableStepId: 'collect_email' })
    })

    it('refuses a rename that would make two steps answer to one name', () => {
      const twoSteps = addStep(source(), 'chat')
      // Two rows answering to one name make every branch to it ambiguous, so the rename is
      // refused rather than allowed and then unpicked.
      expect(renameStep(twoSteps, 1, 'ask_email')).toEqual(twoSteps)
    })

    it('refuses a step name already taken by an ending', () => {
      const doc = source()
      const endingId = doc.unreferencedEndings[0]?.stableStepId ?? 'complete'

      expect(renameStep(doc, 0, endingId)).toEqual(doc)
    })

    it('renames an ending and follows it from every branch that targets it', () => {
      const branched = createEndingForBranch(addBranch(source(), 'ask_email', 'llm'), 'ask_email', 0, 'complete')
      const target = branched.steps[0]?.branches[0]?.target
      if (target?.kind !== 'ending') throw new Error('expected an ending target')

      const edited = renameEnding(branched, target.terminalId, 'wrapped_up')

      const renamed = edited.steps[0]?.branches[0]?.target
      expect(renamed).toMatchObject({ kind: 'ending', terminalId: 'wrapped_up' })
    })

    it('removes an ending nothing points at', () => {
      const doc = addEnding(source(), 'handoff')
      const added = doc.unreferencedEndings.at(-1)!.stableStepId

      const edited = removeEnding(doc, added)

      expect(edited.unreferencedEndings.map((ending) => ending.stableStepId)).not.toContain(added)
    })

    it('keeps an ending a branch still needs', () => {
      const branched = createEndingForBranch(addBranch(source(), 'ask_email', 'llm'), 'ask_email', 0, 'complete')
      const target = branched.steps[0]?.branches[0]?.target
      if (target?.kind !== 'ending') throw new Error('expected an ending target')

      // Removing it would leave the branch pointing nowhere, which is the state the reader
      // has to warn about — so the edit declines instead of creating one.
      expect(removeEnding(branched, target.terminalId)).toEqual(branched)
    })
  })

  describe('changing a step kind', () => {
    it('turns a chat step into a tool step awaiting a skill', () => {
      const edited = changeStepKind(source(), 'ask_email', 'tool')
      const step = edited.steps.find((candidate) => candidate.stableStepId === 'ask_email')

      expect(step).toMatchObject({ kind: 'tool', toolRef: '' })
      // The instruction is the author's writing, not a property of the kind, so it survives.
      expect(step?.instruction).toEqual(source().steps[0]?.instruction)
    })

    it('turns a chat step into an action step awaiting an action type', () => {
      const step = changeStepKind(source(), 'ask_email', 'action').steps[0]

      expect(step).toMatchObject({ kind: 'action', actionType: '' })
      expect(step?.toolRef ?? null).toBeNull()
    })

    it('drops the previous kind\'s catalog reference when switching between them', () => {
      const asTool = changeStepKind(source(), 'ask_email', 'tool')
      const withRef = updateStep(asTool, 'ask_email', { toolRef: 'lookup_account' })

      const asAction = changeStepKind(withRef, 'ask_email', 'action')

      // A tool reference means nothing to an action step; leaving it would save a field the
      // kind cannot use and the validator rejects.
      expect(asAction.steps[0]?.toolRef ?? null).toBeNull()
      expect(asAction.steps[0]).toMatchObject({ kind: 'action', actionType: '' })
    })

    it('seeds a usable decision when a step becomes an approval', () => {
      const edited = changeStepKind(source(), 'ask_email', 'approval')
      const step = edited.steps[0]

      expect(step?.kind).toBe('approval')
      expect(step?.captureKey).toBe('decision')
      expect(step?.options?.map((option) => option.label)).toEqual(['Approve', 'Decline'])
      // Each option is a decision edge, so the branches the backend requires exist already.
      expect(step?.branches).toHaveLength(2)
    })

    it('removes the synthesized decision edges when a step stops being an approval', () => {
      const approval = changeStepKind(source(), 'ask_email', 'approval')
      expect(approval.steps[0]?.branches).toHaveLength(2)

      const backToChat = changeStepKind(approval, 'ask_email', 'chat')

      // Those branches guard on `<captureKey>.id`, which no longer exists once the step is
      // not an approval; keeping them would fail validation with an unknown reference.
      expect(backToChat.steps[0]?.branches).toHaveLength(0)
      expect(backToChat.steps[0]?.captureKey ?? null).toBeNull()
      expect(backToChat.steps[0]?.options ?? null).toBeNull()
    })

    it('keeps a branch the author wrote when the kind changes', () => {
      const branched = addBranch(source(), 'ask_email', 'llm')
      expect(branched.steps[0]?.branches).toHaveLength(1)

      const edited = changeStepKind(branched, 'ask_email', 'tool')

      expect(edited.steps[0]?.branches).toHaveLength(1)
    })

    it('leaves the document alone for an unknown step', () => {
      const doc = source()
      expect(changeStepKind(doc, 'missing_step', 'tool')).toEqual(doc)
    })

    it('still compiles to a saveable draft after a kind change', () => {
      const edited = changeStepKind(source(), 'ask_email', 'approval')

      const draft = draftFromBlockDoc(edited)

      expect(draft.steps[0]).toMatchObject({ kind: 'approval', captureKey: 'decision' })
    })
  })

  it('replaces a pristine seed step when adding a step', () => {
    const edited = addStep(pristineSeed(), 'approval')

    expect(edited.steps).toHaveLength(1)
    expect(edited.steps[0].kind).toBe('approval')
  })

  it('appends when the single seed step has instruction text', () => {
    const edited = replaceInstruction(pristineSeed(), 'step_1', [{ kind: 'text', text: 'Ask for the account email.' }])
    const withStep = addStep(edited, 'approval')

    expect(withStep.steps).toHaveLength(2)
  })

  it('appends when the pristine seed step has a branch', () => {
    const withBranch = addBranch(pristineSeed(), 'step_1')
    const withStep = addStep(withBranch, 'approval')

    expect(withStep.steps).toHaveLength(2)
  })

  it('appends on the second consecutive add from a pristine seed', () => {
    const withSteps = addStep(addStep(pristineSeed(), 'chat'), 'chat')

    expect(withSteps.steps).toHaveLength(2)
  })

  it('adds, removes, and reorders steps without mutating the source', () => {
    const original = source()
    const withSteps = addStep(addStep(original, 'chat'), 'approval')
    expect(withSteps.steps.map((step) => step.kind)).toEqual(['chat', 'chat', 'approval'])
    const moved = moveStep(withSteps, withSteps.steps[2].stableStepId, -1)
    expect(moved.steps.map((step) => step.kind)).toEqual(['chat', 'approval', 'chat'])
    expect(removeStep(moved, moved.steps[1].stableStepId).steps).toHaveLength(2)
    expect(original.steps).toHaveLength(1)
  })

  it('adds, edits, targets, and removes branches as typed document data', () => {
    const branched = addBranch(source(), 'ask_email', 'field')
    const edited = updateBranchGuard(branched, 'ask_email', 0, { fieldRef: 'email', fieldOp: 'is_present' })
    const withTarget = targetBranchAtStep(addStep(edited, 'chat'), 'ask_email', 0, 'step_1')
    expect(withTarget.steps[0].branches[0]).toMatchObject({
      guard: { kind: 'field', fieldRef: 'email', fieldOp: 'is_present' },
      target: { kind: 'step', stableStepId: 'step_1' },
    })
    expect(removeBranch(withTarget, 'ask_email', 0).steps[0].branches).toEqual([])
    expect(changeBranchGuardKind(branched, 'ask_email', 0, 'llm').steps[0].branches[0].guard.kind).toBe('llm')
  })

  it('creates and references endings while preserving a single definition', () => {
    const withEnding = addEnding(source(), 'handoff')
    const handoff = withEnding.unreferencedEndings.find((ending) => ending.kind === 'handoff')!
    const branched = addBranch(withEnding, 'ask_email')
    const referenced = referenceEnding(branched, 'ask_email', 0, handoff.stableStepId)
    // The branch embeds its own copy of the definition so later edits to other branches
    // can never orphan it; emission still deduplicates to a single terminal.
    expect(referenced.steps[0].branches[0].target).toMatchObject({ kind: 'ending', terminalId: handoff.stableStepId, ending: { kind: 'handoff' } })
    const projected = draftFromBlockDoc(referenced)
    expect(projected.terminals.filter((ending) => ending.stableStepId === handoff.stableStepId)).toHaveLength(1)
  })

  it('renames slots through instructions, bindings, and guards', () => {
    const withBranch = updateBranchGuard(addBranch(source(), 'ask_email', 'slot_filled'), 'ask_email', 0, { slotKeys: ['email'] })
    const withBindings = updateBindings(withBranch, 'ask_email', {
      inputBindings: { recipient: { kind: 'variableRef', ref: 'email' } },
      outputAssignments: { normalized_email: 'email' },
    })
    const renamed = renameSlot(withBindings, 'email', 'Customer email')
    expect(renamed.information[0].stableSlotId).toBe('email')
    expect(renamed.information[0].key).toBe('customer_email')
    expect(renamed.steps[0].instruction).toContainEqual({ kind: 'slotReference', key: 'customer_email', source: '{{slot.customer_email}}' })
    expect(renamed.steps[0].inputBindings?.recipient).toEqual({ kind: 'variableRef', ref: 'customer_email' })
    expect(renamed.steps[0].branches[0].guard).toMatchObject({ slotKeys: ['customer_email'] })
    expect(slotReferences(renamed, 'customer_email')).toEqual(expect.arrayContaining(['instruction in ask_email', 'binding in ask_email', 'output in ask_email', 'guard in ask_email']))
  })

  it('renames a slot inside a binding that joins several fields, and counts that binding as a use (#1821)', () => {
    const withBindings = updateBindings(source(), 'ask_email', {
      inputBindings: { query: { kind: 'variableRefs', refs: ['topic', 'email'] } },
    })
    const renamed = renameSlot(withBindings, 'email', 'Customer email')
    expect(renamed.steps[0].inputBindings?.query).toEqual({ kind: 'variableRefs', refs: ['topic', 'customer_email'] })
    expect(slotReferences(renamed, 'customer_email')).toContain('binding in ask_email')
  })

  it('lets a field that collides with a Sets variable of the same name go, keeping the row and what reads the name', () => {
    // A draft from before Sets declared variables: the row also created a field of its name.
    const tool = addStep(source(), 'tool')
    const withLookup = updateBindings(tool, 'step_1', { outputAssignments: { first_name: 'first_name' } })
    const withField = updateSlot(addSlot(withLookup), 'slot_1', { key: 'first_name' })
    const reading = replaceInstruction(withField, 'ask_email', [
      { kind: 'text', text: 'Greet ' },
      { kind: 'slotReference', key: 'first_name', source: '{{slot.first_name}}' },
    ])
    const branched = addBranch(reading, 'step_1', 'field')
    const fieldBranch = branched.steps[1].branches.length - 1
    const damaged = updateBranchGuard(branched, 'step_1', fieldBranch, { fieldRef: 'first_name', fieldOp: 'is_present' })

    expect(slotReferences(damaged, 'first_name')).toEqual(expect.arrayContaining(['instruction in ask_email', 'output in step_1', 'guard in step_1']))
    expect(slotRemovalBlockers(damaged, 'first_name')).toEqual([])
    const repaired = removeSlot(damaged, 'slot_1')
    expect(repaired.information.map((slot) => slot.key)).toEqual(['email'])
    expect(repaired.steps[1].outputAssignments).toEqual({ first_name: 'first_name' })
  })

  it('still keeps a field that only a field can be, such as one an ending notice names, when a Sets variable shares its name', () => {
    const tool = addStep(source(), 'tool')
    const withLookup = updateBindings(tool, 'step_1', { outputAssignments: { email: 'email' } })
    const noticed = setEndingNotice(withLookup, 'complete', { subject: 'Request from {{slot.email}}', intro: null })

    expect(slotRemovalBlockers(noticed, 'email')).toEqual(['notice in complete'])
  })

  it('keeps typed binding edits through the block-document round trip', () => {
    const tool = addStep(source(), 'tool')
    const edited = updateBindings(tool, 'step_1', {
      inputBindings: {
        email: { kind: 'variableRef', ref: 'email' },
        locale: { kind: 'contextVariableRef', contextVariable: 'page_locale' },
        retry: { kind: 'literal', value: true },
      },
      outputAssignments: { account_id: 'account_id' },
      mode: 'typed',
    })
    expect(edited.steps[1].inputBindings?.locale).toEqual({ kind: 'contextVariableRef', contextVariable: 'page_locale' })
    expect(edited.steps[1].outputAssignments).toEqual({ account_id: 'account_id' })
  })

  it('projects an edited document back to a clean block document', () => {
    let doc: RoutineBlockDoc = replaceInstruction(addStep(source(), 'chat'), 'step_1', [{ kind: 'text', text: 'Confirm the account.' }])
    doc = targetBranchAtStep(addBranch(doc, 'ask_email', 'default'), 'ask_email', 0, 'step_1')
    doc = addSlot(doc)
    const draft = draftFromBlockDoc(doc)
    const projected = routineToBlockDoc(draft)
    expect(projected.ok).toBe(true)
    if (projected.ok) expect(projected.doc.steps).toHaveLength(2)
  })

  it('preserves field and AI branch guards through the Document-to-Form sync path', () => {
    const initial = routineToBlockDoc({
      name: 'Check order eligibility',
      activation: { triggerDescription: 'When a customer asks whether an order is eligible.', priority: 0 },
      slots: [],
      steps: [{ stableStepId: 'step_1', kind: 'chat', instruction: 'Ask for the order total.', toolRef: null, actionType: null, ordinal: 0, metadata: {} }],
      transitions: [],
      terminals: [{ stableStepId: 'complete', kind: 'complete', instruction: '', ordinal: 0 }],
    })
    if (!initial.ok) throw new Error(initial.diagnostics.map((item) => item.message).join(', '))

    let doc = addStep(initial.doc, 'chat')
    doc = replaceInstruction(doc, 'step_2', [
      { kind: 'text', text: 'Ask for ' },
      { kind: 'slotReference', key: 'order_total', source: '{{slot.order_total}}' },
    ])
    doc = renameSlot(addSlot(doc), 'slot_1', 'order_total')
    doc = updateSlot(doc, 'order_total', { type: 'number' })
    doc = updateStep(addStep(doc, 'tool'), 'step_3', { toolRef: 'orders.check_eligibility' })

    doc = addBranch(doc, 'step_3')
    doc = changeBranchGuardKind(doc, 'step_3', 0, 'field')
    doc = updateBranchGuard(doc, 'step_3', 0, { fieldRef: 'order_total', fieldOp: 'lt', fieldValue: '50' })
    doc = updateEnding(createEndingForBranch(doc, 'step_3', 0, 'handoff'), 'handoff_1', { instruction: 'Hand this order to the billing team.' })

    doc = addBranch(doc, 'step_3')
    doc = changeBranchGuardKind(doc, 'step_3', 1, 'llm')
    doc = updateBranchGuard(doc, 'step_3', 1, { guardText: 'The customer needs a nuanced eligibility explanation.' })

    const draft = draftFromBlockDoc(doc)
    const branches = draft.transitions.filter((transition) => transition.guardKind !== 'default')
    expect(branches).toHaveLength(2)
    expect(branches.map((transition) => transition.guardKind)).toEqual(['field', 'llm'])

    const draftAsRoutine = (nextDraft: RoutineDefinitionDraft): RoutineDefinition => ({
      ...nextDraft,
      id: 'local-draft',
      lineageId: 'local-lineage',
      agentId: 'local-agent',
      version: 1,
      enabled: true,
      createdAt: new Date(0).toISOString(),
      updatedAt: new Date(0).toISOString(),
    })
    const form = routineToForm(draftAsRoutine(draft))
    expect(form.steps.find((step) => step.stableStepId === 'step_3')?.transitions
      .filter((transition) => transition.guardKind !== 'default')
      .map((transition) => transition.guardKind)).toEqual(['field', 'llm'])
  })

  describe('inserting a step at a position', () => {
    it('splices a new step immediately after the named step, ahead of what followed it', () => {
      const withTwo = addStep(source(), 'chat')
      expect(withTwo.steps.map((step) => step.stableStepId)).toEqual(['ask_email', 'step_1'])

      const inserted = insertStep(withTwo, 'ask_email', 'tool')

      expect(inserted.steps.map((step) => step.stableStepId)).toEqual(['ask_email', 'step_2', 'step_1'])
      expect(inserted.steps[1]).toMatchObject({ kind: 'tool', toolRef: '' })
    })

    it('creates one decision edge per option when inserting an approval step', () => {
      const inserted = insertStep(source(), 'ask_email', 'approval')
      const approval = inserted.steps[1]

      expect(approval.kind).toBe('approval')
      expect(approval.branches).toHaveLength(2)
    })

    it('leaves the document alone when the anchor step does not exist', () => {
      const doc = source()
      expect(insertStep(doc, 'missing_step', 'chat')).toEqual(doc)
    })

    it('does not mutate the source document', () => {
      const original = source()
      insertStep(original, 'ask_email', 'chat')
      expect(original.steps).toHaveLength(1)
    })
  })

  it('allocates approval option ids without colliding after deletion', () => {
    const options = [
      { id: 'approve', label: 'Approve', description: null },
      { id: 'option_3', label: 'Later', description: null },
    ]

    expect(nextApprovalOptionId(options)).toBe('option_1')
    expect(nextApprovalOptionId([...options, { id: 'option_1', label: 'First', description: null }])).toBe('option_2')
  })
})

describe('approval decision edges', () => {
  const emptyDoc = () => {
    const projected = routineToBlockDoc({
      name: 'X',
      activation: { triggerDescription: 't', priority: 0 },
      slots: [],
      steps: [{ stableStepId: 'step_1', kind: 'chat', instruction: 'Greet.', toolRef: null, actionType: null, ordinal: 0, metadata: {} }],
      transitions: [],
      terminals: [{ stableStepId: 'complete', kind: 'complete', instruction: 'Done.', ordinal: 0 }],
    })
    if (!projected.ok) throw new Error('fixture must project')
    return projected.doc
  }

  it('creates one decision edge per option when an approval step is added', () => {
    const doc = addStep(emptyDoc(), 'approval')
    const approval = doc.steps.find((step) => step.kind === 'approval')!
    expect(approval.branches).toHaveLength(2)
    expect(approval.branches.map((branch) => branch.guard)).toMatchObject([
      { kind: 'field', fieldRef: 'decision.id', fieldOp: 'equals', fieldValue: 'approve' },
      { kind: 'field', fieldRef: 'decision.id', fieldOp: 'equals', fieldValue: 'decline' },
    ])
    const emitted = draftFromBlockDoc(doc)
    const decisionEdges = emitted.transitions.filter((transition) => transition.fieldRef === 'decision.id')
    expect(decisionEdges).toHaveLength(2)
  })

  it('reconciles edges when options are added, removed, or the capture key changes', () => {
    const withApproval = addStep(emptyDoc(), 'approval')
    const approvalId = withApproval.steps.find((step) => step.kind === 'approval')!.stableStepId
    const options = withApproval.steps.find((step) => step.kind === 'approval')!.options!

    const withThird = updateApproval(withApproval, approvalId, { options: [...options, { id: 'defer', label: 'Defer', description: null }] })
    expect(withThird.steps.find((step) => step.stableStepId === approvalId)!.branches).toHaveLength(3)

    const withoutDecline = updateApproval(withThird, approvalId, { options: [options[0], { id: 'defer', label: 'Defer', description: null }] })
    const branches = withoutDecline.steps.find((step) => step.stableStepId === approvalId)!.branches
    expect(branches.map((branch) => branch.guard.fieldValue)).toEqual(['approve', 'defer'])

    const renamed = updateApproval(withoutDecline, approvalId, { captureKey: 'verdict' })
    const renamedBranches = renamed.steps.find((step) => step.stableStepId === approvalId)!.branches
    expect(renamedBranches.every((branch) => branch.guard.fieldRef === 'verdict.id')).toBe(true)
  })

  it('leaves custom branches on an approval step untouched', () => {
    const withApproval = addStep(emptyDoc(), 'approval')
    const approvalId = withApproval.steps.find((step) => step.kind === 'approval')!.stableStepId
    const withCustom = updateBranch(addBranch(withApproval, approvalId, 'llm'), approvalId, 2, {
      guard: { kind: 'llm', provenance: 'judgment', guardText: 'needs a human read', outcomeStatus: null, counterLimit: null, fieldRef: null, fieldOp: null, fieldValue: null, fieldValues: null, fieldUnit: null },
    })
    const reconciled = updateApproval(withCustom, approvalId, { captureKey: 'decision' })
    const guards = reconciled.steps.find((step) => step.stableStepId === approvalId)!.branches.map((branch) => branch.guard.kind)
    expect(guards.filter((kind) => kind === 'llm')).toHaveLength(1)
    expect(guards.filter((kind) => kind === 'field')).toHaveLength(2)
  })
})

describe('tool exposure', () => {
  it('turns exposure on with an empty name to fill in, keeps the name when turned off, and saves the block as authored', () => {
    const doc = source()
    expect(doc.exposure).toBeUndefined()

    const enabled = updateExposure(doc, { enabled: true })
    expect(enabled.exposure).toEqual({ enabled: true, toolName: '', description: '' })
    // The source document is never mutated: the editor keeps immutable snapshots for undo.
    expect(doc.exposure).toBeUndefined()

    const named = updateExposure(enabled, { toolName: 'account_recovery', description: 'Recover access to an account.' })
    expect(draftFromBlockDoc(named).exposure).toEqual({ enabled: true, toolName: 'account_recovery', description: 'Recover access to an account.' })

    // A published tool name is frozen, so switching exposure off keeps the name rather than
    // clearing the block; the validator treats a disabled block as inert.
    const off = updateExposure(named, { enabled: false })
    expect(off.exposure).toEqual({ enabled: false, toolName: 'account_recovery', description: 'Recover access to an account.' })
    expect(draftFromBlockDoc(off).exposure).toEqual(off.exposure)
  })

  it('reads an exposed routine back into the document', () => {
    const exposure = { enabled: true, toolName: 'account_recovery', description: 'Recover access to an account.' }
    const result = routineToBlockDoc({ ...draftFromBlockDoc(source()), exposure })
    if (!result.ok) throw new Error('expected the document to project')
    expect(result.doc.exposure).toEqual(exposure)
  })
})

describe('slot sensitivity', () => {
  it('marks a field sensitive, saves it, and sets it back to the absent default (#1543)', () => {
    const doc = source()
    const sensitive = setSlotSensitivity(doc, 'email', true)

    expect(draftFromBlockDoc(sensitive).slots[0]?.sensitivity).toBe('sensitive')
    // The source document is never mutated: the editor keeps immutable snapshots for undo.
    expect(doc.information[0]).not.toHaveProperty('sensitivity')

    // Normal is the absence of the field, as a saved slot reads back, so setting it back leaves
    // a document equal to the one before it was marked.
    expect(setSlotSensitivity(sensitive, 'email', false)).toEqual(doc)
  })
})

describe('slot save target (#1884)', () => {
  it('saves a field to the attribute the operator picks, changes it, and clears it back to the absent default', () => {
    const doc = source()
    const saving = setSlotSaveTo(doc, 'email', { contextVariable: 'contact_email', scope: 'conversation' })

    expect(draftFromBlockDoc(saving).slots[0]?.saveTo).toEqual({ contextVariable: 'contact_email', scope: 'conversation' })
    expect(doc.information[0]).not.toHaveProperty('saveTo')
    const person = setSlotSaveTo(saving, 'email', { contextVariable: 'contact_email', scope: 'person' })
    expect(draftFromBlockDoc(person).slots[0]?.saveTo).toEqual({ contextVariable: 'contact_email', scope: 'person' })
    // A rename keeps where the field saves.
    expect(draftFromBlockDoc(renameSlot(person, 'email', 'reply_email')).slots[0]?.saveTo).toEqual({ contextVariable: 'contact_email', scope: 'person' })

    expect(setSlotSaveTo(person, 'email', null)).toEqual(doc)
  })

  it('carries a saved field through the document and back', () => {
    const saving = setSlotSaveTo(source(), 'email', { contextVariable: 'contact_email', scope: 'person' })
    const result = routineToBlockDoc(draftFromBlockDoc(saving))
    if (!result.ok) throw new Error('expected the document to project')
    expect(result.doc.information[0]?.saveTo).toEqual({ contextVariable: 'contact_email', scope: 'person' })
  })
})

describe('fields a consent covers (#1544)', () => {
  const consent = { key: 'contact', slotKeys: ['email'], onDecline: 'continue' as const, variants: [{ locale: 'en', body: 'We ask for your email to reply.', agreeLabel: 'Yes', declineLabel: 'No' }] }
  const covered = (): RoutineBlockDoc => ({ ...setSlotSensitivity(source(), 'email', true), consents: [consent] })

  it('renames a covered field in its consent, and lists the consent among the field references', () => {
    const renamed = renameSlot(covered(), 'email', 'Customer email')

    expect(renamed.consents?.[0]?.slotKeys).toEqual(['customer_email'])
    expect(slotReferences(renamed, 'customer_email')).toContain('consent contact')
    expect(slotReferences(renamed, 'email')).toEqual([])
  })

  it('takes a removed field out of its consent, and a consent alone never blocks the removal', () => {
    const withoutInstruction = replaceInstruction(covered(), 'ask_email', [{ kind: 'text', text: 'Ask how we can help.' }])

    expect(slotReferences(withoutInstruction, 'email')).toEqual(['consent contact'])
    expect(slotRemovalBlockers(withoutInstruction, 'email')).toEqual([])
    expect(slotRemovalBlockers(covered(), 'email')).toEqual(['instruction in ask_email'])
    const removed = removeSlot(withoutInstruction, 'email')
    expect(removed.information).toEqual([])
    expect(removed.consents).toEqual([{ ...consent, slotKeys: [] }])
  })

  it('takes a field no longer sensitive out of every consent, since a consent covers sensitive fields only', () => {
    const normal = setSlotSensitivity(covered(), 'email', false)

    expect(normal.information[0]).not.toHaveProperty('sensitivity')
    expect(normal.consents).toEqual([{ ...consent, slotKeys: [] }])
    // Marking it sensitive again does not quietly put it back: the operator picks the consent.
    expect(setSlotSensitivity(normal, 'email', true).consents).toEqual([{ ...consent, slotKeys: [] }])
  })
})

describe('ending operator notices', () => {
  const branchedToComplete = () => referenceEnding(addBranch(source(), 'ask_email'), 'ask_email', 0, 'complete')

  it('turns a notice on and off on every copy of the ending, and saves it as authored', () => {
    const doc = branchedToComplete()

    const on = setEndingNotice(doc, 'complete', { subject: 'Recovery: {{slot.email}}', intro: null })
    const branchEnding = on.steps[0].branches[0].target
    expect(branchEnding.kind === 'ending' ? branchEnding.ending?.operatorNotice : undefined).toEqual({ subject: 'Recovery: {{slot.email}}', intro: null })
    expect(draftFromBlockDoc(on).terminals.find((terminal) => terminal.stableStepId === 'complete')?.operatorNotice)
      .toEqual({ subject: 'Recovery: {{slot.email}}', intro: null })
    // The source document is never mutated: the editor keeps immutable snapshots for undo.
    expect(JSON.stringify(doc)).not.toContain('operatorNotice')

    const off = setEndingNotice(on, 'complete', null)
    expect(JSON.stringify(off)).not.toContain('operatorNotice')
    expect(draftFromBlockDoc(off).terminals.find((terminal) => terminal.stableStepId === 'complete')).not.toHaveProperty('operatorNotice')
  })

  it('follows a slot rename into notice text and counts notice text as a reference', () => {
    const withNotice = setEndingNotice(branchedToComplete(), 'complete', { subject: 'Recovery: {{slot.email}}', intro: 'Reply to {{ slot.email }} today.' })

    const renamed = renameSlot(withNotice, 'email', 'Customer email')

    const notice = draftFromBlockDoc(renamed).terminals.find((terminal) => terminal.stableStepId === 'complete')?.operatorNotice
    expect(notice).toEqual({ subject: 'Recovery: {{slot.customer_email}}', intro: 'Reply to {{slot.customer_email}} today.' })
    expect(slotReferences(renamed, 'customer_email')).toContain('notice in complete')
  })

  it('keeps the notify skill that sends a notice through a slot rename and onto every copy of the ending', () => {
    const routed = setEndingNotice(branchedToComplete(), 'complete', { subject: 'Recovery: {{slot.email}}', intro: null, skillName: 'notify_support' })

    const renamed = renameSlot(routed, 'email', 'Customer email')

    expect(draftFromBlockDoc(renamed).terminals.find((terminal) => terminal.stableStepId === 'complete')?.operatorNotice)
      .toEqual({ subject: 'Recovery: {{slot.customer_email}}', intro: null, skillName: 'notify_support' })
    const branchEnding = renamed.steps[0].branches[0].target
    expect(branchEnding.kind === 'ending' ? branchEnding.ending?.operatorNotice?.skillName : undefined).toBe('notify_support')
  })

  it('follows a slot rename into the field a notice replies to, on every copy of the ending', () => {
    const replying = setEndingNotice(branchedToComplete(), 'complete', { subject: null, intro: null, replyToSlot: 'email' })

    const renamed = renameSlot(replying, 'email', 'Customer email')

    expect(draftFromBlockDoc(renamed).terminals.find((terminal) => terminal.stableStepId === 'complete')?.operatorNotice)
      .toEqual({ subject: null, intro: null, replyToSlot: 'customer_email' })
    const branchEnding = renamed.steps[0].branches[0].target
    expect(branchEnding.kind === 'ending' ? branchEnding.ending?.operatorNotice?.replyToSlot : undefined).toBe('customer_email')
  })

  it('counts the field a notice replies to as a reference, so it cannot be removed from under the notice', () => {
    const replying = setEndingNotice(source(), 'complete', { subject: null, intro: null, replyToSlot: 'email' })
    const withoutInstruction = replaceInstruction(replying, 'ask_email', [{ kind: 'text', text: 'Ask how we can help.' }])

    expect(slotReferences(withoutInstruction, 'email')).toEqual(['notice in complete'])
  })

  describe('a notice the editor creates', () => {
    const fields = (...types: Array<'text' | 'email'>) => types.map((type, index) => ({ key: `field_${index}`, type }))

    it('replies to the routine\'s only email field', () => {
      expect(newEndingNotice(fields('text', 'email'))).toEqual({ subject: null, intro: null, replyToSlot: 'field_1' })
    })

    it('names no reply-to when the routine collects no address or several, leaving the choice to the author', () => {
      for (const notice of [newEndingNotice(fields('text')), newEndingNotice(fields('email', 'text', 'email'))]) {
        expect(notice).toEqual({ subject: null, intro: null })
      }
    })

    it('starts a new hand-off ending replying to the only email field, and a new finish with no notice', () => {
      const handoff = addEnding(source(), 'handoff').unreferencedEndings.find((ending) => ending.kind === 'handoff')
      expect(handoff?.operatorNotice).toEqual({ subject: null, intro: null, replyToSlot: 'email' })

      const branched = createEndingForBranch(addBranch(source(), 'ask_email', 'llm'), 'ask_email', 0, 'handoff')
      const target = branched.steps[0].branches[0].target
      expect(target.kind === 'ending' ? target.ending?.operatorNotice?.replyToSlot : undefined).toBe('email')

      expect(addEnding(source(), 'complete').unreferencedEndings.at(-1)).not.toHaveProperty('operatorNotice')
    })

    it('never replies to a sensitive email field, whose address stays in the conversation (#1543)', () => {
      expect(newEndingNotice([{ key: 'guest_email', type: 'email', sensitivity: 'sensitive' }])).toEqual({ subject: null, intro: null })
      expect(newEndingNotice([
        { key: 'guest_email', type: 'email', sensitivity: 'sensitive' },
        { key: 'work_email', type: 'email' },
      ])).toEqual({ subject: null, intro: null, replyToSlot: 'work_email' })
      const handoff = addEnding(setSlotSensitivity(source(), 'email', true), 'handoff').unreferencedEndings.find((ending) => ending.kind === 'handoff')
      expect(handoff).not.toHaveProperty('operatorNotice')
    })

    it('starts a new hand-off ending with no notice of its own when the routine collects two addresses', () => {
      const twoAddresses = updateSlot(renameSlot(addSlot(source()), 'slot_1', 'colleague_email'), 'slot_1', { type: 'email' })

      expect(addEnding(twoAddresses, 'handoff').unreferencedEndings.find((ending) => ending.kind === 'handoff')).not.toHaveProperty('operatorNotice')
    })
  })
})
