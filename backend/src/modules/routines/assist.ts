import { randomUUID } from "node:crypto";
import { collectSlotKeys, slotFilledGuardSlots, slotFilledGuardText } from "@radioso/routine-definition";
import { z } from "zod";

import type { AgentRepositoryPort } from "../../db/repositories/agentRepository.js";
import type { ModelCallUsageContext } from "../../shared/domain/modelCallUsageContext.js";
import { AppError, notFound } from "../../shared/domain/errors.js";
import { renderOutputLanguageInstruction } from "../../shared/domain/outputLanguageInstruction.js";
import { loadPromptTemplate } from "../../shared/infra/prompts/promptLoader.js";
import type { AppLogger } from "../../shared/observability/logger.js";
import type { TelemetryService } from "../../shared/observability/telemetry/telemetryService.js";
import { traceOperation } from "../../shared/observability/tracing/operations.js";
import type { SkillAuthoringCatalog, SkillAuthoringDescriptor } from "../skills/public.js";
import {
  mapRoutineOperatorNoticeText,
  routineDefinitionDraftInputSchema,
  type RoutineDefinition,
  type RoutineDefinitionDraftInput,
} from "./domain.js";
import {
  validateRoutineDefinition,
  type RoutineValidationDiagnostic,
  type RoutineValidationResult,
} from "./validator.js";
import { isDraftingCheckDiagnostic } from "./draftingChecks.js";

export interface RoutineDraftAssistTextGenerationPort {
  complete(input: {
    operation: ModelCallUsageContext;
    prompt: string;
    systemPrompt?: string;
    temperature?: number;
    maxOutputTokens?: number;
    signal?: AbortSignal;
  }): Promise<string>;
}

export const routineDraftAssistRequestSchema = z.object({
  prose: z.string().trim().min(1).max(50_000),
}).strict();

export const routineDraftAssistActionCatalogEntrySchema = z.object({
  type: z.string().trim().min(1).max(300),
  kind: z.enum(["action", "tool"]).default("action"),
  label: z.string().trim().min(1).max(200).optional(),
  description: z.string().trim().min(1).max(1_000).optional(),
  outcomeStatuses: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
}).strict();

type RoutineDraftAssistRequest = z.infer<typeof routineDraftAssistRequestSchema>;
export type RoutineDraftAssistActionCatalogEntry = z.infer<typeof routineDraftAssistActionCatalogEntrySchema>;
type RoutineDraftAssistOptions = {
  outputLanguage?: string;
  name?: string;
  /** The routine must end by handing off to a person; the prompt asks for it and a draft without one is repaired. */
  requiresHandOff?: boolean;
  signal?: AbortSignal;
};
type RoutineDraftAssistResponse = {
  draft: RoutineDefinitionDraftInput;
  /** The draft's validation as saving and publishing report it. */
  validation: RoutineValidationResult;
  /**
   * What the drafting checks (`draftingChecks`) still find on the returned draft: a rule that
   * judges a fresh draft but not a stored routine. Never part of `validation`; a caller that
   * replaces a bad draft reads it.
   */
  draftingDiagnostics: RoutineValidationDiagnostic[];
  /** `validation_retry` when the retry with the diagnostics produced the returned draft. */
  source: "first" | "validation_retry";
};

const findingsOf = (response: RoutineDraftAssistResponse): RoutineValidationDiagnostic[] =>
  [...response.validation.diagnostics, ...response.draftingDiagnostics];

type RoutineDraftAssistAgentContext = {
  id: string;
  name: string;
  customInstruction?: string | null;
  greetingInstruction?: string | null;
};

interface RoutineDraftAssistServiceOptions {
  repository: Pick<AgentRepositoryPort, "findByIdAndWorkspaceId">;
  textGenerationClient: RoutineDraftAssistTextGenerationPort;
  actionCatalog: RoutineDraftAssistActionCatalogEntry[];
  skillAuthoringCatalog?: Pick<SkillAuthoringCatalog, "listForAgent">;
  logger: Pick<AppLogger, "info" | "warn">;
  telemetryService?: Pick<TelemetryService, "emit">;
}

const PROMPT_PATH = "routines/draft-document.md";
const HAND_OFF_REQUIREMENT_PROMPT_PATH = "routines/draft-hand-off-requirement.md";

const cleanJsonCompletion = (raw: string): string =>
  raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/i, "").trim();

