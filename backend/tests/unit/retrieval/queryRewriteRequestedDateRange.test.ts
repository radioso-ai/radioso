import { describe, expect, it } from "vitest";

import { ModelQueryRewriteGateway } from "../../../src/modules/retrieval/services/queryRewriteGateways.js";
import { parseStructuredRewrite } from "../../../src/modules/retrieval/services/queryRewriteParser.js";
import { QueryRewriteService } from "../../../src/modules/retrieval/services/queryRewriteService.js";
import type { StructuredRewriteResult } from "../../../src/modules/retrieval/domain/retrievalPipelineTypes.js";
import type { ModelInferencePipeline } from "../../../src/shared/infra/llm/modelInferencePipeline.js";
import { loadPromptTemplate } from "../../../src/shared/infra/prompts/promptLoader.js";

const listingRewrite = (requestedDateRange: unknown) => JSON.stringify({
  rewrittenQuery: "events in the week of 7 December 2026",
  semanticQuery: "events in the week of 7 December 2026",
  lexicalQuery: "events December 2026",
  queryShape: "event_date_lookup",
  temporalQueryMode: "listing",
  requestedDateRange,
  turnKind: "fresh_subject",
  relatedEntities: [],
  unresolved: false,
  confidence: 0.9,
});

describe("parseStructuredRewrite requested date range", () => {
  it("keeps the range the model resolved for a question that names a period", () => {
    const result = parseStructuredRewrite(listingRewrite({ dateFrom: "2026-12-07", dateTo: "2026-12-13" }));

    expect(result.requestedDateRange).toEqual({ dateFrom: "2026-12-07", dateTo: "2026-12-13" });
    expect(result.temporalQueryMode).toBe("listing");
  });

  it("has no range, and nothing dropped, when the model returns null", () => {
    const result = parseStructuredRewrite(listingRewrite(null));

    expect(result.requestedDateRange).toBeUndefined();
    expect(result.requestedDateRangeDropReason).toBeUndefined();
  });

  it("drops an unusable range and keeps the rest of the rewrite", () => {
    const result = parseStructuredRewrite(listingRewrite({ dateFrom: "2026-12-13", dateTo: "2026-12-07" }));

    expect(result.requestedDateRange).toBeUndefined();
    expect(result.requestedDateRangeDropReason).toBe("invalid");
    expect(result.temporalQueryMode).toBe("listing");
    expect(result.lexicalQuery).toBe("events December 2026");
  });

  it("records a runaway range as dropped for being too long", () => {
    const result = parseStructuredRewrite(listingRewrite({ dateFrom: "2026-01-01", dateTo: "2028-12-31" }));

    expect(result.requestedDateRange).toBeUndefined();
    expect(result.requestedDateRangeDropReason).toBe("too_long");
  });
});

describe("QueryRewriteService requested date range", () => {
  const emptyContextWindow = { selectedMessages: [], truncated: false, selectionReason: "recent" };
  const proposal = (requestedDateRange?: StructuredRewriteResult["requestedDateRange"]): StructuredRewriteResult => ({
    rewrittenQuery: "corsi a marzo 2027",
    semanticQuery: "corsi a marzo 2027",
    lexicalQuery: "corsi marzo 2027",
    queryShape: "event_date_lookup",
    temporalQueryMode: "listing",
    ...(requestedDateRange ? { requestedDateRange } : {}),
    turnKind: "fresh_subject",
    relatedEntities: [],
    unresolved: false,
    confidence: 0.9,
  });

  it("carries a planner-proposed range into the structured rewrite", () => {
    const rewritten = new QueryRewriteService().rewriteFromProposal({
      query: "Che corsi ci sono a marzo 2027?",
      contextWindow: emptyContextWindow,
      enabled: true,
      proposal: proposal({ dateFrom: "2027-03-01", dateTo: "2027-03-31" }),
    });

    expect(rewritten.structuredResult?.requestedDateRange).toEqual({ dateFrom: "2027-03-01", dateTo: "2027-03-31" });
  });

  it("drops a proposed range that is not a usable date range", () => {
    const rewritten = new QueryRewriteService().rewriteFromProposal({
      query: "Che corsi ci sono a marzo 2027?",
      contextWindow: emptyContextWindow,
      enabled: true,
      proposal: proposal({ dateFrom: "2027-03-01", dateTo: "2027-02-31" }),
    });

    expect(rewritten.structuredResult?.requestedDateRange).toBeUndefined();
    expect(rewritten.structuredResult?.requestedDateRangeDropReason).toBe("invalid");
  });

  it("keeps the reason the proposal's own parse dropped its range for", () => {
    const rewritten = new QueryRewriteService().rewriteFromProposal({
      query: "Che corsi ci sono a marzo 2027?",
      contextWindow: emptyContextWindow,
      enabled: true,
      proposal: { ...proposal(), requestedDateRangeDropReason: "too_long" },
    });

    expect(rewritten.structuredResult?.requestedDateRange).toBeUndefined();
    expect(rewritten.structuredResult?.requestedDateRangeDropReason).toBe("too_long");
  });
});

