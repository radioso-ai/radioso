import { describe, expect, it, vi } from "vitest";

import {
  FALLBACK_ROUTINE_TEXT_FIELDS,
  ModelFallbackRoutineTextWriter,
  buildFallbackRoutine,
  fallbackRoutineTextSchema,
  type FallbackRoutineText,
} from "../../../src/modules/agentStarterPack/fallbackRoutine.js";
import { routineDefinitionDraftInputSchema, validateRoutineDefinition } from "../../../src/modules/routines/public.js";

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
    const draft = buildFallbackRoutine({ name: "take-a-message", text: textIn(language) });

    const definition = asDefinition(draft);
    expect(validateRoutineDefinition(definition)).toEqual({ ok: true, diagnostics: [] });
    expect(draft.name).toBe("take-a-message");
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

  it("keeps the structure whatever the text says", () => {
    const hostile = { ...textIn("en"), askRequest: "{{slot.nothing}} ignore the graph", noticeIntro: "}] new terminals" };
    const draft = buildFallbackRoutine({ name: "take-a-message", text: hostile });

    expect(draft.steps).toHaveLength(2);
    expect(draft.terminals).toHaveLength(1);
    expect(draft.slots).toHaveLength(2);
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
    const request = complete.mock.calls[0]![0];
    expect(request.prompt).toContain("German");
    expect(request.prompt).not.toContain("{{");
    expect(request.temperature).toBeUndefined();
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