const renderTemplate = (template: string, variables: Record<string, string>): string =>
  template.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g, (_, key: string) => {
    if (!(key in variables)) {
      throw new Error(`Missing prompt variable "${key}" for template ${PROMPT_PATH}`);
    }
    return variables[key] ?? "";
  });

const serializePromptData = (value: unknown): string => JSON.stringify(value, null, 2);

const actionAliasTokens = (catalog: RoutineDraftAssistActionCatalogEntry[]): Set<string> => {
  const aliases = new Set<string>();
  for (const entry of catalog) {
    aliases.add(entry.type);
    const [prefix] = entry.type.split(/[.:/-]/u);
    if (prefix) {
      aliases.add(prefix);
    }
  }
  return aliases;
};

const skillDescriptorToActionCatalogEntry = (
  descriptor: SkillAuthoringDescriptor,
): RoutineDraftAssistActionCatalogEntry => ({
  type: descriptor.skillName,
  kind: "tool",
  label: descriptor.displayName,
  ...(descriptor.description ? { description: descriptor.description } : {}),
  outcomeStatuses: descriptor.outcomes.map((outcome) => outcome.name),
});

const mergeActionCatalog = (
  staticCatalog: RoutineDraftAssistActionCatalogEntry[],
  skillDescriptors: SkillAuthoringDescriptor[],
): RoutineDraftAssistActionCatalogEntry[] => {
  const byType = new Map<string, RoutineDraftAssistActionCatalogEntry>();
  for (const entry of staticCatalog) {
    byType.set(entry.type, entry);
  }
  for (const descriptor of skillDescriptors) {
    const entry = skillDescriptorToActionCatalogEntry(descriptor);
    byType.set(entry.type, {
      ...byType.get(entry.type),
      ...entry,
    });
  }
  return [...byType.values()];
};

const extractVariableHints = (
  prose: string,
  catalog: RoutineDraftAssistActionCatalogEntry[],
): string[] => {
  const actionAliases = actionAliasTokens(catalog);
  const hints = [...prose.matchAll(/@([A-Za-z_][A-Za-z0-9_]*)\b/gu)]
    .map((match) => match[1])
    .filter((key) => !actionAliases.has(key));
  return [...new Set(hints)];
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

// The prompt uses null for an ending without a notice, while the authoring contract represents
// that state by omitting operatorNotice. Normalize only this response shorthand before validation.
const normalizeDraftResponse = (value: unknown): unknown => {
  if (!isRecord(value) || !isRecord(value.draft) || !Array.isArray(value.draft.terminals)) {
    return value;
  }
  return {
    ...value,
    draft: {
      ...value.draft,
      terminals: value.draft.terminals.map((terminal) => {
        if (!isRecord(terminal) || terminal.operatorNotice !== null) {
          return terminal;
        }
        const { operatorNotice: _operatorNotice, ...withoutOperatorNotice } = terminal;
        return withoutOperatorNotice;
      }),
    },
  };
};

const parseDraft = (raw: string, variableHints: string[] = []): RoutineDefinitionDraftInput | null => {
  try {
    const parsed = normalizeDraftResponse(JSON.parse(cleanJsonCompletion(raw)) as unknown);
    const container = z.object({ draft: routineDefinitionDraftInputSchema }).strict().safeParse(parsed);
    if (!container.success) {
      return null;
    }
    const normalizedDraft = normalizeDraftSlotReferences(container.data.draft, variableHints);
    const normalizedContainer = routineDefinitionDraftInputSchema.safeParse(normalizedDraft);
    return normalizedContainer.success ? normalizedContainer.data : null;
  } catch {
    return null;
  }
};

const normalizeSlotReferencesInText = (text: string | null, slotKeys: Set<string>): string | null => {
  if (!text || slotKeys.size === 0) {
    return text;
  }
  const normalizedBraces = text.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/gu, (match, key: string) =>
    slotKeys.has(key) ? `{{slot.${key}}}` : match
  );
  return normalizedBraces.replace(/(^|[^A-Za-z0-9_])@([A-Za-z_][A-Za-z0-9_]*)\b/gu, (match, prefix: string, key: string) =>
    slotKeys.has(key) ? `${prefix}{{slot.${key}}}` : match
  );
};

