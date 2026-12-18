import { describe, expect, it, vi } from "vitest";

import {
  StarterPackDraftGenerator,
  StarterPackDraftService,
  type StarterPackDraftServiceOptions,
} from "../../../src/modules/agentStarterPack/public.js";
import type { FallbackRoutineText } from "../../../src/modules/agentStarterPack/fallbackRoutine.js";
import { AppError, notFound } from "../../../src/shared/domain/errors.js";
import { ProviderConfigurationError } from "../../../src/shared/infra/llm/providerTypes.js";
import type { ModelInferencePipeline } from "../../../src/shared/infra/llm/modelInferencePipeline.js";
import { LlmResponseLanguageDetector } from "../../../src/shared/services/responseLanguageDetector.js";

const workspaceId = "workspace-1";
const agentId = "22222222-2222-4222-8222-222222222222";

const englishPack = {
  directives: [
    {
      name: "confirm-appointment-details",
      condition: { kind: "contextual", description: "The visitor is booking an appointment." },
      action: "Repeat the date and time back and ask the visitor to confirm.",
    },
    {
      name: "no-medical-diagnosis",
      condition: { kind: "always" },
      action: "Do not diagnose symptoms; offer to book an appointment instead.",
    },
  ],
  routine: {
    name: "book-appointment",
    procedure: "Ask for the treatment, then the preferred date and time, then the visitor's name. Confirm and book.",
  },
};

const germanPack = {
  directives: [
    {
      name: "termindetails-bestaetigen",
      condition: { kind: "always" },
      action: "Wiederhole Datum und Uhrzeit und bitte um Bestätigung.",
    },
  ],
  routine: {
    name: "termin-buchen",
    procedure: "Frage nach Behandlung, Wunschtermin und Name. Bestätige und buche den Termin.",
  },
};

const routineDefinition = (name: string) => ({
  name,
  activation: { triggerDescription: "The visitor wants an appointment.", priority: 50 },
  steps: [],
});

const fallbackTextEn: FallbackRoutineText = {
  name: "Take a message",
  procedure: "Ask what the visitor needs and for an email address, then pass the message to the team.",
  triggerDescription: "The visitor wants to leave a message for the team.",
  requestDescription: "What the visitor wants",
  contactDescription: "The visitor's email address",
  askRequest: "Ask what the team should take care of.",
  askContact: "Ask for an email address to reply to.",
  closing: "Say the message is passed on.",
  noticeSubject: "A visitor left a message",
  noticeIntro: "A visitor needs help.",
};

type DraftModelRequest = { prompt: string; operation: { attemptKey: string } };

