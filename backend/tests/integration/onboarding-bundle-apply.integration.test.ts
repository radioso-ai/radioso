import { randomUUID } from "node:crypto";

import type { DirectiveCoherenceChecker } from "@radioso/conversation-contract";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { buildStarterPackApplyService } from "../../src/app/composition/agentStarterPackComposition.js";
import { buildJobDescriptionService } from "../../src/app/composition/onboardingBundleApply.js";
import { AccountRepository } from "../../src/db/repositories/accountRepository.js";
import { AgentRepository } from "../../src/db/repositories/agentRepository.js";
import { AgentRevisionRepository } from "../../src/db/repositories/agentRevisionRepository.js";
import { BackgroundJobRepository } from "../../src/db/repositories/backgroundJobRepository.js";
import { CopilotRepository } from "../../src/db/repositories/copilotRepository.js";
import { CopilotThreadRepository } from "../../src/db/repositories/copilotThreadRepository.js";
import { OnboardingBriefRepository } from "../../src/db/repositories/onboardingBriefRepository.js";
import { RoutineDefinitionRepository } from "../../src/db/repositories/routineDefinitionRepository.js";
import { WorkspaceRepository } from "../../src/db/repositories/workspaceRepository.js";
import { AgentService, AuthoredDirectiveService } from "../../src/modules/agents/public.js";
import type { StarterPackApplyService } from "../../src/modules/agentStarterPack/public.js";
import type { SlotKey, SlotOrigin, SlotStatus } from "../../src/modules/onboarding/contracts/slots.js";
import { LaunchCards, createNotesIngestJobHandler } from "../../src/modules/onboarding/public.js";
import {
  OperatorCopilotService,
  createOnboardingBundleProposalAdapter,
  firstPartyCopilotProposalTargetTypes,
  type CopilotModeContribution,
  type CopilotToolDescriptor,
} from "../../src/modules/operatorCopilot/public.js";
import { createOnboardingCopilotTools } from "../../src/modules/operatorCopilot/tools/onboarding.js";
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

  const seed = async (options: { defaultAgent?: boolean; agentLanguage?: string } = {}) => {
    const account = await new AccountRepository(database.kysely).create({ name: "Stillwater", email: `onboarding-sign-${randomUUID()}@example.com`, passwordHash: "hash" });
    const workspace = await new WorkspaceRepository(database.kysely).create(account.id, "Stillwater workspace");
    const agents = new AgentRepository(database.kysely);
    const agent = await agents.create(workspace.id, { name: "Assistant", customInstruction: "Answer briefly." });
    const other = options.defaultAgent === false ? await agents.create(workspace.id, { name: "Front desk" }) : agent;
    await agents.setDefault(workspace.id, other.id);
    const briefs = new OnboardingBriefRepository(database.kysely);
    const { brief } = await briefs.findOrCreate({ workspaceId: workspace.id, agentId: agent.id, operatorUserId: randomUUID(), operatorLanguage: "en" });
    await briefs.setAgentLanguage({ briefId: brief.id, tag: options.agentLanguage ?? "en" });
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

  it("reads the go-live card from the signed brief: what was applied, without the unticked rule, and queues the card's post once", async () => {
    const seeded = await seed();
    const { service } = build();
    await sign(service, seeded, ["rule:directive-2"]);
    const launch = new LaunchCards({
      briefs: new OnboardingBriefRepository(database.kysely),
      live: { read: async () => ({ published: false, hasPublicDoor: false }) },
      conversations: { facts: async () => null },
      audit: { record: async () => undefined },
    });

    expect(await launch.presentGoLive({ workspaceId: seeded.workspaceId, cardRef: { briefId: seeded.briefId } })).toMatchObject({
      agentId: seeded.agentId, published: false, guestsGet: { rules: 1, routineName: "change-booking", greeting: true },
    });
    const jobs = await database.kysely.selectFrom("background_jobs").select("idempotency_key").where("kind", "=", "onboarding.go_live").where("idempotency_key", "=", seeded.briefId).execute();
    expect(jobs).toHaveLength(1);
  });

  it("counts no routine on the go-live card when the routine was unticked", async () => {
    const seeded = await seed();
    const { service } = build();
    await sign(service, seeded, ["routine"]);
    const launch = new LaunchCards({
      briefs: new OnboardingBriefRepository(database.kysely),
      live: { read: async () => ({ published: false, hasPublicDoor: false }) },
      conversations: { facts: async () => null },
      audit: { record: async () => undefined },
    });
    expect(await launch.presentGoLive({ workspaceId: seeded.workspaceId, cardRef: { briefId: seeded.briefId } })).toMatchObject({ guestsGet: { rules: 2, routineName: null } });
  });

  it("signs a brief whose stored language is a language's name, with the greeting and a locale tag from the operator's language", async () => {
    // What an earlier detector stored: the language's name, not its tag.
    const seeded = await seed({ agentLanguage: "English" });
    const { service } = build();

    const { draft, result } = await sign(service, seeded, []);

    expect(draft.payload.items.map((entry) => entry.itemKey)).toContain("greeting");
    expect(result).toMatchObject({ outcome: "applied" });
    expect(await stateOf(seeded)).toMatchObject({ locale: "en", greeting: { exactContent: { variants: [{ locale: "en" }] } } });
  });

  it("reports the signing applied and writes nothing twice when the same proposal is applied again, and stale for another", async () => {
    const seeded = await seed();
    const { service } = build();
    const proposalId = randomUUID();
    const { draft } = await sign(service, seeded, [], proposalId);

    const again = await service.apply({ ...seeded, versionToken: draft.versionToken, excludedItemKeys: [], proposalId });
    const other = await service.apply({ ...seeded, versionToken: draft.versionToken, excludedItemKeys: [], proposalId: randomUUID() });

    expect(again).toEqual({ outcome: "applied", appliedRef: { briefId: seeded.briefId, agentId: seeded.agentId, alreadySigned: true } });
    expect(other).toEqual({ outcome: "stale", reason: "brief_changed" });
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

  /** Ray over Postgres with the job description proposal, and its propose tool calling the thread's brief. */
  const ray = async (service: ReturnType<typeof build>["service"], seeded: Seeded) => {
    const repository = new CopilotRepository(database.kysely, firstPartyCopilotProposalTargetTypes);
    const audits: Array<{ eventType: string; metadata: Record<string, unknown> }> = [];
    const auditService = { record: async (event: { eventType: string; metadata: Record<string, unknown> }) => { audits.push(event); } };
    const copilot = new OperatorCopilotService({
      contributedProposals: { targetTypes: firstPartyCopilotProposalTargetTypes, adapters: [], contributions: [] },
      repository,
      capabilityRunner: { runStreaming: vi.fn() },
      usageLimitPolicy: { reserveAnswer: async () => ({ commit: async () => {}, release: async () => {} }) } as unknown as ConstructorParameters<typeof OperatorCopilotService>[0]["usageLimitPolicy"],
      auditService,
      workspaceRouteKeyResolver: { resolveWorkspaceKey: async () => "stillwater" },
      prompt: "You are Ray.",
      tools: [],
      proposalAdapters: [createOnboardingBundleProposalAdapter({ bundle: service })],
      currentAuthorization: { hasAllPermissions: async () => true },
    });
    await database.query("INSERT INTO users (id, email, password_hash) VALUES ($1,$2,$3)", [seeded.operatorUserId, `onboarding-sign-operator-${seeded.operatorUserId}@example.com`, "hash"]);
    const conversation = await repository.createConversation({ workspaceId: seeded.workspaceId, operatorUserId: seeded.operatorUserId, title: null });
    const onboarding = {
      jobDescription: async () => {
        const draft = await service.draft(seeded);
        if (draft.state === "signed") throw new Error("expected an unsigned brief");
        return draft.state === "ready" ? { ...draft, briefId: seeded.briefId } : draft;
      },
    } as unknown as CopilotModeContribution["tools"]["onboarding"];
    const tool = createOnboardingCopilotTools({ onboarding, onboardingCards: new CopilotThreadRepository(database.kysely), proposalRepository: repository, auditService })
      .find((descriptor) => descriptor.name === "propose_job_description") as CopilotToolDescriptor;
    const context = {
      workspaceId: seeded.workspaceId, accountId: seeded.accountId, operatorUserId: seeded.operatorUserId, surface: "dashboard" as const, copilotConversationId: conversation.id,
      currentAuthorization: { hasAllPermissions: async () => true },
      pageContext: { view: "other" as const, agentId: null, conversationId: null, selection: null, entities: [] },
    };
    const propose = async () => await tool.createTool(context).invoke({}, { signal: new AbortController().signal } as never) as { proposalId: string; targetType: string; targetLabel: string };
    const card = (proposalId: string) => copilot.getProposal({ workspaceId: seeded.workspaceId, operatorUserId: seeded.operatorUserId, proposalId });
    const apply = (proposalId: string, excludedItemKeys: string[]) =>
      copilot.applyProposal({ workspaceId: seeded.workspaceId, accountId: seeded.accountId, operatorUserId: seeded.operatorUserId, surface: "dashboard", proposalId, excludedItemKeys });
    return { propose, card, apply, audits };
  };

  it("signs a brief Ray proposed: drafts on the agent, the name live, the unticked rule left out, and the notes read", async () => {
    const seeded = await seed();
    const { service } = build();
    const { propose, card, apply, audits } = await ray(service, seeded);

    const stale = await propose();
    expect(stale).toMatchObject({ targetType: "onboarding_bundle", targetLabel: "Mira" });
    // Asking again at the same version hands the pending card back rather than drafting a second.
    expect((await propose()).proposalId).toBe(stale.proposalId);
    expect(await card(stale.proposalId)).toMatchObject({ currentVersionMatches: true, preview: { targetLabel: "Mira" } });
    // An edited slot moves the brief on, so the card drafted before it goes stale and Ray drafts again.
    await new OnboardingBriefRepository(database.kysely).writeSlot({ briefId: seeded.briefId, key: "notes", value: { items: [{ text: "Check-in is from 3 pm.", origin: "operator" }, { text: "Dogs are welcome.", origin: "operator" }] }, origin: "operator", status: "settled", sourceRef: null });
    expect(await card(stale.proposalId)).toMatchObject({ currentVersionMatches: false });
    const fresh = await propose();

    await expect(apply(fresh.proposalId, ["rule:directive-2"])).resolves.toMatchObject({ status: "applied", appliedRef: { excludedItemKeys: ["rule:directive-2"], notesQueued: true } });

    const state = await stateOf(seeded);
    expect(state).toMatchObject({
      name: "Mira",
      instruction: expect.stringContaining("The assistant answers guests' questions about stays at Stillwater Retreat."),
      greeting: { exactWordsEnabled: true, exactContent: { variants: [{ locale: "en", body: "Hello, welcome to Stillwater Retreat. How can I help?" }] } },
      directives: ["No price promises"],
      routines: ["change-booking"],
      brief: { signed_proposal_id: fresh.proposalId },
      jobs: 1,
    });
    expect(state.neverList).toMatchObject({ value: { items: [{ itemKey: "directive-1", kept: true }, { itemKey: "directive-2", kept: false }] } });
    expect(audits.find((event) => event.eventType === "copilot.proposal.applied")?.metadata).toMatchObject({ proposalId: fresh.proposalId, targetType: "onboarding_bundle", excludedItemCount: 1 });
    await expect(apply(stale.proposalId, [])).resolves.toMatchObject({ status: "stale" });

    // The queued notes job reads the notes into one document keyed by the brief.
    const documents = { createText: vi.fn(async () => ({ documentId: randomUUID() })) };
    const notes = createNotesIngestJobHandler({ briefs: new OnboardingBriefRepository(database.kysely), documents });
    const queued = await database.kysely.selectFrom("background_jobs").select("payload").where("kind", "=", "onboarding.notes_ingest").where("idempotency_key", "=", seeded.briefId).executeTakeFirstOrThrow();
    await notes.run(queued.payload, { jobId: "job", attempt: 1, signal: new AbortController().signal });
    expect(documents.createText).toHaveBeenCalledWith({ workspaceId: seeded.workspaceId, title: "Notes from you", key: `onboarding-notes:${seeded.briefId}`, content: "Check-in is from 3 pm.\n\nDogs are welcome." });
  });

  it("marks an unticked routine declined and writes no routine, and refuses an item the card cannot untick", async () => {
    const seeded = await seed();
    const { service } = build();
    const { propose, apply } = await ray(service, seeded);
    const { proposalId } = await propose();

    await expect(apply(proposalId, ["name"])).rejects.toMatchObject({ statusCode: 400, code: "selection_invalid" });
    await expect(apply(proposalId, ["routine"])).resolves.toMatchObject({ status: "applied" });

    expect(await stateOf(seeded)).toMatchObject({ routines: [], directives: ["No price promises", "No refunds"] });
    expect((await new OnboardingBriefRepository(database.kysely).listSlots(seeded.briefId)).find((slot) => slot.key === "routine")).toMatchObject({ status: "declined" });
  });
});