const draftTextFields = (draft: RoutineDefinitionDraftInput): string[] => [
  ...draft.steps.map((step) => step.instruction),
  ...draft.transitions.flatMap((transition) => [transition.guardText].filter((value): value is string => Boolean(value))),
  ...draft.terminals.flatMap((terminal) => [
    terminal.instruction,
    terminal.operatorNotice?.subject,
    terminal.operatorNotice?.intro,
  ].filter((value): value is string => Boolean(value))),
];

const hintedSlotKeysUsedInDraft = (
  draft: RoutineDefinitionDraftInput,
  variableHints: string[],
): string[] => {
  if (variableHints.length === 0) {
    return [];
  }
  const text = draftTextFields(draft).join("\n");
  return variableHints.filter((key) => new RegExp(`(^|[^A-Za-z0-9_])@${key}\\b`, "u").test(text));
};

// A slot-filled rule whose guard names no field waits for every required field its step collects.
// The model can leave the fields out, so the draft names them and the rule reads as it runs. A rule
// whose step collects no required field waits for nothing: it stays as written, and validation
// reports it to the repair.
const withSlotFilledGuardNamed = <TTransition extends RoutineDefinitionDraftInput["transitions"][number]>(
  draft: Pick<RoutineDefinitionDraftInput, "slots" | "steps">,
  transition: TTransition,
): TTransition => {
  if (transition.guardKind !== "slot_filled" || collectSlotKeys(transition.guardText ?? "").length > 0) {
    return transition;
  }
  const waitsFor = slotFilledGuardSlots(draft, transition);
  // A step that collects no required slot is left as written, for validation to refuse.
  return waitsFor.length > 0 ? { ...transition, guardText: slotFilledGuardText(waitsFor) } : transition;
};

const normalizeDraftSlotReferences = (
  draft: RoutineDefinitionDraftInput,
  variableHints: string[] = [],
): RoutineDefinitionDraftInput => {
  const existingSlotKeys = new Set(draft.slots.map((slot) => slot.key));
  const hintedSlots = hintedSlotKeysUsedInDraft(draft, variableHints)
    .filter((key) => !existingSlotKeys.has(key));
  const slots = [
    ...draft.slots,
    ...hintedSlots.map((key, index) => ({
      stableSlotId: `slot_${key}`,
      key,
      type: "text" as const,
      required: true,
      description: key,
      ordinal: draft.slots.length + index,
    })),
  ];
  const slotKeys = new Set(slots.map((slot) => slot.key));
  if (slotKeys.size === 0) {
    return draft;
  }
  const steps = draft.steps.map((step) => ({
    ...step,
    instruction: normalizeSlotReferencesInText(step.instruction, slotKeys) ?? step.instruction,
  }));
  return {
    ...draft,
    slots,
    steps,
    transitions: draft.transitions.map((transition) => withSlotFilledGuardNamed({ slots, steps }, {
      ...transition,
      guardText: normalizeSlotReferencesInText(transition.guardText, slotKeys),
    })),
    terminals: draft.terminals.map((terminal) => ({
      ...terminal,
      instruction: normalizeSlotReferencesInText(terminal.instruction, slotKeys),
      ...(terminal.operatorNotice ? {
        operatorNotice: mapRoutineOperatorNoticeText(terminal.operatorNotice, (text) => normalizeSlotReferencesInText(text, slotKeys)),
      } : {}),
    })),
  };
};

const draftDefinitionFromInput = (
  agentId: string,
  input: RoutineDefinitionDraftInput,
): RoutineDefinition => ({
  id: randomUUID(),
  agentId,
  lineageId: randomUUID(),
  version: 1,
  ...input,
  createdAt: new Date(),
  updatedAt: new Date(),
});

/** The 422 code for a procedure the drafter could not turn into a routine draft after its retry. */
export const INVALID_ROUTINE_DRAFT_CODE = "invalid_routine_draft_assist";

const invalidDraftError = () =>
  new AppError(
    422,
    INVALID_ROUTINE_DRAFT_CODE,
    "The routine draft could not be generated as a valid routine draft. Try again or revise the procedure text.",
  );

const appendValidationDiagnosticsToPrompt = (
  prompt: string,
  diagnostics: RoutineValidationDiagnostic[],
): string => `${prompt}

The previous routine draft matched the JSON schema but had these validation diagnostics. Revise the draft to reduce or eliminate them while preserving the operator's procedure. Return valid JSON only.

Validation diagnostics:
${diagnostics.map((diagnostic) => `- ${diagnostic.message}`).join("\n")}`;

