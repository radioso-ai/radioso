import { describe, expect, it, vi } from "vitest";

import { AppError } from "../../../src/shared/domain/errors.js";
import { USAGE_LIMIT_EXCEEDED_CODE } from "../../../src/shared/domain/usageLimitPolicy.js";

import type { OnboardingModelCalls } from "../../../src/modules/onboarding/contracts/reading.js";
import { VOICE_STYLE_MAX_LENGTH, type SlotKey } from "../../../src/modules/onboarding/contracts/slots.js";
import { createIdentityOptionsJobHandler } from "../../../src/modules/onboarding/identityOptionsJob.js";
import { questionDigest } from "../../../src/modules/onboarding/jobs.js";
import { createNotesIngestJobHandler } from "../../../src/modules/onboarding/notesIngestJob.js";
import { createFirstAnswerJobHandler } from "../../../src/modules/onboarding/public.js";
import { FakeSourceProgress, InMemoryBriefStore, RecordingJobQueue, inMemoryOnboardingService, openTurnRoom } from "../../support/inMemoryOnboarding.js";

const WORKSPACE = "6f1c2a8e-0b7d-4c55-9a3e-1d2f3a4b5c6d";
const AGENT = "0c9b8a7d-6e5f-4a3b-8c2d-1e0f9a8b7c6d";
const OPERATOR = "3a2b1c0d-9e8f-4a7b-8c6d-5e4f3a2b1c0d";
const SESSION = "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const TURN = "2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e";
const ATTEMPT = "3c4d5e6f-7a8b-4c9d-8e1f-2a3b4c5d6e7f";
const PAGE_DOC = "4e3d2c1b-0a9f-4e8d-8c7b-6a5f4e3d2c1b";
const QUESTION = "Is there parking?";

const context = (attempt = 1) => ({ jobId: "job", attempt, signal: new AbortController().signal });

const world = async (operatorLanguage = "de") => {
  const briefs = new InMemoryBriefStore();
  const jobs = new RecordingJobQueue();
  const { brief } = await briefs.findOrCreate({ workspaceId: WORKSPACE, agentId: AGENT, operatorUserId: OPERATOR, operatorLanguage });
  await briefs.setAgentLanguage({ briefId: brief.id, tag: "en" });
  const write = (key: SlotKey, value: unknown, origin: "source" | "operator" | "generated" = "source", status: "proposed" | "settled" = "proposed") =>
    briefs.writeSlot({ briefId: brief.id, key, value, origin, status, sourceRef: null });
  const observability = { metrics: { incrementCounter: vi.fn(), observeHistogram: vi.fn() }, telemetry: { emit: vi.fn(async () => null) }, logger: { warn: vi.fn() } };
  return { briefs, jobs, brief, write, observability };
};

const firstAnswer = { question: QUESTION, testSessionId: SESSION, turnId: TURN, attemptId: ATTEMPT, readSoFar: { pages: 4, files: 0 }, cited: [] };

const modelVoice = (label: string, overrides: Record<string, unknown> = {}) => ({
  label,
  line: `${label}, kurz und klar.`,
  style: "Spricht wie die Rezeption an einem ruhigen Morgen.",
  greeting: "Hello, welcome to Stillwater Retreat. How can I help?",
  sample: `${label}: yes, there is free parking behind the main house.`,
  sourceSample: null,
  ...overrides,
});

const modelOutput = (overrides: { voices?: unknown[]; names?: unknown[] } = {}) => JSON.stringify({
  voices: overrides.voices ?? [modelVoice("Warm", { sourceSample: "V1" }), modelVoice("Knapp"), modelVoice("Förmlich")],
  names: overrides.names ?? [{ text: "Mira", reason: "Kurz und freundlich." }, { text: "Ada", reason: "Leicht zu merken." }, { text: "Lou", reason: "Klingt nahbar." }],
});

