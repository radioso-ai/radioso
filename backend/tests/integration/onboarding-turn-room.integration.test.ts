import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, expect, it } from "vitest";

import { buildOnboardingTurns } from "../../src/app/composition/onboardingTurns.js";
import { CopilotRepository } from "../../src/db/repositories/copilotRepository.js";
import { OnboardingBriefRepository } from "../../src/db/repositories/onboardingBriefRepository.js";
import { firstPartyCopilotProposalTargetTypes } from "../../src/modules/operatorCopilot/proposalContribution.js";
import { NoopUsageLimitPolicy } from "../../src/shared/domain/usageLimitPolicy.js";
import { transactionAdvisoryLock } from "../../src/shared/infra/kysely/sqlHelpers.js";
import { Database } from "../../src/shared/infra/database.js";
import { resolveIntegrationDatabase } from "./support/integrationDatabase.js";

const { describeIntegration, integrationDatabaseUrl } = await resolveIntegrationDatabase();

describeIntegration("the onboarding turn cap's ledger (Postgres)", () => {
  const database = new Database(integrationDatabaseUrl);
  const briefs = new OnboardingBriefRepository(database.kysely);
  const conversations = new CopilotRepository(database.kysely, firstPartyCopilotProposalTargetTypes);
  const accountId = randomUUID();
  const operatorUserId = randomUUID();
  const workspaceIds: string[] = [];

  const newWorkspace = async () => {
    const workspaceId = randomUUID();
    workspaceIds.push(workspaceId);
    await database.query("INSERT INTO workspaces (id, account_id, name, public_route_key) VALUES ($1,$2,$3,$4)", [workspaceId, accountId, `Turn room ${workspaceId}`, `turn-room-${workspaceId}`]);
    return workspaceId;
  };
  const newBrief = async (workspaceId: string, withThread: boolean) => {
    const agentId = randomUUID();
    await database.query("INSERT INTO agents (id, workspace_id, name) VALUES ($1,$2,'Mira')", [agentId, workspaceId]);
    const { brief } = await briefs.findOrCreate({ workspaceId, agentId, operatorUserId, operatorLanguage: "en" });
    if (!withThread) return { brief, threadId: null };
    const thread = await conversations.createConversation({ workspaceId, operatorUserId, title: "Onboarding" });
    await briefs.bindConversation({ briefId: brief.id, conversationId: thread.id });
    return { brief, threadId: thread.id };
  };
  const turnsFor = (limit: number | null) => buildOnboardingTurns({
    db: database.kysely,
    workspaces: { findById: async () => ({ accountId }) as never },
    usageLimitPolicy: new (class extends NoopUsageLimitPolicy { async getOnboardingTurnLimit() { return limit; } })(),
  });

  beforeAll(async () => {
    await database.query("INSERT INTO accounts (id, name, email, password_hash) VALUES ($1,$2,$3,$4)", [accountId, "Stillwater Retreat", `turn-room-${accountId}@example.com`, "hash"]);
    await database.query("INSERT INTO users (id, email, password_hash) VALUES ($1,$2,$3)", [operatorUserId, `turn-room-operator-${operatorUserId}@example.com`, "hash"]);
  });

  afterAll(async () => {
    await database.query("DELETE FROM copilot_conversations WHERE workspace_id = ANY($1::uuid[])", [workspaceIds]).catch(() => undefined);
    await database.query("DELETE FROM workspaces WHERE id = ANY($1::uuid[])", [workspaceIds]).catch(() => undefined);
    await database.query("DELETE FROM users WHERE id = $1", [operatorUserId]).catch(() => undefined);
    await database.query("DELETE FROM accounts WHERE id = $1", [accountId]).catch(() => undefined);
    await database.close().catch(() => undefined);
  });

  it("counts Ray's operator turns in the briefs' threads and the probe turns as one number", async () => {
    const workspaceId = await newWorkspace();
    const { brief, threadId } = await newBrief(workspaceId, true);
    const other = await newBrief(await newWorkspace(), true);
    const stray = await conversations.createConversation({ workspaceId, operatorUserId, title: "Not onboarding" });
    await conversations.createMessage({ conversationId: threadId!, role: "operator", content: "Parking." });
    await conversations.createMessage({ conversationId: threadId!, role: "copilot", content: "Noted.", outcome: "completed" });
    await conversations.createMessage({ conversationId: stray.id, role: "operator", content: "Not a brief's thread." });
    await conversations.createMessage({ conversationId: other.threadId!, role: "operator", content: "Another workspace." });
    const turns = turnsFor(80);

    expect(await turns.onboardingTurnsUsed(workspaceId)).toBe(1);
    expect(await turns.room.claim({ workspaceId, briefId: brief.id, key: "first-answer-a" })).toBe("claimed");
    expect(await turns.onboardingTurnsUsed(workspaceId)).toBe(2);
  });

  it("charges a repeated key nothing, and a refusal nothing, then reads the same count Ray's turn will", async () => {
    const workspaceId = await newWorkspace();
    const { brief, threadId } = await newBrief(workspaceId, true);
    await conversations.createMessage({ conversationId: threadId!, role: "operator", content: "Parking." });
    const turns = turnsFor(2);

    expect(await turns.room.claim({ workspaceId, briefId: brief.id, key: "k1" })).toBe("claimed");
    expect(await turns.room.claim({ workspaceId, briefId: brief.id, key: "k1" })).toBe("already_claimed");
    expect(await turns.onboardingTurnsUsed(workspaceId)).toBe(2);
    // Ray's turn and the probe are at the plan's limit together, and neither spent the refused turn.
    expect(await turns.room.claim({ workspaceId, briefId: brief.id, key: "k2" })).toBe("turn_cap");
    expect(await turns.onboardingTurnsUsed(workspaceId)).toBe(2);
    expect((await briefs.find({ workspaceId, briefId: brief.id }))!.observed.probeTurns).toEqual(["k1"]);
    // A retry of the claimed turn is still free at the limit.
    expect(await turns.room.claim({ workspaceId, briefId: brief.id, key: "k1" })).toBe("already_claimed");
  });

  it("sets no cap where the plan names none, and refuses everything at a limit of zero", async () => {
    const workspaceId = await newWorkspace();
    const { brief } = await newBrief(workspaceId, false);
    expect(await turnsFor(null).room.claim({ workspaceId, briefId: brief.id, key: "free" })).toBe("claimed");
    expect(await turnsFor(1).room.claim({ workspaceId, briefId: brief.id, key: "second" })).toBe("turn_cap");
    expect(await turnsFor(0).room.claim({ workspaceId, briefId: brief.id, key: "none" })).toBe("turn_cap");
  });

  it("records a key on a plan with no limit without taking the workspace lock or counting, and still frees a repeat", async () => {
    const workspaceId = await newWorkspace();
    const { brief } = await newBrief(workspaceId, false);
    const turns = turnsFor(null);
    let outcome: string | null = null;
    // A claim holding the workspace lock would wait here; the unlimited claim must not.
    await database.kysely.transaction().execute(async (trx) => {
      await transactionAdvisoryLock(`onboarding_turns:${workspaceId}`).execute(trx);
      outcome = await turns.room.claim({ workspaceId, briefId: brief.id, key: "unlimited" });
      expect(await turns.room.claim({ workspaceId, briefId: brief.id, key: "unlimited" })).toBe("already_claimed");
    });
    expect(outcome).toBe("claimed");
    expect((await briefs.find({ workspaceId, briefId: brief.id }))!.observed.probeTurns).toEqual(["unlimited"]);
  });

  it("throws for a brief of another workspace, whatever the plan's limit, and records nothing", async () => {
    const workspaceId = await newWorkspace();
    const elsewhere = await newBrief(await newWorkspace(), false);
    for (const limit of [null, 80]) {
      await expect(turnsFor(limit).room.claim({ workspaceId, briefId: elsewhere.brief.id, key: "wrong-workspace" })).rejects.toThrow("is gone");
    }
    expect((await briefs.find({ workspaceId: elsewhere.brief.workspaceId, briefId: elsewhere.brief.id }))!.observed.probeTurns).toBeUndefined();
  });

  it("lets only the turns that fit pass when probes race at the limit, across the workspace's briefs", async () => {
    const workspaceId = await newWorkspace();
    const first = await newBrief(workspaceId, false);
    const second = await newBrief(workspaceId, false);
    const turns = turnsFor(5);
    for (const key of ["a", "b", "c"]) await turns.room.claim({ workspaceId, briefId: first.brief.id, key });

    const results = await Promise.all(
      ["p1", "p2", "p3", "p4", "p5", "p6"].map((key, index) => turns.room.claim({ workspaceId, briefId: (index % 2 === 0 ? first : second).brief.id, key })),
    );

    expect(results.filter((result) => result === "claimed")).toHaveLength(2);
    expect(results.filter((result) => result === "turn_cap")).toHaveLength(4);
    expect(await turns.onboardingTurnsUsed(workspaceId)).toBe(5);
  });

  it("keeps the probe keys through the snapshot swap sync makes", async () => {
    const workspaceId = await newWorkspace();
    const { brief } = await newBrief(workspaceId, false);
    await turnsFor(80).room.claim({ workspaceId, briefId: brief.id, key: "kept" });
    const stored = (await briefs.find({ workspaceId, briefId: brief.id }))!.observed;
    expect(await briefs.replaceObserved({ briefId: brief.id, expected: stored, next: { ...stored, outcomes: { material_read: "done" } } })).toBe(true);
    expect((await briefs.find({ workspaceId, briefId: brief.id }))!.observed.probeTurns).toEqual(["kept"]);
  });
});