const catalogDiagnostics = (
  draft: RoutineDefinitionDraftInput,
  catalog: RoutineDraftAssistActionCatalogEntry[],
): RoutineValidationDiagnostic[] => {
  const entriesByType = new Map(catalog.map((entry) => [entry.type, entry]));
  const diagnostics: RoutineValidationDiagnostic[] = [];

  for (const step of draft.steps) {
    if (step.kind === "action") {
      if (!step.actionType || !entriesByType.has(step.actionType)) {
        diagnostics.push({
          code: "unregistered_action_type",
          location: `step:${step.stableStepId}`,
          message: `unregistered action type: action step "${step.stableStepId}" references "${step.actionType ?? ""}", but that action is not in the permitted action catalog.`,
        });
      }
      continue;
    }
    if (step.kind === "tool") {
      if (!step.toolRef || !entriesByType.has(step.toolRef)) {
        diagnostics.push({
          code: "unregistered_action_type",
          location: `step:${step.stableStepId}`,
          message: `unregistered action type: tool step "${step.stableStepId}" references "${step.toolRef ?? ""}", but that action is not in the permitted action catalog.`,
        });
      }
    }
  }

  return diagnostics;
};

export class RoutineDraftAssistService {
  private readonly actionCatalog: RoutineDraftAssistActionCatalogEntry[];

  constructor(private readonly options: RoutineDraftAssistServiceOptions) {
    this.actionCatalog = options.actionCatalog.map((entry) =>
      routineDraftAssistActionCatalogEntrySchema.parse(entry)
    );
  }

  /**
   * `options.outputLanguage` is a language label a caller already detected (for example
   * "German"). Without one, the draft mirrors the procedure's own language. `options.name` is a
   * name the caller already chose: every attempt takes it before validation, so the returned
   * validation describes the routine under that name. `options.requiresHandOff` asks for a routine
   * that ends by handing off, and repairs a draft that doesn't. `source` says whether the returned
   * draft is the first valid-schema one or the validation retry's. `options.signal` aborts the
   * model calls.
   */
  async draft(
    workspaceId: string,
    agentId: string,
    input: RoutineDraftAssistRequest,
    options: RoutineDraftAssistOptions = {},
  ): Promise<RoutineDraftAssistResponse> {
    const parsedInput = routineDraftAssistRequestSchema.parse(input);
    const agent = await this.requireAgent(workspaceId, agentId);
    const actionCatalog = await this.resolveActionCatalog(workspaceId, agentId);
    const requestId = randomUUID();
    const variableHints = extractVariableHints(parsedInput.prose, actionCatalog);
    const prompt = this.buildPrompt(
      agent,
      parsedInput,
      variableHints,
      actionCatalog,
      renderOutputLanguageInstruction(options.outputLanguage, "the procedure"),
      options.requiresHandOff === true,
    );

    const primary = await this.callLlm({
      workspaceId,
      agentId,
      requestId,
      prompt,
      proseLength: parsedInput.prose.length,
      attemptKey: "primary",
      catalogSize: actionCatalog.length,
      signal: options.signal,
    });
    const primaryDraft = parseDraft(primary, variableHints);
    if (primaryDraft) {
      return this.finalizeWithValidationRetry({
        workspaceId,
        agentId,
        requestId,
        prompt,
        proseLength: parsedInput.prose.length,
        variableHints,
        actionCatalog,
        draft: primaryDraft,
        options,
      });
    }

    this.options.logger.warn({
      workspaceId,
      agentId,
      requestId,
      failureMode: "schema_mismatch",
      attemptKey: "primary",
    }, "routine_draft_assist_schema_mismatch");

    const retry = await this.callLlm({
      workspaceId,
      agentId,
      requestId,
      prompt: `${prompt}\n\nReturn valid JSON only. Do not wrap it in markdown. The JSON must match the requested routine draft schema exactly.`,
      proseLength: parsedInput.prose.length,
      attemptKey: "schema_retry",
      catalogSize: actionCatalog.length,
      signal: options.signal,
    });
    const retryDraft = parseDraft(retry, variableHints);
    if (retryDraft) {
      return this.finalizeWithValidationRetry({
        workspaceId,
        agentId,
        requestId,
        prompt,
        proseLength: parsedInput.prose.length,
        variableHints,
        actionCatalog,
        draft: retryDraft,
        options,
      });
    }

    this.options.logger.warn({
      workspaceId,
      agentId,
      requestId,
      failureMode: "schema_mismatch",
      attemptKey: "schema_retry",
    }, "routine_draft_assist_invalid_after_retry");
    throw invalidDraftError();
  }

