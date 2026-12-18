import { describe, expect, it, vi } from "vitest";

import type { OnboardingMessages } from "../../../src/modules/onboarding/contracts/briefs.js";
import type { JobDescriptionDraft, JobDescriptionPayload } from "../../../src/modules/onboarding/contracts/jobDescription.js";
import type { PackDrafter } from "../../../src/modules/onboarding/contracts/reading.js";
import { createAssembleJobHandler } from "../../../src/modules/onboarding/assembleJob.js";
import type { InterviewCard } from "../../../src/modules/onboarding/domain/interviewCards.js";
import { createJobDescriptionOffer } from "../../../src/modules/onboarding/jobDescriptionOffer.js";
import { onboardingJobRequests, procedureDigest, SKIPPED_PROCEDURE } from "../../../src/modules/onboarding/jobs.js";
import { InMemoryBriefStore } from "../../support/inMemoryOnboarding.js";

const WORKSPACE = "6f1c2a8e-0b7d-4c55-9a3e-1d2f3a4b5c6d";
const AGENT = "0c9b8a7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";
const OPERATOR = "3a2b1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d";
const PROCEDURE = "Wenn jemand eine Buchung ändern will, frage nach dem Namen und dem neuen Datum und gib den Fall an uns weiter.";

const context = () => ({ jobId: "job", attempt: 1, signal: new AbortController().signal });

const directive = { name: "no-prices-by-chat", condition: { kind: "always" as const }, action: "Never quote a price in the chat." };
const draftedRoutine = {
  draft: { name: "change-booking", enabled: true, activation: { triggerDescription: "Ändern", gateRef: null, priority: 0, reentryMode: "once_per_conversation" as const }, slots: [], steps: [{ stableStepId: "ask", kind: "chat" as const, toolRef: null, instruction: "Frage.", ordinal: 0, metadata: {} }], transitions: [], terminals: [{ stableStepId: "end", kind: "complete" as const, instruction: null, ordinal: 0 }] },
  origin: "repaired" as const,
  validation: { ok: true, diagnostics: [] },
};

const THREAD = "8e7d6c5b-4a3f-4e2d-9c1b-0a9f8e7d6c5b";

const jobItem = (itemKey: string, excludable: boolean): JobDescriptionPayload["items"][number] =>
  ({ itemKey, kind: "rule", lifecycle: "draft", excludable, line: null, origin: null, sourceRef: null, exactText: null, nameTaken: false });
const readyDraft = (briefId: string, versionToken = "jd1.a.b.c"): Extract<JobDescriptionDraft, { state: "ready" }> => ({
  state: "ready",
  payload: { name: "Mira", summary: "Answers guests.", presentation: { agentPublished: false, routineDrafted: true }, briefId, briefVersion: 4, items: [jobItem("name", false), jobItem("rule:directive-1", true), jobItem("routine", true)] },
  versionToken,
});

type OfferOptions = { drafts?: (briefId: string) => JobDescriptionDraft[]; openCard?: InterviewCard | null; offered?: OnboardingMessages["offerJobDescription"] };

