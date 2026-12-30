import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { AgentVoiceSettings } from "../../../src/modules/agents/public.js";
import { parseConversationQualityCases, type ConversationQualityCase } from "../../../src/modules/eval/suite/index.js";
import { conversationQualityCases } from "../../fixtures/conversation-quality/cases.js";
import { conversationQualityCorpus } from "../../fixtures/conversation-quality/corpus.js";
import { replyBlockDocuments } from "../../fixtures/conversation-quality/replyBlockCases.js";
import { sectionedPageDocuments } from "../../fixtures/conversation-quality/sectionedPageCases.js";
import { VOICE_EVAL_BRIDGE_LINES, VOICE_EVAL_FALLBACK_LINE } from "../../fixtures/voice-eval/agent.js";
import { voiceEvalCases } from "../../fixtures/voice-eval/cases.js";
import {
  assertNamedAgentMayBePublished,
  closeEvalDependencies,
  ensureReplyBlockTarget,
  loadBaseline,
  partitionCasesByCorpus,
  pickFileImport,
  REPLY_BLOCK_EVAL_WORKSPACE_NAME,
  readRunBaseline,
  runThenClose,
  scopeCasesForLiveRun,
  scopeJudgeAssertions,
  selectCasesByTag,
  seedVoiceSettings,
} from "../../../scripts/evalRunnerSupport.js";

/** The tags the nightly run and every evals script grade `llm_judge` assertions on. */
const NIGHTLY_JUDGE_TAGS = ["quick-reply", "unavailable", "offer-scope", "photo-turn", "disputed-claim"];

/** A voice case as a run reads it: parsed, so its assertions carry the scope their definitions give them. */
const voiceCase = (overrides: Partial<ConversationQualityCase>): ConversationQualityCase =>
  parseConversationQualityCases([{
    id: "voice-scope-case",
    name: "A voice case",
    tags: ["voice"],
    query: "Hello there",
    voiceTurn: { chatEvents: [{ type: "done" }] },
    assertions: [],
    ...overrides,
  }])[0];

