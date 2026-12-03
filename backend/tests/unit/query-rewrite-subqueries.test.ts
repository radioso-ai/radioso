import { describe, expect, it } from "vitest";

import type { MessageRecord } from "../../src/db/repositories/messageRepository.js";
import { weighRelaxedLexicalHits } from "../../src/modules/retrieval/domain/lexicalRelaxation.js";
import { QueryRewriteService } from "../../src/modules/retrieval/services/queryRewriteService.js";

const message = (content: string, role: MessageRecord["role"] = "user"): MessageRecord => ({
  id: content,
  conversationId: "c1",
  workspaceId: "w1",
  role,
  content,
  createdAt: new Date(),
});

const rewriteComparison = async (
  subqueries: Array<{ label: string; semanticQuery: string; lexicalQuery: string }>,
  query = "compare alpha and beta",
) => {
  const service = new QueryRewriteService({
    async rewrite() {
      return {
        rewrittenQuery: query,
        semanticQuery: query,
        lexicalQuery: query,
        responseLanguagePolicy: "match_user_question" as const,
        retrievalSubqueries: subqueries.map((subquery) => ({
          id: "",
          ...subquery,
          responseLanguagePolicy: "match_user_question" as const,
        })),
        turnKind: "comparative" as const,
        relatedEntities: [],
        unresolved: false,
        confidence: 0.9,
      };
    },
  });

  return service.rewrite({
    query,
    contextWindow: {
      selectedMessages: [],
      truncated: false,
      selectionReason: "no-history",
    },
    enabled: true,
  });
};