const setup = (input: {
  detectorAnswer?: string;
  draftAnswers?: Array<string | Error>;
  agentExists?: boolean;
  readiness?: () => Promise<void>;
  routineDraft?: (...args: unknown[]) => Promise<unknown>;
  fallbackText?: () => Promise<FallbackRoutineText | null>;
  agentName?: string;
  existingDirectiveNames?: string[];
  existingRoutineNames?: string[];
  /** Names held by retired, non-canonical routine rows: invisible to `list()`, still blocking a create. */
  retiredRoutineNames?: string[];
} = {}) => {
  const detectorComplete = vi.fn(async () => ({ text: input.detectorAnswer ?? '{"responseLanguage":"English"}' }));
  const answers = [...(input.draftAnswers ?? [JSON.stringify(englishPack)])];
  const textGenerationClient = {
    complete: vi.fn(async (_request: DraftModelRequest) => {
      const next = answers.shift() ?? "";
      if (next instanceof Error) throw next;
      return next;
    }),
  };

  // Write-capable methods sit on the same objects as the read ports, so a test can prove the
  // draft path never reaches them.
  const writers = {
    createDirective: vi.fn(),
    updateDirective: vi.fn(),
    createRoutine: vi.fn(),
    updateRoutine: vi.fn(),
    publish: vi.fn(),
  };
  // Like the real drafter, it validates under the name the caller gives, else its own suggestion.
  const routineDrafter = {
    draft: vi.fn(input.routineDraft ?? (async (_ws: string, _agent: string, request: { prose: string }, options: { name?: string }) => ({
      draft: routineDefinition(options.name ?? (request.prose.startsWith("Frage") ? "termin-buchen-entwurf" : "assist-chosen-name")),
      validation: { ok: true, diagnostics: [] },
      draftingDiagnostics: [],
      source: "first" as const,
    }))),
  };
  const fallbackText = { write: vi.fn(input.fallbackText ?? (async () => fallbackTextEn)) };
  const logger = { warn: vi.fn(), info: vi.fn() };
  const telemetry = { emit: vi.fn(async () => null) };
  const options: StarterPackDraftServiceOptions = {
    agents: {
      findByIdAndWorkspaceId: vi.fn(async () => input.agentExists === false
        ? null
        : { id: agentId, name: input.agentName ?? "Front desk", customInstruction: null, greetingInstruction: null }),
    },
    directives: {
      list: vi.fn(async () => (input.existingDirectiveNames ?? []).map((name) => ({ name }))),
      create: writers.createDirective,
      update: writers.updateDirective,
    } as unknown as StarterPackDraftServiceOptions["directives"],
    routines: {
      list: vi.fn(async () => (input.existingRoutineNames ?? []).map((name) => ({ name }))),
      findCreateConflict: vi.fn(async (_ws: string, _agent: string, name: string) =>
        [...(input.existingRoutineNames ?? []), ...(input.retiredRoutineNames ?? [])].includes(name)
          ? { id: "routine-occupant", updatedAt: new Date() }
          : null),
      createDraft: writers.createRoutine,
      updateDraft: writers.updateRoutine,
    } as unknown as StarterPackDraftServiceOptions["routines"],
    routineDrafter: routineDrafter as unknown as StarterPackDraftServiceOptions["routineDrafter"],
    fallbackText,
    telemetryService: telemetry,
    chatReadiness: { assertChatConfigured: vi.fn(input.readiness ?? (async () => undefined)) },
    logger,
    generator: new StarterPackDraftGenerator({
      textGenerationClient,
      languageDetector: new LlmResponseLanguageDetector({
        metadata: { provider: "test", model: "test-model" },
        complete: detectorComplete,
      } as unknown as ModelInferencePipeline),
      logger: { info: vi.fn(), warn: vi.fn() },
    }),
  };
  return {
    service: new StarterPackDraftService(options),
    options,
    writers,
    routineDrafter,
    fallbackText,
    telemetry,
    textGenerationClient,
    detectorComplete,
    logger,
  };
};

