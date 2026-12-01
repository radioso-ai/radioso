import { describe, expect, it, vi } from "vitest";
import type { RankableRoutineCandidates } from "@radioso/conversation-defaults";
import type { MessageRecord } from "../../src/db/repositories/messageRepository.js";
import { defaultAnswerDirectiveRoutes } from "../../src/modules/chat/services/answerDirectiveRoutePolicy.js";
import {
  TurnPlanCoordinator,
  standingInstructions,
  type TurnPlanInputs,
} from "../../src/modules/chat/services/turnPlanCoordinator.js";
import type { TurnPlan, TurnPlanService } from "../../src/modules/chat/services/turnPlanService.js";
import { defaultAnswerDirectives, type Directive } from "../../src/modules/directives/public.js";
import {
  DEFAULT_LEXICAL_REWRITE_INSTRUCTIONS,
  DEFAULT_SEMANTIC_REWRITE_INSTRUCTIONS,
} from "../../src/modules/settings/domain/retrievalSettings.js";
import { CHAT_TURN_ROUTE } from "../../src/shared/domain/chatTurnRoute.js";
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

describe("turn planning prompt budget", () => {
  // #1927 added the routine-ranking verdict rule to the planner prompt. This turn
  // planned before it; the rule must not send it to the staged path.
  it("plans a turn that offers every one of the eval agent's routines", async () => {
    const service = planningService();

    const outcome = await new TurnPlanCoordinator(service).plan(evalAgentTurn({ query: "Can I schedule a demo?" }));

    expect(everyRoutineOffered.candidates).toHaveLength(7);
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
});