describe("onboarding.identity_options", () => {
  const handlerFor = (w: Awaited<ReturnType<typeof world>>, complete?: OnboardingModelCalls["complete"]) => {
    const answers = { readAnswer: vi.fn(async () => "Yes, there is free parking behind the main house, and the shuttle meets the 10:05 train.") };
    const models = { complete: vi.fn(complete ?? (async () => modelOutput())) };
    return { handler: createIdentityOptionsJobHandler({ ...w.observability, briefs: w.briefs, answers, models }), answers, models };
  };

  const seed = async (w: Awaited<ReturnType<typeof world>>) => {
    await w.write("business_name", { text: "Stillwater Retreat", confidence: "high" });
    await w.write("voice_samples", { found: true, samples: [{ label: "Warm", excerpt: "We keep the kettle on for you.", sourceRef: { kind: "page", documentId: PAGE_DOC, url: "https://stillwater.example/" } }] });
    await w.write("first_question", { text: QUESTION, language: null }, "operator", "settled");
    await w.write("first_answer", firstAnswer, "generated", "settled");
  };

  it("writes three voices and three names for both languages, each voice tied to the sample it follows", async () => {
    const w = await world();
    await seed(w);
    const { handler, answers, models } = handlerFor(w);

    await expect(handler.run({ workspaceId: WORKSPACE, briefId: w.brief.id, questionDigest: questionDigest(QUESTION) }, context())).resolves.toBeUndefined();

    expect(answers.readAnswer).toHaveBeenCalledWith({ workspaceId: WORKSPACE, agentId: AGENT, testSessionId: SESSION, turnId: TURN });
    const call = vi.mocked(models.complete).mock.calls[0]?.[0];
    expect(call).toMatchObject({ operation: "identity_options", workspaceId: WORKSPACE, agentId: AGENT });
    expect(call?.prompt).toContain("the shuttle meets the 10:05 train");
    expect(call?.prompt).toContain("We keep the kettle on for you.");
    expect(call?.prompt).toContain("\"de\"");
    expect(call?.prompt).not.toContain("{{");
    const options = w.briefs.slotValue(w.brief.id, "voice_options") as { voices: { label: string; sourceRef: unknown }[]; names: { text: string }[]; noVoiceInSource: boolean };
    expect(options.voices.map((voice) => voice.label)).toEqual(["Warm", "Knapp", "Förmlich"]);
    expect(options.voices[0]?.sourceRef).toEqual({ kind: "page", documentId: PAGE_DOC, url: "https://stillwater.example/" });
    expect(options.voices[1]?.sourceRef).toBeNull();
    expect(options.names.map((name) => name.text)).toEqual(["Mira", "Ada", "Lou"]);
    expect(options.noVoiceInSource).toBe(false);
    expect((await w.briefs.listSlots(w.brief.id)).find((slot) => slot.key === "voice_options")).toMatchObject({ origin: "generated", status: "proposed" });
  });

  it("names the operator's language where it asks for each name's reason, so the language a name comes from never sets it", async () => {
    const w = await world();
    await seed(w);
    const { handler, models } = handlerFor(w);

    await handler.run({ workspaceId: WORKSPACE, briefId: w.brief.id, questionDigest: questionDigest(QUESTION) }, context());

    const prompt = vi.mocked(models.complete).mock.calls[0]?.[0].prompt ?? "";
    expect(prompt.split("\n").find((line) => line.includes("`reason`"))).toContain("\"de\"");
  });

  it("keeps a voice's style within its share of the instruction", async () => {
    const w = await world();
    await seed(w);
    const long = `${"Spricht ruhig und freundlich. ".repeat(40)}`;
    const { handler } = handlerFor(w, async () => modelOutput({ voices: [modelVoice("Warm", { style: long })] }));

    await handler.run({ workspaceId: WORKSPACE, briefId: w.brief.id, questionDigest: questionDigest(QUESTION) }, context());

    const style = (w.briefs.slotValue(w.brief.id, "voice_options") as { voices: { style: string }[] }).voices[0]?.style ?? "";
    expect(style.length).toBeLessThanOrEqual(VOICE_STYLE_MAX_LENGTH);
    expect(style.endsWith(".")).toBe(true);
  });

  it("writes voices without a sample reply when no answer will come", async () => {
    const w = await world();
    await w.write("voice_samples", { found: false, samples: [] });
    const { handler, answers } = handlerFor(w, async () => modelOutput({ voices: [modelVoice("Warm", { sample: null })] }));

    await handler.run({ workspaceId: WORKSPACE, briefId: w.brief.id, questionDigest: null }, context());

    expect(answers.readAnswer).not.toHaveBeenCalled();
    expect(w.briefs.slotValue(w.brief.id, "voice_options")).toMatchObject({ voices: [{ sample: null }], noVoiceInSource: true });
  });

  it("skips an answer that is no longer the brief's, and a brief with nothing to work from", async () => {
    const w = await world();
    await seed(w);
    const { handler, models } = handlerFor(w);
    await expect(handler.run({ workspaceId: WORKSPACE, briefId: w.brief.id, questionDigest: questionDigest("Another question?") }, context())).resolves.toEqual({ skipped: "stale_question" });

    const empty = await world();
    const emptyHandler = handlerFor(empty).handler;
    await expect(emptyHandler.run({ workspaceId: WORKSPACE, briefId: empty.brief.id, questionDigest: null }, context())).resolves.toEqual({ skipped: "not_ready" });
    expect(models.complete).not.toHaveBeenCalled();
    // Nothing to suggest from: the options are skipped with that reason, so the job description stops waiting.
    expect((await empty.briefs.listSlots(empty.brief.id)).find((slot) => slot.key === "voice_options")).toMatchObject({ status: "skipped", value: { skipReason: "nothing_to_suggest_from" } });
  });

  it("never turns options already written into skipped ones", async () => {
    const w = await world();
    const { sourceSample: _sourceSample, ...voice } = modelVoice("Warm");
    await w.write("voice_options", { voices: [{ ...voice, sourceRef: null }], names: [{ text: "Mira", reason: "Kurz." }], noVoiceInSource: true }, "generated");
    const { handler } = handlerFor(w);

    await handler.run({ workspaceId: WORKSPACE, briefId: w.brief.id, questionDigest: null }, context());
    await handler.onDeadLetter?.({ workspaceId: WORKSPACE, briefId: w.brief.id, questionDigest: null }, { jobId: "job", attempt: 3, error: new Error("x") } as never);

    expect((await w.briefs.listSlots(w.brief.id)).find((slot) => slot.key === "voice_options")).toMatchObject({ status: "proposed" });
  });

  it("asks for as many output tokens as the voices it requests can take, more with sample replies", async () => {
    const withAnswer = await world();
    await seed(withAnswer);
    const asked = handlerFor(withAnswer);
    await asked.handler.run({ workspaceId: WORKSPACE, briefId: withAnswer.brief.id, questionDigest: questionDigest(QUESTION) }, context());

    const without = await world();
    await without.write("voice_samples", { found: false, samples: [] });
    const unasked = handlerFor(without, async () => modelOutput({ voices: [modelVoice("Warm", { sample: null })] }));
    await unasked.handler.run({ workspaceId: WORKSPACE, briefId: without.brief.id, questionDigest: null }, context());

    const budget = (models: typeof asked.models) => vi.mocked(models.complete).mock.calls[0]?.[0].maxOutputTokens ?? 0;
    // One token per requested character at most, so a script that takes a token for every letter or two still fits.
    expect(budget(asked.models)).toBeGreaterThanOrEqual(3 * (80 + 200 + 599 + 500 + 1500) + 3 * (200 + 300));
    expect(budget(unasked.models)).toBeLessThan(budget(asked.models));
    expect(budget(unasked.models)).toBeGreaterThanOrEqual(3 * (80 + 200 + 599 + 500) + 3 * (200 + 300));
  });

  it("offers the job description the brief waits for once the options land, or once the job gives up", async () => {
    const offered = async (finish: (w: Awaited<ReturnType<typeof world>>, handler: ReturnType<typeof handlerFor>["handler"]) => Promise<unknown>) => {
      const w = await world();
      await seed(w);
      const offer = vi.fn(async () => undefined);
      const handler = createIdentityOptionsJobHandler({ ...w.observability, briefs: w.briefs, answers: { readAnswer: async () => null }, models: { complete: async () => modelOutput() }, offer });
      await finish(w, handler);
      return { offer, briefId: w.brief.id };
    };

    const ran = await offered((w, handler) => handler.run({ workspaceId: WORKSPACE, briefId: w.brief.id, questionDigest: questionDigest(QUESTION) }, context()));
    expect(ran.offer).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: WORKSPACE, briefId: ran.briefId }));
    const gaveUp = await offered((w, handler) => handler.onDeadLetter!({ workspaceId: WORKSPACE, briefId: w.brief.id, questionDigest: null }, { jobId: "job", attempt: 3, error: new Error("x") } as never));
    expect(gaveUp.offer).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: WORKSPACE, briefId: gaveUp.briefId }));
  });

  it("asks again when voices carry the same sample, and keeps a repeated sample out when it still does", async () => {
    const same = (label: string) => modelVoice(label, { sample: "Yes, there is free parking behind the main house." });
    const repeated = modelOutput({ voices: [same("Warm"), same("Knapp"), same("Förmlich")] });
    const w = await world();
    await seed(w);
    const fixed = handlerFor(w, vi.fn().mockResolvedValueOnce(repeated).mockResolvedValueOnce(modelOutput()));
    await fixed.handler.run({ workspaceId: WORKSPACE, briefId: w.brief.id, questionDigest: questionDigest(QUESTION) }, context());
    expect(vi.mocked(fixed.models.complete)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(fixed.models.complete).mock.calls[1]?.[0].prompt).toContain("attempt \"again\"");
    const written = w.briefs.slotValue(w.brief.id, "voice_options") as { voices: { sample: string | null }[] };
    expect(new Set(written.voices.map((voice) => voice.sample)).size).toBe(3);

    const stubborn = await world();
    await seed(stubborn);
    const still = handlerFor(stubborn, async () => repeated);
    await still.handler.run({ workspaceId: WORKSPACE, briefId: stubborn.brief.id, questionDigest: questionDigest(QUESTION) }, context());
    expect(vi.mocked(still.models.complete)).toHaveBeenCalledTimes(2);
    const kept = stubborn.briefs.slotValue(stubborn.brief.id, "voice_options") as { voices: { sample: string | null }[] };
    expect(kept.voices.map((voice) => voice.sample)).toEqual(["Yes, there is free parking behind the main house.", null, null]);
  });

  it("retries an answer out of shape, and leaves the options skipped once it gives up", async () => {
    const w = await world();
    await seed(w);
    const { handler } = handlerFor(w, async () => "{\"voices\": []}");
    await expect(handler.run({ workspaceId: WORKSPACE, briefId: w.brief.id, questionDigest: questionDigest(QUESTION) }, context())).rejects.toThrow();
    expect(w.observability.logger.warn).toHaveBeenCalledWith(expect.objectContaining({ failure: "invalid_output" }), expect.any(String));

    await handler.onDeadLetter?.({ workspaceId: WORKSPACE, briefId: w.brief.id, questionDigest: questionDigest(QUESTION) }, { transaction: undefined as never, jobId: "job", attempt: 3, error: new Error("x") } as never);
    expect((await w.briefs.listSlots(w.brief.id)).find((slot) => slot.key === "voice_options")).toMatchObject({ status: "skipped", value: { skipReason: "options_failed" } });
  });
});