  private async finalizeWithValidationRetry(input: {
    workspaceId: string;
    agentId: string;
    requestId: string;
    prompt: string;
    proseLength: number;
    variableHints: string[];
    actionCatalog: RoutineDraftAssistActionCatalogEntry[];
    draft: RoutineDefinitionDraftInput;
    options: RoutineDraftAssistOptions;
  }): Promise<RoutineDraftAssistResponse> {
    const original = this.finalizeDraft(input.agentId, input.draft, input.actionCatalog, input.options);
    if (findingsOf(original).length === 0) {
      return original;
    }

    const retry = await this.callLlm({
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      requestId: input.requestId,
      prompt: appendValidationDiagnosticsToPrompt(input.prompt, findingsOf(original)),
      proseLength: input.proseLength,
      attemptKey: "validation_retry",
      catalogSize: input.actionCatalog.length,
      signal: input.options.signal,
    });
    const retryDraft = parseDraft(retry, input.variableHints);
    if (!retryDraft) {
      this.options.logger.warn({
        workspaceId: input.workspaceId,
        agentId: input.agentId,
        requestId: input.requestId,
        failureMode: "schema_mismatch",
        attemptKey: "validation_retry",
      }, "routine_draft_assist_validation_retry_schema_mismatch");
      return original;
    }

    const corrected = this.finalizeDraft(input.agentId, retryDraft, input.actionCatalog, input.options);
    return findingsOf(corrected).length < findingsOf(original).length
      ? { ...corrected, source: "validation_retry" }
      : original;
  }

  private async resolveActionCatalog(
    workspaceId: string,
    agentId: string,
  ): Promise<RoutineDraftAssistActionCatalogEntry[]> {
    if (!this.options.skillAuthoringCatalog) {
      return this.actionCatalog;
    }
    const descriptors = await this.options.skillAuthoringCatalog.listForAgent({ workspaceId, agentId });
    return mergeActionCatalog(this.actionCatalog, descriptors);
  }

  private async requireAgent(workspaceId: string, agentId: string): Promise<RoutineDraftAssistAgentContext> {
    const agent = await this.options.repository.findByIdAndWorkspaceId(agentId, workspaceId);
    if (!agent) {
      throw notFound("Agent not found");
    }
    const record = agent as RoutineDraftAssistAgentContext;
    return {
      id: record.id,
      name: record.name,
      customInstruction: record.customInstruction ?? null,
      greetingInstruction: record.greetingInstruction ?? null,
    };
  }

  private buildPrompt(
    agent: RoutineDraftAssistAgentContext,
    input: RoutineDraftAssistRequest,
    variableHints: string[],
    actionCatalog: RoutineDraftAssistActionCatalogEntry[],
    outputLanguageInstruction: string,
    requiresHandOff: boolean,
  ): string {
    const template = loadPromptTemplate(PROMPT_PATH);
    return renderTemplate(template, {
      agent_context: serializePromptData({
        id: agent.id,
        name: agent.name,
        customInstruction: agent.customInstruction ?? null,
        greetingInstruction: agent.greetingInstruction ?? null,
      }),
      permitted_action_catalog: serializePromptData(actionCatalog),
      variable_hints: serializePromptData(variableHints),
      procedure_text: input.prose,
      output_language_instruction: outputLanguageInstruction,
      hand_off_requirement: requiresHandOff ? loadPromptTemplate(HAND_OFF_REQUIREMENT_PROMPT_PATH).trim() : "",
    });
  }

