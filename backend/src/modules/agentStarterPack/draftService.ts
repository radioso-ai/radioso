import { AppError, notFound } from "../../shared/domain/errors.js";
import { describeProviderFailure } from "../../shared/infra/llm/providerErrors.js";
import type { TelemetryService } from "../../shared/observability/telemetry/telemetryService.js";
import {
  INVALID_ROUTINE_DRAFT_CODE,
  type RoutineDefinitionDraftInput,
  type RoutineValidationDiagnostic,
  type RoutineValidationResult,
} from "../routines/public.js";
import type {
  StarterPackBriefInput,
  StarterPackDraft,
  StarterPackDraftItem,
  StarterPackDraftResponse,
  StarterPackItemConflict,
  StarterPackRoutineOrigin,
} from "./contracts.js";
import { tryBuildFallbackRoutine, type FallbackRoutineTextWriter } from "./fallbackRoutine.js";
import { invalidStarterPackDraftError, type StarterPackAgentContext, type StarterPackDraftGenerator } from "./draftGenerator.js";

/**
 * Read-only ports. The draft path is given no way to write: suggestions are only persisted later,
 * by the apply step, through the owning directive and routine services.
 */
export interface StarterPackDraftServiceOptions {
  agents: {
    findByIdAndWorkspaceId(agentId: string, workspaceId: string): Promise<StarterPackAgentContext | null>;
  };
  directives: { list(workspaceId: string, agentId: string): Promise<ReadonlyArray<{ name: string }>> };
  routines: {
    list(workspaceId: string, agentId: string): Promise<ReadonlyArray<{ name: string }>>;
    /**
     * The row that would block creating a routine under `name`, as apply checks it. Unlike
     * `list()`, it also sees a retired, non-canonical row that still holds the name.
     */
    findCreateConflict(workspaceId: string, agentId: string, name: string): Promise<unknown>;
  };
  /**
   * Turns plain-language procedure text into a routine definition draft under the given name, and
   * validates it under that name; saves nothing.
   */
  routineDrafter: {
    draft(
      workspaceId: string,
      agentId: string,
      input: { prose: string },
      options: { outputLanguage?: string; name: string; requiresHandOff?: boolean; signal?: AbortSignal },
    ): Promise<{
      draft: RoutineDefinitionDraftInput;
      validation: RoutineValidationResult;
      /** What the drafting checks still find: a draft holding any is replaced like an invalid one. */
      draftingDiagnostics: RoutineValidationResult["diagnostics"];
      source: "first" | "validation_retry";
    }>;
  };
  chatReadiness: { assertChatConfigured(workspaceId: string): Promise<void> };
  /** Writes the words of the message-taking routine the draft falls back to. */
  fallbackText: FallbackRoutineTextWriter;
  generator: Pick<StarterPackDraftGenerator, "generate">;
  logger: {
    info(bindings: Record<string, unknown>, message: string): void;
    warn(bindings: Record<string, unknown>, message: string): void;
  };
  telemetryService?: Pick<TelemetryService, "emit">;
}

interface StarterPackDraftRequestOptions {
  signal?: AbortSignal;
  /**
   * Runs once the agent exists and a chat model is configured, before the first model call. A
   * caller spends its rate-limit budget here, so a request refused for those reasons spends none.
   */
  beforeModelCalls?: () => Promise<void>;
  /** The operator's procedure, facts and language, from a caller that has them. The HTTP route passes none. */
  brief?: StarterPackBriefInput;
}

type RoutineAttempt = Awaited<ReturnType<StarterPackDraftServiceOptions["routineDrafter"]["draft"]>>;

const llmUnavailable = (): AppError =>
  new AppError(
    503,
    "llm_unavailable",
    "The language model could not draft the starter pack right now. Try again shortly.",
  );

const conflictFor = (name: string, takenNames: ReadonlySet<string>): StarterPackItemConflict =>
  takenNames.has(name) ? "name_exists" : null;

const isAbortError = (error: unknown): boolean =>
  typeof error === "object" && error !== null && "name" in error && error.name === "AbortError";

export class StarterPackDraftService {
  constructor(private readonly options: StarterPackDraftServiceOptions) {}