describe("what asks for the identity options", () => {
  it("the first answer asks once it is stored", async () => {
    const w = await world();
    const progress = new FakeSourceProgress();
    progress.documentsById.set(PAGE_DOC, { documentId: PAGE_DOC, title: "brochure.pdf", status: "ready", failure: null });
    await w.briefs.addSource({ briefId: w.brief.id, kind: "file", documentId: PAGE_DOC, beforeFirstQuestion: true });
    await w.write("first_question", { text: QUESTION, language: null }, "operator", "settled");
    const probe = { ask: vi.fn(async () => ({ outcome: "answered" as const, testSessionId: SESSION, turnId: TURN, attemptId: ATTEMPT, citations: [] })) };
    const excerpts = { firstExcerpts: vi.fn(), chunkPages: vi.fn(async () => new Map<string, number | null>()) };
    const handler = createFirstAnswerJobHandler({ ...w.observability, briefs: w.briefs, progress, probe, room: openTurnRoom, excerpts, jobs: w.jobs });

    await handler.run({ workspaceId: WORKSPACE, briefId: w.brief.id, questionDigest: questionDigest(QUESTION) }, context());

    expect(w.jobs.ofKind("onboarding.identity_options")).toEqual([
      expect.objectContaining({ payload: { workspaceId: WORKSPACE, briefId: w.brief.id, questionDigest: questionDigest(QUESTION) } }),
    ]);
  });

  it("sync asks when no answer will come and the first read landed, then never again once the options exist", async () => {
    const w = await world();
    const service = inMemoryOnboardingService({ briefs: w.briefs, jobs: w.jobs });
    await w.briefs.writeSlot({ briefId: w.brief.id, key: "first_question", value: {}, origin: "operator", status: "skipped", sourceRef: null });
    await w.write("voice_samples", { found: false, samples: [] });

    await service.sync({ workspaceId: WORKSPACE, briefId: w.brief.id });
    expect(w.jobs.ofKind("onboarding.identity_options")).toEqual([expect.objectContaining({ payload: { workspaceId: WORKSPACE, briefId: w.brief.id, questionDigest: null } })]);

    const { sourceSample: _sourceSample, ...voice } = modelVoice("Warm");
    await w.write("voice_options", { voices: [{ ...voice, sourceRef: null }], names: [{ text: "Mira", reason: "Kurz." }], noVoiceInSource: true }, "generated");
    w.jobs.requests.length = 0;
    await service.sync({ workspaceId: WORKSPACE, briefId: w.brief.id });
    expect(w.jobs.ofKind("onboarding.identity_options")).toEqual([]);
  });

  it("sync asks when nothing could be read, and again once a first read lands on options skipped for want of material", async () => {
    const w = await world();
    const progress = new FakeSourceProgress();
    // A scanned-only file: the reading failed, so no first read will come and no answer either.
    progress.documentsById.set(PAGE_DOC, { documentId: PAGE_DOC, title: "scan.pdf", status: "failed", failure: null });
    await w.briefs.addSource({ briefId: w.brief.id, kind: "file", documentId: PAGE_DOC, beforeFirstQuestion: true });
    await w.write("first_question", { text: QUESTION, language: null }, "operator", "settled");
    const service = inMemoryOnboardingService({ briefs: w.briefs, jobs: w.jobs, progress });

    await service.sync({ workspaceId: WORKSPACE, briefId: w.brief.id });
    expect(w.jobs.ofKind("onboarding.identity_options")).toHaveLength(1);

    await w.briefs.writeSlot({ briefId: w.brief.id, key: "voice_options", value: { skipReason: "nothing_to_suggest_from" }, origin: "generated", status: "skipped", sourceRef: null });
    w.jobs.requests.length = 0;
    await service.sync({ workspaceId: WORKSPACE, briefId: w.brief.id });
    expect(w.jobs.ofKind("onboarding.identity_options")).toEqual([]);

    await w.write("business_name", { text: "Stillwater Retreat", confidence: "high" });
    await service.sync({ workspaceId: WORKSPACE, briefId: w.brief.id });
    expect(w.jobs.ofKind("onboarding.identity_options")).toHaveLength(1);
  });
});

