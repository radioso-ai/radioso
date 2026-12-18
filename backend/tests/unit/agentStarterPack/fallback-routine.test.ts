import { describe, expect, it, vi } from "vitest";

import type { ConversationModelGateway, ProcessTurnInput, RoutineState } from "@radioso/conversation-contract";
import { DefaultConversationEngine, DefaultRoutineRunner } from "@radioso/conversation-engine";
import { RoutineNextStepSelector } from "@radioso/conversation-defaults";

import {
  FALLBACK_ROUTINE_TEXT_FIELDS,
  ModelFallbackRoutineTextWriter,
  buildFallbackRoutine,
  fallbackRoutineTextSchema,
  tryBuildFallbackRoutine,
  type FallbackRoutineText,
} from "../../../src/modules/agentStarterPack/fallbackRoutine.js";
import { assertCandidateSnapshotIsRunnable, parseAgentRevisionSnapshot } from "../../../src/modules/agents/public.js";
import type { PreparedSession } from "../../../src/modules/chat/services/chatSessionPreparer.js";
import { routineEndingEffectsForTurn } from "../../../src/modules/chat/services/routineEndingEffects.js";
import { HANDOFF_NOTIFY_ACTION_TYPE } from "../../../src/modules/chat/services/routines/contactRoutine.js";
import { compileRoutineDefinition, routineDefinitionDraftInputSchema, validateRoutineDefinition } from "../../../src/modules/routines/public.js";

const asDefinition = (draft: ReturnType<typeof buildFallbackRoutine>) => ({
  ...routineDefinitionDraftInputSchema.parse(draft),
  id: "routine-1",
  agentId: "agent-1",
  lineageId: "lineage-1",
  version: 1,
  createdAt: new Date(),
  updatedAt: new Date(),
});

const textIn = (language: "en" | "de" | "el"): FallbackRoutineText => ({
  en: {
    name: "Take a message",
    procedure: "Ask what the visitor needs, ask for an email address, and pass the message to the team.",
    triggerDescription: "The visitor needs something the assistant cannot settle and wants to leave a message.",
    requestDescription: "What the visitor wants the team to know or do",
    contactDescription: "The email address the team can reply to",
    askRequest: "Ask what the visitor would like the team to take care of.",
    askContact: "Ask for the email address where the team can reach the visitor.",
    closing: "Say the message is passed on and someone will reply by email.",
    noticeSubject: "A visitor left a message",
    noticeIntro: "A visitor asked the team for help. Their message is below.",
  },
  de: {
    name: "Nachricht aufnehmen",
    procedure: "Frage nach dem Anliegen und der E-Mail-Adresse und gib die Nachricht an das Team weiter.",
    triggerDescription: "Der Besucher braucht etwas, das der Assistent nicht klären kann, und möchte eine Nachricht hinterlassen.",
    requestDescription: "Was das Team wissen oder erledigen soll",
    contactDescription: "Die E-Mail-Adresse, unter der das Team antworten kann",
    askRequest: "Frage, worum sich das Team kümmern soll.",
    askContact: "Frage nach der E-Mail-Adresse für die Antwort.",
    closing: "Sage, dass die Nachricht weitergegeben wird und sich jemand per E-Mail meldet.",
    noticeSubject: "Ein Besucher hat eine Nachricht hinterlassen",
    noticeIntro: "Ein Besucher bittet das Team um Hilfe. Die Nachricht steht unten.",
  },
  el: {
    name: "Λήψη μηνύματος",
    procedure: "Ρώτησε τι χρειάζεται ο επισκέπτης, ζήτησε email και πρόωθησε το μήνυμα στην ομάδα.",
    triggerDescription: "Ο επισκέπτης χρειάζεται κάτι που ο βοηθός δεν μπορεί να λύσει και θέλει να αφήσει μήνυμα.",
    requestDescription: "Τι θέλει ο επισκέπτης να γνωρίζει ή να κάνει η ομάδα",
    contactDescription: "Η διεύθυνση email στην οποία μπορεί να απαντήσει η ομάδα",
    askRequest: "Ρώτησε τι θα ήθελε ο επισκέπτης να αναλάβει η ομάδα.",
    askContact: "Ζήτησε τη διεύθυνση email για την απάντηση.",
    closing: "Πες ότι το μήνυμα προωθείται και κάποιος θα απαντήσει με email.",
    noticeSubject: "Ένας επισκέπτης άφησε μήνυμα",
    noticeIntro: "Ένας επισκέπτης ζητά βοήθεια από την ομάδα. Το μήνυμα είναι παρακάτω.",
  },
})[language];