const world = async (options: { drafter?: PackDrafter["draft"]; purpose?: string; agentLanguage?: string | null } & OfferOptions = {}) => {
  const briefs = new InMemoryBriefStore();
  const { brief } = await briefs.findOrCreate({ workspaceId: WORKSPACE, agentId: AGENT, operatorUserId: OPERATOR, operatorLanguage: "de" });
  if (options.agentLanguage !== null) await briefs.setAgentLanguage({ briefId: brief.id, tag: options.agentLanguage ?? "el" });
  await briefs.writeSlot({ briefId: brief.id, key: "procedure", value: { text: PROCEDURE }, origin: "operator", status: "settled", sourceRef: null });
  await briefs.writeSlot({ briefId: brief.id, key: "business_name", value: { text: "Stillwater Retreat", confidence: "high" }, origin: "source", status: "proposed", sourceRef: null });
  await briefs.writeSlot({ briefId: brief.id, key: "first_question", value: { text: "Gibt es Parkplätze?", language: null }, origin: "operator", status: "settled", sourceRef: null });
  await briefs.writeSlot({ briefId: brief.id, key: "needs_person", value: { items: [{ situation: "Gruppenbuchungen", quote: "", confidence: "high", sourceRef: null }] }, origin: "source", status: "proposed", sourceRef: null });
  const drafter = { draft: vi.fn(options.drafter ?? (async () => ({ directives: [directive], routine: draftedRoutine }))) };
  const models = { complete: vi.fn(async () => JSON.stringify({ text: options.purpose ?? "Der Assistent beantwortet Fragen zu Stillwater Retreat und nimmt Buchungsänderungen auf." })) };
  const metrics = { incrementCounter: vi.fn(), observeHistogram: vi.fn() };
  const logger = { warn: vi.fn() };
  const messages = { offerJobDescription: vi.fn<OnboardingMessages["offerJobDescription"]>(options.offered ?? (async () => undefined)) };
  // Each draft is read in turn; the last one stays.
  const drafts = options.drafts?.(brief.id) ?? [readyDraft(brief.id)];
  const jobDescription = { draft: vi.fn(async () => (drafts.length > 1 ? drafts.shift() : drafts[0]) ?? readyDraft(brief.id)) };
  const offer = createJobDescriptionOffer({ briefs, messages, jobDescription, openCard: async () => options.openCard ?? null, metrics, logger });
  const handler = createAssembleJobHandler({ briefs, packs: drafter, models, metrics, telemetry: { emit: vi.fn(async () => null) }, logger, offer });
  const payload = { workspaceId: WORKSPACE, briefId: brief.id, procedureDigest: procedureDigest(PROCEDURE) };
  const awaitJobDescription = async () => {
    await briefs.bindConversation({ briefId: brief.id, conversationId: THREAD });
    const bound = briefs.briefs.get(brief.id)!;
    await briefs.replaceObserved({ briefId: brief.id, expected: bound.observed, next: { ...bound.observed, jobDescriptionAwaited: true } });
  };
  const awaited = () => briefs.briefs.get(brief.id)?.observed.jobDescriptionAwaited === true;
  return { briefs, brief, drafter, models, metrics, logger, handler, payload, messages, jobDescription, awaitJobDescription, awaited };
};