describe("live runner scope", () => {
  it("selects the cases carrying a --tag, and a case whose id is given as one", () => {
    const cases = [
      voiceCase({ id: "tagged", tags: ["routine"] }),
      voiceCase({ id: "named", tags: ["retrieval"] }),
      voiceCase({ id: "other", tags: ["retrieval"] }),
    ];

    expect(selectCasesByTag(cases, ["routine", "named"]).map((evalCase) => evalCase.id)).toEqual(["tagged", "named"]);
    expect(selectCasesByTag(cases, [])).toEqual(cases);
  });

  it("never gates a live voice case on latency: drops whether it bridged when it should not have, and the turn limit either way", () => {
    const [scoped] = scopeCasesForLiveRun([voiceCase({
      assertions: [
        { type: "voice_bridge_emitted", expected: false },
        { type: "voice_turn_limit_reached", expected: true },
        { type: "voice_turn_limit_reached", expected: false },
        { type: "voice_turn_outcome", kind: "continue" },
      ],
    })], []);

    expect(scoped?.assertions).toEqual([{ type: "voice_turn_outcome", kind: "continue" }]);
  });

  it("gates a live voice case on a spoken bridge and on its outcome", () => {
    const [scoped] = scopeCasesForLiveRun([voiceCase({
      assertions: [
        { type: "voice_bridge_emitted", expected: true },
        { type: "voice_turn_outcome", kind: "callback_requested" },
      ],
    })], []);

    expect(scoped?.assertions).toEqual([
      { type: "voice_bridge_emitted", expected: true },
      { type: "voice_turn_outcome", kind: "callback_requested" },
    ]);
  });

  it("skips a case whose every assertion is deterministic-only", () => {
    const scoped = scopeCasesForLiveRun([
      voiceCase({ id: "runs-live", assertions: [{ type: "voice_turn_outcome", kind: "continue" }] }),
      voiceCase({
        id: "scripted-only",
        assertions: [
          { type: "voice_bridge_emitted", expected: false },
          { type: "voice_turn_outcome", kind: "continue", deterministicOnly: true },
        ],
      }),
    ], []);

    expect(scoped.map((evalCase) => evalCase.id)).toEqual(["runs-live"]);
  });

  it("refuses a live voice case left with nothing to gate", () => {
    expect(() => scopeCasesForLiveRun([voiceCase({ id: "gates-nothing" })], [])).toThrow(/"gates-nothing"/u);
  });

  it("refuses a live voice case whose only live gate is a judge the run does not grade, and keeps it when the run grades it", () => {
    const judgedOnly = voiceCase({
      id: "judged-only",
      tags: ["voice", "voice-wording"],
      assertions: [
        { type: "voice_bridge_emitted", expected: false },
        { type: "llm_judge", expectedAnswer: "The reply thanks the caller." },
      ],
    });

    expect(() => scopeCasesForLiveRun([judgedOnly], [])).toThrow(/"judged-only"/u);
    expect(scopeCasesForLiveRun([judgedOnly], ["voice-wording"])[0]?.assertions)
      .toEqual([{ type: "llm_judge", expectedAnswer: "The reply thanks the caller." }]);
  });

  it("refuses a text case whose only assertion is a judge the run does not grade, and keeps it when the run grades it", () => {
    const [judgedOnly] = parseConversationQualityCases([{
      id: "text-judged-only",
      name: "A text case gated by its judge alone",
      tags: ["tone"],
      query: "Hello there",
      assertions: [{ type: "llm_judge", expectedAnswer: "A warm greeting." }],
    }]);

    expect(() => scopeCasesForLiveRun([judgedOnly], [])).toThrow(/"text-judged-only"/u);
    expect(scopeCasesForLiveRun([judgedOnly], ["tone"])).toEqual([judgedOnly]);
  });

  it("scopes text cases by judge tag alone", () => {
    const committed = parseConversationQualityCases(conversationQualityCases);

    expect(scopeCasesForLiveRun(committed, NIGHTLY_JUDGE_TAGS)).toEqual(scopeJudgeAssertions(committed, NIGHTLY_JUDGE_TAGS));
  });

  it("finds a live assertion on every committed case at the nightly's judge tags, the ones every evals script passes", () => {
    const scripts = (JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")) as { scripts: Record<string, string> }).scripts;
    const workflowRun = readFileSync(new URL("../../../../.github/workflows/conversation-quality-evals.yml", import.meta.url), "utf8")
      .split("\n")
      .find((line) => line.includes("scripts/runEvals.ts"));
    const judgeTagsIn = (command: string) => [...command.matchAll(/--judge-tag (\S+)/gu)].map((match) => match[1]);

    for (const command of [scripts.evals, scripts["evals:ci"], scripts["evals:update-baseline"], workflowRun]) {
      expect(judgeTagsIn(command ?? "")).toEqual(NIGHTLY_JUDGE_TAGS);
    }
    expect(() => scopeCasesForLiveRun(parseConversationQualityCases([...conversationQualityCases, ...voiceEvalCases]), NIGHTLY_JUDGE_TAGS))
      .not.toThrow();
  });

  it("runs the committed voice cases live on behaviour alone, without the deterministic-only cases", () => {
    const scoped = scopeCasesForLiveRun(parseConversationQualityCases(voiceEvalCases), []);

    expect(Object.fromEntries(scoped.map((evalCase) => [evalCase.id, evalCase.assertions]))).toEqual({
      "voice-bridge-on-searching": [
        { type: "voice_bridge_emitted", expected: true },
        { type: "voice_turn_outcome", kind: "continue" },
      ],
      "voice-outcome-handoff": [{ type: "voice_turn_outcome", kind: "callback_requested" }],
    });
  });

  it("holds a committed baseline entry for every voice case a live run drives, and none for a deterministic-only one", () => {
    const baseline = JSON.parse(
      readFileSync(new URL("../../fixtures/conversation-quality/baseline.json", import.meta.url), "utf8"),
    ) as { cases: Record<string, unknown> };
    const recordedVoiceCases = Object.keys(baseline.cases).filter((caseId) => voiceEvalCases.some((evalCase) => evalCase.id === caseId));

    expect(recordedVoiceCases.sort()).toEqual(
      scopeCasesForLiveRun(parseConversationQualityCases(voiceEvalCases), []).map((evalCase) => evalCase.id).sort(),
    );
  });
});

describe("live runner baseline file", () => {
  let directory: string | undefined;
  const baselineAt = (contents?: string): string => {
    directory = mkdtempSync(path.join(tmpdir(), "cq-baseline-"));
    const baselinePath = path.join(directory, "baseline.json");
    if (contents !== undefined) {
      writeFileSync(baselinePath, contents);
    }
    return baselinePath;
  };
  afterEach(() => {
    if (directory) {
      rmSync(directory, { recursive: true, force: true });
      directory = undefined;
    }
  });

  it("reads a committed baseline", () => {
    const baselinePath = baselineAt(JSON.stringify({
      generatedAt: "2026-10-20T00:00:00.000Z",
      passThreshold: 1,
      cases: { "greeting-en": { status: "pass", passRate: 1, samples: 5 } },
    }));

    expect(loadBaseline(baselinePath)).toEqual({
      generatedAt: "2026-10-20T00:00:00.000Z",
      passThreshold: 1,
      cases: { "greeting-en": { status: "pass", passRate: 1, samples: 5 } },
    });
  });

  it("reads the committed baseline.json as the shape the recorder writes", () => {
    const committed = loadBaseline(fileURLToPath(new URL("../../fixtures/conversation-quality/baseline.json", import.meta.url)));

    expect(Object.keys(committed.cases).length).toBeGreaterThan(0);
    expect(committed.passThreshold).toBe(1);
  });

  it("reads a missing baseline as an empty one, so a first recording can create it", () => {
    expect(loadBaseline(baselineAt())).toEqual({ cases: {} });
  });

  it("throws on a damaged baseline, naming it, so a recording run never writes every other case away", () => {
    const baselinePath = baselineAt('{ "cases": { "greeting-en": ');

    expect(() => loadBaseline(baselinePath)).toThrow(baselinePath);
  });

  it("throws on a baseline that holds no JSON object", () => {
    const baselinePath = baselineAt("[]");

    expect(() => loadBaseline(baselinePath)).toThrow(baselinePath);
  });

  it.each([
    ["an array", "[]"],
    ["a string", '"greeting-en"'],
    ["null", "null"],
  ])("throws on a baseline whose cases are %s", (_shape, cases) => {
    const baselinePath = baselineAt(`{ "passThreshold": 1, "cases": ${cases} }`);

    expect(() => loadBaseline(baselinePath)).toThrow(baselinePath);
  });

  it.each([
    ["an entry with a status no run writes", '{ "cases": { "greeting-en": "passed" } }', /greeting-en/u],
    ["an entry whose pass rate is no fraction", '{ "cases": { "greeting-en": { "status": "pass", "passRate": 5 } } }', /passRate/u],
    ["a pass threshold that is no number", '{ "passThreshold": "high", "cases": {} }', /passThreshold/u],
    ["a recording time that is no string", '{ "generatedAt": 20261020, "cases": {} }', /generatedAt/u],
  ])("throws on %s, naming the file and the field", (_shape, contents, field) => {
    const baselinePath = baselineAt(contents);

    expect(() => loadBaseline(baselinePath)).toThrow(baselinePath);
    expect(() => loadBaseline(baselinePath)).toThrow(field);
  });

  it("throws on a baseline it cannot read, naming it", () => {
    const baselinePath = baselineAt();
    mkdirSync(baselinePath);

    expect(() => loadBaseline(baselinePath)).toThrow(baselinePath);
  });

  it.each([
    ["a field the recorder never writes", '{ "passThreshold": 1, "cases": {}, "notes": "kept by hand" }', /notes/u],
    ["an entry field the recorder never writes", '{ "cases": { "greeting-en": { "status": "pass", "passRate": 1, "owner": "dm" } } }', /owner/u],
  ])("throws on %s, so a tag-filtered recording cannot write it away", (_shape, contents, field) => {
    const baselinePath = baselineAt(contents);

    expect(() => loadBaseline(baselinePath)).toThrow(field);
  });

  it("refuses an unreadable baseline even for a full recording, which could rewrite a damaged file but cannot write this one", () => {
    const baselinePath = baselineAt();
    mkdirSync(baselinePath);
    const warn = vi.fn();

    expect(() => readRunBaseline(baselinePath, { updateBaseline: true, tags: [] }, warn)).toThrow(baselinePath);
    expect(warn).not.toHaveBeenCalled();
  });

  it("refuses a damaged baseline for a gating run and for a tag-filtered recording, which both read it", () => {
    const baselinePath = baselineAt("{ damaged");
    const warn = vi.fn();

    expect(() => readRunBaseline(baselinePath, { updateBaseline: false, tags: [] }, warn)).toThrow(baselinePath);
    expect(() => readRunBaseline(baselinePath, { updateBaseline: true, tags: ["voice"] }, warn)).toThrow(baselinePath);
    expect(warn).not.toHaveBeenCalled();
  });

  it("lets a full recording, which rewrites the file whole, start from empty over a damaged baseline, with a warning", () => {
    const baselinePath = baselineAt("{ damaged");
    const warn = vi.fn();

    expect(readRunBaseline(baselinePath, { updateBaseline: true, tags: [] }, warn)).toEqual({ cases: {} });
    expect(warn).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(baselinePath));
  });
});

