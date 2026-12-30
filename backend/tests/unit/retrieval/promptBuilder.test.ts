import { describe, expect, it } from "vitest";

import type { FinalPromptContext } from "../../../src/modules/retrieval/domain/retrievalPipelineTypes.js";
import type { AnswerLayout } from "../../../src/modules/retrieval/domain/answerLayout.js";
import { PromptBuilder } from "../../../src/modules/retrieval/services/promptBuilder.js";

const wordpressContext = (metadata: Record<string, unknown>): FinalPromptContext =>
  ({
    chunkId: "chunk-49642",
    documentId: "document-49642",
    title: "Who Was Orin, Really?",
    content: "There are encounters that change your life.",
    metadata,
    similarity: 0.9,
    retrievalSources: ["semantic_original"],
    retrievalText: "Who Was Orin, Really?",
    semanticScore: 0.9,
    lexicalScore: 0,
    relevanceScore: 0.9,
    rerankPosition: 0,
    promptPosition: 0,
    estimatedTokenCost: 20,
  });

describe("PromptBuilder context metadata", () => {
  it("keeps a WordPress author and publish date available to the grounded answer", () => {
    const result = new PromptBuilder().build({
      timeZone: "UTC",
      query: "Who wrote this article and when was it published?",
      history: [],
      contexts: [
        wordpressContext({
          sourceUrl: "https://valmora-europe.example/blog/2026/07/22/who-was-orin-really/",
          author: "Bikram Mario Liguori",
          published_at: "2026-07-22T14:16:07",
          dateFrom: "2026-07-22",
        }),
      ],
      settings: {},
    });

    expect(result.prompt).toContain(
      "Source: https://valmora-europe.example/blog/2026/07/22/who-was-orin-really/",
    );
    expect(result.prompt).toContain(
      "Attributes: Date from: 2026-07-22 | Author: Bikram Mario Liguori",
    );
  });

  it("does not let control-character metadata create new prompt lines", () => {
    const result = new PromptBuilder().build({
      timeZone: "UTC",
      query: "What is this?",
      history: [],
      contexts: [
        wordpressContext({
          author: "Bikram Mario\nLiguori",
          published_at: "tomorrow\nnot-a-date",
        }),
      ],
      settings: {},
    });

    expect(result.prompt).toContain("Attributes: Author: Bikram Mario Liguori");
    expect(result.prompt).not.toContain("\nLiguori");
    expect(result.prompt).not.toContain("not-a-date");
  });
});

describe("PromptBuilder dates", () => {
  const wednesday = () => new Date("2026-10-21T23:30:00.000Z");
  const build = (requestedDateRange?: { dateFrom: string; dateTo: string }) =>
    new PromptBuilder(undefined, wednesday).build({
      timeZone: "UTC",
      query: "What's on this weekend?",
      history: [],
      contexts: [wordpressContext({})],
      settings: {},
      ...(requestedDateRange ? { requestedDateRange } : {}),
    });

  it("dates the answer with today's weekday, so it can count days the way the rewrite did", () => {
    expect(build().systemPrompt).toContain("The current date is 2026-10-21 (Wednesday).");
  });

  it("tells the answer the period the question asks about, in the request rather than the standing instructions", () => {
    const result = build({ dateFrom: "2026-10-24", dateTo: "2026-10-25" });

    expect(result.prompt).toContain("Requested period:\n2026-10-24 (Saturday) to 2026-10-25 (Sunday)");
    expect(result.systemPrompt).not.toContain("2026-10-24");
    expect(result.systemPrompt).not.toContain("Requested period");
  });

  it("names a single requested day once", () => {
    expect(build({ dateFrom: "2026-10-24", dateTo: "2026-10-24" }).prompt)
      .toContain("Requested period:\n2026-10-24 (Saturday)\n");
  });

  it("adds nothing to the request when the question names no period", () => {
    const withoutRange = build();
    const withRange = build({ dateFrom: "2026-10-24", dateTo: "2026-10-25" });

    expect(withoutRange.prompt).not.toContain("Requested period");
    expect(withoutRange.systemPrompt).toBe(withRange.systemPrompt);
    expect(withoutRange.prompt).toContain("Answer request:\nWhat's on this weekend?\n\nStandalone retrieval query:");
  });
});

describe("PromptBuilder answer layout", () => {
  const systemPromptFor = (answerLayout?: AnswerLayout) =>
    new PromptBuilder().build({
      timeZone: "UTC",
      query: "Which retreats run in February?",
      history: [],
      contexts: [],
      settings: {},
      ...(answerLayout === undefined ? {} : { answerLayout }),
    }).systemPrompt;

  it("lays a written answer covering three or more items out as a Markdown list", () => {
    const prompt = systemPromptFor();

    expect(prompt).toMatch(/three or more/i);
    expect(prompt).toMatch(/Markdown list/i);
    expect(prompt).not.toMatch(/read aloud/i);
    expect(systemPromptFor("written")).toBe(prompt);
  });

  it("lays a procedure out one line per step or case, keeping its identifiers, and allows its table", () => {
    const prompt = systemPromptFor("procedure");

    expect(prompt).toMatch(/one numbered line per step/i);
    expect(prompt).toMatch(/Before you finish, check the answer against the findings/);
    expect(prompt).toMatch(/part number/i);
    expect(prompt).toMatch(/Markdown table/i);
    // A policy question that lists plans rather than steps keeps the written layout's list rule.
    expect(prompt).toMatch(/three or more other parallel items/i);
    expect(prompt).not.toMatch(/read aloud/i);
  });

  it("gives a procedure's table rows as lines for a channel that draws no tables", () => {
    const prompt = systemPromptFor("procedure_without_tables");

    expect(prompt).toMatch(/one numbered line per step/i);
    expect(prompt).toMatch(/part number/i);
    expect(prompt).toContain('"<case>: <column> <value>, <column> <value>"');
    expect(prompt).toContain("Several cases asked at once: one such bullet per case.");
    expect(prompt).not.toMatch(/Markdown table/i);
    expect(prompt).toMatch(/No headings, nested lists, or tables/);
  });

  it.each<AnswerLayout>(["written", "procedure", "procedure_without_tables", "spoken"])(
    "keeps the %s layout's last rule apart from the next section's heading",
    (answerLayout) => {
      // The layout's last sentence once ran into the heading after it ("…tables.Visibility").
      expect(systemPromptFor(answerLayout)).toMatch(/\.\nVisibility\n/);
    },
  );

  it("lays a spoken answer out for a caller: a few items named, the rest offered, never a list", () => {
    const prompt = systemPromptFor("spoken");

    expect(prompt).toMatch(/read aloud/i);
    expect(prompt).toMatch(/how many others/i);
    expect(prompt).not.toMatch(/Markdown list/i);
    expect(prompt).not.toMatch(/Markdown table/i);
  });
});

describe("PromptBuilder search written for a message", () => {
  const build = (latestMessage?: string) => new PromptBuilder().build({
    timeZone: "UTC",
    query: "delivery cost to islands",
    ...(latestMessage ? { latestMessage } : {}),
    history: [],
    contexts: [],
    settings: {},
  }).prompt;

  it("shows the answer the user's message beside the search", () => {
    const prompt = build("I'll take two. What does delivery to the islands cost?");

    expect(prompt).toContain("Original latest user question:\nI'll take two. What does delivery to the islands cost?");
    expect(prompt).toContain("Answer request:\ndelivery cost to islands");
  });

  it("shows the query as the question when the search is the message itself", () => {
    expect(build()).toContain("Original latest user question:\ndelivery cost to islands");
  });
});