  async draft(
    workspaceId: string,
    agentId: string,
    purpose: string,
    requestOptions: StarterPackDraftRequestOptions = {},
  ): Promise<StarterPackDraftResponse> {
    const agent = await this.options.agents.findByIdAndWorkspaceId(agentId, workspaceId);
    if (!agent) {
      throw notFound("Agent not found");
    }
    await this.options.chatReadiness.assertChatConfigured(workspaceId);
    await requestOptions.beforeModelCalls?.();
    const { signal, brief } = requestOptions;
    const asModelFailure = (error: unknown): unknown => this.asModelFailure(error, { workspaceId, agentId, signal });

    const [directives, routines] = await Promise.all([
      this.options.directives.list(workspaceId, agentId),
      this.options.routines.list(workspaceId, agentId),
    ]);
    const directiveNames = new Set(directives.map((directive) => directive.name));
    const routineNames = new Set(routines.map((routine) => routine.name));

    // A caller with no procedure asks for the message-taking routine, so nothing is drafted for it,
    // and the purpose it gives may be blank: the agent's name stands for what the agent is for.
    const messageTaking = brief?.messageTakingRoutine === true;
    const subject = messageTaking && purpose.trim().length === 0 ? agent.name : purpose;

    // With no purpose to go on, or when the rules cannot be drafted, a message-taking routine is
    // still written: it does not depend on them, so the visitors' language is the caller's.
    const noRules = { directives: [], routine: { name: "" }, outputLanguage: brief?.outputLanguage ?? null };
    const pack: Pick<StarterPackDraft, "directives" | "outputLanguage"> & { routine: { name: string; procedure?: string } } = messageTaking && subject.trim().length === 0
      ? noRules
      : await this.options.generator.generate({
        workspaceId,
        agent,
        purpose: subject,
        existingDirectiveNames: [...directiveNames],
        existingRoutineNames: [...routineNames],
        ...(brief?.procedure ? { procedure: brief.procedure } : {}),
        ...(brief?.facts ? { facts: brief.facts } : {}),
        ...(brief?.outputLanguage ? { outputLanguage: brief.outputLanguage } : {}),
        ...(messageTaking ? { routineFixed: true } : {}),
        signal,
      }).catch((error: unknown) => {
        if (!messageTaking || signal?.aborted || isAbortError(error)) throw asModelFailure(error);
        this.options.logger.warn({ workspaceId, agentId, ...describeProviderFailure(error) }, "starter_pack_rules_unavailable");
        return noRules;
      });

    // The pack's one routine is drafted in a second model call, from the operator's own procedure
    // when the caller has one. The language detected for the pack goes with it, so the routine's
    // user-facing text matches the directives'. The pack's routine name was chosen with the agent's
    // taken names in view, so the drafter uses it, and validates under it, instead of suggesting
    // its own. The drafter retries once on its own with the validator's diagnostics, and that retry
    // is the repair: a draft that is still invalid after it, or none at all, ends in the fallback.
    const prose = messageTaking ? subject : brief?.procedure ?? pack.routine.procedure;
    if (prose === undefined || (!messageTaking && !prose)) {
      throw invalidStarterPackDraftError();
    }
    const outputLanguage = pack.outputLanguage ?? undefined;
    const attempt = messageTaking ? null : await this.draftRoutine({
      workspaceId, agentId, prose, name: pack.routine.name, outputLanguage, requiresHandOff: brief?.requiresHandOff === true, signal, asModelFailure,
    });

    // A draft that validates but still fails a drafting check, such as a rule waiting for a field no
    // step asks for, would never finish, so it is replaced like an invalid one.
    const accepted = attempt?.validation.ok === true && attempt.draftingDiagnostics.length === 0 ? attempt : null;
    let routineOrigin: StarterPackRoutineOrigin | null = accepted
      ? (accepted.source === "validation_retry" ? "repaired" : "drafted")
      : "fallback";
    const diagnostics = attempt && !accepted ? [...attempt.validation.diagnostics, ...attempt.draftingDiagnostics] : [];
    let routine: { draft: RoutineDefinitionDraftInput; validation: RoutineValidationResult; procedure: string } | null = accepted
      ? { draft: accepted.draft, validation: accepted.validation, procedure: prose }
      : null;
    if (routine === null) {
      const text = await this.options.fallbackText
        .write({ workspaceId, agentId, outputLanguage: outputLanguage ?? null, context: prose, signal })
        .catch((error: unknown) => {
          if (brief?.routineOptional && !signal?.aborted) {
            this.options.logger.warn({ workspaceId, agentId, ...describeProviderFailure(error) }, "starter_pack_fallback_text_failed");
            return null;
          }
          throw asModelFailure(error);
        });
      // The words are checked, and the built routine runs through the real validator, before it is offered.
      const fallback = text ? tryBuildFallbackRoutine(text) : null;
      if (!fallback) {
        this.options.logger.warn({ workspaceId, agentId, reason: text ? "invalid_routine" : "no_usable_text" }, "starter_pack_fallback_text_unusable");
      }
      if (fallback) {
        routine = fallback;
      } else if (brief?.routineOptional) {
        routineOrigin = null;
      } else {
        throw invalidStarterPackDraftError();
      }
    }
    await this.recordOrigin({ workspaceId, agentId, routineOrigin, diagnostics, requested: messageTaking });

    const routineNameTaken = routine
      ? await this.options.routines.findCreateConflict(workspaceId, agentId, routine.draft.name) !== null
      : false;

    const items: StarterPackDraftItem[] = [
      ...pack.directives.map((directive, index): StarterPackDraftItem => ({
        itemKey: `directive-${index + 1}`,
        kind: "directive",
        directive,
        conflict: conflictFor(directive.name, directiveNames),
      })),
      ...(routine ? [{
        itemKey: "routine-1",
        kind: "routine" as const,
        routine: routine.draft,
        procedure: routine.procedure,
        validation: routine.validation,
        conflict: routineNameTaken ? "name_exists" as const : null,
      }] : []),
    ];
    return { outputLanguage: pack.outputLanguage, routineOrigin, items };
  }