describe("query rewrite subqueries", () => {
  it("normalizes a typographic apostrophe without dropping its comparison branch", async () => {
    const service = new QueryRewriteService({
      async rewrite() {
        return {
          rewrittenQuery:
            "Confronto tra 108 battiti di Luce, Il silenzio di Orin e La musica come guida alla calma",
          semanticQuery:
            "Confronto tra 108 battiti di Luce, Il silenzio di Orin e La musica come guida alla calma per identificare il più romantico",
          lexicalQuery:
            "108 battiti di Luce Il silenzio di Orin La musica come guida alla calma romantico",
          responseLanguagePolicy: "match_user_question",
          retrievalSubqueries: [
            {
              id: "",
              label: "108 battiti di Luce",
              semanticQuery: "108 battiti di Luce come libro romantico",
              lexicalQuery: "108 battiti di Luce",
              responseLanguagePolicy: "match_user_question",
            },
            {
              id: "",
              label: "Il silenzio di Orin",
              semanticQuery: "Il silenzio di Orin come libro romantico",
              lexicalQuery: "Il silenzio di Orin",
              responseLanguagePolicy: "match_user_question",
            },
            {
              id: "",
              label: "La musica come guida alla calma",
              semanticQuery: "La musica come guida alla calma come libro romantico",
              lexicalQuery: "La musica come guida alla calma",
              responseLanguagePolicy: "match_user_question",
            },
          ],
          turnKind: "comparative",
          relatedEntities: [],
          unresolved: false,
          confidence: 0.89,
        };
      },
    });

    const result = await service.rewrite({
      query: "Qual è il più romantico?",
      contextWindow: {
        selectedMessages: [],
        truncated: false,
        selectionReason: "no-history",
      },
      enabled: true,
    });

    expect(result.retrievalSubqueries?.map(({ id, label }) => ({ id, label }))).toEqual([
      { id: "subquery_1", label: "108 battiti di Luce" },
      { id: "subquery_2", label: "Il silenzio di Orin" },
      { id: "subquery_3", label: "La musica come guida alla calma" },
    ]);
    expect(result.retrievalSubqueries?.[0]?.semanticQuery).toBe("108 battiti di Luce come libro romantico");
    expect(result.retrievalSubqueries?.[0]?.lexicalQuery).toBe("108 battiti di Luce");
  });

  it.each([
    ["an em dash", "Alpha—Edition"],
    ["smart double quotes", "“Alpha”"],
    ["an injection-keyword collision", "System Design Interview"],
    ["a long legitimate title", "A Practical Guide to Designing Data-Intensive Applications at Scale"],
  ])("keeps executable comparison branches when the label contains %s", async (_case, label) => {
    const result = await rewriteComparison([
      { label, semanticQuery: "alpha details", lexicalQuery: "alpha" },
      { label: "Beta", semanticQuery: "beta details", lexicalQuery: "beta" },
    ]);

    expect(result.status).toBe("applied");
    expect(result.retrievalSubqueries).toHaveLength(2);
    expect(result.retrievalSubqueries?.[0]).toMatchObject({
      id: "subquery_1",
      label: "Subquery 1",
      semanticQuery: "alpha details",
      lexicalQuery: "alpha",
    });
  });

  it.each([
    ["semantic", "", "alpha", "alpha", "alpha"],
    ["lexical", "alpha details", "", "alpha details", "alpha details"],
    ["semantic exact-phrase", "", '"alpha beta"', "alpha beta", '"alpha beta"'],
  ])("uses the non-empty execution query when the %s query is empty", async (
    _field,
    semanticQuery,
    lexicalQuery,
    expectedSemanticQuery,
    expectedLexicalQuery,
  ) => {
    const result = await rewriteComparison([
      { label: "Alpha", semanticQuery, lexicalQuery },
      { label: "Beta", semanticQuery: "beta details", lexicalQuery: "beta" },
    ]);

    expect(result.status).toBe("applied");
    expect(result.retrievalSubqueries).toHaveLength(2);
    expect(result.retrievalSubqueries?.[0]).toMatchObject({
      semanticQuery: expectedSemanticQuery,
      lexicalQuery: expectedLexicalQuery,
    });
  });

  it("still discards a branch when both execution queries are empty", async () => {
    const result = await rewriteComparison([
      { label: "Alpha", semanticQuery: "alpha details", lexicalQuery: "alpha" },
      { label: "Beta", semanticQuery: "   ", lexicalQuery: "\t" },
      { label: "Gamma", semanticQuery: "gamma details", lexicalQuery: "gamma" },
    ], "compare alpha, beta, and gamma");

    expect(result.retrievalSubqueries?.map((subquery) => subquery.label)).toEqual(["Alpha", "Gamma"]);
    expect(result.retrievalSubqueries?.every((subquery) => subquery.semanticQuery && subquery.lexicalQuery)).toBe(true);
  });

  it("accepts decomposed retrieval subqueries even when top-level queries stay the same", async () => {
    const service = new QueryRewriteService({
      async rewrite() {
        return {
          rewrittenQuery: "who is freya and tomas?",
          semanticQuery: "who is freya and tomas?",
          lexicalQuery: "who is freya and tomas?",
          responseLanguagePolicy: "match_user_question",
          retrievalSubqueries: [
            {
              id: "",
              label: "Freya",
              semanticQuery: "who is freya",
              lexicalQuery: "freya",
              responseLanguagePolicy: "match_user_question",
            },
            {
              id: "",
              label: "Tomas",
              semanticQuery: "who is tomas",
              lexicalQuery: "tomas",
              responseLanguagePolicy: "match_user_question",
            },
          ],
          turnKind: "comparative",
          proposedActiveSubject: "Freya",
          relatedEntities: ["Tomas"],
          unresolved: false,
          confidence: 0.92,
        };
      },
    });

    const result = await service.rewrite({
      query: "who is freya and tomas?",
      contextWindow: {
        selectedMessages: [],
        truncated: false,
        selectionReason: "no-history",
      },
      enabled: true,
      semanticRewriteInstructions: "Keep semantic retrieval meaning-preserving.",
      lexicalRewriteInstructions: "Prefer exact literals and names.",
    });

    expect(result.status).toBe("applied");
    expect(result.retrievalEligible).toBe(true);
    expect(result.responseLanguagePolicy).toBe("match_user_question");
    expect(result.retrievalSubqueries).toHaveLength(2);
    expect(result.retrievalSubqueries?.map((subquery) => subquery.label)).toEqual(["Freya", "Tomas"]);
    expect(result.retrievalSubqueries?.every((subquery) => subquery.responseLanguagePolicy === "match_user_question")).toBe(true);
  });

  it("turns OR-style lexical alternatives into existing retrieval subqueries without changing pipeline contracts", async () => {
    const service = new QueryRewriteService({
      async rewrite() {
        return {
          rewrittenQuery: "how do users recover account access?",
          semanticQuery: "how do users recover account access?",
          lexicalQuery: '"forgot password" OR "reset token" OR "magic link"',
          responseLanguagePolicy: "match_user_question",
          turnKind: "fresh_subject",
          proposedActiveSubject: "account access recovery",
          relatedEntities: [],
          unresolved: false,
          confidence: 0.91,
        };
      },
    });

    const result = await service.rewrite({
      query: "how do I recover account access?",
      contextWindow: {
        selectedMessages: [
          {
            id: "u1",
            conversationId: "c1",
            workspaceId: "w1",
            role: "user",
            content: "We call password recovery reset tokens and magic links.",
            createdAt: new Date(),
          },
        ],
        truncated: false,
        selectionReason: "full-history",
      },
      enabled: true,
      semanticRewriteInstructions: "Keep semantic retrieval meaning-preserving.",
      lexicalRewriteInstructions: "Prefer exact aliases as alternatives.",
    });

    expect(result.status).toBe("applied");
    expect(result.retrievalEligible).toBe(true);
    expect(result.retrievalSubqueries?.map((subquery) => subquery.lexicalQuery)).toEqual([
      '"forgot password"',
      '"reset token"',
      '"magic link"',
    ]);
    expect(result.retrievalSubqueries?.every((subquery) => subquery.semanticQuery === "how do users recover account access?")).toBe(true);
  });

  it("does not let derived lexical alternatives bypass the first-turn lexical guard", async () => {
    const service = new QueryRewriteService({
      async rewrite() {
        return {
          rewrittenQuery: "who are these teachers?",
          semanticQuery: "who are these teachers?",
          lexicalQuery: '"Freya" OR "Swami Selan"',
          responseLanguagePolicy: "match_user_question",
          turnKind: "fresh_subject",
          proposedActiveSubject: "teachers",
          relatedEntities: [],
          unresolved: false,
          confidence: 0.91,
        };
      },
    });

    const result = await service.rewrite({
      query: "who are these teachers?",
      contextWindow: {
        selectedMessages: [],
        truncated: false,
        selectionReason: "no-history",
      },
      enabled: true,
      semanticRewriteInstructions: "",
      lexicalRewriteInstructions: "Prefer exact aliases as alternatives.",
    });

    expect(result.status).toBe("fallback");
    expect(result.retrievalSubqueries).toBeUndefined();
    expect(result.lexicalQuery).toBe("who are these teachers?");
  });

  it.each([
    { query: "How much does the Planet plan cost?", lexicalQuery: "Planet plan OR Planet", expected: ["Planet plan", "Planet"] },
    { query: "Planet plan price?", lexicalQuery: "Planet plan OR Planet", expected: ["Planet plan", "Planet"] },
    { query: "Planet plan?", lexicalQuery: "Planet plan OR Planet", expected: ["Planet plan", "Planet"] },
    { query: "piano Maestrale?", lexicalQuery: "piano Maestrale OR Maestrale", expected: ["piano Maestrale", "Maestrale"] },
    { query: "Сколько стоит тариф Планета?", lexicalQuery: "тариф Планета OR Планета", expected: ["тариф Планета", "Планета"] },
    { query: "Πόσο κοστίζει το πακέτο Πλανήτης;", lexicalQuery: "πακέτο Πλανήτης OR Πλανήτης", expected: ["πακέτο Πλανήτης", "Πλανήτης"] },
  ])("searches a named item's bare name beside its full phrase on a first turn: $query", async ({ query, lexicalQuery, expected }) => {
    const service = new QueryRewriteService({
      async rewrite() {
        return {
          rewrittenQuery: "Planet plan price",
          semanticQuery: "Planet plan price",
          lexicalQuery,
          responseLanguagePolicy: "match_user_question",
          queryShape: "definition_lookup",
          turnKind: "fresh_subject",
          proposedActiveSubject: "Planet plan",
          relatedEntities: [],
          unresolved: false,
          confidence: 0.95,
        };
      },
    });

    const result = await service.rewrite({
      query,
      contextWindow: { selectedMessages: [], truncated: false, selectionReason: "no-history" },
      enabled: true,
      semanticRewriteInstructions: "",
      lexicalRewriteInstructions: "",
    });

    expect(result.retrievalEligible).toBe(true);
    expect(result.retrievalSubqueries?.map((subquery) => subquery.lexicalQuery)).toEqual(expected);
  });

  it("keeps the first-turn guard on a rewrite whose alternative searches words the question never used", async () => {
    const service = new QueryRewriteService({
      async rewrite() {
        return {
          rewrittenQuery: "Planet plan price",
          semanticQuery: "Planet plan price",
          lexicalQuery: "Planet plan OR Galaxy",
          responseLanguagePolicy: "match_user_question",
          turnKind: "fresh_subject",
          relatedEntities: [],
          unresolved: false,
          confidence: 0.95,
        };
      },
    });

    const result = await service.rewrite({
      query: "Planet plan?",
      contextWindow: { selectedMessages: [], truncated: false, selectionReason: "no-history" },
      enabled: true,
      semanticRewriteInstructions: "",
      lexicalRewriteInstructions: "",
    });

    expect(result.lexicalQuery).toBe("Planet plan?");
    expect(result.retrievalSubqueries).toBeUndefined();
  });

  it("searches each top-level alternative of a model-written subquery on its own", async () => {
    const result = await rewriteComparison([
      { label: "Planet", semanticQuery: "Planet plan price", lexicalQuery: "Planet plan OR Planet" },
      { label: "Satellite", semanticQuery: "Satellite plan price", lexicalQuery: "Satellite plan" },
    ], "compare the Planet and Satellite plans");

    expect(result.retrievalSubqueries?.map(({ semanticQuery, lexicalQuery }) => [semanticQuery, lexicalQuery])).toEqual([
      ["Planet plan price", "Planet plan"],
      ["Planet plan price", "Planet"],
      ["Satellite plan price", "Satellite plan"],
    ]);
    expect(result.retrievalSubqueries?.[1]?.lexicalPlan?.options[0]?.relaxationOf).toEqual(["planet", "plan"]);
  });

  it("does not split original user text containing OR when lexical rewrite falls back", async () => {
    const service = new QueryRewriteService({
      async rewrite() {
        return {
          rewrittenQuery: "What does OR mean?",
          semanticQuery: "What does OR mean?",
          lexicalQuery: "What does OR mean?",
          responseLanguagePolicy: "match_user_question",
          turnKind: "fresh_subject",
          proposedActiveSubject: "OR",
          relatedEntities: [],
          unresolved: false,
          confidence: 0.91,
        };
      },
    });

    const result = await service.rewrite({
      query: "What does OR mean?",
      contextWindow: {
        selectedMessages: [],
        truncated: false,
        selectionReason: "no-history",
      },
      enabled: true,
      semanticRewriteInstructions: "",
      lexicalRewriteInstructions: "",
    });

    expect(result.status).toBe("fallback");
    expect(result.retrievalSubqueries).toBeUndefined();
  });

  it("attaches internal lexical plans only to derived lexical alternatives", async () => {
    const service = new QueryRewriteService({
      async rewrite() {
        return {
          rewrittenQuery: "account recovery",
          semanticQuery: "account recovery",
          lexicalQuery: '"forgot password" OR "reset token"',
          responseLanguagePolicy: "match_user_question",
          turnKind: "fresh_subject",
          proposedActiveSubject: "account recovery",
          relatedEntities: [],
          unresolved: false,
          confidence: 0.91,
        };
      },
    });

    const result = await service.rewrite({
      query: "how do I recover account access?",
      contextWindow: {
        selectedMessages: [
          {
            id: "u1",
            conversationId: "c1",
            workspaceId: "w1",
            role: "user",
            content: "We call password recovery reset tokens.",
            createdAt: new Date(),
          },
        ],
        truncated: false,
        selectionReason: "full-history",
      },
      enabled: true,
      semanticRewriteInstructions: "",
      lexicalRewriteInstructions: "",
    });

    expect(result.retrievalSubqueries?.map((subquery) => subquery.lexicalPlan?.options[0]?.lexicalQuery)).toEqual([
      '"forgot password"',
      '"reset token"',
    ]);
  });

  it("preserves exact phrase quotes in model-provided lexical subqueries", async () => {
    const service = new QueryRewriteService({
      async rewrite() {
        return {
          rewrittenQuery: "account recovery",
          semanticQuery: "account recovery",
          lexicalQuery: "account recovery",
          responseLanguagePolicy: "match_user_question",
          retrievalSubqueries: [
            {
              id: "",
              label: "Reset token",
              semanticQuery: "account recovery",
              lexicalQuery: '"reset token"',
              responseLanguagePolicy: "match_user_question",
            },
            {
              id: "",
              label: "Magic link",
              semanticQuery: "account recovery",
              lexicalQuery: '"magic link"',
              responseLanguagePolicy: "match_user_question",
            },
          ],
          turnKind: "fresh_subject",
          proposedActiveSubject: "account recovery",
          relatedEntities: [],
          unresolved: false,
          confidence: 0.91,
        };
      },
    });

    const result = await service.rewrite({
      query: "how do I recover account access?",
      contextWindow: {
        selectedMessages: [],
        truncated: false,
        selectionReason: "no-history",
      },
      enabled: true,
      semanticRewriteInstructions: "",
      lexicalRewriteInstructions: "Prefer exact aliases as alternatives.",
    });

    expect(result.status).toBe("applied");
    expect(result.retrievalSubqueries?.map((subquery) => subquery.lexicalQuery)).toEqual([
      '"reset token"',
      '"magic link"',
    ]);
  });

  it("uses the resolved definition subject as the lexical query without adding a second subquery", async () => {
    const service = new QueryRewriteService({
      async rewrite() {
        return {
          rewrittenQuery: "definition of Arya Cheng",
          semanticQuery: "definition of Arya Cheng",
          lexicalQuery: "who is Arya Cheng?",
          responseLanguagePolicy: "match_user_question",
          turnKind: "fresh_subject",
          queryShape: "definition_lookup",
          proposedActiveSubject: "Arya Cheng",
          relatedEntities: ["Arya Cheng"],
          unresolved: true,
          confidence: 0,
        };
      },
    });

    const result = await service.rewrite({
      query: "who is Arya Cheng?",
      contextWindow: {
        selectedMessages: [],
        truncated: false,
        selectionReason: "no-history",
      },
      enabled: true,
      semanticRewriteInstructions: "",
      lexicalRewriteInstructions: "",
    });

    expect(result.status).toBe("applied");
    expect(result.lexicalQuery).toBe("Arya Cheng");
    expect(result.retrievalSubqueries).toBeUndefined();
    expect(result.structuredResult?.lexicalQuery).toBe("Arya Cheng");
    expect(result.structuredResult?.retrievalSubqueries).toBeUndefined();
  });

  it("uses the resolved definition subject even when the model leaves top-level queries unchanged", async () => {
    const service = new QueryRewriteService({
      async rewrite() {
        return {
          rewrittenQuery: "Who is Arya Cheng?",
          semanticQuery: "Who is Arya Cheng?",
          lexicalQuery: "Who is Arya Cheng?",
          responseLanguagePolicy: "match_user_question",
          turnKind: "fresh_subject",
          queryShape: "definition_lookup",
          proposedActiveSubject: "Arya Cheng",
          relatedEntities: ["Arya Cheng"],
          unresolved: false,
          confidence: 0.91,
        };
      },
    });

    const result = await service.rewrite({
      query: "Who is Arya Cheng?",
      contextWindow: {
        selectedMessages: [],
        truncated: false,
        selectionReason: "no-history",
      },
      enabled: true,
      semanticRewriteInstructions: "",
      lexicalRewriteInstructions: "",
    });

    expect(result.status).toBe("applied");
    expect(result.semanticQuery).toBe("Who is Arya Cheng?");
    expect(result.lexicalQuery).toBe("Arya Cheng");
    expect(result.retrievalSubqueries).toBeUndefined();
  });
});