describe("onboarding.assemble", () => {
  it("drafts from the operator's procedure and writes the routine, the never list and the purpose", async () => {
    const w = await world();

    await expect(w.handler.run(w.payload, context())).resolves.toBeUndefined();

    expect(w.drafter.draft).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: WORKSPACE,
      agentId: AGENT,
      purpose: PROCEDURE,
      procedure: PROCEDURE,
      language: "el",
      facts: { businessName: "Stillwater Retreat", firstQuestion: "Gibt es Parkplätze?", handOffSituations: ["Gruppenbuchungen"] },
      // The procedure says what happens when a visitor needs a person, so its routine hands off.
      requiresHandOff: true,
    }));
    expect(w.briefs.slotValue(w.brief.id, "routine")).toMatchObject({ origin: "repaired", validation: { ok: true } });
    expect((await w.briefs.listSlots(w.brief.id)).find((slot) => slot.key === "routine")).toMatchObject({ origin: "generated", status: "proposed" });
    expect(w.briefs.slotValue(w.brief.id, "never_list")).toEqual({
      items: [{ itemKey: "directive-1", directive, origin: "generated", kept: true }],
    });
    expect(w.briefs.slotValue(w.brief.id, "purpose")).toEqual({ text: "Der Assistent beantwortet Fragen zu Stillwater Retreat und nimmt Buchungsänderungen auf." });
    expect(w.metrics.incrementCounter).toHaveBeenCalledWith("onboarding_routine_origin_total", expect.objectContaining({ labels: { origin: "repaired" } }));
  });

  it("asks for the purpose in the operator's language, from facts, and cuts it at a sentence of at most 600 characters", async () => {
    const sentence = "Der Assistent beantwortet Fragen zum Haus. ";
    const w = await world({ purpose: sentence.repeat(30) });

    await w.handler.run(w.payload, context());

    const call = (w.models.complete.mock.calls as unknown as [{ prompt: string; schemaName: string; operation: string }][])[0][0];
    expect(call.operation).toBe("purpose");
    expect(call.prompt).toContain("\"de\"");
    expect(call.prompt).toContain(PROCEDURE);
    expect(call.prompt).not.toContain("{{");
    const purpose = (w.briefs.slotValue(w.brief.id, "purpose") as { text: string }).text;
    expect(purpose.length).toBeLessThanOrEqual(600);
    expect(purpose.endsWith("Haus.")).toBe(true);
  });

  it.each([
    ["Greek", "Ο βοηθός απαντά σε ερωτήσεις για το σπίτι. ".repeat(20), "el"],
    ["emoji", "Der Assistent hilft gern 😀 mit Fragen. ".repeat(30), "de"],
    ["one very long sentence with emoji", "Hilfe 😀 ".repeat(200), "de"],
  ])("never cuts a %s purpose through a character or surrogate pair", async (_name, purposeText, language) => {
    const w = await world({ purpose: purposeText });
    await w.briefs.setAgentLanguage({ briefId: w.brief.id, tag: language });

    await w.handler.run(w.payload, context());

    const purpose = (w.briefs.slotValue(w.brief.id, "purpose") as { text: string }).text;
    expect(purpose.length).toBeLessThanOrEqual(600);
    expect(purpose).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/u);
    expect(JSON.parse(JSON.stringify(purpose))).toBe(purpose);
  });

  it("marks the routine skipped, and keeps the never list, when no routine could be written", async () => {
    const w = await world({ drafter: async () => ({ directives: [directive], routine: null }) });

    await w.handler.run(w.payload, context());

    expect((await w.briefs.listSlots(w.brief.id)).find((slot) => slot.key === "routine")).toMatchObject({ status: "skipped" });
    expect(w.briefs.slotValue(w.brief.id, "never_list")).toMatchObject({ items: [expect.objectContaining({ itemKey: "directive-1" })] });
    expect(w.metrics.incrementCounter).toHaveBeenCalledWith("onboarding_routine_origin_total", expect.objectContaining({ labels: { origin: "none" } }));
  });

  it("never replaces a never list the operator has already shaped", async () => {
    const w = await world();
    await w.briefs.writeSlot({ briefId: w.brief.id, key: "never_list", value: { items: [] }, origin: "operator_kept", status: "settled", sourceRef: null });

    await w.handler.run(w.payload, context());

    expect(w.briefs.slotValue(w.brief.id, "never_list")).toEqual({ items: [] });
  });

  it.each([
    ["the brief is gone", async (w: Awaited<ReturnType<typeof world>>) => ({ ...w.payload, briefId: "11111111-1111-4111-8111-111111111111" }), "brief_gone"],
    ["the procedure was changed", async (w: Awaited<ReturnType<typeof world>>) => ({ ...w.payload, procedureDigest: procedureDigest("something else") }), "stale_answer"],
  ])("skips when %s", async (_name, payloadOf, reason) => {
    const w = await world();

    await expect(w.handler.run(await payloadOf(w), context())).resolves.toEqual({ skipped: reason });
    expect(w.drafter.draft).not.toHaveBeenCalled();
  });

  it("skips a typed procedure's job once the operator has skipped the procedure instead", async () => {
    const w = await world();
    await w.briefs.writeSlot({ briefId: w.brief.id, key: "procedure", value: {}, origin: "operator", status: "skipped", sourceRef: null });

    await expect(w.handler.run(w.payload, context())).resolves.toEqual({ skipped: "stale_answer" });
    expect(w.drafter.draft).not.toHaveBeenCalled();
  });

  it("skips while the procedure is still unanswered", async () => {
    const w = await world();
    await w.briefs.writeSlot({ briefId: w.brief.id, key: "procedure", value: {}, origin: "assumed", status: "pending", sourceRef: null });

    await expect(w.handler.run(w.payload, context())).resolves.toEqual({ skipped: "not_ready" });
  });

  describe("when the operator skipped the procedure", () => {
    const skippedWorld = async (options: Parameters<typeof world>[0] = {}) => {
      const w = await world(options);
      await w.briefs.writeSlot({ briefId: w.brief.id, key: "procedure", value: {}, origin: "operator", status: "skipped", sourceRef: null });
      return { ...w, payload: { ...w.payload, procedureDigest: SKIPPED_PROCEDURE } };
    };

    it("drafts the pack with no procedure, from the business facts, and writes the routine, the rules and the purpose", async () => {
      const w = await skippedWorld();

      await expect(w.handler.run(w.payload, context())).resolves.toBeUndefined();

      const request = w.drafter.draft.mock.calls[0]?.[0];
      if (!request) throw new Error("the pack was not drafted");
      expect(request).not.toHaveProperty("procedure");
      expect(request).toMatchObject({
        workspaceId: WORKSPACE,
        agentId: AGENT,
        language: "el",
        facts: { businessName: "Stillwater Retreat", firstQuestion: "Gibt es Parkplätze?", handOffSituations: ["Gruppenbuchungen"] },
        requiresHandOff: true,
      });
      expect(request.purpose).toContain("Stillwater Retreat");
      expect(request.purpose).toContain("Gibt es Parkplätze?");
      expect(w.briefs.slotValue(w.brief.id, "routine")).toMatchObject({ validation: { ok: true } });
      expect(w.briefs.slotValue(w.brief.id, "never_list")).toMatchObject({ items: [expect.objectContaining({ itemKey: "directive-1" })] });
      expect(w.briefs.slotValue(w.brief.id, "purpose")).toEqual({ text: expect.any(String) });
      expect(w.metrics.incrementCounter).toHaveBeenCalledWith("onboarding_routine_origin_total", expect.objectContaining({ labels: { origin: "message_taking" } }));
    });

    it("asks for the purpose with no procedure in the prompt", async () => {
      const w = await skippedWorld();

      await w.handler.run(w.payload, context());

      const call = (w.models.complete.mock.calls as unknown as [{ prompt: string }][])[0][0];
      expect(call.prompt).not.toContain("{{");
      expect(call.prompt).toMatch(/<procedure>\s*null\s*<\/procedure>/);
      expect(call.prompt).toContain("Stillwater Retreat");
    });

    it("still skips when the operator types a procedure meanwhile, leaving the typed procedure's own job to write", async () => {
      const w = await skippedWorld();
      w.drafter.draft.mockImplementationOnce(async () => {
        await w.briefs.writeSlot({ briefId: w.brief.id, key: "procedure", value: { text: PROCEDURE }, origin: "operator", status: "settled", sourceRef: null });
        return { directives: [directive], routine: draftedRoutine };
      });

      await expect(w.handler.run(w.payload, context())).resolves.toEqual({ skipped: "stale_answer" });
      expect(w.briefs.slotValue(w.brief.id, "routine")).toBeUndefined();
    });

    it("on dead letter, marks what is missing skipped so the brief stops waiting", async () => {
      const w = await skippedWorld();

      await w.handler.onDeadLetter?.(w.payload, { attempt: 3 } as never);

      const slots = await w.briefs.listSlots(w.brief.id);
      for (const key of ["routine", "never_list", "purpose"] as const) expect(slots.find((slot) => slot.key === key)).toMatchObject({ status: "skipped" });
    });
  });

  it("writes nothing when the procedure changes while the draft runs", async () => {
    const w = await world();
    w.drafter.draft.mockImplementationOnce(async () => {
      await w.briefs.writeSlot({ briefId: w.brief.id, key: "procedure", value: { text: "A different procedure." }, origin: "operator", status: "settled", sourceRef: null });
      return { directives: [directive], routine: draftedRoutine };
    });

    await expect(w.handler.run(w.payload, context())).resolves.toEqual({ skipped: "stale_answer" });
    expect(w.briefs.slotValue(w.brief.id, "routine")).toBeUndefined();
  });

  it("keeps the routine and the rules when the purpose call fails, and retries the job for the purpose", async () => {
    const w = await world();
    w.models.complete.mockRejectedValueOnce(new Error("provider down"));

    await expect(w.handler.run(w.payload, context())).rejects.toThrow("provider down");

    expect(w.briefs.slotValue(w.brief.id, "routine")).toMatchObject({ origin: "repaired" });
    expect(w.briefs.slotValue(w.brief.id, "never_list")).toMatchObject({ items: [expect.anything()] });
    expect(w.briefs.slotValue(w.brief.id, "purpose")).toBeUndefined();
  });

  it("on dead letter, marks what is still missing as skipped and leaves what exists", async () => {
    const w = await world();
    await w.briefs.writeSlot({ briefId: w.brief.id, key: "purpose", value: { text: "Already here." }, origin: "generated", status: "proposed", sourceRef: null });

    await w.handler.onDeadLetter?.(w.payload, { attempt: 3 } as never);

    const slots = await w.briefs.listSlots(w.brief.id);
    expect(slots.find((slot) => slot.key === "routine")).toMatchObject({ status: "skipped" });
    expect(slots.find((slot) => slot.key === "never_list")).toMatchObject({ status: "skipped" });
    expect(slots.find((slot) => slot.key === "purpose")).toMatchObject({ status: "proposed", value: { text: "Already here." } });
  });

  it("on dead letter, does not touch the brief when the procedure has since changed", async () => {
    const w = await world();

    await w.handler.onDeadLetter?.({ ...w.payload, procedureDigest: procedureDigest("an older procedure") }, { attempt: 3 } as never);

    expect(w.briefs.slotValue(w.brief.id, "routine")).toBeUndefined();
  });

  it("is enqueued once per procedure", () => {
    const request = onboardingJobRequests.assemble({ workspaceId: WORKSPACE, briefId: AGENT, procedureDigest: procedureDigest(PROCEDURE) });
    const again = onboardingJobRequests.assemble({ workspaceId: WORKSPACE, briefId: AGENT, procedureDigest: procedureDigest(PROCEDURE) });

    expect(request.kind).toBe("onboarding.assemble");
    expect(again.idempotencyKey).toBe(request.idempotencyKey);
    expect(onboardingJobRequests.assemble({ workspaceId: WORKSPACE, briefId: AGENT, procedureDigest: procedureDigest("other") }).idempotencyKey).not.toBe(request.idempotencyKey);
  });
});

