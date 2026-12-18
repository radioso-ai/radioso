import { describe, expect, it } from "vitest";

import {
  decideFirstAnswer,
  sourceStateOf,
  type SourceFacts,
} from "../../../src/modules/onboarding/domain/firstAnswerGate.js";

const question = { kind: "recorded", text: "Is there parking, and a shuttle from the station?" } as const;

const website = (overrides: Partial<Extract<SourceFacts, { kind: "website" }>> = {}): SourceFacts => ({
  kind: "website",
  sourceId: "site",
  beforeFirstQuestion: true,
  refused: false,
  startFailed: false,
  crawl: { status: "running", pagesReady: 3, pagesKnown: 41, pagesProcessing: 1, limitedByPlan: false },
  ranking: { urls: ["https://stillwater.example/getting-here", "https://stillwater.example/parking"] },
  rankedPages: [
    { url: "https://stillwater.example/getting-here", state: "ready" },
    { url: "https://stillwater.example/parking", state: "pending" },
  ],
  ...overrides,
});

const file = (overrides: Partial<Extract<SourceFacts, { kind: "file" | "text" }>> = {}): SourceFacts => ({
  kind: "file",
  sourceId: "brochure",
  beforeFirstQuestion: true,
  document: { documentId: "doc-brochure", title: "brochure.pdf", status: "processing", failure: null },
  ...overrides,
});

describe("the first answer's gate", () => {
  it("waits for the question before anything else", () => {
    expect(decideFirstAnswer({ question: { kind: "missing" }, answered: false, sources: [website()] }))
      .toEqual({ state: "waiting", waitingFor: [{ kind: "first_question" }] });
  });

  it("stays closed, with its reason, once the answer ended on the plan's limit or gave up", () => {
    const ready = file({ document: { documentId: "doc-brochure", title: "brochure.pdf", status: "ready", failure: null } });
    for (const ended of ["usage_limit", "answer_failed"] as const) {
      expect(decideFirstAnswer({ question, answered: false, ended, sources: [ready] })).toEqual({ state: "closed", reason: ended });
    }
  });

  it("waits for no site whose crawl could not start, and reads it as failed", () => {
    const failed = website({ crawl: null, ranking: null, rankedPages: [], startFailed: true });
    expect(decideFirstAnswer({ question, answered: false, sources: [failed] })).toEqual({ state: "closed", reason: "nothing_readable" });
    expect(sourceStateOf(failed, false)).toBe("failed");
  });

  it("never runs once the operator skipped the question", () => {
    expect(decideFirstAnswer({ question: { kind: "skipped" }, answered: false, sources: [website()] }))
      .toEqual({ state: "closed", reason: "question_skipped" });
  });

  it("is done once an answer exists for the question", () => {
    expect(decideFirstAnswer({ question, answered: true, sources: [website()] })).toEqual({ state: "answered" });
  });

  describe("a website", () => {
    it("waits for the ranked pages that are not read yet", () => {
      expect(decideFirstAnswer({ question, answered: false, sources: [website()] }))
        .toEqual({ state: "waiting", waitingFor: [{ kind: "ranked_pages", sourceId: "site", pending: 1 }] });
    });

    it("opens once every ranked page is ready or failed", () => {
      const sources = [website({ rankedPages: [
        { url: "https://stillwater.example/getting-here", state: "ready" },
        { url: "https://stillwater.example/parking", state: "failed" },
      ] })];
      expect(decideFirstAnswer({ question, answered: false, sources })).toEqual({ state: "open" });
    });

    it("opens when the crawl ended and its pages are processed, even with ranked pages unread", () => {
      const sources = [website({ crawl: { status: "ended", pagesReady: 41, pagesKnown: 41, pagesProcessing: 0, limitedByPlan: false } })];
      expect(decideFirstAnswer({ question, answered: false, sources })).toEqual({ state: "open" });
    });

    it("waits for the ranking while it has not landed", () => {
      expect(decideFirstAnswer({ question, answered: false, sources: [website({ ranking: null, rankedPages: [] })] }))
        .toEqual({ state: "waiting", waitingFor: [{ kind: "ranking", sourceId: "site" }] });
    });

    it("with nothing ranked, waits for 20 ready pages", () => {
      const unranked = website({ ranking: { urls: [] }, rankedPages: [] });
      expect(decideFirstAnswer({ question, answered: false, sources: [unranked] }))
        .toEqual({ state: "waiting", waitingFor: [{ kind: "crawl", sourceId: "site", pagesReady: 3, pagesNeeded: 20 }] });
      const twenty = website({ ranking: { urls: [] }, rankedPages: [], crawl: { status: "running", pagesReady: 20, pagesKnown: 120, pagesProcessing: 4, limitedByPlan: false } });
      expect(decideFirstAnswer({ question, answered: false, sources: [twenty] })).toEqual({ state: "open" });
    });

    it("waits for a crawl that has not started", () => {
      expect(decideFirstAnswer({ question, answered: false, sources: [website({ crawl: null, rankedPages: [] })] }))
        .toEqual({ state: "waiting", waitingFor: [{ kind: "crawl_start", sourceId: "site" }] });
    });

    it("reads nothing from a crawl the plan refused, and says nothing is readable", () => {
      expect(decideFirstAnswer({ question, answered: false, sources: [website({ refused: true, crawl: null })] }))
        .toEqual({ state: "closed", reason: "nothing_readable" });
    });
  });

  describe("a file", () => {
    it("waits until the file is read in full", () => {
      expect(decideFirstAnswer({ question, answered: false, sources: [file()] }))
        .toEqual({ state: "waiting", waitingFor: [{ kind: "document", sourceId: "brochure", documentId: "doc-brochure" }] });
    });

    it("opens once the file is ready", () => {
      const sources = [file({ document: { documentId: "doc-brochure", title: "brochure.pdf", status: "ready", failure: null } })];
      expect(decideFirstAnswer({ question, answered: false, sources })).toEqual({ state: "open" });
    });

    it("does not wait on a scanned PDF, and has nothing to answer from when it was the only one", () => {
      const sources = [file({ document: { documentId: "doc-brochure", title: "brochure.pdf", status: "failed", failure: "empty_content" } })];
      expect(decideFirstAnswer({ question, answered: false, sources })).toEqual({ state: "closed", reason: "nothing_readable" });
    });

    it("answers from the other file when one of two fails to parse", () => {
      const sources = [
        file({ document: { documentId: "doc-locked", title: "locked.pdf", status: "failed", failure: "unreadable" } }),
        file({ sourceId: "prices", document: { documentId: "doc-prices", title: "prices.pdf", status: "ready", failure: null } }),
      ];
      expect(decideFirstAnswer({ question, answered: false, sources })).toEqual({ state: "open" });
    });

    it("does not wait for a file given after the question when other material came before it", () => {
      const sources = [
        file({ sourceId: "prices", document: { documentId: "doc-prices", title: "prices.pdf", status: "ready", failure: null } }),
        file({ sourceId: "late", beforeFirstQuestion: false }),
      ];
      expect(decideFirstAnswer({ question, answered: false, sources })).toEqual({ state: "open" });
    });

    it("waits for a file given after the question when it is the first material", () => {
      expect(decideFirstAnswer({ question, answered: false, sources: [file({ beforeFirstQuestion: false })] }))
        .toEqual({ state: "waiting", waitingFor: [{ kind: "document", sourceId: "brochure", documentId: "doc-brochure" }] });
    });
  });

  it("opens for pasted text once its document is ready", () => {
    const sources = [file({ kind: "text", sourceId: "pasted", document: { documentId: "doc-text", title: "Pasted text", status: "ready", failure: null } })];
    expect(decideFirstAnswer({ question, answered: false, sources })).toEqual({ state: "open" });
  });

  it("never answers before the job description when the operator only tells it themselves", () => {
    const sources: SourceFacts[] = [{ kind: "tell_myself", sourceId: "notes", beforeFirstQuestion: true }];
    expect(decideFirstAnswer({ question, answered: false, sources })).toEqual({ state: "closed", reason: "notes_only" });
  });

  it("has no material to answer from without a source", () => {
    expect(decideFirstAnswer({ question, answered: false, sources: [] })).toEqual({ state: "closed", reason: "no_material" });
  });

  it("waits for every target of a mixed brief, site and file together", () => {
    expect(decideFirstAnswer({ question, answered: false, sources: [website(), file()] })).toEqual({
      state: "waiting",
      waitingFor: [
        { kind: "ranked_pages", sourceId: "site", pending: 1 },
        { kind: "document", sourceId: "brochure", documentId: "doc-brochure" },
      ],
    });
  });
});