// A one-fact lookup names its subject and, often, the case of it the question is about: a model,
// a year range. The subject alone also holds on every passage that mentions it, such as a long
// manual's contents pages, so the words that pick out the case stay in the search.
describe("a one-fact lookup's lexical query", () => {
  const lookUp = async (input: {
    query: string;
    lexicalQuery: string;
    subject: string;
    history?: MessageRecord[];
    turnKind?: "fresh_subject" | "referential_followup";
  }) => {
    const service = new QueryRewriteService({
      async rewrite() {
        return {
          rewrittenQuery: input.query,
          semanticQuery: `${input.subject}: ${input.query}`,
          lexicalQuery: input.lexicalQuery,
          responseLanguagePolicy: "match_user_question",
          turnKind: input.turnKind ?? "fresh_subject",
          queryShape: "definition_lookup",
          proposedActiveSubject: input.subject,
          relatedEntities: [],
          unresolved: false,
          confidence: 0.9,
        };
      },
    });
    const history = input.history ?? [];
    return service.rewrite({
      query: input.query,
      contextWindow: {
        selectedMessages: history,
        truncated: false,
        selectionReason: history.length > 0 ? "recent-history" : "no-history",
      },
      enabled: true,
      semanticRewriteInstructions: "",
      lexicalRewriteInstructions: "",
    });
  };

  it("keeps the words the question uses to pick out the case beside the subject", async () => {
    const result = await lookUp({
      query: "Which fuse does the Arlo dimmer take on 2019–2021 Kestrel models?",
      lexicalQuery: "Arlo dimmer Kestrel 2019–2021",
      subject: "Arlo dimmer",
    });

    expect(result.status).toBe("applied");
    expect(result.lexicalQuery).toBe("Arlo dimmer Kestrel 2019–2021");
    expect(result.structuredResult?.lexicalQuery).toBe("Arlo dimmer Kestrel 2019–2021");
    expect(result.retrievalSubqueries).toBeUndefined();
  });

  it("keeps them in any language", async () => {
    const result = await lookUp({
      query: "Quale fusibile monta il dimmer Arlo sui modelli Kestrel 2019–2021?",
      lexicalQuery: "dimmer Arlo Kestrel 2019–2021",
      subject: "dimmer Arlo",
    });

    expect(result.lexicalQuery).toBe("dimmer Arlo Kestrel 2019–2021");
  });

  it("keeps them on a follow-up that names its subject itself", async () => {
    const result = await lookUp({
      query: "Which fuse does the Arlo dimmer take on the 2020 Kestrel?",
      lexicalQuery: "Arlo dimmer Kestrel 2020",
      subject: "Arlo dimmer",
      history: [message("Tell me about the Arlo dimmer"), message("The Arlo dimmer is a wall dimmer.", "assistant")],
      turnKind: "referential_followup",
    });

    expect(result.lexicalQuery).toBe("Arlo dimmer Kestrel 2020");
  });

  it("searches the subject alone on a follow-up that refers back to it", async () => {
    const result = await lookUp({
      query: "Which fuse does it take on the 2020 Kestrel?",
      lexicalQuery: "Arlo dimmer Kestrel 2020",
      subject: "Arlo dimmer",
      history: [message("Tell me about the Arlo dimmer"), message("The Arlo dimmer is a wall dimmer.", "assistant")],
      turnKind: "referential_followup",
    });

    expect(result.lexicalQuery).toBe("Arlo dimmer");
  });

  it("searches the subject alone when the model's search adds words the question never used", async () => {
    const result = await lookUp({
      query: "Which fuse does the Arlo dimmer take on 2019–2021 Kestrel models?",
      lexicalQuery: "Arlo dimmer fuse rating",
      subject: "Arlo dimmer",
    });

    expect(result.lexicalQuery).toBe("Arlo dimmer");
  });

  it("searches the subject alone when the model's search is the question's own wording", async () => {
    const result = await lookUp({
      query: "Hi, who is Arya Cheng?",
      lexicalQuery: "who is Arya Cheng",
      subject: "Arya Cheng",
      history: [message("Hello"), message("Hi! How can I help?", "assistant")],
    });

    expect(result.lexicalQuery).toBe("Arya Cheng");
  });

  it("searches the subject alone when the model's search leaves part of it out", async () => {
    const result = await lookUp({
      query: "Which fuse does the Arlo dimmer take on 2019–2021 Kestrel models?",
      lexicalQuery: "Arlo Kestrel 2019–2021",
      subject: "Arlo dimmer",
    });

    expect(result.lexicalQuery).toBe("Arlo dimmer");
  });
});