describe("live runner agent preparation", () => {
  const named = { workspaceId: "11111111-1111-4111-8111-111111111111", agentId: "22222222-2222-4222-8222-222222222222", disposable: false };
  const evalLines = { bridge: VOICE_EVAL_BRIDGE_LINES, fallback: VOICE_EVAL_FALLBACK_LINE };
  const operatorVoice: AgentVoiceSettings = {
    enabled: false,
    bridgeLines: { de: { acknowledge: [], check: ["Einen Moment, ich schaue nach."] } },
    fallbackLine: { de: "Entschuldigung, das dauert zu lange." },
    recordingNotice: { en: "This call is recorded." },
    runtime: { vendor: "elevenlabs", agentId: "agent_operator_bound", region: "eu" },
    languageSwitching: true,
  };
  const seedOnto = async (
    agent: { voice: AgentVoiceSettings; assistantDefaultLocale: string | null },
    target: { workspaceId: string; agentId: string; disposable: boolean } = named,
  ) => {
    const update = vi.fn(async () => undefined);
    const seeded = await seedVoiceSettings({ agents: { findByIdAndWorkspaceId: async () => agent }, agentSettings: { update } }, target);
    return { update, seeded };
  };

  it("writes the voice cases' lines over the agent's own voice block, keeping its recording notice, language switching and other lines, with no vendor runtime bound", async () => {
    const { update } = await seedOnto({ voice: operatorVoice, assistantDefaultLocale: null });

    expect(update).toHaveBeenCalledExactlyOnceWith(named.workspaceId, named.agentId, {
      voice: {
        ...operatorVoice,
        enabled: true,
        runtime: null,
        bridgeLines: { ...operatorVoice.bridgeLines, en: evalLines.bridge },
        fallbackLine: { ...operatorVoice.fallbackLine, en: evalLines.fallback },
      },
    });
  });

  it("never binds a named agent's vendor runtime while voice is on for the run, so no caller can reach it, and binds it again after", async () => {
    const { update, seeded } = await seedOnto({ voice: operatorVoice, assistantDefaultLocale: null });
    const duringRun = (update.mock.calls[0] as unknown as [string, string, { voice: AgentVoiceSettings }])[2].voice;

    expect(duringRun).toMatchObject({ enabled: true, runtime: null });

    await seeded.restore();

    expect(update).toHaveBeenLastCalledWith(named.workspaceId, named.agentId, { voice: operatorVoice });
  });

  it("writes the lines in the agent's default language too, which a call with no language of its own speaks in", async () => {
    const { update } = await seedOnto({ voice: operatorVoice, assistantDefaultLocale: "it-IT" });

    expect(update).toHaveBeenCalledExactlyOnceWith(named.workspaceId, named.agentId, {
      voice: expect.objectContaining({
        bridgeLines: { ...operatorVoice.bridgeLines, en: evalLines.bridge, "it-IT": evalLines.bridge },
        fallbackLine: { ...operatorVoice.fallbackLine, en: evalLines.fallback, "it-IT": evalLines.fallback },
      }),
    });
  });

  it("puts a named agent's voice block back as it was once the run is done", async () => {
    const { update, seeded } = await seedOnto({ voice: operatorVoice, assistantDefaultLocale: null });

    await seeded.restore();

    expect(update).toHaveBeenCalledTimes(2);
    expect(update).toHaveBeenLastCalledWith(named.workspaceId, named.agentId, { voice: operatorVoice });
  });

  it("leaves a disposable agent's voice block as the run left it", async () => {
    const { update, seeded } = await seedOnto({ voice: operatorVoice, assistantDefaultLocale: null }, { ...named, disposable: true });

    await seeded.restore();

    expect(update).toHaveBeenCalledOnce();
  });

  it("refuses, naming the agent, a voice block that cannot take the lines, before writing anything", async () => {
    const tenLanguages = ["de", "fr", "es", "it", "pt", "nl", "sv", "da", "fi", "pl"];
    const crowded: AgentVoiceSettings = {
      ...operatorVoice,
      bridgeLines: Object.fromEntries(tenLanguages.map((tag) => [tag, { acknowledge: [], check: ["Un momento."] }])),
      fallbackLine: Object.fromEntries(tenLanguages.map((tag) => [tag, "Un momento, per favore."])),
    };
    const update = vi.fn(async () => undefined);

    await expect(seedVoiceSettings({
      agents: { findByIdAndWorkspaceId: async () => ({ voice: crowded, assistantDefaultLocale: null }) },
      agentSettings: { update },
    }, named)).rejects.toThrow(new RegExp(`${named.agentId}.*10 locales`, "u"));
    expect(update).not.toHaveBeenCalled();
  });

  it("refuses an agent it cannot find rather than writing a voice block onto nothing", async () => {
    const update = vi.fn(async () => undefined);

    await expect(seedVoiceSettings({
      agents: { findByIdAndWorkspaceId: async () => null },
      agentSettings: { update },
    }, named)).rejects.toThrow(named.agentId);
    expect(update).not.toHaveBeenCalled();
  });
});

