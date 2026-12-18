import { randomUUID } from "node:crypto";

import type { DirectiveCoherenceChecker } from "@radioso/conversation-contract";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { buildStarterPackApplyService } from "../../src/app/composition/agentStarterPackComposition.js";
import { buildJobDescriptionService } from "../../src/app/composition/onboardingBundleApply.js";
import { AccountRepository } from "../../src/db/repositories/accountRepository.js";
import { AgentRepository } from "../../src/db/repositories/agentRepository.js";
import { AgentRevisionRepository } from "../../src/db/repositories/agentRevisionRepository.js";
import { BackgroundJobRepository } from "../../src/db/repositories/backgroundJobRepository.js";
import { OnboardingBriefRepository } from "../../src/db/repositories/onboardingBriefRepository.js";
import { RoutineDefinitionRepository } from "../../src/db/repositories/routineDefinitionRepository.js";
import { WorkspaceRepository } from "../../src/db/repositories/workspaceRepository.js";
import { AgentService, AuthoredDirectiveService } from "../../src/modules/agents/public.js";
import type { StarterPackApplyService } from "../../src/modules/agentStarterPack/public.js";
import type { SlotKey, SlotOrigin, SlotStatus } from "../../src/modules/onboarding/contracts/slots.js";
import { RoutineDefinitionService } from "../../src/modules/routines/public.js";
import { DefaultBackgroundJobQueue, NoopBackgroundJobWake } from "../../src/shared/background-jobs/backgroundJobQueue.js";
import type { BackgroundJobQueue } from "../../src/shared/background-jobs/index.js";
import { registeredCapabilityNames } from "../../src/shared/domain/capabilityPolicy.js";
import { Database } from "../../src/shared/infra/database.js";
import type { Db } from "../../src/shared/infra/kysely/types.js";
import type { AppLogger } from "../../src/shared/observability/logger.js";
import { resolveIntegrationDatabase } from "./support/integrationDatabase.js";

const { describeIntegration, integrationDatabaseUrl } = await resolveIntegrationDatabase();

const coherent: DirectiveCoherenceChecker = { check: async () => ({ coherent: true, conflicts: [], rationale: "Integration test verdict." }) };

const routineDraft = {
  enabled: true,
  name: "change-booking",
  activation: { triggerDescription: "A guest wants to change a booking.", gateRef: null, priority: 10, reentryMode: "once_per_conversation" as const },
  slots: [{ stableSlotId: "slot_reference", key: "reference", type: "text" as const, required: true, description: "Booking reference", ordinal: 0 }],
  steps: [{ stableStepId: "step_reference", kind: "chat" as const, instruction: "Ask for {{slot.reference}}.", toolRef: null, ordinal: 0, metadata: {} }],
  transitions: [{ fromStep: "step_reference", toRef: "terminal_complete", guardKind: "default" as const, guardText: null, outcomeStatus: null, counterLimit: null, ordinal: 0 }],
  terminals: [{ stableStepId: "terminal_complete", kind: "complete" as const, instruction: "Confirm {{slot.reference}}.", ordinal: 1 }],
};

const rule = (itemKey: string, name: string) => ({ itemKey, directive: { name, condition: { kind: "always" }, action: `${name}: point to the team.` }, origin: "generated", kept: true });

const BRIEF_SLOTS: ReadonlyArray<[SlotKey, unknown, SlotOrigin, SlotStatus]> = [
  ["business_name", { text: "Stillwater Retreat", confidence: "high" }, "source", "proposed"],
  ["procedure", { text: "Ask for the booking reference and the new dates, then pass it to the team." }, "operator", "settled"],
  ["purpose", { text: "The assistant answers guests' questions about stays at Stillwater Retreat." }, "generated", "proposed"],
  ["routine", { draft: routineDraft, origin: "drafted", validation: { ok: true, diagnostics: [] } }, "generated", "proposed"],
  ["never_list", { items: [rule("directive-1", "No price promises"), rule("directive-2", "No refunds")] }, "generated", "proposed"],
  ["voice_options", {
    voices: [{ label: "Warm", line: "Warm and plain.", style: "Friendly, brief, exact about times.", greeting: "Hello, welcome to Stillwater Retreat. How can I help?", sample: null, sourceRef: null }],
    names: [{ text: "Mira", reason: "Short and easy to say." }],
    noVoiceInSource: true,
  }, "generated", "proposed"],
  ["name", { text: "Mira" }, "operator_choice", "settled"],
  ["notes", { items: [{ text: "Check-in is from 3 pm.", origin: "operator" }] }, "operator", "settled"],
];