describe("query rewrite referential subject", () => {
  const SUBJECT = "Le soluzioni super coscienti";
  const QUERY = "Mi mandi un completo preventivo compreso di pernottamento per l'evento";
  // The named subject sits two turns back, behind a form question that names nothing.
  const bookingHistory = [
    message("Vorrei partecipare al corso residenziale"),
    message("Quale corso ti interessa?", "assistant"),
    message(SUBJECT),
    message("Per completare la richiesta mi servono nome ed email.", "assistant"),
  ];

  type ProposalSubquery = { label: string; semanticQuery: string; lexicalQuery: string };

  const rewriteReferential = (proposal: {
    semanticQuery: string;
    lexicalQuery: string;
    subject?: string;
    query?: string;
    unresolved?: boolean;
    turnKind?: "referential_followup" | "narrowing_followup" | "referential_relation" | "explicit_recenter" | "comparative" | "fresh_subject";
    queryShape?: "general_grounding" | "definition_lookup";
    retrievalSubqueries?: ProposalSubquery[];
    history?: MessageRecord[];
  }) => {
    const service = new QueryRewriteService({
      async rewrite() {
        return {
          rewrittenQuery: proposal.semanticQuery,
          semanticQuery: proposal.semanticQuery,
          lexicalQuery: proposal.lexicalQuery,
          responseLanguagePolicy: "match_user_question",
          turnKind: proposal.turnKind ?? "referential_followup",
          queryShape: proposal.queryShape ?? "general_grounding",
          proposedActiveSubject: proposal.subject ?? SUBJECT,
          relatedEntities: [],
          unresolved: proposal.unresolved ?? false,
          confidence: 0.93,
          ...(proposal.retrievalSubqueries
            ? {
                retrievalSubqueries: proposal.retrievalSubqueries.map((subquery) => ({
                  id: "",
                  ...subquery,
                  responseLanguagePolicy: "match_user_question" as const,
                })),
              }
            : {}),
        };
      },
    });

    const history = proposal.history ?? bookingHistory;
    return service.rewrite({
      query: proposal.query ?? QUERY,
      contextWindow: { selectedMessages: history, truncated: false, selectionReason: history.length > 0 ? "recent" : "no-history" },
      enabled: true,
    });
  };

  const lexicalQueriesOf = (result: Awaited<ReturnType<typeof rewriteReferential>>) =>
    result.retrievalSubqueries?.map((subquery) => subquery.lexicalQuery);

  it("anchors the semantic query and adds a subject-only lexical search when the model left the reference generic", async () => {
    const result = await rewriteReferential({
      semanticQuery: "Preventivo completo per l'evento, comprensivo di pernottamento",
      lexicalQuery: "preventivo completo pernottamento evento",
    });

    const anchored = `${SUBJECT}: Preventivo completo per l'evento, comprensivo di pernottamento`;
    expect(result.status).toBe("applied");
    expect(result.semanticQuery).toBe(anchored);
    expect(result.effectiveQuery).toBe(anchored);
    expect(result.lexicalQuery).toBe("preventivo completo pernottamento evento");
    expect(result.retrievalSubqueries).toEqual([
      expect.objectContaining({ semanticQuery: anchored, lexicalQuery: "preventivo completo pernottamento evento" }),
      expect.objectContaining({ semanticQuery: anchored, lexicalQuery: SUBJECT, reason: "referential_subject" }),
    ]);
    expect(result.structuredResult?.anchoredSubject).toBe(SUBJECT);
  });

  it("keeps the model's distinguishing lexical terms and searches the subject beside them", async () => {
    const result = await rewriteReferential({
      subject: "Enterprise plan",
      query: "Does it support SAML?",
      semanticQuery: "SAML single sign-on support",
      lexicalQuery: "SAML",
      history: [message("Tell me about the Enterprise plan"), message("The Enterprise plan adds SSO.", "assistant")],
    });

    expect(result.semanticQuery).toBe("Enterprise plan: SAML single sign-on support");
    expect(result.lexicalQuery).toBe("SAML");
    expect(lexicalQueriesOf(result)).toEqual(["SAML", "Enterprise plan"]);
  });

  it("still searches the subject alone when the model's lexical query adds terms to it", async () => {
    const result = await rewriteReferential({
      semanticQuery: "Preventivo per Le soluzioni super coscienti con pernottamento",
      lexicalQuery: "Le soluzioni super coscienti pernottamento",
    });

    expect(result.semanticQuery).toBe("Preventivo per Le soluzioni super coscienti con pernottamento");
    expect(result.lexicalQuery).toBe("Le soluzioni super coscienti pernottamento");
    expect(lexicalQueriesOf(result)).toEqual(["Le soluzioni super coscienti pernottamento", SUBJECT]);
  });

  it("adds no search when the model's lexical query is already the subject", async () => {
    const result = await rewriteReferential({
      semanticQuery: "Preventivo per le soluzioni super coscienti",
      lexicalQuery: "le Soluzioni Super Coscienti",
    });

    expect(result.lexicalQuery).toBe("le Soluzioni Super Coscienti");
    expect(result.retrievalSubqueries).toBeUndefined();
    expect(result.structuredResult?.anchoredSubject).toBeUndefined();
  });

  it("matches the subject by whole tokens, not substrings", async () => {
    const result = await rewriteReferential({
      subject: "Pro",
      query: "How much is it?",
      semanticQuery: "Price of the programme",
      lexicalQuery: "programme price",
      history: [message("What is the Pro plan?"), message("Pro is our mid tier.", "assistant")],
    });

    expect(result.semanticQuery).toBe("Pro: Price of the programme");
    expect(lexicalQueriesOf(result)).toEqual(["programme price", "Pro"]);
  });

  it("anchors every model subquery and adds the subject-only search beside them", async () => {
    const result = await rewriteReferential({
      semanticQuery: "Prezzi e alloggio per l'evento",
      lexicalQuery: "prezzi alloggio",
      retrievalSubqueries: [
        { label: "Quota", semanticQuery: "Quota di partecipazione dell'evento", lexicalQuery: "quota partecipazione" },
        { label: "Alloggio", semanticQuery: "Costo del pernottamento", lexicalQuery: "pernottamento camera" },
      ],
    });

    expect(result.retrievalSubqueries).toEqual([
      expect.objectContaining({ semanticQuery: `${SUBJECT}: Quota di partecipazione dell'evento`, lexicalQuery: "quota partecipazione" }),
      expect.objectContaining({ semanticQuery: `${SUBJECT}: Costo del pernottamento`, lexicalQuery: "pernottamento camera" }),
      expect.objectContaining({ lexicalQuery: SUBJECT, reason: "referential_subject" }),
    ]);
    expect(new Set(result.retrievalSubqueries?.map((subquery) => subquery.id)).size).toBe(3);
  });

  it("anchors a referential relation, whose subject is the one referred back to", async () => {
    const result = await rewriteReferential({
      turnKind: "referential_relation",
      semanticQuery: "Chi insegna l'evento",
      lexicalQuery: "insegnante",
    });

    expect(result.semanticQuery).toBe(`${SUBJECT}: Chi insegna l'evento`);
    expect(lexicalQueriesOf(result)).toEqual(["insegnante", SUBJECT]);
  });

  describe("a narrowing follow-up", () => {
    // "How do you handle sensitive data?" then "I mean in the routine": the turn asks the earlier
    // question again with a constraint, so its answer sits where the subject meets the constraint.
    const narrowingHistory = [
      message("How do you handle sensitive data?"),
      message("Conversation transcripts are kept for 90 days and then deleted.", "assistant"),
    ];
    const rewriteNarrowing = (proposal: Omit<Parameters<typeof rewriteReferential>[0], "turnKind" | "history">) =>
      rewriteReferential({
        subject: "sensitive data",
        query: "I mean in the routine",
        history: narrowingHistory,
        turnKind: "narrowing_followup",
        ...proposal,
      });

    /** Every query the turn searches with, and the subject retrieval anchored them to. */
    const searchedText = (result: Awaited<ReturnType<typeof rewriteReferential>>) =>
      [
        result.semanticQuery,
        result.lexicalQuery,
        ...(result.retrievalSubqueries ?? []).flatMap((subquery) => [subquery.semanticQuery, subquery.lexicalQuery]),
        result.structuredResult?.anchoredSubject ?? "",
      ].join(" | ");

    it("joins the earlier subject to a search that names none of it, keeps the model's own search beside it, and never searches the subject alone", async () => {
      const result = await rewriteNarrowing({
        semanticQuery: "Consent rules for routine fields",
        lexicalQuery: "routine",
      });

      expect(result.status).toBe("applied");
      expect(result.semanticQuery).toBe("sensitive data: Consent rules for routine fields");
      expect(result.lexicalQuery).toBe("routine sensitive data");
      expect(result.retrievalSubqueries).toEqual([
        expect.objectContaining({ semanticQuery: "sensitive data: Consent rules for routine fields", lexicalQuery: "routine sensitive data" }),
        // A mislabelled turn still searches what the model wrote.
        expect.objectContaining({ semanticQuery: "Consent rules for routine fields", lexicalQuery: "routine", reason: "model_query" }),
      ]);
      // A search for the subject alone would run the earlier question again and find its answer.
      expect(lexicalQueriesOf(result)).not.toContain("sensitive data");
      expect(result.structuredResult?.anchoredSubject).toBe("sensitive data");
    });

    it("leaves a search that names part of the earlier subject as the model wrote it", async () => {
      const result = await rewriteNarrowing({
        semanticQuery: "How data is handled in the routine",
        lexicalQuery: "routine data",
      });

      expect(result.semanticQuery).toBe("How data is handled in the routine");
      expect(result.lexicalQuery).toBe("routine data");
      expect(result.retrievalSubqueries).toBeUndefined();
      expect(result.structuredResult?.anchoredSubject).toBeUndefined();
    });

    it("anchors nothing when the follow-up names another subject in place of the earlier one", async () => {
      // "How much is the Starter plan?" then "And the Pro plan?": a recenter on the Pro plan.
      const result = await rewriteReferential({
        turnKind: "explicit_recenter",
        subject: "Pro plan",
        query: "And the Pro plan?",
        semanticQuery: "Pro plan price",
        lexicalQuery: "Pro plan price",
        history: [message("How much is the Starter plan?"), message("The Starter plan is free.", "assistant")],
      });

      expect(searchedText(result)).not.toMatch(/starter/iu);
      expect(result.retrievalSubqueries).toBeUndefined();
      expect(result.structuredResult?.anchoredSubject).toBeUndefined();
    });

    it("keeps a swapped place out of every search when the subject is the part both questions share", async () => {
      // "How long does shipping to Germany take?" then "and to Austria?": the subject is shipping.
      const result = await rewriteReferential({
        turnKind: "narrowing_followup",
        subject: "shipping",
        query: "and to Austria?",
        semanticQuery: "Shipping time to Austria",
        lexicalQuery: "shipping Austria",
        history: [message("How long does shipping to Germany take?"), message("Orders reach Germany in 2 working days.", "assistant")],
      });

      expect(searchedText(result)).not.toMatch(/germany/iu);
      expect(result.semanticQuery).toBe("Shipping time to Austria");
      expect(result.lexicalQuery).toBe("shipping Austria");
      expect(result.structuredResult?.anchoredSubject).toBeUndefined();
    });

    it("keeps the swapped option out of every search when a swap is labelled a narrowing of the old subject", async () => {
      // The label is wrong, but the query names "plan", part of the old subject, so nothing is joined.
      const result = await rewriteReferential({
        turnKind: "narrowing_followup",
        subject: "Starter plan",
        query: "And the Pro plan?",
        semanticQuery: "Pro plan price",
        lexicalQuery: "Pro plan price",
        history: [message("How much is the Starter plan?"), message("The Starter plan is free.", "assistant")],
      });

      expect(searchedText(result)).not.toMatch(/starter/iu);
      expect(result.semanticQuery).toBe("Pro plan price");
      expect(result.lexicalQuery).toBe("Pro plan price");
      expect(result.structuredResult?.anchoredSubject).toBeUndefined();
    });

    it("still searches what the model wrote when a fresh subject is labelled a narrowing", async () => {
      // "What about pricing?" after the sensitive data question names a subject of its own.
      const result = await rewriteNarrowing({
        query: "What about pricing?",
        semanticQuery: "Pricing plans",
        lexicalQuery: "pricing",
      });

      expect(result.retrievalSubqueries).toContainEqual(
        expect.objectContaining({ semanticQuery: "Pricing plans", lexicalQuery: "pricing" }),
      );
    });

    it("leaves queries that already hold the earlier subject as the model wrote them", async () => {
      const result = await rewriteNarrowing({
        semanticQuery: "How sensitive data is handled in the routine",
        lexicalQuery: "sensitive data routine",
      });

      expect(result.semanticQuery).toBe("How sensitive data is handled in the routine");
      expect(result.lexicalQuery).toBe("sensitive data routine");
      expect(result.retrievalSubqueries).toBeUndefined();
      expect(result.structuredResult?.anchoredSubject).toBeUndefined();
    });

    it("joins the earlier subject to each model subquery that names none of it, and keeps the model's own query as a search", async () => {
      const result = await rewriteNarrowing({
        semanticQuery: "Sensitive data in routine steps and endings",
        lexicalQuery: "routine",
        retrievalSubqueries: [
          { label: "Steps", semanticQuery: "Consent before a routine step", lexicalQuery: "routine step consent" },
          { label: "Endings", semanticQuery: "Sensitive data in routine endings", lexicalQuery: "sensitive data routine ending" },
        ],
      });

      expect(lexicalQueriesOf(result)).toEqual(["routine step consent sensitive data", "sensitive data routine ending", "routine"]);
      expect(result.retrievalSubqueries?.map((subquery) => subquery.semanticQuery)).toEqual([
        "sensitive data: Consent before a routine step",
        "Sensitive data in routine endings",
        "Sensitive data in routine steps and endings",
      ]);
      expect(result.retrievalSubqueries?.some((subquery) => subquery.reason === "referential_subject")).toBe(false);
      expect(new Set(result.retrievalSubqueries?.map((subquery) => subquery.id)).size).toBe(3);
    });

    it("joins the earlier subject to each OR alternative but the bare name, which stays a part of its joined phrase", async () => {
      const result = await rewriteNarrowing({
        query: "I mean on the Planet plan",
        semanticQuery: "Safeguards on the Planet plan",
        lexicalQuery: "Planet plan OR Planet",
      });

      expect(result.lexicalQuery).toBe("Planet plan sensitive data OR Planet");
      expect(lexicalQueriesOf(result)).toEqual(["Planet plan sensitive data", "Planet", "Planet plan OR Planet"]);
      const [phrase, bareName, modelQuery] = result.retrievalSubqueries ?? [];
      expect(phrase?.lexicalPlan?.options[0]?.relaxationOf).toBeUndefined();
      expect([...(bareName?.lexicalPlan?.options[0]?.relaxationOf ?? [])].sort()).toEqual(["data", "plan", "planet", "sensitive"]);
      // The model's own query is one search of its alternatives, the bare name left out of it.
      expect(modelQuery).toMatchObject({ reason: "model_query", semanticQuery: "Safeguards on the Planet plan" });
      expect(modelQuery?.lexicalPlan?.options.map((option) => option.lexicalQuery)).toEqual(["Planet plan"]);
      expect(result.structuredResult?.anchoredSubject).toBe("sensitive data");
    });

    it("still takes the item's own section as a full match through its heading on a narrowing turn", async () => {
      // "What do the Lumenfold plans include?" then "I mean the Planet plan": `### Planet` says "Planet costs €579", never "plan".
      const result = await rewriteReferential({
        turnKind: "narrowing_followup",
        subject: "Lumenfold plans",
        query: "I mean the Planet plan",
        semanticQuery: "What the Planet plan includes",
        lexicalQuery: "Planet plan OR Planet",
        history: [message("What do the Lumenfold plans include?"), message("Lumenfold has three plans.", "assistant")],
      });
      const bareName = result.retrievalSubqueries?.find((subquery) => subquery.lexicalPlan?.options[0]?.relaxationOf);
      const option = bareName?.lexicalPlan?.options[0];
      if (!option) {
        throw new Error("the narrowing turn lost its bare-name search");
      }

      const [section] = weighRelaxedLexicalHits({
        option,
        hits: [{
          chunkId: "planet-section",
          documentId: "pricing",
          title: "Pricing",
          content: "Planet costs €579 a month.",
          similarity: 0.4,
          lexicalRankScore: 0.3,
          lexicalTermCoverage: "all_terms",
        }],
        headingsOf: () => ["Plans", "Planet"],
      });

      expect(option.lexicalQuery).toBe("Planet");
      expect(section?.lexicalTermCoverage).toBe("all_terms");
    });

    it("leaves a bare name as written beside a phrase that names part of the earlier subject", async () => {
      // Joined alone, "Planet sensitive data" would search "sensitive", a word its phrase does not hold.
      const result = await rewriteNarrowing({
        query: "I mean on the Planet plan",
        semanticQuery: "Data safeguards on the Planet plan",
        lexicalQuery: "data Planet plan OR Planet",
      });

      expect(result.lexicalQuery).toBe("data Planet plan OR Planet");
      expect(lexicalQueriesOf(result)).toEqual(["data Planet plan", "Planet"]);
      expect([...(result.retrievalSubqueries?.[1]?.lexicalPlan?.options[0]?.relaxationOf ?? [])].sort()).toEqual(["data", "plan", "planet"]);
      expect(result.structuredResult?.anchoredSubject).toBeUndefined();
    });

    it("keeps the constraint in a one-fact lookup's lexical query", async () => {
      const result = await rewriteReferential({
        turnKind: "narrowing_followup",
        queryShape: "definition_lookup",
        subject: "plan Pro",
        query: "con pago anual",
        semanticQuery: "Precio del plan Pro con pago anual",
        lexicalQuery: "plan Pro pago anual",
        history: [message("¿Cuánto cuesta el plan Pro?"), message("El plan Pro cuesta 49 dólares al mes.", "assistant")],
      });

      expect(result.lexicalQuery).toBe("plan Pro pago anual");
      expect(result.retrievalSubqueries).toBeUndefined();
    });
  });

  it.each(["fresh_subject", "explicit_recenter", "comparative"] as const)(
    "leaves a %s turn's queries to the model",
    async (turnKind) => {
      const result = await rewriteReferential({
        turnKind,
        semanticQuery: "Preventivo completo per l'evento, comprensivo di pernottamento",
        lexicalQuery: "preventivo completo pernottamento evento",
      });

      expect(result.semanticQuery).toBe("Preventivo completo per l'evento, comprensivo di pernottamento");
      expect(result.retrievalSubqueries).toBeUndefined();
    },
  );

  it("leaves an unresolved reference as the model wrote it", async () => {
    const result = await rewriteReferential({
      semanticQuery: "Preventivo completo per l'evento, comprensivo di pernottamento",
      lexicalQuery: "preventivo completo pernottamento evento",
      unresolved: true,
    });

    expect(result.semanticQuery).toBe("Preventivo completo per l'evento, comprensivo di pernottamento");
    expect(result.lexicalQuery).toBe("preventivo completo pernottamento evento");
    expect(result.retrievalSubqueries).toBeUndefined();
  });

  it("does not anchor without conversation context", async () => {
    const result = await rewriteReferential({
      history: [],
      semanticQuery: "Preventivo completo per l'evento, comprensivo di pernottamento",
      lexicalQuery: "preventivo completo pernottamento evento",
    });

    expect(result.semanticQuery).not.toContain(SUBJECT);
    expect(result.retrievalSubqueries).toBeUndefined();
    expect(result.structuredResult?.anchoredSubject).toBeUndefined();
  });

  it.each(["L’arte del respiro", "«Le soluzioni super coscienti»"])(
    "anchors a free-text subject the classifier label rejects: %s",
    async (subject) => {
      const result = await rewriteReferential({
        subject,
        semanticQuery: "Preventivo completo per l'evento",
        lexicalQuery: "preventivo evento",
      });

      expect(result.semanticQuery).toBe(`${subject}: Preventivo completo per l'evento`);
      expect(lexicalQueriesOf(result)).toEqual(["preventivo evento", subject]);
      expect(result.structuredResult?.anchoredSubject).toBe(subject);
      // The classifier label the definition-lookup branch reads is unchanged.
      expect(result.structuredResult?.proposedActiveSubject).toBeUndefined();
    },
  );

  it("keeps the interpreter's resolution note for the trace", async () => {
    const service = new QueryRewriteService({
      async rewrite() {
        return {
          resolutionNote: "l'evento is the course the user named two turns back",
          rewrittenQuery: `${SUBJECT}: preventivo con pernottamento`,
          semanticQuery: `${SUBJECT}: preventivo con pernottamento`,
          lexicalQuery: SUBJECT,
          responseLanguagePolicy: "match_user_question",
          turnKind: "referential_followup",
          proposedActiveSubject: SUBJECT,
          relatedEntities: [],
          unresolved: false,
          confidence: 0.93,
        };
      },
    });

    const result = await service.rewrite({
      query: QUERY,
      contextWindow: { selectedMessages: bookingHistory, truncated: false, selectionReason: "recent" },
      enabled: true,
    });

    expect(result.structuredResult?.resolutionNote).toBe("l'evento is the course the user named two turns back");
  });
});