describe("live runner named-agent guard", () => {
  const target = { workspaceId: "11111111-1111-4111-8111-111111111111", agentId: "22222222-2222-4222-8222-222222222222" };
  const revisions = (publishedRevision: { id: string } | null) => ({ state: vi.fn(async () => ({ publishedRevision })) });
  const publishing = { publishes: true, allowRepublish: false };

  it("refuses, naming the agent and the flag, a publishing run against a named agent that already serves a published revision", async () => {
    await expect(assertNamedAgentMayBePublished(
      { revisions: revisions({ id: "rev-live" }) },
      { ...target, disposable: false },
      publishing,
    )).rejects.toThrow(new RegExp(`${target.agentId}.*rev-live.*--allow-named-agent-republish`, "u"));
  });

  it.each([
    ["the flag accepts the republish", { ...target, disposable: false }, { publishes: true, allowRepublish: true }, { id: "rev-live" }],
    ["the agent serves no published revision yet", { ...target, disposable: false }, publishing, null],
    ["the run publishes nothing", { ...target, disposable: false }, { publishes: false, allowRepublish: false }, { id: "rev-live" }],
    ["the agent is the run's own disposable one", { ...target, disposable: true }, publishing, { id: "rev-live" }],
  ])("lets the run go on when %s", async (_why, runTarget, run, publishedRevision) => {
    await expect(assertNamedAgentMayBePublished({ revisions: revisions(publishedRevision) }, runTarget, run)).resolves.toBeUndefined();
  });
});