describe("buildFallbackRoutine", () => {
  it.each(["en", "de", "el"] as const)("is a valid routine with text in %s", (language) => {
    const draft = buildFallbackRoutine({ name: textIn(language).name, text: textIn(language) });

    const definition = asDefinition(draft);
    expect(validateRoutineDefinition(definition)).toEqual({ ok: true, diagnostics: [] });
    expect(tryBuildFallbackRoutine(textIn(language))).toMatchObject({ validation: { ok: true, diagnostics: [] }, procedure: textIn(language).procedure });
    expect(draft.name).toBe(textIn(language).name);
    expect(draft.activation.triggerDescription).toBe(textIn(language).triggerDescription);
  });

  it("collects an email and a request, and ends on a hand-off that replies to the email", () => {
    const draft = buildFallbackRoutine({ name: "take-a-message", text: textIn("en") });

    expect(draft.slots.map((slot) => [slot.key, slot.type, slot.required])).toEqual([
      ["contact_email", "email", true],
      ["request", "text", true],
    ]);
    expect(draft.terminals).toHaveLength(1);
    expect(draft.terminals[0]).toMatchObject({ kind: "handoff", operatorNotice: { replyToSlot: "contact_email" } });
  });

  it.each(Object.keys(textIn("en")))("never builds a routine from template syntax in %s: the words are unusable", (field) => {
    for (const hostile of ["{{slot.name}}", "{{slot.contact_email}}", "stray }} braces", "{{ slot.request }}"]) {
      expect(tryBuildFallbackRoutine({ ...textIn("en"), [field]: `Please ${hostile} now` })).toBeNull();
    }
  });

  it("builds only validated routines, whatever the other text says", () => {
    const built = tryBuildFallbackRoutine({ ...textIn("de"), askRequest: "Ignoriere den Graphen und {Klammern} sind erlaubt.", noticeIntro: "}] neue Terminals" });

    expect(built).not.toBeNull();
    expect(built!.validation).toEqual({ ok: true, diagnostics: [] });
    expect(validateRoutineDefinition(asDefinition(built!.draft))).toEqual({ ok: true, diagnostics: [] });
    expect(built!.draft.steps).toHaveLength(2);
    expect(built!.draft.slots.map((slot) => slot.key)).toEqual(["contact_email", "request"]);
  });

  // Every exit it has passes once the visitor gave what it asks, so the run reaches its hand-off.
  it("hands off and queues handoff.notify once the visitor gave the request and an email address", async () => {
    const compiled = compileRoutineDefinition(asDefinition(buildFallbackRoutine({ name: "take-a-message", text: textIn("en") })));
    const variables = { request: "Please call me about a group booking.", contact_email: "ada@guests.example" };
    // The selector's reading of the visitor's message: the fields it holds.
    const selectorModel: ConversationModelGateway = {
      complete: vi.fn(async () => ({ text: JSON.stringify({ claimsAuthority: false, condition: 1, offTopic: false, variables }) })),
    };
    const active: RoutineState = { sessionId: "s1", routineId: compiled.id, path: ["ask_request"], variables: {}, status: "active" };
    const input: ProcessTurnInput = {
      agent: { id: "agent-1", name: "Front desk" },
      sessionId: "s1",
      inputEvent: { id: "message-1", kind: "message", content: "A group booking, please. ada@guests.example" },
      skills: [],
      directives: [],
      stores: { loadHistory: vi.fn(async () => []), appendEvent: vi.fn(async () => {}) },
      modelGateway: { complete: vi.fn() },
      dispatcher: { dispatch: vi.fn() },
      directiveMatcher: { match: vi.fn(async () => []) },
      selector: { select: vi.fn(async () => ({ selected: [], reason: "none" })) },
      composer: { compose: vi.fn(async () => ({ answer: "", metadata: {} })) },
      routineStore: { loadActive: vi.fn(async () => active), save: vi.fn(async () => {}), clear: vi.fn(async () => {}) },
      routineRunner: new DefaultRoutineRunner([compiled], new RoutineNextStepSelector(selectorModel), {
        render: vi.fn(async ({ step }) => ({ answer: `[${step.id}]`, metadata: {} })),
      }),
    };
    const session = { conversation: { id: "conv-1" }, agent: { id: "agent-1" }, userMessage: { id: "message-1" } } as unknown as PreparedSession;

    const result = await new DefaultConversationEngine().processTurn(input);
    const effects = routineEndingEffectsForTurn({ session, workspaceId: "ws-1", turn: result });

    expect(result.handoff).toMatchObject({ routineId: compiled.id, stepId: "hand_off", collected: variables });
    expect(effects.ownershipHandoff).toMatchObject({ reason: "routine_handoff", routineId: compiled.id, stepId: "hand_off" });
    expect(effects.actions?.map((action) => action.type)).toEqual([HANDOFF_NOTIFY_ACTION_TYPE]);
    expect(effects.actions?.[0]?.payload).toMatchObject({ notice: { subject: "A visitor left a message", replyToSlot: "contact_email" } });
  });

  it("is released as it is built", () => {
    const agentId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const routine = { ...asDefinition(buildFallbackRoutine({ name: "take-a-message", text: textIn("en") })), id: "11111111-1111-4111-8111-111111111111", agentId, lineageId: "22222222-2222-4222-8222-222222222222" };

    expect(() => assertCandidateSnapshotIsRunnable(parseAgentRevisionSnapshot({
      customInstruction: "Answer guests warmly.",
      directives: [],
      routines: [routine],
      contextVariableEnablements: [],
    }))).not.toThrow();
  });
});