describe("query rewrite temporal mode propagation", () => {
  it("preserves the gateway's temporalQueryMode in the structured result", async () => {
    const service = new QueryRewriteService({
      async rewrite() {
        return {
          rewrittenQuery: "upcoming events schedule",
          semanticQuery: "upcoming events schedule",
          lexicalQuery: "events schedule",
          responseLanguagePolicy: "match_user_question",
          queryShape: "event_date_lookup",
          temporalQueryMode: "listing",
          turnKind: "fresh_subject",
          relatedEntities: [],
          unresolved: false,
          confidence: 0.94,
        };
      },
    });

    const result = await service.rewrite({
      query: "what are the next events?",
      contextWindow: {
        selectedMessages: [],
        truncated: false,
        selectionReason: "no-history",
      },
      enabled: true,
    });

    // The temporal candidate lookup, upcoming boost, and deterministic sort all
    // gate on this field; dropping it during normalization silently disables
    // every temporal retrieval behavior.
    expect(result.structuredResult?.queryShape).toBe("event_date_lookup");
    expect(result.structuredResult?.temporalQueryMode).toBe("listing");
  });

  it("normalizes unknown temporal modes to none", async () => {
    const service = new QueryRewriteService({
      async rewrite() {
        return {
          rewrittenQuery: "next events",
          semanticQuery: "next events",
          lexicalQuery: "next events",
          responseLanguagePolicy: "match_user_question",
          queryShape: "event_date_lookup",
          temporalQueryMode: "whenever" as never,
          turnKind: "fresh_subject",
          relatedEntities: [],
          unresolved: false,
          confidence: 0.9,
        };
      },
    });

    const result = await service.rewrite({
      query: "events",
      contextWindow: { selectedMessages: [], truncated: false, selectionReason: "no-history" },
      enabled: true,
    });

    expect(result.structuredResult?.temporalQueryMode).toBe("none");
  });
});