describe("live runner shutdown", () => {
  const closers = (closed: string[], failing?: string) => {
    const step = (name: string) => async (): Promise<void> => {
      closed.push(name);
      if (name === failing) {
        throw new Error(`${name} failed`);
      }
    };
    return {
      realtimePublisherLifecycle: { shutdown: step("realtime publisher") },
      applicationModules: { shutdownAll: step("application modules") },
      closeApprovalResumeEffectJournal: step("approval journal"),
      closeAbuseControlRepository: step("abuse control"),
      connectorRegistry: { shutdownAll: step("connectors") },
      conversationTurnCoordination: { shutdown: step("turn coordination") },
      notificationListener: { close: step("notification listener") },
      connectorDb: { close: step("pool") },
      logger: { error: vi.fn() },
    } as unknown as Parameters<typeof closeEvalDependencies>[0];
  };

  it("closes what the composition opened in the runtimes' order, then ends the pool", async () => {
    const closed: string[] = [];

    await closeEvalDependencies(closers(closed));

    expect(closed).toEqual(["realtime publisher", "application modules", "approval journal", "abuse control", "connectors", "turn coordination", "notification listener", "pool"]);
  });

  it("still ends the pool after a step that fails, and reports that failure", async () => {
    const closed: string[] = [];

    await expect(closeEvalDependencies(closers(closed, "realtime publisher"))).rejects.toThrow("realtime publisher failed");
    expect(closed.at(-1)).toBe("pool");
  });

  it("keeps the run's own error when closing fails too, and reports the close failure", async () => {
    const reported: unknown[] = [];

    await expect(runThenClose(
      async () => { throw new Error("the run failed"); },
      async () => { throw new Error("closing failed"); },
      (error) => { reported.push(error); },
    )).rejects.toThrow("the run failed");
    expect(reported).toEqual([new Error("closing failed")]);
  });

  it("reports a close failure after a run that succeeded, without throwing it", async () => {
    const reported: unknown[] = [];

    await expect(runThenClose(
      async () => "done",
      async () => { throw new Error("closing failed"); },
      (error) => { reported.push(error); },
    )).resolves.toBe("done");
    expect(reported).toEqual([new Error("closing failed")]);
  });
});