describe("offering the job description Ray waited for", () => {
  const offeredOutcome = (w: Awaited<ReturnType<typeof world>>) =>
    w.metrics.incrementCounter.mock.calls.filter(([name]) => name === "onboarding_job_description_offers_total").map(([, options]) => (options as { labels: { outcome: string } }).labels.outcome);

  it("offers it in the thread once the drafts land, keyed on the brief and its version, and only once", async () => {
    const w = await world();
    await w.awaitJobDescription();

    await w.handler.run(w.payload, context());
    await w.handler.run(w.payload, context());

    expect(w.messages.offerJobDescription).toHaveBeenCalledTimes(1);
    expect(w.messages.offerJobDescription).toHaveBeenCalledWith({
      workspaceId: WORKSPACE, conversationId: THREAD, operatorUserId: OPERATOR, language: "de",
      eventId: `onboarding.job_description_ready:${w.brief.id}:jd1.a.b.c`,
      event: { kind: "onboarding.job_description_ready", facts: { items: 3, excludable: 2, agentPublished: false } },
      draft: { briefId: w.brief.id, payload: readyDraft(w.brief.id).payload, versionToken: "jd1.a.b.c" },
    });
    expect(w.awaited()).toBe(false);
    expect(offeredOutcome(w)).toEqual(["posted"]);
  });

  it("offers nothing when the brief never waited for it", async () => {
    const w = await world();

    await w.handler.run(w.payload, context());

    expect(w.messages.offerJobDescription).not.toHaveBeenCalled();
    expect(offeredOutcome(w)).toEqual([]);
  });

  it("drafts once more after putting the mark back, so a job that ended the wait meanwhile is still offered", async () => {
    const w = await world({ drafts: (briefId) => [{ state: "not_ready", waitingFor: ["identity_options"] }, readyDraft(briefId)] });
    await w.awaitJobDescription();

    await w.handler.run(w.payload, context());

    expect(w.jobDescription.draft).toHaveBeenCalledTimes(2);
    expect(w.messages.offerJobDescription).toHaveBeenCalledTimes(1);
    expect(w.awaited()).toBe(false);
  });

  it("keeps waiting when the description still waits, a card is still open, or the offer fails, and the job still completes", async () => {
    const waiting = await world({ drafts: () => [{ state: "not_ready", waitingFor: ["identity_options"] }] });
    await waiting.awaitJobDescription();
    await expect(waiting.handler.run(waiting.payload, context())).resolves.toBeUndefined();
    expect(waiting.awaited()).toBe(true);
    expect(offeredOutcome(waiting)).toEqual(["not_ready"]);

    const carded = await world({ openCard: { card: "voice" } });
    await carded.awaitJobDescription();
    await carded.handler.run(carded.payload, context());
    expect(carded.messages.offerJobDescription).not.toHaveBeenCalled();
    expect(carded.awaited()).toBe(true);
    expect(offeredOutcome(carded)).toEqual(["card_open"]);

    const failing = await world({ offered: async () => { throw new TypeError("thread gone"); } });
    await failing.awaitJobDescription();
    await expect(failing.handler.run(failing.payload, context())).resolves.toBeUndefined();
    expect(failing.awaited()).toBe(true);
    expect(failing.logger.warn).toHaveBeenCalledWith({ workspaceId: WORKSPACE, briefId: failing.brief.id, errorClass: "TypeError" }, "onboarding_job_description_offer_failed");
    expect(offeredOutcome(failing)).toEqual(["failed"]);
  });

  it("offers it once the job gives up, since the skipped drafts end the wait", async () => {
    const w = await world();
    await w.awaitJobDescription();

    await w.handler.onDeadLetter?.(w.payload, { jobId: "job", attempt: 3, error: new Error("x") } as never);

    expect(w.messages.offerJobDescription).toHaveBeenCalledTimes(1);
  });
});

