import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";

import { AgentRevisionRepository } from "../../src/db/repositories/agentRevisionRepository.js";
import { RoutineDefinitionRepository } from "../../src/db/repositories/routineDefinitionRepository.js";
import { compileRoutineDefinition, type RoutineDefinitionDraftInput } from "../../src/modules/routines/public.js";
import { Database } from "../../src/shared/infra/database.js";
import { resolveIntegrationDatabase } from "./support/integrationDatabase.js";

/**
 * A routine stored with a slot-filled rule whose guard names no field, as the routine drafter
 * could write one. That guard waits for every required field its step collects, so the agent keeps
 * publishing, a change that has nothing to do with the routine included, and the release it serves
 * waits for those fields. A guard on a step that collects no required field waits for nothing, and
 * the release gate refuses it.
 */
const { describeIntegration, integrationDatabaseUrl } = await resolveIntegrationDatabase();

const none = { outcomeStatus: null, counterLimit: null, fieldRef: null, fieldOp: null, fieldValue: null, fieldValues: null, fieldUnit: null };

const booking = (guardFrom: "collect" | "extras"): RoutineDefinitionDraftInput => ({
  name: `booking-request-${guardFrom}`,
  enabled: true,
  activation: { triggerDescription: "The guest wants to book a room.", gateRef: null, priority: 0, reentryMode: "once_per_conversation" },
  slots: [
    { stableSlotId: "arrival", key: "arrival", type: "date", required: true, description: "Arrival date", ordinal: 0 },
    { stableSlotId: "guest_email", key: "guest_email", type: "email", required: true, description: "Email", ordinal: 1 },
    { stableSlotId: "note", key: "note", type: "text", required: false, description: "Anything else", ordinal: 2 },
  ],
  steps: [
    { stableStepId: "collect", kind: "chat", instruction: "Ask for {{slot.arrival}} and {{slot.guest_email}}.", toolRef: null, actionType: null, ordinal: 0, metadata: {} },
    { stableStepId: "extras", kind: "chat", instruction: "Ask if there is anything else: {{slot.note}}.", toolRef: null, actionType: null, ordinal: 1, metadata: {} },
  ],
  transitions: guardFrom === "collect"
    ? [
        { fromStep: "collect", toRef: "extras", guardKind: "slot_filled", guardText: null, ...none, ordinal: 0 },
        { fromStep: "extras", toRef: "front_desk", guardKind: "default", guardText: null, ...none, ordinal: 1 },
      ]
    : [
        { fromStep: "collect", toRef: "extras", guardKind: "default", guardText: null, ...none, ordinal: 0 },
        { fromStep: "extras", toRef: "front_desk", guardKind: "slot_filled", guardText: null, ...none, ordinal: 1 },
      ],
  terminals: [{
    stableStepId: "front_desk",
    kind: "handoff",
    instruction: "Say the front desk confirms by email.",
    operatorNotice: { subject: "Booking request", intro: null, replyToSlot: "guest_email" },
    ordinal: 0,
  }],
});

describeIntegration("a stored slot-filled rule that names no field, at the release gate (Postgres)", () => {
  const database = new Database(integrationDatabaseUrl);
  const routines = new RoutineDefinitionRepository(database.kysely);
  const revisions = new AgentRevisionRepository(database.kysely);
  const accountId = randomUUID();
  const workspaceId = randomUUID();
  let agentId: string;

  beforeAll(async () => {
    await database.query(
      `INSERT INTO accounts (id, name, email, password_hash) VALUES ($1, $2, $3, $4)`,
      [accountId, "Guard Test Co", `acct-${accountId}@example.com`, "hash"],
    );
    await database.query(
      `INSERT INTO workspaces (id, account_id, name, public_route_key) VALUES ($1, $2, $3, $4)`,
      [workspaceId, accountId, "Guard Workspace", `route-${workspaceId}`],
    );
  });

  beforeEach(async () => {
    agentId = randomUUID();
    await database.query(`INSERT INTO agents (id, workspace_id, name) VALUES ($1, $2, $3)`, [agentId, workspaceId, `Front desk ${agentId}`]);
    await revisions.initializeDraft(workspaceId, agentId, "Answer guests warmly.");
  });

  afterAll(async () => {
    await database.query(`DELETE FROM accounts WHERE id = $1`, [accountId]).catch(() => undefined);
    await database.close().catch(() => undefined);
  });

  const publishDraft = async (): Promise<string> => {
    const draft = await revisions.readDraft(workspaceId, agentId);
    if (!draft) throw new Error("expected an agent draft to publish");
    const candidate = await revisions.createCandidate(workspaceId, agentId, { id: randomUUID(), expectedDraftGeneration: draft.generation });
    if (candidate === "conflict") throw new Error("expected createCandidate to succeed against the current draft generation");
    const published = await revisions.publish({
      workspaceId,
      agentId,
      actorAccountId: null,
      revisionId: candidate.id,
      expectedDraftGeneration: draft.generation,
      expectedPublishedRevisionId: draft.basePublishedRevisionId,
      idempotencyKey: randomUUID(),
    });
    if (published === "conflict" || published === "idempotency_mismatch") throw new Error(`expected publish to succeed, got ${published}`);
    return candidate.id;
  };

  it("keeps publishing, and serves a release whose guard waits for the step's required fields", async () => {
    const stored = await routines.createDraftWithAgentDraft(workspaceId, agentId, booking("collect"));
    await publishDraft();

    // A change that has nothing to do with the routine publishes too.
    await revisions.mutateDraft(workspaceId, agentId, (snapshot) => ({ ...snapshot, customInstruction: "Answer guests warmly and briefly." }));
    const revisionId = await publishDraft();

    const release = await revisions.findRevision(workspaceId, agentId, revisionId);
    const served = release?.snapshot.routines.find((routine) => routine.id === stored.id);
    expect(served?.transitions.find((transition) => transition.fromStep === "collect")?.guardText ?? null).toBeNull();
    expect(compileRoutineDefinition(served!).transitions).toContainEqual(expect.objectContaining({
      from: "collect",
      to: "extras",
      guard: { kind: "slot_filled", slots: ["arrival", "guest_email"] },
    }));
  });

  it("refuses to release a guard that waits for nothing", async () => {
    await routines.createDraftWithAgentDraft(workspaceId, agentId, booking("extras"));
    const draft = await revisions.readDraft(workspaceId, agentId);

    await expect(revisions.createCandidate(workspaceId, agentId, { id: randomUUID(), expectedDraftGeneration: draft!.generation }))
      .rejects.toMatchObject({
        details: { diagnostics: [expect.objectContaining({ code: "slot_filled_guard_waits_for_nothing", location: "transition:extras->front_desk" })] },
      });
  });
});