  /** The routine drafted from the procedure; null when the drafter could not turn it into one. */
  private async draftRoutine(input: {
    workspaceId: string;
    agentId: string;
    prose: string;
    name: string;
    outputLanguage: string | undefined;
    requiresHandOff: boolean;
    signal: AbortSignal | undefined;
    asModelFailure: (error: unknown) => unknown;
  }): Promise<RoutineAttempt | null> {
    try {
      return await this.options.routineDrafter.draft(
        input.workspaceId,
        input.agentId,
        { prose: input.prose },
        {
          ...(input.outputLanguage ? { outputLanguage: input.outputLanguage } : {}),
          name: input.name,
          ...(input.requiresHandOff ? { requiresHandOff: true } : {}),
          ...(input.signal ? { signal: input.signal } : {}),
        },
      );
    } catch (error) {
      // A procedure the drafter cannot turn into a routine is a failed draft, not a failed request.
      if (!(error instanceof AppError && error.code === INVALID_ROUTINE_DRAFT_CODE)) throw input.asModelFailure(error);
      return null;
    }
  }

  /** Counts and enums only: never the procedure, the diagnostics' text, or the fallback's words. */
  private async recordOrigin(input: {
    workspaceId: string;
    agentId: string;
    routineOrigin: StarterPackRoutineOrigin | null;
    diagnostics: readonly RoutineValidationDiagnostic[];
    /** The caller asked for the message-taking routine, so the fallback is what it wanted. */
    requested: boolean;
  }): Promise<void> {
    const diagnosticCodes = [...new Set(input.diagnostics.map((diagnostic) => diagnostic.code))];
    this.options.logger.info({
      workspaceId: input.workspaceId,
      agentId: input.agentId,
      routineOrigin: input.routineOrigin ?? "none",
      diagnosticCodes,
    }, "starter_pack_routine_origin");
    await this.options.telemetryService?.emit({
      eventType: "agent_starter_pack.draft.routine_origin",
      severity: input.routineOrigin === "drafted" || (input.requested && input.routineOrigin === "fallback") ? "info" : "warn",
      correlation: { workspaceId: input.workspaceId },
      metrics: { diagnosticCount: input.diagnostics.length },
      tags: { routine_origin: input.routineOrigin ?? "none" },
      metadata: { agentId: input.agentId },
    }).catch(() => undefined);
  }

  /**
   * An abort stays an abort: the caller went away. A failure that is not an abort is still logged
   * when the caller is gone. The routine drafter's invalid draft is this
   * endpoint's own 422. Any other error with an HTTP meaning passes through. Model and network
   * failures are not the caller's fault and carry no safe message of their own, so they are
   * logged by class and become one stable 503.
   */
  private asModelFailure(
    error: unknown,
    context: { workspaceId: string; agentId: string; signal: AbortSignal | undefined },
  ): unknown {
    if (context.signal?.aborted && isAbortError(error)) {
      return error;
    }
    if (error instanceof AppError) {
      return error.code === INVALID_ROUTINE_DRAFT_CODE ? invalidStarterPackDraftError() : error;
    }
    this.options.logger.warn(
      { workspaceId: context.workspaceId, agentId: context.agentId, ...describeProviderFailure(error) },
      "starter_pack_draft_failed",
    );
    return llmUnavailable();
  }
}
