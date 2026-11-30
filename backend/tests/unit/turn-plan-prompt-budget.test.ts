import { describe, expect, it, vi } from "vitest";
import type { RankableRoutineCandidates } from "@radioso/conversation-defaults";
import { TurnPlanCoordinator, type TurnPlanInputs } from "../../src/modules/chat/services/turnPlanCoordinator.js";
import type { TurnPlan, TurnPlanService } from "../../src/modules/chat/services/turnPlanService.js";
import {
  DEFAULT_LEXICAL_REWRITE_INSTRUCTIONS,
  DEFAULT_SEMANTIC_REWRITE_INSTRUCTIONS,
} from "../../src/modules/settings/domain/retrievalSettings.js";
import { conversationQualityAgent, CQ_ORGANIZATION_NAME } from "../fixtures/conversation-quality/agent.js";
import { conversationQualityDirectives } from "../fixtures/conversation-quality/directives.js";
import { conversationQualityRoutines } from "../fixtures/conversation-quality/routines.js";

// The eval agent as the live suite seeds it: every routine offered, its contextual
// directives as candidates, its custom instruction and always-on directives standing,
// and the default rewrite guidance. Slot lines follow the routine registry's wording.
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

const evalAgentTurn = (query: string): TurnPlanInputs => ({
  query,
  history: [],
  semanticRewriteInstructions: DEFAULT_SEMANTIC_REWRITE_INSTRUCTIONS,
  lexicalRewriteInstructions: DEFAULT_LEXICAL_REWRITE_INSTRUCTIONS,
  routinePreparation: everyRoutineOffered,
  directiveCandidates: conversationQualityDirectives.flatMap((directive) =>
    directive.condition.kind === "contextual" ? [{ name: directive.name, condition: directive.condition.description }] : []),
  standingInstructions: {
    customInstruction: conversationQualityAgent.customInstruction ?? undefined,
    directives: conversationQualityDirectives.flatMap((directive) =>
      directive.condition.kind === "always" ? [{ name: directive.name, action: directive.action }] : []),
  },
  workspaceContext: { workspaceId: "w1" },
  usageContext: { workspaceId: "w1", surface: "assistant", operation: "turn_planning", attemptKey: "k" },
});

// The live suite registers its account under this name, so the planner names it (#1922).
const organizationNames = { findOrganizationName: async () => CQ_ORGANIZATION_NAME };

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

describe("turn planning prompt budget", () => {
  // #1927 added the routine-ranking verdict rule to the planner prompt. This turn
  // planned before it; the rule must not send it to the staged path.
  it("plans a turn that offers every one of the eval agent's routines", async () => {
    const service = { plan: vi.fn(async () => directPlan) } as unknown as TurnPlanService & { plan: ReturnType<typeof vi.fn> };

    const outcome = await new TurnPlanCoordinator(service, undefined, null, { organizationNames }).plan(
      evalAgentTurn("Can I schedule a demo?"),
    );

    expect(everyRoutineOffered.candidates).toHaveLength(7);
    expect(outcome.status).toBe("planned");
    expect(service.plan).toHaveBeenCalledTimes(1);
  });
});