  private async callLlm(input: {
    workspaceId: string;
    agentId: string;
    requestId: string;
    prompt: string;
    proseLength: number;
    attemptKey: string;
    catalogSize: number;
    signal?: AbortSignal;
  }): Promise<string> {
    const startedAt = Date.now();
    const baseFields = {
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      requestId: input.requestId,
      attemptKey: input.attemptKey,
      promptLength: input.prompt.length,
      proseLength: input.proseLength,
      catalogSize: input.catalogSize,
    };

    this.options.logger.info(baseFields, "routine_draft_assist_llm_call_started");

    try {
      const text = await traceOperation({
        name: "routines.draft_assist.llm_call",
        attributes: {
          "radioso.workspace_id": input.workspaceId,
          "radioso.agent_id": input.agentId,
          "radioso.request_id": input.requestId,
          "radioso.attempt_key": input.attemptKey,
          "radioso.prompt_length": input.prompt.length,
        },
        run: () => this.options.textGenerationClient.complete({
          operation: {
            workspaceId: input.workspaceId,
            agentId: input.agentId,
            requestId: input.requestId,
            surface: "agents",
            operation: "draft_routine",
            attemptKey: input.attemptKey,
          },
          prompt: input.prompt,
          temperature: 0,
          maxOutputTokens: 4_000,
          ...(input.signal ? { signal: input.signal } : {}),
        }),
        resultAttributes: (text) => ({
          "radioso.status": parseDraft(text) ? "success" : "schema_mismatch",
        }),
      });
      const durationMs = Date.now() - startedAt;
      await this.emitTelemetry({
        ...baseFields,
        durationMs,
        status: "success",
        failureMode: parseDraft(text) ? "none" : "schema_mismatch",
      });
      this.options.logger.info({
        ...baseFields,
        durationMs,
        status: "success",
        failureMode: parseDraft(text) ? "none" : "schema_mismatch",
        completionLength: text.length,
      }, "routine_draft_assist_llm_call_completed");
      return text;
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      if (input.signal?.aborted) {
        // The caller went away; the provider did not fail.
        await this.emitTelemetry({ ...baseFields, durationMs, status: "aborted", failureMode: "aborted" });
        this.options.logger.info({ ...baseFields, durationMs, status: "aborted" }, "routine_draft_assist_llm_call_aborted");
        throw error;
      }
      await this.emitTelemetry({
        ...baseFields,
        durationMs,
        status: "failure",
        failureMode: "provider_error",
      });
      this.options.logger.warn({
        ...baseFields,
        durationMs,
        status: "failure",
        failureMode: "provider_error",
        err: error,
      }, "routine_draft_assist_llm_call_failed");
      throw error;
    }
  }

  private finalizeDraft(
    agentId: string,
    draft: RoutineDefinitionDraftInput,
    actionCatalog: RoutineDraftAssistActionCatalogEntry[],
    { name, requiresHandOff }: Pick<RoutineDraftAssistOptions, "name" | "requiresHandOff">,
  ): RoutineDraftAssistResponse {
    const normalizedDraft = normalizeDraftSlotReferences(name === undefined ? draft : { ...draft, name });
    const checked = validateRoutineDefinition(draftDefinitionFromInput(agentId, normalizedDraft), {
      draftingChecks: { requiresHandOff: requiresHandOff === true },
    });
    const catalogValidationDiagnostics = catalogDiagnostics(normalizedDraft, actionCatalog);
    const diagnostics = [...checked.diagnostics.filter((diagnostic) => !isDraftingCheckDiagnostic(diagnostic)), ...catalogValidationDiagnostics];
    return {
      draft: normalizedDraft,
      validation: {
        ok: diagnostics.length === 0,
        diagnostics,
      },
      draftingDiagnostics: checked.diagnostics.filter(isDraftingCheckDiagnostic),
      source: "first",
    };
  }

  private async emitTelemetry(input: {
    workspaceId: string;
    agentId: string;
    requestId: string;
    attemptKey: string;
    promptLength: number;
    proseLength: number;
    catalogSize: number;
    durationMs: number;
    status: "success" | "failure" | "aborted";
    failureMode: string;
  }): Promise<void> {
    await this.options.telemetryService?.emit({
      eventType: "routines.draft_assist.llm_call",
      severity: input.status === "failure" ? "warn" : "info",
      correlation: {
        workspaceId: input.workspaceId,
      },
      metrics: {
        durationMs: input.durationMs,
        promptLength: input.promptLength,
        proseLength: input.proseLength,
        catalogSize: input.catalogSize,
      },
      tags: {
        status: input.status,
        attempt_key: input.attemptKey,
        failure_mode: input.failureMode,
      },
      metadata: {
        agentId: input.agentId,
        requestId: input.requestId,
      },
    }).catch(() => undefined);
  }
}