describe("StarterPackDraftService", () => {
  it("returns suggested directives and exactly one routine as reviewable items", async () => {
    const { service, routineDrafter } = setup();

    const result = await service.draft(workspaceId, agentId, "Help visitors book dental appointments.");

    const directives = result.items.filter((item) => item.kind === "directive");
    const routines = result.items.filter((item) => item.kind === "routine");
    expect(directives.map((item) => item.directive.name)).toEqual([
      "confirm-appointment-details",
      "no-medical-diagnosis",
    ]);
    expect(routines).toHaveLength(1);
    expect(routines[0]).toMatchObject({
      kind: "routine",
      procedure: englishPack.routine.procedure,
      // The pack's name, which the prompt kept clear of existing names, wins over the assist's.
      routine: { name: "book-appointment" },
      validation: { ok: true, diagnostics: [] },
      conflict: null,
    });
    expect(result.routineOrigin).toBe("drafted");
    expect(new Set(result.items.map((item) => item.itemKey)).size).toBe(result.items.length);
    // The drafter validates under the pack's name, so its diagnostics describe the routine returned.
    expect(routineDrafter.draft).toHaveBeenCalledWith(
      workspaceId,
      agentId,
      { prose: englishPack.routine.procedure },
      { outputLanguage: "English", name: "book-appointment" },
    );
    expect(result.outputLanguage).toBe("English");
  });

  it("drafts in the language detected from a non-English purpose", async () => {
    const { service, textGenerationClient, routineDrafter } = setup({
      detectorAnswer: '{"responseLanguage":"German"}',
      draftAnswers: [JSON.stringify(germanPack)],
    });

    const result = await service.draft(workspaceId, agentId, "Hilf Besuchern, Zahnarzttermine zu buchen.");

    expect(result.outputLanguage).toBe("German");
    expect(textGenerationClient.complete.mock.calls[0]?.[0].prompt).toContain("Write every user-facing field in German.");
    // The same detected language drives the one routine's definition, not only the pack prompt.
    expect(routineDrafter.draft).toHaveBeenCalledTimes(1);
    expect(routineDrafter.draft).toHaveBeenCalledWith(
      workspaceId,
      agentId,
      { prose: germanPack.routine.procedure },
      { outputLanguage: "German", name: "termin-buchen" },
    );
    const routines = result.items.filter((item) => item.kind === "routine");
    expect(routines).toHaveLength(1);
    expect(routines[0]).toMatchObject({ routine: { name: "termin-buchen" }, procedure: germanPack.routine.procedure });
  });

  it("lets the routine mirror the procedure's language when detection gives no usable answer", async () => {
    const { service, routineDrafter } = setup({
      detectorAnswer: "not json",
      draftAnswers: [JSON.stringify(germanPack)],
    });

    const result = await service.draft(workspaceId, agentId, "Hilf Besuchern, Zahnarzttermine zu buchen.");

    expect(result.outputLanguage).toBeNull();
    expect(routineDrafter.draft).toHaveBeenCalledWith(workspaceId, agentId, { prose: germanPack.routine.procedure }, { name: "termin-buchen" });
    expect(result.items.filter((item) => item.kind === "routine")).toHaveLength(1);
  });

  it("flags suggestions whose names are already used on the agent, without changing them", async () => {
    const { service } = setup({
      existingDirectiveNames: ["no-medical-diagnosis"],
      existingRoutineNames: ["book-appointment"],
    });

    const result = await service.draft(workspaceId, agentId, "Help visitors book dental appointments.");

    const conflicts = Object.fromEntries(result.items.map((item) => [
      item.kind === "directive" ? item.directive.name : item.routine.name,
      item.conflict,
    ]));
    expect(conflicts).toEqual({
      "confirm-appointment-details": null,
      "no-medical-diagnosis": "name_exists",
      "book-appointment": "name_exists",
    });
  });

  it("flags a routine name held by a retired row that list() does not return, as apply would refuse it", async () => {
    const { service, options } = setup({ retiredRoutineNames: ["book-appointment"] });

    const result = await service.draft(workspaceId, agentId, "Help visitors book dental appointments.");

    const routine = result.items.find((item) => item.kind === "routine");
    expect(routine?.conflict).toBe("name_exists");
    expect(options.routines.findCreateConflict).toHaveBeenCalledWith(workspaceId, agentId, "book-appointment");
  });

  it("never creates, updates, or publishes anything", async () => {
    const { service, writers } = setup();

    await service.draft(workspaceId, agentId, "Help visitors book dental appointments.");

    for (const writer of Object.values(writers)) {
      expect(writer).not.toHaveBeenCalled();
    }
  });

  it("returns 404 for an unknown agent before calling any model", async () => {
    const { service, textGenerationClient, detectorComplete, options } = setup({ agentExists: false });

    await expect(service.draft(workspaceId, agentId, "Help visitors book appointments."))
      .rejects.toMatchObject({ statusCode: 404 });
    expect(options.chatReadiness.assertChatConfigured).not.toHaveBeenCalled();
    expect(detectorComplete).not.toHaveBeenCalled();
    expect(textGenerationClient.complete).not.toHaveBeenCalled();
  });

  it("surfaces a missing LLM configuration as 503 provider_misconfigured before calling any model", async () => {
    const { service, textGenerationClient, detectorComplete } = setup({
      readiness: async () => {
        throw new ProviderConfigurationError("No chat model is configured.", { kind: "missing_api_key", capability: "chat" });
      },
    });

    await expect(service.draft(workspaceId, agentId, "Help visitors book appointments."))
      .rejects.toMatchObject({ statusCode: 503, code: "provider_misconfigured" });
    expect(detectorComplete).not.toHaveBeenCalled();
    expect(textGenerationClient.complete).not.toHaveBeenCalled();
  });

  it("maps a provider failure during drafting to 503 llm_unavailable", async () => {
    const { service } = setup({ draftAnswers: [new Error("socket hang up")] });

    const result = service.draft(workspaceId, agentId, "Help visitors book appointments.");

    await expect(result).rejects.toBeInstanceOf(AppError);
    await expect(result).rejects.toMatchObject({ statusCode: 503, code: "llm_unavailable" });
  });

  it("maps a provider failure while drafting the routine to 503 llm_unavailable", async () => {
    const { service } = setup({ routineDraft: async () => { throw new Error("timeout"); } });

    await expect(service.draft(workspaceId, agentId, "Help visitors book appointments."))
      .rejects.toMatchObject({ statusCode: 503, code: "llm_unavailable" });
  });

  it("keeps the 422 when the model never returns a valid pack", async () => {
    const { service } = setup({ draftAnswers: ["nope", "still nope"] });

    await expect(service.draft(workspaceId, agentId, "Help visitors book appointments."))
      .rejects.toMatchObject({ statusCode: 422, code: "invalid_starter_pack_draft" });
  });

  it("answers the routine drafter's invalid draft with the endpoint's own 422 when not even the fallback can be written", async () => {
    const { service } = setup({
      fallbackText: async () => null,
      routineDraft: async () => {
        throw new AppError(422, "invalid_routine_draft_assist", "Try again or revise the procedure text.");
      },
    });

    await expect(service.draft(workspaceId, agentId, "Help visitors book appointments."))
      .rejects.toMatchObject({ statusCode: 422, code: "invalid_starter_pack_draft" });
  });

  it("keeps any other AppError from the routine drafter as is", async () => {
    const { service } = setup({ routineDraft: async () => { throw notFound("Agent not found"); } });

    await expect(service.draft(workspaceId, agentId, "Help visitors book appointments."))
      .rejects.toMatchObject({ statusCode: 404, code: "not_found" });
  });

  it("logs the failure's class, and nothing it says, before answering 503", async () => {
    const { service, logger } = setup({ routineDraft: async () => { throw new TypeError("secret procedure text"); } });

    await expect(service.draft(workspaceId, agentId, "Help visitors book appointments."))
      .rejects.toMatchObject({ statusCode: 503, code: "llm_unavailable" });
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId, agentId, err: "TypeError" }),
      "starter_pack_draft_failed",
    );
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain("secret procedure text");
  });

  it("passes the request's abort signal to the routine drafter, and leaves an abort as an abort", async () => {
    const controller = new AbortController();
    const aborted = new DOMException("This operation was aborted", "AbortError");
    const { service, routineDrafter, logger } = setup({
      routineDraft: async () => {
        controller.abort();
        throw aborted;
      },
    });

    await expect(service.draft(workspaceId, agentId, "Help visitors book appointments.", { signal: controller.signal }))
      .rejects.toBe(aborted);
    expect(routineDrafter.draft).toHaveBeenCalledWith(
      workspaceId,
      agentId,
      expect.anything(),
      expect.objectContaining({ signal: controller.signal }),
    );
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it("still logs a failure that is not an abort when the caller has already gone", async () => {
    const controller = new AbortController();
    const { service, logger } = setup({
      routineDraft: async () => {
        controller.abort();
        throw new TypeError("secret procedure text");
      },
    });

    await expect(service.draft(workspaceId, agentId, "Help visitors book appointments.", { signal: controller.signal }))
      .rejects.toMatchObject({ statusCode: 503, code: "llm_unavailable" });
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId, agentId, err: "TypeError" }),
      "starter_pack_draft_failed",
    );
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain("secret procedure text");
  });

  it("runs beforeModelCalls once the agent exists and a chat model is configured, before any model call", async () => {
    const { service, detectorComplete } = setup();
    const beforeModelCalls = vi.fn(async () => undefined);

    await service.draft(workspaceId, agentId, "Help visitors book appointments.", { beforeModelCalls });

    expect(beforeModelCalls).toHaveBeenCalledTimes(1);
    expect(beforeModelCalls.mock.invocationCallOrder[0]).toBeLessThan(detectorComplete.mock.invocationCallOrder[0]);
  });

  it("stops before any model call when beforeModelCalls refuses", async () => {
    const { service, detectorComplete, textGenerationClient } = setup();
    const refusal = new AppError(429, "rate_limit_exceeded", "Too many requests");

    await expect(service.draft(workspaceId, agentId, "Help visitors book appointments.", { beforeModelCalls: async () => { throw refusal; } }))
      .rejects.toBe(refusal);
    expect(detectorComplete).not.toHaveBeenCalled();
    expect(textGenerationClient.complete).not.toHaveBeenCalled();
  });

  it.each([
    ["an unknown agent", { agentExists: false }],
    ["an unconfigured chat model", { readiness: async () => { throw new ProviderConfigurationError("No key", { kind: "missing_api_key" }); } }],
  ])("does not run beforeModelCalls for %s", async (_label, input) => {
    const { service } = setup(input);
    const beforeModelCalls = vi.fn(async () => undefined);

    await expect(service.draft(workspaceId, agentId, "Help visitors book appointments.", { beforeModelCalls })).rejects.toBeInstanceOf(AppError);
    expect(beforeModelCalls).not.toHaveBeenCalled();
  });

  it("does not swallow a not-found raised while reading names", async () => {
    const { service, options } = setup();
    vi.mocked(options.directives.list).mockRejectedValueOnce(notFound("Agent not found"));

    await expect(service.draft(workspaceId, agentId, "Help visitors book appointments."))
      .rejects.toMatchObject({ statusCode: 404 });
  });
});