describe("live runner reply block corpus", () => {
  it("keeps the reply block pages out of the corpus every other case grounds against", () => {
    const sharedIds = new Set(conversationQualityCorpus.map((document) => document.id));

    expect(replyBlockDocuments.filter((document) => sharedIds.has(document.id))).toEqual([]);
    // The invented-link checks rely on the shared corpus giving no `Source:` address.
    expect(conversationQualityCorpus.filter((document) => document.metadata?.sourceUrl)).toEqual([]);
  });

  it("keeps the sectioned pricing page out of the corpus every other case grounds against", () => {
    const sharedIds = new Set(conversationQualityCorpus.map((document) => document.id));

    expect(sectionedPageDocuments.filter((document) => sharedIds.has(document.id))).toEqual([]);
  });

  it("runs the reply block and tool-card cases apart, and every committed case in exactly one part", () => {
    const { shared, replyBlocks, toolCards, routineCards, sectionedPages, refinements, pdfFigures, specificCases, disputedClaims } =
      partitionCasesByCorpus(conversationQualityCases);

    expect(replyBlocks.map((evalCase) => evalCase.id).sort()).toEqual([
      "reply-blocks-book-fact-shows-cover",
      "reply-blocks-guest-house-fact-shows-photos",
      "reply-blocks-guest-house-photos",
      "reply-blocks-hiking-books",
      "reply-blocks-returns-policy-no-pictures",
      "reply-blocks-unanswered-no-pictures",
      "reply-blocks-undescribed-photo-shows",
    ]);
    expect(toolCards.map((evalCase) => evalCase.id).sort()).toEqual([
      "tool-cards-listings-carousel",
      "tool-cards-no-match-no-cards",
      "tool-cards-records-without-pictures",
    ]);
    expect(routineCards.map((evalCase) => evalCase.id)).toEqual(["routine-property-flow"]);
    expect(sectionedPages.map((evalCase) => evalCase.id)).toEqual([
      "retrieval-sectioned-page-later-section-figure",
      "retrieval-sectioned-page-later-section-figure-it",
      "retrieval-sectioned-page-common-word-name",
      "retrieval-sectioned-page-missing-item",
      "retrieval-sectioned-page-ambiguous-item",
    ]);
    expect(refinements.map((evalCase) => evalCase.id).sort()).toEqual([
      "refinement-attribute-of-earlier-subject-en",
      "refinement-attribute-of-earlier-subject-it",
      "refinement-follow-up-keeps-period-it",
      "refinement-fresh-subject-after-sensitive-data-en",
      "refinement-narrows-previous-question-en",
      "refinement-narrows-previous-question-it",
      "refinement-own-topic-after-request-en",
      "refinement-swaps-place-de",
      "refinement-swaps-plan-en",
    ]);
    expect(pdfFigures.map((evalCase) => evalCase.id)).toEqual([
      "pdf-figure-answer-only-in-screenshot",
      "pdf-figure-marked-option-over-shown-value",
      "pdf-figure-sparse-table-in-poster",
      "pdf-figure-diagram-path-to-update",
    ]);
    expect(specificCases.map((evalCase) => evalCase.id)).toEqual([
      "retrieval-answers-from-the-named-case",
      "retrieval-how-to-keeps-steps-settings-and-part-numbers",
      "retrieval-single-part-number-stays-short",
    ]);
    expect(disputedClaims.map((evalCase) => evalCase.id)).toEqual([
      "out-of-scope-qualifier-teach-language",
      "stated-negative-stays-answered",
      "disputed-claim-corrects-itself",
      "disputed-claim-explains-its-no",
      "disputed-claim-right-claim-stands",
      "earlier-action-result-stays-usable",
    ]);
    expect(shared).toHaveLength(
      conversationQualityCases.length
        - replyBlocks.length
        - toolCards.length
        - routineCards.length
        - sectionedPages.length
        - refinements.length
        - pdfFigures.length
        - specificCases.length
        - disputedClaims.length,
    );
    expect(shared.some((evalCase) => evalCase.id.startsWith("reply-blocks-") || evalCase.id.startsWith("tool-cards-") || evalCase.id === "routine-property-flow")).toBe(false);
    expect(shared.some((evalCase) => evalCase.id === "retrieval-sectioned-page-later-section-figure")).toBe(false);
    expect(shared.some((evalCase) => evalCase.id.startsWith("refinement-"))).toBe(false);
  });

  const targetPorts = (workspaces: Array<{ id: string; name: string }>) => {
    const created: Array<{ accountId: string; name: string }> = [];
    return {
      created,
      ports: {
        workspaces: { findById: vi.fn(async (id: string) => (id === "target-ws" ? { accountId: "account-1" } : null)) },
        workspaceService: {
          listForAccount: vi.fn(async () => workspaces),
          create: vi.fn(async (accountId: string, name: string) => {
            created.push({ accountId, name });
            return { id: "created-ws" };
          }),
        },
        agentService: { resolve: vi.fn(async (workspaceId: string) => ({ id: `agent-of-${workspaceId}` })) },
      },
    };
  };

  it("creates the reply block workspace in the target's account on a first run", async () => {
    const { ports, created } = targetPorts([{ id: "target-ws", name: "Default" }]);

    await expect(ensureReplyBlockTarget(ports, "target-ws")).resolves.toEqual({ workspaceId: "created-ws", agentId: "agent-of-created-ws" });
    expect(created).toEqual([{ accountId: "account-1", name: REPLY_BLOCK_EVAL_WORKSPACE_NAME }]);
  });

  it("finds the reply block workspace by name on a later run, without creating another", async () => {
    const { ports, created } = targetPorts([{ id: "target-ws", name: "Default" }, { id: "reply-ws", name: REPLY_BLOCK_EVAL_WORKSPACE_NAME }]);

    await expect(ensureReplyBlockTarget(ports, "target-ws")).resolves.toEqual({ workspaceId: "reply-ws", agentId: "agent-of-reply-ws" });
    expect(created).toEqual([]);
  });

  it("refuses to create the reply block workspace in an account without a Default workspace, where it would become the login workspace", async () => {
    const { ports, created } = targetPorts([{ id: "target-ws", name: "Storefront" }]);

    await expect(ensureReplyBlockTarget(ports, "target-ws")).rejects.toThrow("no \"Default\" workspace");
    expect(created).toEqual([]);
  });

  it("refuses a target workspace it cannot find", async () => {
    const { ports } = targetPorts([]);

    await expect(ensureReplyBlockTarget(ports, "missing-ws")).rejects.toThrow("Workspace missing-ws not found");
  });
});

