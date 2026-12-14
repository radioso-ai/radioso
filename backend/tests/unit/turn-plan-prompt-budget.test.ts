import { describe, expect, it, vi } from "vitest";
import type { RankableRoutineCandidates } from "@radioso/conversation-defaults";
import type { MessageRecord } from "../../src/shared/domain/messageRecord.js";
import { defaultAnswerDirectiveRoutes } from "../../src/modules/chat/services/answerDirectiveRoutePolicy.js";
import { PAGE_READ_OPERATIONS } from "../../src/modules/chat/services/pageRead/pageReadDecision.js";
import {
  TurnPlanCoordinator,
  standingInstructions,
  type TurnPlanInputs,
} from "../../src/modules/chat/services/turnPlanCoordinator.js";
import {
  buildTurnPlanningPrompt,
  estimateTurnPlanningContentTokens,
  type TurnPlan,
  type TurnPlanRequest,
  type TurnPlanService,
} from "../../src/modules/chat/services/turnPlanService.js";
import { defaultAnswerDirectives, type Directive } from "../../src/modules/directives/public.js";
import {
  DEFAULT_LEXICAL_REWRITE_INSTRUCTIONS,
  DEFAULT_SEMANTIC_REWRITE_INSTRUCTIONS,
} from "../../src/modules/settings/domain/retrievalSettings.js";
import { CHAT_BEHAVIOR } from "../../src/shared/domain/behaviorConfig.js";
import { CHAT_TURN_ROUTE } from "../../src/shared/domain/chatTurnRoute.js";
import { PROMPT_DATE_BUDGET_STAND_IN } from "../../src/shared/domain/clock.js";
import { conversationQualityAgent } from "../fixtures/conversation-quality/agent.js";
import { conversationQualityCases } from "../fixtures/conversation-quality/cases.js";
import { conversationQualityDirectives } from "../fixtures/conversation-quality/directives.js";
import { conversationQualityRoutines } from "../fixtures/conversation-quality/routines.js";

type EvalCase = (typeof conversationQualityCases)[number];

// The eval agent as the live suite seeds it: every routine offered, its contextual
// directives as candidates, its custom instruction and the direct route's always-on
// directives (the built-in ones included) standing, and the default rewrite guidance.
// Slot lines follow the routine registry's wording.
const everyRoutineOffered: RankableRoutineCandidates = {
  kind: "rank",
  registrations: [],
  candidates: conversationQualityRoutines.map((routine) => ({
    routineId: routine.id,
    title: routine.name,
    triggerSummary: routine.activation?.triggerDescription ?? "",
    priority: routine.activation?.priority ?? 0,
    slotLines: (routine.slots ?? []).map((slot) =>
      `- ${slot.key} (${slot.type})${slot.description ? `: ${slot.description.replace(/\s+/g, " ").trim()}` : ""}`),
  })),
};

const directRouteBuiltIns: Directive[] = defaultAnswerDirectives.filter((directive) =>
  defaultAnswerDirectiveRoutes(directive)?.includes(CHAT_TURN_ROUTE.DIRECT));

const evalAgentTurn = (
  evalCase: { query: string } & Partial<Pick<EvalCase, "history" | "agentConfigOverride">>,
): TurnPlanInputs => {
  const authored: Directive[] = (evalCase.agentConfigOverride?.authoredDirectives ?? conversationQualityDirectives)
    .map(({ name, condition, action }) => ({ name, condition, action }));
  return {
    query: evalCase.query,
    history: (evalCase.history ?? []).map((message, index): MessageRecord => ({
      id: `m${index}`,
      conversationId: "c1",
      workspaceId: "w1",
      role: message.role,
      content: message.content,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
    })),
    semanticRewriteInstructions: DEFAULT_SEMANTIC_REWRITE_INSTRUCTIONS,
    lexicalRewriteInstructions: DEFAULT_LEXICAL_REWRITE_INSTRUCTIONS,
    routinePreparation: everyRoutineOffered,
    directiveCandidates: authored.flatMap((directive) =>
      directive.condition.kind === "contextual" ? [{ name: directive.name, condition: directive.condition.description }] : []),
    standingInstructions: standingInstructions({
      customInstruction: evalCase.agentConfigOverride?.customInstruction ?? conversationQualityAgent.customInstruction,
      directives: [...directRouteBuiltIns, ...authored],
    }),
    workspaceContext: { workspaceId: "w1" },
    usageContext: { workspaceId: "w1", surface: "assistant", operation: "turn_planning", attemptKey: "k" },
  };
};

const directPlan: TurnPlan = {
  route: "direct",
  framing: { isIdentityQuestion: false },
  responseLanguage: "English",
  routineRankings: [],
  directiveClassifications: [],
  requestPresent: true,
  openQuestion: false,
  rewritePresent: false,
  quickReply: { kind: "none", text: "" },
};