describe("ModelQueryRewriteGateway date context", () => {
  it("gives the rewrite today's date so it can resolve a named period", async () => {
    const prompts: string[] = [];
    const inference = {
      async complete(request: { prompt: string }) {
        prompts.push(request.prompt);
        return { text: listingRewrite({ dateFrom: "2026-12-07", dateTo: "2026-12-13" }) };
      },
    } as unknown as ModelInferencePipeline;
    const gateway = new ModelQueryRewriteGateway(inference, () => new Date("2026-10-21T23:30:00.000Z"));

    const result = await gateway.rewrite({
      query: "What's on the week of 7 December?",
      contextMessages: [],
      usageContext: {
        workspaceId: "workspace-1",
        surface: "retrieval",
        operation: "query_interpretation",
        attemptKey: "rewrite",
      },
    });

    expect(prompts[0]).toContain("Today's date: 2026-10-21 (Wednesday)");
    expect(prompts[0]).toContain("requestedDateRange");
    expect(result.requestedDateRange).toEqual({ dateFrom: "2026-12-07", dateTo: "2026-12-13" });
  });
});

describe("requested date range prompt rule", () => {
  const rewritePrompts = ["retrieval/query-rewrite.md", "chat/turn-interpretation.md", "chat/turn-planning.md"];
  const rangeRule = (template: string) =>
    template.split("\n").find((line) => line.startsWith("requestedDateRange:"));

  it("gives every rewrite prompt the same date resolution rule", () => {
    const rules = rewritePrompts.map((path) => rangeRule(loadPromptTemplate(path)));

    expect(rules[0]).toBeDefined();
    expect(new Set(rules).size).toBe(1);
  });

  it("resolves a period that contains today to the current one and a question about the past to the last one", () => {
    const rule = rangeRule(loadPromptTemplate("retrieval/query-rewrite.md")) ?? "";

    expect(rule).toContain("contains today");
    expect(rule).toContain("most recent past occurrence");
    expect(rule).not.toContain("is its next occurrence from today unless");
  });

  it("keeps the period the conversation last fixed on a follow-up that names none, unless it names its own or turns to a fresh subject", () => {
    const rule = rangeRule(loadPromptTemplate("retrieval/query-rewrite.md")) ?? "";

    expect(rule).toContain("names no period keeps the period the conversation last fixed for that request");
    expect(rule).toContain("the previous request's period, when given, is how that request was resolved");
    expect(rule).toContain("a period the follow-up names replaces it, and a fresh subject does not inherit it");
  });

  it("gives an open question about what is coming up no period, even as a follow-up", () => {
    const rule = rangeRule(loadPromptTemplate("retrieval/query-rewrite.md")) ?? "";

    expect(rule).toContain("Use null for an open question about what is coming up, follow-up or not,");
    expect(rule.indexOf("follow-up or not")).toBeGreaterThan(rule.indexOf("last fixed for that request"));
  });
});

describe("reference-back prompt rule", () => {
  const rewritePrompts = ["retrieval/query-rewrite.md", "chat/turn-interpretation.md", "chat/turn-planning.md"];
  const referenceRule = (template: string) =>
    template.split("\n").find((line) => line.startsWith("A reference that points back instead of naming its subject"));
  const mentionsGuidance = (template: string) =>
    template.split("\n").find((line) => line.startsWith("subjectMentions:"));

  it("gives every rewrite prompt the same rule for a reference back, read from the subject mentions", () => {
    const rules = rewritePrompts.map((path) => referenceRule(loadPromptTemplate(path)));

    expect(rules[0]).toContain("look further back through subjectMentions");
    expect(new Set(rules).size).toBe(1);
  });

  it("asks both free-JSON rewrite prompts for the subject mentions in the same words", () => {
    const guidance = ["retrieval/query-rewrite.md", "chat/turn-interpretation.md"].map((path) =>
      mentionsGuidance(loadPromptTemplate(path)),
    );

    expect(guidance[0]).toContain("oldest first");
    expect(new Set(guidance).size).toBe(1);
  });
});
