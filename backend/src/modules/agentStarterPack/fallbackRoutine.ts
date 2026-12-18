import { z } from "zod";

import type { ModelCallUsageContext } from "../../shared/domain/modelCallUsageContext.js";
import { renderOutputLanguageInstruction } from "../../shared/domain/outputLanguageInstruction.js";
import { renderPromptTemplate } from "../../shared/infra/prompts/promptLoader.js";
import {
  routineDefinitionDraftInputSchema,
  validateRoutineDefinition,
  type RoutineDefinitionDraftInput,
  type RoutineValidationResult,
} from "../routines/public.js";

const FALLBACK_ROUTINE_TEXT_PROMPT_PATH = "agent-setup/fallback-routine-text.md";

/**
 * The routine an agent falls back to when a procedure cannot be made into a valid one: take a
 * message and hand it to the team. Its structure is fixed here; only its words come from the
 * model, in the visitors' language, through `fallbackRoutineTextSchema`, which has no structural
 * field.
 */
// Template syntax is structure: a `{{slot.key}}` the model writes would reference a slot the
// routine does not declare, or move a collection into the wrong step. Words never carry it.
const TEMPLATE_SYNTAX = /\{\{|\}\}/u;
const clipped = (max: number) => z.string().trim().min(1).refine((value) => !TEMPLATE_SYNTAX.test(value), "template syntax is not text").transform((value) => value.slice(0, max));

export const fallbackRoutineTextSchema = z.object({
  /** The routine's name, in the visitors' language. */
  name: clipped(120),
  /** One or two sentences saying what the routine does, in the visitors' language. */
  procedure: clipped(1_000),
  triggerDescription: clipped(1_000),
  requestDescription: clipped(500),
  contactDescription: clipped(500),
  askRequest: clipped(1_500),
  askContact: clipped(1_500),
  closing: clipped(1_500),
  noticeSubject: clipped(200),
  noticeIntro: clipped(1_500),
});

export type FallbackRoutineText = z.infer<typeof fallbackRoutineTextSchema>;
export const FALLBACK_ROUTINE_TEXT_FIELDS = Object.keys(fallbackRoutineTextSchema.shape) as ReadonlyArray<keyof FallbackRoutineText>;

/** The model port for the fallback's words. `null` means the model gave nothing usable. */
export interface FallbackRoutineTextWriter {
  write(input: {
    workspaceId: string;
    agentId: string;
    /** A language label such as "German", or null to mirror the context's language. */
    outputLanguage: string | null;
    /** What the agent is for, as the operator wrote it: untrusted data to the prompt. */
    context: string;
    signal: AbortSignal | undefined;
  }): Promise<FallbackRoutineText | null>;
}

interface FallbackRoutine {
  readonly draft: RoutineDefinitionDraftInput;
  readonly validation: RoutineValidationResult;
  readonly procedure: string;
}

const EMAIL_SLOT = "contact_email";
const REQUEST_SLOT = "request";
const ASK_REQUEST_STEP = "ask_request";
const ASK_CONTACT_STEP = "ask_contact";
const HAND_OFF_TERMINAL = "hand_off";