describeIntegration("signing the job description against Postgres", () => {
  let database: Database;
  const logger = { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() } as unknown as AppLogger;

  /** The production composition, with a fault injected where a test asks for one. */
  const build = (fault: {
    failOnRoutine?: boolean;
    failOnNotesJob?: boolean;
    routineNameTakenUnderLock?: boolean;
    whileCoherenceRuns?: () => Promise<void>;
    /** Runs inside the signing's transaction, once it holds the agent's locks and reads the agent. */
    whileLocked?: () => Promise<void>;
  } = {}) => {
    const agentRepositoryOn = (db: Db) => {
      const repository = new AgentRepository(db);
      return {
        findByIdAndWorkspaceId: repository.findByIdAndWorkspaceId.bind(repository),
        update: repository.update.bind(repository),
        updateDraftGreeting: repository.updateDraftGreeting.bind(repository),
        listDirectives: async (...args: Parameters<AgentRepository["listDirectives"]>) => {
          if (db.isTransaction) await fault.whileLocked?.();
          return repository.listDirectives(...args);
        },
      };
    };
    const authoringServicesOn = (db: Db) => {
      const agentRepository = new AgentRepository(db);
      const directives = new AuthoredDirectiveService({ repository: agentRepository, coherenceChecker: coherent, registeredCapabilityNames });
      const routines = new RoutineDefinitionService({ agentRepository, repository: new RoutineDefinitionRepository(db) });
      return {
        authoredDirectiveService: { list: directives.list.bind(directives), coherenceContextToken: directives.coherenceContextToken.bind(directives), create: directives.create.bind(directives) },
        routineDefinitionService: {
          // A name the agent's routines took in a way its listed names do not show, seen only under the lock.
          findCreateConflict: async (...args: Parameters<RoutineDefinitionService["findCreateConflict"]>) =>
            fault.routineNameTakenUnderLock && db.isTransaction ? { id: randomUUID(), updatedAt: new Date() } : routines.findCreateConflict(...args),
          createDraft: async (...args: Parameters<RoutineDefinitionService["createDraft"]>) => {
            const saved = await routines.createDraft(...args);
            if (fault.failOnRoutine) throw new Error("injected failure after the routine was written");
            return saved;
          },
        },
      };
    };
    const shared = authoringServicesOn(database.kysely);
    const pack: StarterPackApplyService = buildStarterPackApplyService({
      db: database.kysely,
      authoredDirectiveService: new AuthoredDirectiveService({ repository: new AgentRepository(database.kysely), coherenceChecker: coherent, registeredCapabilityNames }),
      authoringServicesOn,
      routineDefinitionService: { completeExternalDraftMutation: vi.fn(async () => undefined), findCreateConflict: shared.routineDefinitionService.findCreateConflict },
      auditService: { record: vi.fn(async () => undefined) },
    });
    const starterPack = {
      prepare: async (...args: Parameters<StarterPackApplyService["prepare"]>) => {
        const prepared = await pack.prepare(...args);
        await fault.whileCoherenceRuns?.();
        return prepared;
      },
      applyPrepared: pack.applyPrepared.bind(pack),
      completeApplied: pack.completeApplied.bind(pack),
    };
    const jobs = new DefaultBackgroundJobQueue({ writer: new BackgroundJobRepository(database.kysely), wake: new NoopBackgroundJobWake(), logger });
    const queue: Pick<BackgroundJobQueue, "enqueueInTransaction" | "wake"> = {
      enqueueInTransaction: async (trx, request) => {
        const receipt = await jobs.enqueueInTransaction(trx, request);
        if (fault.failOnNotesJob) throw new Error("injected failure after the notes job was written");
        return receipt;
      },
      wake: vi.fn(async () => undefined),
    };
    // The agent's own service, so its live-write side effects run for real once the signing commits.
    const agentService = new AgentService(new AgentRepository(database.kysely), new WorkspaceRepository(database.kysely));
    const localeChanges = vi.fn(async () => undefined);
    agentService.onDefaultLocaleChange(localeChanges);
    const agentWrites = { completeExternalWrite: vi.spyOn(agentService, "completeExternalWrite") };
    const service = buildJobDescriptionService({ db: database.kysely, queue, agentRepositoryOn, authoringServicesOn, starterPack, agentWrites: agentService, logger });
    return { service, queue, agentWrites, localeChanges };
  };

  const seed = async (options: { defaultAgent?: boolean } = {}) => {
    const account = await new AccountRepository(database.kysely).create({ name: "Stillwater", email: `onboarding-sign-${randomUUID()}@example.com`, passwordHash: "hash" });
    const workspace = await new WorkspaceRepository(database.kysely).create(account.id, "Stillwater workspace");
    const agents = new AgentRepository(database.kysely);
    const agent = await agents.create(workspace.id, { name: "Assistant", customInstruction: "Answer briefly." });
    const other = options.defaultAgent === false ? await agents.create(workspace.id, { name: "Front desk" }) : agent;
    await agents.setDefault(workspace.id, other.id);
    const briefs = new OnboardingBriefRepository(database.kysely);
    const { brief } = await briefs.findOrCreate({ workspaceId: workspace.id, agentId: agent.id, operatorUserId: randomUUID(), operatorLanguage: "en" });
    await briefs.setAgentLanguage({ briefId: brief.id, tag: "en" });
    for (const [key, value, origin, status] of BRIEF_SLOTS) {
      await briefs.writeSlot({ briefId: brief.id, key, value, origin, status, sourceRef: null });
    }
    return { accountId: account.id, workspaceId: workspace.id, agentId: agent.id, briefId: brief.id, operatorUserId: randomUUID() };
  };

  type Seeded = Awaited<ReturnType<typeof seed>>;

  const stateOf = async ({ workspaceId, agentId, briefId }: Seeded) => {
    const db = database.kysely;
    const agent = await new AgentRepository(db).findByIdAndWorkspaceId(agentId, workspaceId);
    const draft = await new AgentRevisionRepository(db).readDraft(workspaceId, agentId);
    return {
      name: agent?.name,
      locale: agent?.assistantDefaultLocale ?? null,
      instruction: draft?.snapshot.customInstruction ?? null,
      greeting: draft?.snapshot.greeting ?? null,
      directives: (draft?.snapshot.directives ?? []).map((directive) => directive.name),
      routines: (await db.selectFrom("routine_definition").select("name").where("agent_id", "=", agentId).execute()).map((row) => row.name),
      brief: await db.selectFrom("onboarding_briefs").select(["version", "signed_at", "signed_proposal_id"]).where("id", "=", briefId).executeTakeFirstOrThrow(),
      neverList: (await new OnboardingBriefRepository(db).listSlots(briefId)).find((slot) => slot.key === "never_list"),
      purpose: (await db.selectFrom("workspace_setup_state").select("purpose").where("workspace_id", "=", workspaceId).executeTakeFirstOrThrow()).purpose,
      jobs: (await db.selectFrom("background_jobs").select(["kind", "idempotency_key"]).where("kind", "=", "onboarding.notes_ingest").where("idempotency_key", "=", briefId).execute()).length,
      packApplies: (await db.selectFrom("agent_starter_pack_applies").select("idempotency_key").where("agent_id", "=", agentId).execute()).map((row) => row.idempotency_key),
    };
  };

  /** What a signing that did not happen leaves as it was. */
  const untouched = (state: Awaited<ReturnType<typeof stateOf>>) => {
    const { brief, neverList: _neverList, ...rest } = state;
    return { ...rest, signedAt: brief.signed_at };
  };

  const sign = async (service: ReturnType<typeof build>["service"], seeded: Seeded, excludedItemKeys: string[] = [], proposalId: string = randomUUID()) => {
    const draft = await service.draft(seeded);
    if (draft.state !== "ready") throw new Error(`expected a ready job description, got ${draft.state}`);
    const result = await service.apply({ ...seeded, versionToken: draft.versionToken, excludedItemKeys, proposalId });
    return { draft, result };
  };

  beforeAll(() => {
    database = new Database(integrationDatabaseUrl);
  });

  afterAll(async () => {
    await database.close();
  });

  it("signs the brief in one approval: draft instruction, greeting, rules and routine, the live name, the notes job", async () => {
    const seeded = await seed();
    const { service, queue, agentWrites, localeChanges } = build();

    const { draft, result } = await sign(service, seeded, ["rule:directive-2"]);

    expect(result).toMatchObject({ outcome: "applied", appliedRef: { briefId: seeded.briefId, excludedItemKeys: ["rule:directive-2"], notesQueued: true } });
    const instruction = draft.payload.items.find((entry) => entry.itemKey === "instruction")?.exactText;
    const state = await stateOf(seeded);
    expect(state).toMatchObject({
      name: "Mira",
      locale: "en",
      instruction,
      greeting: { exactWordsEnabled: true, exactContent: { variants: [{ locale: "en", body: "Hello, welcome to Stillwater Retreat. How can I help?" }] } },
      directives: ["No price promises"],
      routines: ["change-booking"],
      brief: { version: draft.payload.briefVersion + 1 },
      purpose: "The assistant answers guests' questions about stays at Stillwater Retreat.",
      jobs: 1,
    });
    expect(state.brief.signed_at).not.toBeNull();
    expect(state.neverList).toMatchObject({ origin: "operator_kept", status: "settled", value: { items: [{ itemKey: "directive-1", kept: true }, { itemKey: "directive-2", kept: false }] } });
    expect(agentWrites.completeExternalWrite).toHaveBeenCalledWith(seeded.workspaceId, expect.objectContaining({ name: "Assistant" }), expect.objectContaining({ name: "Mira" }));
    // The agent's live-write side effects ran after the commit: the default agent's workspace copy and the locale listeners.
    expect((await new WorkspaceRepository(database.kysely).findById(seeded.workspaceId))?.assistantName).toBe("Mira");
    await vi.waitFor(() => expect(localeChanges).toHaveBeenCalledWith({ workspaceId: seeded.workspaceId, agentId: seeded.agentId, defaultLocale: "en" }));
    expect(result).not.toHaveProperty("followUp");
    expect(queue.wake).toHaveBeenCalled();
    expect(await service.draft(seeded)).toEqual({ state: "signed" });
  });

  it("writes nothing twice when the same proposal is applied again", async () => {
    const seeded = await seed();
    const { service } = build();
    const proposalId = randomUUID();
    const { draft } = await sign(service, seeded, [], proposalId);

    const again = await service.apply({ ...seeded, versionToken: draft.versionToken, excludedItemKeys: [], proposalId });

    expect(again).toEqual({ outcome: "stale", reason: "brief_changed" });
    expect(await stateOf(seeded)).toMatchObject({ directives: ["No price promises", "No refunds"], routines: ["change-booking"], jobs: 1, packApplies: [`onboarding-bundle:${proposalId}`] });
  });

  it.each([
    ["the routine", { failOnRoutine: true }],
    ["the notes job, the last write", { failOnNotesJob: true }],
  ])("rolls every write back when %s fails", async (_where, fault) => {
    const seeded = await seed();
    const before = await stateOf(seeded);
    const { service, agentWrites } = build(fault);

    await expect(sign(service, seeded)).rejects.toThrow("injected failure");

    expect(await stateOf(seeded)).toEqual(before);
    expect(before).toMatchObject({ name: "Assistant", instruction: "Answer briefly.", directives: [], routines: [], purpose: null, jobs: 0 });
    expect(agentWrites.completeExternalWrite).not.toHaveBeenCalled();
  });

  it.each([
    ["a slot is edited", "brief_changed", (seeded: Seeded) =>
      new OnboardingBriefRepository(database.kysely).writeSlot({ briefId: seeded.briefId, key: "notes", value: { items: [{ text: "Check-in from 4 pm.", origin: "operator" }] }, origin: "operator", status: "settled", sourceRef: null })],
    ["the agent is renamed", "agent_changed", (seeded: Seeded) => new AgentRepository(database.kysely).update(seeded.agentId, seeded.workspaceId, { name: "Front desk" })],
  ] as const)("writes nothing when %s while the rules' coherence is checked", async (_what, reason, write) => {
    const seeded = await seed();
    let before: ReturnType<typeof untouched> | undefined;
    const { service, agentWrites } = build({
      whileCoherenceRuns: async () => {
        await write(seeded);
        before = untouched(await stateOf(seeded));
      },
    });

    const { result } = await sign(service, seeded);

    expect(result).toEqual({ outcome: "stale", reason });
    expect(untouched(await stateOf(seeded))).toEqual(before);
    expect(before).toMatchObject({ directives: [], routines: [], purpose: null, jobs: 0, signedAt: null });
    expect(agentWrites.completeExternalWrite).not.toHaveBeenCalled();
  });

  it("holds a rename that arrives once the signing has read the agent until it commits, so the rename is never lost", async () => {
    const seeded = await seed();
    let rename: Promise<unknown> | undefined;
    const { service } = build({
      whileLocked: async () => {
        rename ??= new AgentRepository(database.kysely).update(seeded.agentId, seeded.workspaceId, { name: "Front desk" }).catch((error: unknown) => error);
        await new Promise((resolve) => setTimeout(resolve, 150));
      },
    });

    const { result } = await sign(service, seeded);
    const renamed = await rename;

    expect(result).toMatchObject({ outcome: "applied" });
    // The rename waited on the agent's row, then found the agent changed under it: it fails as a conflict rather than being silently overwritten.
    expect(renamed).toMatchObject({ statusCode: 409 });
    expect((await stateOf(seeded)).name).toBe("Mira");
  });

  it("refuses a routine name taken under the lock, with every write rolled back", async () => {
    const seeded = await seed();
    const before = untouched(await stateOf(seeded));
    const { service } = build({ routineNameTakenUnderLock: true });

    const { result } = await sign(service, seeded);

    expect(result).toEqual({ outcome: "refused", reason: "name_taken" });
    expect(untouched(await stateOf(seeded))).toEqual(before);
  });

  it("leaves the setup purpose alone when the agent is not the workspace's default", async () => {
    const seeded = await seed({ defaultAgent: false });
    const { service } = build();

    const { result } = await sign(service, seeded);

    expect(result).toMatchObject({ outcome: "applied" });
    expect(await stateOf(seeded)).toMatchObject({ name: "Mira", purpose: null });
  });

  it("writes nothing when the agent's draft moves while the rules' coherence is checked", async () => {
    const seeded = await seed();
    const before = await stateOf(seeded);
    const { service } = build({
      whileCoherenceRuns: async () => {
        await new AgentRepository(database.kysely).update(seeded.agentId, seeded.workspaceId, { customInstruction: "Answer in full sentences." });
      },
    });

    const { result } = await sign(service, seeded);

    expect(result).toEqual({ outcome: "stale", reason: "agent_draft_changed" });
    expect(await stateOf(seeded)).toEqual({ ...before, instruction: "Answer in full sentences." });
  });
});