describe("onboarding.notes_ingest", () => {
  const handlerFor = (w: Awaited<ReturnType<typeof world>>) => {
    const documents = { createText: vi.fn<(input: unknown) => Promise<{ documentId: string }>>(async () => ({ documentId: "doc-notes" })) };
    return { handler: createNotesIngestJobHandler({ ...w.observability, briefs: w.briefs, documents }), documents };
  };

  const sign = (w: Awaited<ReturnType<typeof world>>) => {
    const current = w.briefs.briefs.get(w.brief.id);
    if (current) w.briefs.briefs.set(w.brief.id, { ...current, signedAt: new Date() });
  };

  it("stores the signed brief's notes as one keyed document titled in the operator's language", async () => {
    const w = await world("de");
    await w.write("notes", { items: [{ text: "Check-in ab 15 Uhr.", origin: "operator" }, { text: "Hunde sind willkommen.", origin: "operator" }] }, "operator", "settled");
    sign(w);
    const { handler, documents } = handlerFor(w);

    await expect(handler.run({ workspaceId: WORKSPACE, briefId: w.brief.id }, context())).resolves.toBeUndefined();

    expect(documents.createText).toHaveBeenCalledWith({
      workspaceId: WORKSPACE,
      title: "Notizen von dir",
      content: "Check-in ab 15 Uhr.\n\nHunde sind willkommen.",
      key: `onboarding-notes:${w.brief.id}`,
    });
  });

  it("stores nothing before signing, or for notes the operator unticked", async () => {
    const w = await world();
    await w.write("notes", { items: [{ text: "Check-in from 3 pm.", origin: "operator" }] }, "operator", "settled");
    const { handler, documents } = handlerFor(w);
    await expect(handler.run({ workspaceId: WORKSPACE, briefId: w.brief.id }, context())).resolves.toEqual({ skipped: "not_ready" });

    sign(w);
    await w.briefs.writeSlot({ briefId: w.brief.id, key: "notes", value: { items: [{ text: "Check-in from 3 pm.", origin: "operator" }] }, origin: "operator", status: "declined", sourceRef: null });
    await expect(handler.run({ workspaceId: WORKSPACE, briefId: w.brief.id }, context())).resolves.toEqual({ skipped: "not_ready" });
    expect(documents.createText).not.toHaveBeenCalled();
  });

  it("records notes the plan has no room for, so the brief shows them limited by the plan", async () => {
    const w = await world();
    await w.write("notes", { items: [{ text: "Check-in from 3 pm.", origin: "operator" }] }, "operator", "settled");
    sign(w);
    const { handler, documents } = handlerFor(w);
    documents.createText.mockRejectedValueOnce(new AppError(429, USAGE_LIMIT_EXCEEDED_CODE, "The plan stores no more documents."));

    await expect(handler.run({ workspaceId: WORKSPACE, briefId: w.brief.id }, context())).resolves.toEqual({ skipped: "limited_by_plan" });

    expect(w.briefs.briefs.get(w.brief.id)?.observed.notesIngestEnded).toEqual({ reason: "limited_by_plan" });
  });

  it("records notes that never became a document once the job gives up", async () => {
    const w = await world();
    const { handler } = handlerFor(w);

    await handler.onDeadLetter?.({ workspaceId: WORKSPACE, briefId: w.brief.id }, { jobId: "job", attempt: 3, error: new Error("x") } as never);

    expect(w.briefs.briefs.get(w.brief.id)?.observed.notesIngestEnded).toEqual({ reason: "failed" });
  });
});