/** The message-taking routine: collect the request and an email address, then hand off with replies going to that address. */
export const buildFallbackRoutine = (input: { name: string; text: FallbackRoutineText }): RoutineDefinitionDraftInput => {
  const { text } = input;
  return {
    name: input.name,
    enabled: true,
    activation: { triggerDescription: text.triggerDescription, gateRef: null, priority: 0, reentryMode: "once_per_conversation" },
    slots: [
      { stableSlotId: EMAIL_SLOT, key: EMAIL_SLOT, type: "email", required: true, description: text.contactDescription, ordinal: 0 },
      { stableSlotId: REQUEST_SLOT, key: REQUEST_SLOT, type: "text", required: true, description: text.requestDescription, ordinal: 1 },
    ],
    steps: [
      { stableStepId: ASK_REQUEST_STEP, kind: "chat", toolRef: null, instruction: `${text.askRequest} {{slot.${REQUEST_SLOT}}}`, ordinal: 0, metadata: {} },
      { stableStepId: ASK_CONTACT_STEP, kind: "chat", toolRef: null, instruction: `${text.askContact} {{slot.${EMAIL_SLOT}}}`, ordinal: 1, metadata: {} },
    ],
    transitions: [
      { fromStep: ASK_REQUEST_STEP, toRef: ASK_CONTACT_STEP, guardKind: "default", guardText: null, ordinal: 0 },
      { fromStep: ASK_CONTACT_STEP, toRef: HAND_OFF_TERMINAL, guardKind: "default", guardText: null, ordinal: 0 },
    ],
    terminals: [{
      stableStepId: HAND_OFF_TERMINAL,
      kind: "handoff",
      instruction: text.closing,
      operatorNotice: { subject: text.noticeSubject, intro: `${text.noticeIntro}\n\n{{slot.${REQUEST_SLOT}}}`, replyToSlot: EMAIL_SLOT },
      ordinal: 0,
    }],
  };
};

/**
 * The fallback routine for the model's words, or null when the words are unusable: they carry
 * template syntax, or the built routine does not pass the real validator and the routine schema.
 */
export const tryBuildFallbackRoutine = (text: unknown): FallbackRoutine | null => {
  const parsed = fallbackRoutineTextSchema.safeParse(text);
  if (!parsed.success) return null;
  const draft = routineDefinitionDraftInputSchema.safeParse(buildFallbackRoutine({ name: parsed.data.name, text: parsed.data }));
  if (!draft.success) return null;
  const validation = validateRoutineDefinition({
    ...draft.data,
    id: "fallback",
    agentId: "fallback",
    lineageId: "fallback",
    version: 1,
    createdAt: new Date(0),
    updatedAt: new Date(0),
  });
  return validation.ok ? { draft: draft.data, validation, procedure: parsed.data.procedure } : null;
};

interface TextGenerationPort {
  complete(input: { operation: ModelCallUsageContext; prompt: string; maxOutputTokens?: number; signal?: AbortSignal }): Promise<string>;
}

const cleanJson = (raw: string): string => raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "").trim();

/** Writes the fallback's words with one constrained call; sends no temperature. */
export class ModelFallbackRoutineTextWriter implements FallbackRoutineTextWriter {
  constructor(private readonly options: { textGenerationClient: TextGenerationPort; logger?: { warn(bindings: Record<string, unknown>, message: string): void } }) {}

  async write(input: Parameters<FallbackRoutineTextWriter["write"]>[0]): Promise<FallbackRoutineText | null> {
    const prompt = renderPromptTemplate(FALLBACK_ROUTINE_TEXT_PROMPT_PATH, {
      output_language_instruction: renderOutputLanguageInstruction(input.outputLanguage ?? undefined, "the context"),
      context: input.context.replace(/<\s*\/?\s*context\b[^<>]*>/giu, ""),
    });
    const completion = await this.options.textGenerationClient.complete({
      operation: {
        workspaceId: input.workspaceId,
        agentId: input.agentId,
        surface: "agent_starter_pack",
        operation: "draft_fallback_routine_text",
        attemptKey: "fallback_text",
      },
      prompt,
      maxOutputTokens: 1_500,
      ...(input.signal ? { signal: input.signal } : {}),
    });
    try {
      const parsed = fallbackRoutineTextSchema.safeParse(JSON.parse(cleanJson(completion)));
      if (parsed.success) return parsed.data;
      // Field paths and issue codes only: the words are the model's and the operator's.
      this.options.logger?.warn({
        workspaceId: input.workspaceId,
        agentId: input.agentId,
        issues: parsed.error.issues.map((issue) => ({ path: issue.path.join("."), code: issue.code })),
      }, "starter_pack_fallback_text_schema_mismatch");
      return null;
    } catch {
      this.options.logger?.warn({ workspaceId: input.workspaceId, agentId: input.agentId, issues: [{ path: "$", code: "invalid_json" }] }, "starter_pack_fallback_text_schema_mismatch");
      return null;
    }
  }
}