const planningService = () =>
  ({ plan: vi.fn(async () => directPlan) }) as unknown as TurnPlanService & { plan: ReturnType<typeof vi.fn> };

const quickReplyCases = conversationQualityCases.flatMap((evalCase) =>
  evalCase.tags?.includes("quick-reply") && evalCase.query !== undefined ? [{ ...evalCase, query: evalCase.query }] : []);

const prose = (characters: number): string =>
  "Keep every reply short, warm, and specific. ".repeat(Math.ceil(characters / 44)).slice(0, characters);

// An agent configured past the eval agent: a custom instruction, routines with a trigger
// and three variables each, and contextual directive conditions, at the given sizes.
const configuredAgentTurn = (agent: { instructionCharacters: number; routines: number; conditions: number }): TurnPlanInputs => ({
  query: "Thanks, that's all for today!",
  history: [],
  semanticRewriteInstructions: DEFAULT_SEMANTIC_REWRITE_INSTRUCTIONS,
  lexicalRewriteInstructions: DEFAULT_LEXICAL_REWRITE_INSTRUCTIONS,
  routinePreparation: {
    kind: "rank",
    registrations: [],
    candidates: Array.from({ length: agent.routines }, (_routine, index) => ({
      routineId: `routine-${index}`,
      title: prose(30),
      triggerSummary: prose(220),
      priority: 0,
      slotLines: Array.from({ length: 3 }, (_slot, slot) => `- field_${slot} (text): ${prose(80)}`),
    })),
  },
  directiveCandidates: Array.from({ length: agent.conditions }, (_directive, index) => ({
    name: `directive-${index}`,
    condition: prose(110),
  })),
  standingInstructions: standingInstructions({
    customInstruction: prose(agent.instructionCharacters),
    directives: [...directRouteBuiltIns, { name: "house-style", condition: { kind: "always" }, action: prose(200) }],
  }),
  workspaceContext: { workspaceId: "w1" },
  usageContext: { workspaceId: "w1", surface: "assistant", operation: "turn_planning", attemptKey: "k" },
});

const plannedRequest = async (turn: TurnPlanInputs): Promise<TurnPlanRequest> => {
  const service = planningService();
  await new TurnPlanCoordinator(service).plan(turn);
  return service.plan.mock.calls[0]?.[0] as TurnPlanRequest;
};

const promptTokens = (prompt: { systemPrompt: string; prompt: string }): number =>
  Math.ceil((prompt.systemPrompt.length + prompt.prompt.length) / 4);

// Ratchet on the planner's own rules: everything in its prompt the content budget leaves out,
// rendered with every section at the eligibility bounds (about 7,550 tokens when this was
// set). The budget no longer stops a rule from growing, so this does. A change that grows
// the rules past it raises it in the same change, with a live eval run showing the fused
// planner still holds at the larger prompt. Raised from 7,900 with the rule that a message
// disputing an earlier claim routes to retrieval.
const PLANNER_RULES_CEILING_TOKENS = 7_950;

const everySectionAtTheBounds: Parameters<typeof estimateTurnPlanningContentTokens>[0] = {
  query: "q",
  history: [{ role: "user", content: "h" } as MessageRecord],
  semanticRewriteInstructions: DEFAULT_SEMANTIC_REWRITE_INSTRUCTIONS,
  lexicalRewriteInstructions: DEFAULT_LEXICAL_REWRITE_INSTRUCTIONS,
  conversationSummary: "s",
  priorRequestedDateRange: { dateFrom: "2027-03-01", dateTo: "2027-03-31" },
  pageReadCapability: { available: true, mode: "content", supportedOperations: [...PAGE_READ_OPERATIONS] },
  routineCandidates: Array.from({ length: CHAT_BEHAVIOR.turnPlanning.maxRoutineCandidates }, (_routine, index) => ({
    routineId: `routine-${index}`, title: "t", triggerSummary: "s", priority: 0, slotLines: ["- k (text)"],
  })),
  directiveCandidates: Array.from({ length: CHAT_BEHAVIOR.turnPlanning.maxDirectiveCandidates }, (_directive, index) => ({
    name: `d${index}`, condition: "c",
  })),
  visitorContext: { v: "v" },
  quickReplyLane: { standingInstructions: { customInstruction: "i", directives: [{ name: "a", action: "a" }] } },
};