const invalidValidation = {
  ok: false,
  diagnostics: [{ code: "unreachable_step", location: "step:done", message: "terminal unreachable" }],
};
const validValidation = { ok: true, diagnostics: [] };
const procedure = "Frage nach dem Namen und der E-Mail-Adresse, dann gib den Fall an das Team weiter.";


describe("StarterPackDraftService repair and fallback", () => {
  const drafts = (...results: Array<{ ok: boolean; source?: "first" | "validation_retry" } | Error>) => {
    const queue = [...results];
    return async (_ws: unknown, _agent: unknown, _request: unknown, options: unknown) => {
      const next = queue.shift() ?? { ok: true };
      if (next instanceof Error) throw next;
      const { name } = options as { name: string };
      return {
        draft: routineDefinition(name),
        validation: next.ok ? validValidation : invalidValidation,
        draftingDiagnostics: [],
        source: next.source ?? "first",
      };
    };
  };

  it("reports a draft the drafter's own retry made valid as repaired, with one drafter call", async () => {
    const { service, routineDrafter, fallbackText } = setup({ routineDraft: drafts({ ok: true, source: "validation_retry" }) });

    const result = await service.draft(workspaceId, agentId, "Help visitors book appointments.");

    expect(result.routineOrigin).toBe("repaired");
    expect(routineDrafter.draft).toHaveBeenCalledTimes(1);
    expect(fallbackText.write).not.toHaveBeenCalled();
  });

  it("falls back, in the detected language, when the drafter's draft is still invalid", async () => {
    const { service, routineDrafter, fallbackText } = setup({
      detectorAnswer: '{"responseLanguage":"German"}',
      draftAnswers: [JSON.stringify(germanPack)],
      routineDraft: drafts({ ok: false, source: "validation_retry" }),
    });

    const result = await service.draft(workspaceId, agentId, "Hilf Besuchern, Termine zu buchen.");

    expect(routineDrafter.draft).toHaveBeenCalledTimes(1);
    expect(fallbackText.write).toHaveBeenCalledWith(expect.objectContaining({ outputLanguage: "German", agentId, workspaceId }));
    expect(result.routineOrigin).toBe("fallback");
    const routine = result.items.find((item) => item.kind === "routine");
    expect(routine).toMatchObject({
      kind: "routine",
      validation: { ok: true, diagnostics: [] },
      routine: { name: fallbackTextEn.name, terminals: [{ kind: "handoff", operatorNotice: { replyToSlot: "contact_email" } }] },
      procedure: fallbackTextEn.procedure,
      conflict: null,
    });
  });

  it("treats an undraftable procedure as a fallback, not as a retry", async () => {
    const invalid = new AppError(422, "invalid_routine_draft_assist", "x");
    const { service, routineDrafter } = setup({ routineDraft: drafts(invalid) });

    const result = await service.draft(workspaceId, agentId, "Help visitors book appointments.");

    expect(routineDrafter.draft).toHaveBeenCalledTimes(1);
    expect(result.routineOrigin).toBe("fallback");
  });

  it("does not repair a provider failure: it stays a 503", async () => {
    const { service, routineDrafter } = setup({ routineDraft: drafts(new TypeError("down")) });

    await expect(service.draft(workspaceId, agentId, "Help visitors book appointments.")).rejects.toMatchObject({ statusCode: 503 });
    expect(routineDrafter.draft).toHaveBeenCalledTimes(1);
  });

  it("answers the endpoint's 422 when the fallback text is unusable, and a 503 when its call fails", async () => {
    const unusable = setup({ routineDraft: drafts({ ok: false }), fallbackText: async () => null });
    await expect(unusable.service.draft(workspaceId, agentId, "Help visitors.")).rejects.toMatchObject({ statusCode: 422, code: "invalid_starter_pack_draft" });

    const failing = setup({ routineDraft: drafts({ ok: false }), fallbackText: async () => { throw new TypeError("down"); } });
    await expect(failing.service.draft(workspaceId, agentId, "Help visitors.")).rejects.toMatchObject({ statusCode: 503 });
  });

  it("returns the directives alone for a caller that makes the routine optional", async () => {
    const { service } = setup({ routineDraft: drafts({ ok: false }), fallbackText: async () => null });

    const result = await service.draft(workspaceId, agentId, "Help visitors.", { brief: { routineOptional: true } });

    expect(result.routineOrigin).toBeNull();
    expect(result.items.every((item) => item.kind === "directive")).toBe(true);
    expect(result.items.length).toBeGreaterThan(0);
  });

  it("drafts the routine from the operator's procedure, in their language, and gives the pack the facts", async () => {
    const { service, routineDrafter, textGenerationClient, detectorComplete } = setup({
      draftAnswers: [JSON.stringify({ ...germanPack, routine: { name: germanPack.routine.name } })],
    });

    const result = await service.draft(workspaceId, agentId, "Hilf Besuchern, Termine zu ändern.", {
      brief: { procedure, outputLanguage: "Greek", facts: { businessName: "Stillwater Retreat", handOffSituations: ["Gruppenbuchungen"] } },
    });

    expect(detectorComplete).not.toHaveBeenCalled();
    expect(routineDrafter.draft).toHaveBeenCalledWith(workspaceId, agentId, { prose: procedure }, { outputLanguage: "Greek", name: "termin-buchen" });
    const prompt = textGenerationClient.complete.mock.calls[0][0].prompt;
    expect(prompt).toContain("Stillwater Retreat");
    expect(prompt).toContain("Gruppenbuchungen");
    expect(prompt).toContain(procedure);
    expect(prompt).toContain("Greek");
    expect(result.outputLanguage).toBe("Greek");
    expect(result.items.at(-1)).toMatchObject({ kind: "routine", procedure });
  });

  it("sends a procedure that is also the purpose once", async () => {
    const { service, textGenerationClient } = setup({ draftAnswers: [JSON.stringify({ ...germanPack, routine: { name: germanPack.routine.name } })] });

    await service.draft(workspaceId, agentId, procedure, { brief: { procedure } });

    const prompt = textGenerationClient.complete.mock.calls[0][0].prompt;
    expect(prompt.split(procedure)).toHaveLength(2);
  });

  it("asks the model again when the pack has no routine procedure and none was given", async () => {
    const { service, textGenerationClient } = setup({
      draftAnswers: [JSON.stringify({ ...germanPack, routine: { name: "termin-buchen" } }), JSON.stringify(germanPack)],
    });

    const result = await service.draft(workspaceId, agentId, "Hilf Besuchern, Termine zu buchen.");

    expect(textGenerationClient.complete).toHaveBeenCalledTimes(2);
    expect(result.items.at(-1)).toMatchObject({ procedure: germanPack.routine.procedure });
  });

  it("takes the message-taking routine, valid and handing off, when the caller has no procedure to draft from", async () => {
    const { service, routineDrafter, fallbackText } = setup({ draftAnswers: [JSON.stringify(germanPack)] });

    const result = await service.draft(workspaceId, agentId, "Stillwater Retreat", { brief: { messageTakingRoutine: true, requiresHandOff: true, routineOptional: true } });

    expect(routineDrafter.draft).not.toHaveBeenCalled();
    expect(fallbackText.write).toHaveBeenCalledWith(expect.objectContaining({ context: "Stillwater Retreat", workspaceId, agentId }));
    expect(result.routineOrigin).toBe("fallback");
    const routine = result.items.find((item) => item.kind === "routine");
    expect(routine).toMatchObject({ kind: "routine", validation: { ok: true } });
    expect(routine?.kind === "routine" && routine.routine.terminals.map((terminal) => terminal.kind)).toEqual(["handoff"]);
  });

  it("names the agent as the fallback's context when the caller's purpose is blank", async () => {
    const { service, fallbackText } = setup({ draftAnswers: [JSON.stringify(germanPack)] });

    await service.draft(workspaceId, agentId, "  ", { brief: { messageTakingRoutine: true } });

    expect(fallbackText.write).toHaveBeenCalledWith(expect.objectContaining({ context: "Front desk" }));
  });

  it("still takes a valid message-taking routine, in the visitors' language, with no purpose and no agent name", async () => {
    const { service, fallbackText, textGenerationClient, detectorComplete } = setup({ agentName: "" });

    const result = await service.draft(workspaceId, agentId, "", {
      brief: { messageTakingRoutine: true, requiresHandOff: true, routineOptional: true, outputLanguage: "German", facts: {} },
    });

    expect(textGenerationClient.complete).not.toHaveBeenCalled();
    expect(detectorComplete).not.toHaveBeenCalled();
    expect(fallbackText.write).toHaveBeenCalledWith(expect.objectContaining({ context: "", outputLanguage: "German" }));
    expect(result.outputLanguage).toBe("German");
    expect(result.routineOrigin).toBe("fallback");
    const routine = result.items.find((item) => item.kind === "routine");
    expect(routine).toMatchObject({ kind: "routine", validation: { ok: true } });
    expect(routine?.kind === "routine" && routine.routine.terminals.map((terminal) => terminal.kind)).toEqual(["handoff"]);
    expect(result.items.filter((item) => item.kind === "directive")).toEqual([]);
  });

  it("tells the pack the routine is fixed, and takes a pack that carries no routine procedure", async () => {
    const { service, textGenerationClient } = setup({ draftAnswers: [JSON.stringify({ ...germanPack, routine: { name: "termin-buchen" } })] });

    const result = await service.draft(workspaceId, agentId, "Stillwater Retreat", { brief: { messageTakingRoutine: true } });

    expect(textGenerationClient.complete).toHaveBeenCalledTimes(1);
    expect(textGenerationClient.complete.mock.calls[0][0].prompt).toContain("\"routineFixed\": true");
    expect(result.items.some((item) => item.kind === "directive")).toBe(true);
  });

  it.each([
    ["a pack that matches no schema", ["{\"directives\": 3}", "{\"directives\": 3}"]],
    ["a provider failure", [new Error("socket hang up")]],
  ])("keeps the message-taking routine, with no rules, when the pack fails with %s", async (_name, draftAnswers) => {
    const { service, fallbackText, telemetry } = setup({ draftAnswers });

    const result = await service.draft(workspaceId, agentId, "Stillwater Retreat", {
      brief: { messageTakingRoutine: true, requiresHandOff: true, routineOptional: true, outputLanguage: "German" },
    });

    expect(fallbackText.write).toHaveBeenCalledWith(expect.objectContaining({ outputLanguage: "German" }));
    expect(result.routineOrigin).toBe("fallback");
    expect(result.items.filter((item) => item.kind === "directive")).toEqual([]);
    const routine = result.items.find((item) => item.kind === "routine");
    expect(routine?.kind === "routine" && routine.routine.terminals.map((terminal) => terminal.kind)).toEqual(["handoff"]);
    expect(telemetry.emit).toHaveBeenCalledWith(expect.objectContaining({ eventType: "agent_starter_pack.draft.routine_origin" }));
  });

  it("does not hide an abort behind the message-taking routine", async () => {
    const controller = new AbortController();
    const { service } = setup({ draftAnswers: [new Error("aborted")] });
    controller.abort();

    await expect(service.draft(workspaceId, agentId, "Stillwater Retreat", { signal: controller.signal, brief: { messageTakingRoutine: true } })).rejects.toBeDefined();
  });

  it("fails the draft only when the fallback's own words fail", async () => {
    const { service, logger } = setup({ draftAnswers: [JSON.stringify(germanPack)], fallbackText: async () => null });

    const result = await service.draft(workspaceId, agentId, "Stillwater Retreat", { brief: { messageTakingRoutine: true, routineOptional: true } });

    expect(result.routineOrigin).toBeNull();
    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ reason: "no_usable_text" }), "starter_pack_fallback_text_unusable");
  });

  it("reports a requested message-taking routine at info, not as a drafting failure", async () => {
    const { service, telemetry } = setup({ draftAnswers: [JSON.stringify(germanPack)] });

    await service.draft(workspaceId, agentId, "Stillwater Retreat", { brief: { messageTakingRoutine: true } });

    expect(telemetry.emit).toHaveBeenCalledWith(expect.objectContaining({
      eventType: "agent_starter_pack.draft.routine_origin",
      severity: "info",
      tags: expect.objectContaining({ routine_origin: "fallback" }),
    }));
  });

  it("logs and emits the routine's origin and the diagnostic codes, never the procedure or the words", async () => {
    const { service, logger, telemetry } = setup({ routineDraft: drafts({ ok: false }) });

    await service.draft(workspaceId, agentId, "Help visitors book appointments.", { brief: { procedure } });

    const entry = logger.info.mock.calls.find((call) => call[1] === "starter_pack_routine_origin");
    expect(entry?.[0]).toMatchObject({ workspaceId, agentId, routineOrigin: "fallback", diagnosticCodes: ["unreachable_step"] });
    expect(telemetry.emit).toHaveBeenCalledWith(expect.objectContaining({
      eventType: "agent_starter_pack.draft.routine_origin",
      tags: expect.objectContaining({ routine_origin: "fallback" }),
    }));
    const serialized = JSON.stringify([logger.info.mock.calls, telemetry.emit.mock.calls]);
    expect(serialized).not.toContain(procedure);
    expect(serialized).not.toContain(fallbackTextEn.closing);
  });
});