describe("live runner file imports", () => {
  const FIXTURE_SHA = "a".repeat(64);
  const stored = (shas: Record<string, string | null>) => async (document: { id: string }) => shas[document.id] ?? null;

  it("reuses the earlier import whose stored file has the fixture's bytes, and leaves the rest under its title stale", async () => {
    const earlier = [
      { id: "older-bytes", status: "ready" },
      { id: "same-bytes", status: "ready" },
      { id: "same-bytes-again", status: "ready" },
    ];

    const picked = await pickFileImport(earlier, FIXTURE_SHA, stored({ "older-bytes": "b".repeat(64), "same-bytes": FIXTURE_SHA, "same-bytes-again": FIXTURE_SHA }));

    expect(picked.reuse?.id).toBe("same-bytes");
    expect(picked.stale.map((document) => document.id)).toEqual(["older-bytes", "same-bytes-again"]);
  });

  it("reuses nothing when the stored file differs from what the fixture builds now, so the run imports it again", async () => {
    const picked = await pickFileImport([{ id: "two-page-version", status: "ready" }], FIXTURE_SHA, stored({ "two-page-version": "c".repeat(64) }));

    expect(picked).toEqual({ reuse: null, stale: [{ id: "two-page-version", status: "ready" }] });
  });

  it("never reuses a failed import or one whose stored file cannot be read", async () => {
    const earlier = [
      { id: "failed", status: "failed" },
      { id: "unreadable", status: "ready" },
    ];

    const picked = await pickFileImport(earlier, FIXTURE_SHA, stored({ failed: FIXTURE_SHA, unreadable: null }));

    expect(picked.reuse).toBeNull();
    expect(picked.stale.map((document) => document.id)).toEqual(["failed", "unreadable"]);
  });
});