describe("turn planning prompt budget", () => {
  // #1927 added the routine-ranking verdict rule to the planner prompt. This turn
  // planned before it; the rule must not send it to the staged path.
  it("plans a turn that offers every one of the eval agent's routines", async () => {
    const service = planningService();

    const outcome = await new TurnPlanCoordinator(service).plan(evalAgentTurn({ query: "Can I schedule a demo?" }));

    expect(everyRoutineOffered.candidates).toHaveLength(8);
    expect(outcome.status).toBe("planned");
    expect(service.plan).toHaveBeenCalledTimes(1);
  });

  // Every rule added to the planner's own instructions used to come out of the same
  // budget, until the lane was off on every one of the eval agent's turns and each
  // greeting and thanks went to the composer.
  it.each(quickReplyCases.map((evalCase) => [evalCase.id, evalCase] as const))(
    "lets the planner write its own reply on %s when every routine is offered",
    async (_id, evalCase) => {
      const service = planningService();
      const turn = evalAgentTurn(evalCase);

      const outcome = await new TurnPlanCoordinator(service).plan(turn);

      expect(outcome.status).toBe("planned");
      expect(service.plan).toHaveBeenCalledWith(
        expect.objectContaining({ quickReplyLane: { standingInstructions: turn.standingInstructions } }),
        expect.anything(),
        expect.anything(),
      );
    },
  );

  it("lets the planner write its own reply on the first turn of a mid-size agent", async () => {
    const turn = configuredAgentTurn({ instructionCharacters: 1_200, routines: 4, conditions: 6 });

    const request = await plannedRequest(turn);

    expect(request.quickReplyLane).toEqual({ standingInstructions: turn.standingInstructions });
  });

  it("plans the first turn of an agent at the configuration limits", async () => {
    const service = planningService();

    const outcome = await new TurnPlanCoordinator(service)
      .plan(configuredAgentTurn({ instructionCharacters: 2_000, routines: 8, conditions: 12 }));

    expect(outcome.status).toBe("planned");
  });

  it("keeps the planner's own rules under the committed ceiling", () => {
    const prompt = buildTurnPlanningPrompt({ ...everySectionAtTheBounds, today: PROMPT_DATE_BUDGET_STAND_IN });

    const rules = promptTokens(prompt) - estimateTurnPlanningContentTokens(everySectionAtTheBounds);

    expect(rules).toBeLessThanOrEqual(PLANNER_RULES_CEILING_TOKENS);
  });

  it("holds a turn's content estimate when every planner template grows", async () => {
    const thanksAfterAnAnswer = quickReplyCases.find(({ id }) => id === "quick-reply-thanks-en");
    if (!thanksAfterAnAnswer) {
      throw new Error("the quick-reply-thanks-en eval case is missing");
    }
    const request: TurnPlanRequest = {
      ...await plannedRequest(evalAgentTurn(thanksAfterAnAnswer)),
      conversationSummary: "The visitor asked which retreats run in spring.",
    };
    const plannerTemplate = /^(chat\/turn-planning|chat\/routine-ranking-asks|retrieval\/(semantic|lexical)-rewrite-instructions)/;
    const addedRules = "\nAnother planner rule, one line long.".repeat(100);
    vi.resetModules();
    vi.doMock("../../src/shared/infra/prompts/promptLoader.js", async (importOriginal) => {
      const loader = await importOriginal<typeof import("../../src/shared/infra/prompts/promptLoader.js")>();
      const grown = (path: string, template: string): string =>
        plannerTemplate.test(path) ? `${template}${addedRules}` : template;
      return {
        ...loader,
        loadPromptTemplate: (path: string) => grown(path, loader.loadPromptTemplate(path)),
        renderPromptTemplate: (path: string, values: Record<string, string>) =>
          grown(path, loader.renderPromptTemplate(path, values)),
      };
    });
    try {
      const grownPlanner = await import("../../src/modules/chat/services/turnPlanService.js");
      const grownSettings = await import("../../src/modules/settings/domain/retrievalSettings.js");
      // A workspace on the default guidance reads the grown default.
      const onGrownDefaults = {
        ...request,
        semanticRewriteInstructions: grownSettings.DEFAULT_SEMANTIC_REWRITE_INSTRUCTIONS,
        lexicalRewriteInstructions: grownSettings.DEFAULT_LEXICAL_REWRITE_INSTRUCTIONS,
      };

      expect(promptTokens(grownPlanner.buildTurnPlanningPrompt({ ...onGrownDefaults, today: PROMPT_DATE_BUDGET_STAND_IN })))
        .toBeGreaterThan(promptTokens(buildTurnPlanningPrompt({ ...request, today: PROMPT_DATE_BUDGET_STAND_IN })) + 5_000);
      expect(grownPlanner.estimateTurnPlanningContentTokens(onGrownDefaults))
        .toBe(estimateTurnPlanningContentTokens(request));
    } finally {
      vi.doUnmock("../../src/shared/infra/prompts/promptLoader.js");
      vi.resetModules();
    }
  });
});
