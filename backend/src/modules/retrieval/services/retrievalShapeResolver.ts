import { capabilityNames } from "../../../shared/domain/capabilityPolicy.js";
import {
  retrievalAnswerSkillDefinition,
  SkillRunResolver,
  type ResolvedSkillRun,
  type SkillCallerSurface,
  type SkillDiagnostic,
} from "../../skills/public.js";
import type {
  RetrievalAnswerShapeName,
  RetrievalAnswerShapeSelection,
  RetrievalExecutionMetadata,
  RetrievalQueryShape,
  RerankStatus,
  RewrittenRetrievalQuery,
} from "../domain/retrievalPipelineTypes.js";
import type { RetrievalStrategy } from "../domain/retrievalStrategySelection.js";
import { type AnswerLayout, DEFAULT_QUESTION_SHAPE_LAYOUT, isQuestionShapeLayout } from "../domain/answerLayout.js";

export type { RetrievalAnswerShapeSelection } from "../domain/retrievalPipelineTypes.js";

interface RetrievalShapeResolverInput {
  query: string;
  rewrittenQuery?: RewrittenRetrievalQuery;
}

interface RetrievalAnswerSkillDiagnosticInput {
  callerSurface: SkillCallerSurface;
  // The execution strategy the controller selected. `shapeName` (query kind)
  // and `strategy` (execution model) are distinct axes; defaults to the fixed
  // strategy because the deterministic pipeline is the fixed strategy.
  strategy?: RetrievalStrategy;
  rerankStatus: RerankStatus;
  candidateCounts: {
    semantic: number;
    lexical: number;
    merged: number;
    final: number;
  };
  fallbackApplied: boolean;
  supportStatus: "supported" | "unsupported" | "not_checked" | "not_applicable";
}

const resolver = new SkillRunResolver();
const retrievalShapeNames = new Set(retrievalAnswerSkillDefinition.shapes?.map((shape) => shape.name) ?? []);

const shapeForQueryShape = (queryShape?: RetrievalQueryShape): RetrievalAnswerShapeName | undefined => {
  if (!queryShape || queryShape === "general_grounding" || queryShape === "follow_up_grounding") {
    return undefined;
  }
  return retrievalShapeNames.has(queryShape) ? queryShape : undefined;
};

const resolveSkillRun = (shapeName: RetrievalAnswerShapeName): ResolvedSkillRun =>
  resolver.resolve({
    skill: retrievalAnswerSkillDefinition,
    shapeName,
    fallbackShapeName: "default_hybrid",
  });

export const selectRetrievalAnswerShape = (
  input: RetrievalShapeResolverInput,
): RetrievalAnswerShapeSelection => {
  const queryShape = input.rewrittenQuery?.structuredResult?.queryShape;
  const selectedShape = shapeForQueryShape(queryShape);
  if (selectedShape) {
    return {
      shapeName: selectedShape,
      queryShape: queryShape ?? selectedShape,
      selectionMode: "probabilistic",
      selectionReason: "Structured query interpretation selected the retrieval shape without language-specific keyword rules.",
      selectionConfidence: input.rewrittenQuery?.structuredResult?.confidence,
      resolvedRun: resolveSkillRun(selectedShape),
    };
  }

  return {
    shapeName: "default_hybrid",
    queryShape: queryShape ?? "general_grounding",
    selectionMode: "deterministic",
    selectionReason: "No specialized retrieval shape was provided; using the default hybrid retrieval path.",
    resolvedRun: resolveSkillRun("default_hybrid"),
  };
};

export const getContextSelectionClauses = (
  run: ResolvedSkillRun | undefined,
): { ranking: { rerankMode: string; lexicalBias: string } } => {
  const clauses = run?.resolvedSteps.find((step) => step.name === "context_selection")?.clauses;
  const ranking = clauses?.ranking && typeof clauses.ranking === "object"
    ? clauses.ranking as { rerankMode?: unknown; lexicalBias?: unknown }
    : {};
  return {
    ranking: {
      rerankMode: typeof ranking.rerankMode === "string" ? ranking.rerankMode : "settings_default",
      lexicalBias: typeof ranking.lexicalBias === "string" ? ranking.lexicalBias : "normal",
    },
  };
};

/**
 * Whether a run answers in the shape its question takes: a grounded answer on the assistant,
 * retrieval, or MCP path. The deterministic and the agentic pipeline both read it, so a path takes
 * the same layout on either.
 */
export const answerShapeApplies = (execution: RetrievalExecutionMetadata | undefined): boolean =>
  execution?.path === "retrieval_answer" ||
  execution?.path === "mcp_grounded_answer" ||
  execution?.path === "assistant_retrieval";

/**
 * The layout the answer is written in. A spoken reply is laid out for listening whatever the
 * question; a written one takes the layout the run's shape gives its prompt assembly, and the
 * written layout when the shape names none it knows. A procedure gives its table rows as lines
 * when the reader's channel draws no Markdown tables.
 */
export const answerLayoutFor = (
  run: ResolvedSkillRun | undefined,
  options: { spokenReply?: boolean; markdownTables?: boolean },
): AnswerLayout => {
  if (options.spokenReply) {
    return "spoken";
  }
  const clause = run?.resolvedSteps.find((step) => step.name === "prompt_assembly")?.clauses.answerLayout;
  const layout = isQuestionShapeLayout(clause) ? clause : DEFAULT_QUESTION_SHAPE_LAYOUT;
  return layout === "procedure" && options.markdownTables === false ? "procedure_without_tables" : layout;
};

/** Whether the run's shape ranks the chunks holding every looked-up term first. */
export const prefersLexicalMatches = (run: ResolvedSkillRun | undefined): boolean =>
  getContextSelectionClauses(run).ranking.lexicalBias === "preferred";

export const summarizeResolvedSteps = (run: ResolvedSkillRun | undefined): Array<Record<string, unknown>> =>
  run?.resolvedSteps.map((step) => ({
    name: step.name,
    kind: step.kind,
    overrideApplied: step.overrideApplied,
    appliedOverride: step.appliedOverride,
  })) ?? [];

export const buildRetrievalAnswerSkillDiagnostic = (
  selection: RetrievalAnswerShapeSelection,
  input: RetrievalAnswerSkillDiagnosticInput,
): SkillDiagnostic => ({
  skillName: capabilityNames.retrieval.answer,
  shapeName: selection.shapeName,
  strategy: input.strategy ?? "fixed",
  selectionMode: selection.selectionMode,
  selectionReason: selection.selectionReason,
  selectionConfidence: selection.selectionConfidence,
  callerSurface: input.callerSurface,
  capabilityChecks: [
    {
      capability: capabilityNames.retrieval.answer,
      allowed: true,
    },
  ],
  parameters: {
    rerankStatus: input.rerankStatus,
    candidateCounts: input.candidateCounts,
  },
  fallback: input.fallbackApplied
    ? {
        used: true,
        reason: "retrieval_fallback_applied",
      }
    : {
        used: false,
      },
  outcome: "success",
  evidence: {
    queryShape: selection.queryShape,
    retrievalShape: selection.shapeName,
    retrievalStrategy: input.strategy ?? "fixed",
    candidateSourceSummary: input.candidateCounts,
    ranking: {
      rerankStatus: input.rerankStatus,
      lexicalPreferred: prefersLexicalMatches(selection.resolvedRun),
    },
    resolvedSteps: summarizeResolvedSteps(selection.resolvedRun),
    evidenceStatus: input.candidateCounts.final > 0 ? "found" : "missing",
    supportStatus: input.supportStatus,
  },
});