describe("a source's reading state", () => {
  it("follows a website from waiting to read", () => {
    expect(sourceStateOf(website({ crawl: null }), false)).toBe("waiting_to_start");
    expect(sourceStateOf(website(), false)).toBe("reading");
    expect(sourceStateOf(website({ crawl: { status: "ended", pagesReady: 40, pagesKnown: 41, pagesProcessing: 1, limitedByPlan: false } }), false)).toBe("reading");
    expect(sourceStateOf(website({ crawl: { status: "ended", pagesReady: 41, pagesKnown: 41, pagesProcessing: 0, limitedByPlan: false } }), false)).toBe("read");
    expect(sourceStateOf(website({ crawl: { status: "ended", pagesReady: 0, pagesKnown: 0, pagesProcessing: 0, limitedByPlan: false } }), false)).toBe("nothing_read");
  });

  it("names a crawl the plan refused or cut short", () => {
    expect(sourceStateOf(website({ refused: true, crawl: null }), false)).toBe("limited_by_plan");
    expect(sourceStateOf(website({ crawl: { status: "ended", pagesReady: 12, pagesKnown: 80, pagesProcessing: 0, limitedByPlan: true } }), false)).toBe("limited_by_plan");
  });

  it("follows a file to read or failed", () => {
    expect(sourceStateOf(file(), false)).toBe("reading");
    expect(sourceStateOf(file({ document: { documentId: "d", title: "t", status: "ready", failure: null } }), false)).toBe("read");
    expect(sourceStateOf(file({ document: { documentId: "d", title: "t", status: "failed", failure: "empty_content" } }), false)).toBe("failed");
    expect(sourceStateOf(file({ document: null }), false)).toBe("failed");
  });

  it("marks the operator's own notes once they are settled", () => {
    const notes: SourceFacts = { kind: "tell_myself", sourceId: "notes", beforeFirstQuestion: true };
    expect(sourceStateOf(notes, false)).toBe("waiting_for_notes");
    expect(sourceStateOf(notes, true)).toBe("noted");
  });

  it("shows signed notes the plan had no room for, or that never became a document", () => {
    const notes: SourceFacts = { kind: "tell_myself", sourceId: "notes", beforeFirstQuestion: true };
    expect(sourceStateOf(notes, true, "limited_by_plan")).toBe("limited_by_plan");
    expect(sourceStateOf(notes, true, "failed")).toBe("failed");
  });
});