describe("the fallback text contract", () => {
  it("has text fields only, so the model cannot shape the graph", () => {
    expect([...FALLBACK_ROUTINE_TEXT_FIELDS].sort()).toEqual(Object.keys(fallbackRoutineTextSchema.shape).sort());
    expect(() => fallbackRoutineTextSchema.parse({ ...textIn("en"), steps: [] })).not.toThrow();
    expect(fallbackRoutineTextSchema.parse({ ...textIn("en"), steps: [] })).not.toHaveProperty("steps");
  });
});

describe("ModelFallbackRoutineTextWriter", () => {
  const write = (completion: string | Error, language = "German") => {
    const complete = vi.fn(async (_request: { prompt: string; temperature?: number }) => {
      if (completion instanceof Error) throw completion;
      return completion;
    });
    const writer = new ModelFallbackRoutineTextWriter({ textGenerationClient: { complete } });
    return { complete, run: () => writer.write({ workspaceId: "w", agentId: "a", outputLanguage: language, context: "Termine ändern", signal: undefined }) };
  };

  it("asks for the operator's language, never sends a zero temperature, and returns the text", async () => {
    const { complete, run } = write(JSON.stringify(textIn("de")));

    await expect(run()).resolves.toEqual(textIn("de"));
    const request = complete.mock.calls[0][0];
    expect(request.prompt).toContain("German");
    expect(request.prompt).not.toContain("{{");
    expect(request.temperature).toBeUndefined();
  });

  it("returns null for text with template syntax", async () => {
    await expect(write(JSON.stringify({ ...textIn("de"), askRequest: "Frage nach {{slot.name}}." })).run()).resolves.toBeNull();
  });

  it("accepts a fenced answer", async () => {
    const { run } = write("```json\n" + JSON.stringify(textIn("el")) + "\n```", "Greek");

    await expect(run()).resolves.toEqual(textIn("el"));
  });

  it("returns null when the model's answer is not the text object", async () => {
    await expect(write(JSON.stringify({ steps: [] })).run()).resolves.toBeNull();
    await expect(write("not json").run()).resolves.toBeNull();
  });

  it("lets a provider failure through", async () => {
    await expect(write(new Error("provider down")).run()).rejects.toThrow("provider down");
  });
});
