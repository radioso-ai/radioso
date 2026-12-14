/**
 * Headless runner for the committed conversation-quality suite.
 *
 *   pnpm run evals                     # deterministic layer, diff against baseline
 *   pnpm run evals -- --update-baseline # re-record baseline.json
 *   pnpm run evals -- --tag routine     # only cases carrying a tag, or with that id (repeatable)
 *   pnpm run evals -- --tag quick-reply --judge-tag quick-reply
 *                                       # also grade llm_judge assertions on cases with that tag
 *
 * It assembles the real application stack (buildDependencies), seeds the fixture corpus,
 * directives, and routines onto a target agent, drives each live case through the composed
 * WorkbenchReplayRunner and each `review` case through ChatService.review() on the published
 * agent, scores the observed output, and exits non-zero if any case regressed relative to
 * backend/tests/fixtures/conversation-quality/baseline.json.
 *
 * REQUIREMENTS (this is a live path, not a unit test):
 *   - DATABASE_URL to a Postgres with pgvector, migrated.
 *   - Provider credentials (LLM_PROVIDER + OPENAI_API_KEY / Claude equivalent) for real
 *     model output — the whole point is a genuine quality signal.
 *   - A running document worker (or run this against the dev stack) so ingested corpus
 *     documents get chunked + embedded before retrieval.
 *   - Optionally RADIOSO_EVAL_WORKSPACE_ID / RADIOSO_EVAL_AGENT_ID (or --workspace/--agent)
 *     naming an agent to seed; otherwise the run registers a disposable one. A named agent gets
 *     the corpus ingested into its workspace and the seeded directives and routines on its draft,
 *     and is published when the run includes review or voice cases. A run that would publish over
 *     a named agent's live revision is refused unless --allow-named-agent-republish is passed.
 *     The reply block cases run in a workspace of their own beside the target, in its account,
 *     seeded with their pages alone (`ensureReplyBlockTarget`); the sectioned page cases do too.
 *   - A non-production NODE_ENV when the run includes review cases: publishing needs the skills
 *     the seeded routines dispatch, which the runner adds as webhook skills on a loopback
 *     destination for the length of the publication only.
 *
 * The runner scores the deterministic layer and drops `llm_judge` assertions, except on cases
 * carrying a tag named with `--judge-tag` (repeatable): those are graded by the eval layer's
 * LLM judge on the cheapest text model the configuration resolves, the rerank tier, unless
 * `--judge-model` names another. Judging is opt-in per tag because each graded assertion is
 * one more model call per sample, and an ungated judge would make every nightly case pay it.
 */
// First: Zod 4 gives `.openapi()` only to schemas built after this runs.
import "../src/app/http/openapi/zodOpenApiExtension.js";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { getEnv, type Env } from "../src/app/config/env.js";
import { buildLlmRegistry } from "../src/app/server/builders/integrations.js";
import { buildDependencies } from "../src/app/server/dependencies.js";
import { runMigrations } from "../src/db/runMigrations.js";
import { createLogger } from "../src/shared/observability/logger.js";
import { projectInternalAgentConfig } from "../src/modules/agents/public.js";
import { ChatGatewayLlmJudge } from "../src/modules/eval/composition.js";
import { resolveLlmConfig } from "../src/shared/infra/llm/providerConfig.js";
import {
  buildBaselineFile,
  diffAgainstBaseline,
  formatReport,
  hasBaselineGateFailures,
  isBaselineInitialized,
  mergeBaselineFile,
  parseConversationQualityCases,
  runConversationQualitySuiteSampled,
  summarizeRun,
  type BaselineFile,
  type ConversationQualityCase,
} from "../src/modules/eval/suite/index.js";
import { conversationQualityCases } from "../tests/fixtures/conversation-quality/cases.js";
import { conversationQualityCorpus, type ConversationQualityDocument } from "../tests/fixtures/conversation-quality/corpus.js";
import { conversationQualityDirectives } from "../tests/fixtures/conversation-quality/directives.js";
import { replyBlockDocuments } from "../tests/fixtures/conversation-quality/replyBlockCases.js";
import { refinementDocuments } from "../tests/fixtures/conversation-quality/refinementCases.js";
import { specificCaseDocuments } from "../tests/fixtures/conversation-quality/specificCaseCases.js";
import { disputedClaimDocuments } from "../tests/fixtures/conversation-quality/disputedClaimCases.js";
import { conversationQualityRoutines } from "../tests/fixtures/conversation-quality/routines.js";
import { pdfFigureDocuments, type ConversationQualityFileDocument } from "../tests/fixtures/conversation-quality/pdfFigureCases.js";
import { sectionedPageDocuments } from "../tests/fixtures/conversation-quality/sectionedPageCases.js";
import { VOICE_EVAL_FALLBACK_LINE } from "../tests/fixtures/voice-eval/agent.js";
import { voiceEvalCases } from "../tests/fixtures/voice-eval/cases.js";
import { voiceEvalRoutines } from "../tests/fixtures/voice-eval/routines.js";
import { createReviewTurnRunnerPort, createVoiceTurnRunnerPort, createWorkbenchReplayRunnerPort } from "./evalRunnerAdapter.js";
import {
  assertNamedAgentMayBePublished,
  closeEvalDependencies,
  ensureReplyBlockTarget,
  needsPublishedAgent,
  partitionCasesByCorpus,
  PDF_FIGURE_EVAL_WORKSPACE_NAME,
  pickFileImport,
  needsVoiceSettings,
  readRunBaseline,
  registerDisposableAgent,
  runThenClose,
  scopeCasesForLiveRun,
  selectCasesByTag,
  seededRoutineSkillNames,
  seedReplyBlockImages,
  seedVoiceSettings,
  REFINEMENT_EVAL_WORKSPACE_NAME,
  SPECIFIC_CASE_EVAL_WORKSPACE_NAME,
  DISPUTED_CLAIM_EVAL_WORKSPACE_NAME,
  ROUTINE_CARD_EVAL_WORKSPACE_NAME,
  SECTIONED_PAGE_EVAL_WORKSPACE_NAME,
  TOOL_CARD_EVAL_WORKSPACE_NAME,
} from "./evalRunnerSupport.js";
import { seedRoutineCardAgent, seedToolCardAgent, toolCardStubModule } from "./evalToolCards.js";
import { failedIngestError, failedJobCodeReader } from "../tests/support/documentIngestQuota.js";
import { formatFinishedBeforeStop, runPartsKeepingFinished } from "./evalPartsRun.js";
import { evalInfrastructureFailureOf, reportEvalInfrastructureFailure } from "../tests/support/evalInfrastructureFailure.js";

const BASELINE_PATH = fileURLToPath(
  new URL("../tests/fixtures/conversation-quality/baseline.json", import.meta.url),
);

interface Flags {
  updateBaseline: boolean;
  judge: boolean;
  judgeTags: string[];
  judgeModel?: string;
  tags: string[];
  workspaceId: string;
  agentId: string;
  samples: number;
  passThreshold: number;
  migrate: boolean;
  allowNamedAgentRepublish: boolean;
}

const parseFlags = (argv: string[]): Flags => {
  const flags: Flags = {
    updateBaseline: false,
    judge: false,
    judgeTags: [],
    tags: [],
    workspaceId: process.env.RADIOSO_EVAL_WORKSPACE_ID ?? "",
    agentId: process.env.RADIOSO_EVAL_AGENT_ID ?? "",
    samples: 1,
    passThreshold: 1,
    migrate: false,
    allowNamedAgentRepublish: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--update-baseline") flags.updateBaseline = true;
    else if (arg === "--judge") flags.judge = true;
    else if (arg === "--migrate") flags.migrate = true;
    else if (arg === "--allow-named-agent-republish") flags.allowNamedAgentRepublish = true;
    else if (arg === "--tag") flags.tags.push(argv[++index] ?? "");
    else if (arg === "--judge-tag") flags.judgeTags.push(argv[++index] ?? "");
    else if (arg === "--judge-model") flags.judgeModel = argv[++index] || undefined;
    else if (arg === "--workspace") flags.workspaceId = argv[++index] ?? "";
    else if (arg === "--agent") flags.agentId = argv[++index] ?? "";
    else if (arg === "--samples") flags.samples = Math.max(1, Number.parseInt(argv[++index] ?? "1", 10) || 1);
    else if (arg === "--pass-threshold") flags.passThreshold = Math.min(1, Math.max(0, Number.parseFloat(argv[++index] ?? "1") || 1));
  }
  return flags;
};

/**
 * Resolves the workspace + agent to seed and run against. An explicit --workspace/--agent
 * (or RADIOSO_EVAL_* env) targets a specific disposable agent; otherwise a throwaway
 * account is registered so a fresh CI database is a one-liner. The agent is materialized
 * lazily via resolve().
 */
const ensureTarget = async (
  deps: Deps,
  flags: Flags,
): Promise<{ workspaceId: string; agentId: string; disposable: boolean }> => {
  if (flags.workspaceId && flags.agentId) {
    return { workspaceId: flags.workspaceId, agentId: flags.agentId, disposable: false };
  }
  const target = await registerDisposableAgent(deps);
  console.log(`Bootstrapped disposable workspace ${target.workspaceId} / agent ${target.agentId}`);
  return { ...target, disposable: true };
};

/**
 * The eval layer's LLM judge on the cheapest text model the configuration resolves: the
 * rerank tier's provider and model, unless `judgeModel` names another on that provider.
 */
const createSuiteJudge = (env: Env, judgeModel: string | undefined): { judge: ChatGatewayLlmJudge; model: string } => {
  const { rerank } = resolveLlmConfig(env);
  const model = judgeModel ?? rerank.model;
  const registry = buildLlmRegistry(
    { ...env, LLM_CHAT_PROVIDER: rerank.provider, LLM_CHAT_MODEL: model },
    createLogger("silent"),
  );
  return { judge: new ChatGatewayLlmJudge(registry.createChatGateway()), model };
};


/**
 * Remap the fixture's stable document/routine ids to the ids the live stack assigned when
 * we seeded them, so id-based assertions match regardless of how ingestion/publish mint
 * ids. Both maps are built from the seed step's return values.
 */
const remapIds = (
  cases: ConversationQualityCase[],
  documentIds: Map<string, string>,
  routineIds: Map<string, string>,
): ConversationQualityCase[] =>
  cases.map((evalCase) => ({
    ...evalCase,
    routineStartState: evalCase.routineStartState
      ? {
          ...evalCase.routineStartState,
          routineId: routineIds.get(evalCase.routineStartState.routineId) ?? evalCase.routineStartState.routineId,
        }
      : evalCase.routineStartState,
    assertions: evalCase.assertions.map((assertion) => {
      if ("documentId" in assertion && documentIds.has(assertion.documentId)) {
        return { ...assertion, documentId: documentIds.get(assertion.documentId)! };
      }
      if ("documentIds" in assertion) {
        return { ...assertion, documentIds: assertion.documentIds.map((id) => documentIds.get(id) ?? id) };
      }
      if ("routineId" in assertion && routineIds.has(assertion.routineId)) {
        return { ...assertion, routineId: routineIds.get(assertion.routineId)! };
      }
      return assertion;
    }),
  }));

type Deps = ReturnType<typeof buildDependencies>;

/**
 * Ingests fixture documents into a workspace and returns the fixture-id → live-id map. An
 * unchanged page that is already there comes back under its existing id.
 */
const ingestDocuments = async (
  deps: Deps,
  workspaceId: string,
  documents: readonly ConversationQualityDocument[],
): Promise<Map<string, string>> => {
  const documentIds = new Map<string, string>();
  for (const document of documents) {
    try {
      const result = await deps.documentIngestionService.ingest({
        workspaceId,
        title: document.title,
        content: document.content,
        ...(document.metadata ? { metadata: document.metadata } : {}),
        externalDocumentId: document.id,
      });
      documentIds.set(document.id, result.documentId);
    } catch (error) {
      console.warn(`  seed: document "${document.title}" skipped — ${(error as Error).message}`);
    }
  }
  return documentIds;
};

/** The sha256 of the file an uploaded document stored, or null when it has none or it cannot be read. */
const storedFileSha256 = async (deps: Deps, workspaceId: string, documentId: string): Promise<string | null> => {
  const document = await deps.documentRepository.findByIdAndWorkspaceId(documentId, workspaceId);
  if (!document?.sourceStorageBucket || !document.sourceStorageObject) return null;
  const bytes = await deps.documentStorage.read({
    bucket: document.sourceStorageBucket,
    objectPath: document.sourceStorageObject,
    generation: document.sourceStorageGeneration ?? null,
  }).catch(() => null);
  return bytes ? createHash("sha256").update(bytes).digest("hex") : null;
};

/**
 * Imports fixture files into a workspace as an operator's upload does (`DocumentImportService`),
 * so the document worker processes them with every stage a PDF gets. A repeat run reuses the
 * workspace's earlier import of a file when it stored the bytes the fixture builds now, rather
 * than reading the pages with the model again (`pickFileImport`); any other import under the
 * fixture's title is removed first.
 */
const importFileDocuments = async (
  deps: Deps,
  workspaceId: string,
  files: readonly ConversationQualityFileDocument[],
): Promise<Map<string, string>> => {
  const documentIds = new Map<string, string>();
  const existing = (await deps.documentIngestionService.listForWorkspace(workspaceId, { limit: 100 })).documents;
  for (const file of files) {
    const buffer = await file.build();
    const { reuse, stale } = await pickFileImport(
      existing.filter((document) => document.title === file.title),
      createHash("sha256").update(buffer).digest("hex"),
      (document) => storedFileSha256(deps, workspaceId, document.id),
    );
    for (const document of stale) {
      console.log(`  seed: removing the earlier import of "${file.title}" (${document.id}), which is not what the fixture builds now`);
      await deps.documentDeletionService.delete({ workspaceId, documentId: document.id });
    }
    if (reuse) {
      documentIds.set(file.id, reuse.id);
      continue;
    }
    const result = await deps.documentImportService.importDocument({
      workspaceId,
      filename: file.filename,
      mimeType: file.mimeType,
      buffer,
      title: file.title,
    });
    documentIds.set(file.id, result.documentId);
  }
  return documentIds;
};

/**
 * Gives an agent the seed directives, skipping one it already holds. Every agent a run answers
 * with carries them, so each grounded answer commits its adherence plan ahead of the rest of
 * its head, as a production agent's does.
 */
const seedDirectives = async (deps: Deps, workspaceId: string, agentId: string): Promise<void> => {
  for (const directive of conversationQualityDirectives) {
    try {
      await deps.authoredDirectiveService.create(workspaceId, agentId, {
        name: directive.name,
        condition: directive.condition,
        action: directive.action,
        priority: directive.priority,
        requiredCapabilities: directive.requiredCapabilities,
        dependsOn: directive.dependsOn,
        excludes: directive.excludes,
        routes: directive.routes,
        tags: directive.tags,
        description: directive.description,
        binding: directive.binding,
        metadata: directive.metadata,
      });
    } catch (error) {
      console.warn(`  seed: directive "${directive.name}" skipped — ${(error as Error).message}`);
    }
  }
};

/**
 * Seeds the fixture corpus, directives, and routines onto the target agent and returns
 * the fixture-id → live-id maps. Seeding is best-effort idempotent: a conflict (already
 * seeded from a prior run) is logged and skipped rather than aborting.
 */
const seedFixtures = async (
  deps: Deps,
  flags: Flags,
): Promise<{ documentIds: Map<string, string>; routineIds: Map<string, string> }> => {
  const documentIds = await ingestDocuments(deps, flags.workspaceId, conversationQualityCorpus);
  const routineIds = new Map<string, string>();
  await seedDirectives(deps, flags.workspaceId, flags.agentId);

  for (const routine of conversationQualityRoutines) {
    try {
      const draft = await deps.routineDefinitionService.createDraft(flags.workspaceId, flags.agentId, {
        name: routine.name,
        enabled: routine.enabled,
        activation: routine.activation,
        slots: routine.slots,
        steps: routine.steps,
        transitions: routine.transitions,
        terminals: routine.terminals,
        completionExport: routine.completionExport,
        exposure: routine.exposure,
      });
      // A routine goes live the moment it is created — there is no separate publish step any
      // more, the agent's own Review & Publish is the one release gate.
      routineIds.set(routine.id, draft.routine.id);
    } catch (error) {
      // A repeat run against the same disposable agent collides on the
      // (agent_id, name, version) uniqueness. The routine already exists, so resolve its
      // live id by name and fill the map — otherwise routine assertions would keep the
      // fixture id and spuriously regress.
      const existing = (await deps.routineDefinitionService.list(flags.workspaceId, flags.agentId)).find(
        (candidate) => candidate.name === routine.name && candidate.enabled,
      );
      if (existing) {
        routineIds.set(routine.id, existing.id);
      } else {
        console.warn(`  seed: routine "${routine.name}" skipped — ${(error as Error).message}`);
      }
    }
  }

  return { documentIds, routineIds };
};

/**
 * Seeds `voiceEvalRoutines` (just the callback hand-off routine today) the same idempotent way
 * `seedFixtures` seeds the text suite's routines, but only while a voice case is selected: a
 * text-only run never carries this extra "ask for a callback" trigger alongside
 * `contactSupportRoutine`'s, so it cannot shift an already-recorded text case's routing.
 */
const seedVoiceRoutines = async (deps: Deps, flags: Flags): Promise<void> => {
  for (const routine of voiceEvalRoutines) {
    try {
      await deps.routineDefinitionService.createDraft(flags.workspaceId, flags.agentId, {
        name: routine.name,
        enabled: routine.enabled,
        activation: routine.activation,
        slots: routine.slots,
        steps: routine.steps,
        transitions: routine.transitions,
        terminals: routine.terminals,
        completionExport: routine.completionExport,
        exposure: routine.exposure,
      });
    } catch (error) {
      // A repeat run against the same disposable agent collides on the (agent_id, name, version)
      // uniqueness; the routine is already there, so there is nothing left to seed.
      const existing = (await deps.routineDefinitionService.list(flags.workspaceId, flags.agentId)).some(
        (candidate) => candidate.name === routine.name && candidate.enabled,
      );
      if (!existing) {
        console.warn(`  seed: voice routine "${routine.name}" skipped — ${(error as Error).message}`);
      }
    }
  }
};

const ROUTINE_SKILL_DESTINATION = {
  name: "Conversation-quality evals (publication only)",
  // Nothing delivers to it, since the skills are gone before any case runs, and a loopback
  // address could not reach anything outside the machine regardless.
  url: "http://127.0.0.1/conversation-quality-skill",
};

/**
 * Gives the agent the routine skills as webhook skills while `run` runs, then removes them. With
 * them gone, a live case that reaches a skill step finds no such skill, exactly as it does in a
 * run without review cases, so live outcomes do not depend on which cases a run selects.
 *
 * The destination stays. A release published inside `run` keeps the skills, so the workspace
 * refuses to delete a destination they target; a later run finds it by name and reuses it.
 */
const withRoutineSkills = async <T>(deps: Deps, flags: Flags, run: () => Promise<T>): Promise<T> => {
  const actor = { accountId: null };
  const destination = (await deps.webhookDestinations.list(flags.workspaceId))
    .find((candidate) => candidate.name === ROUTINE_SKILL_DESTINATION.name)
    ?? (await deps.webhookDestinations.create({ workspaceId: flags.workspaceId, ...ROUTINE_SKILL_DESTINATION, actor })).destination;
  // A run that died before its clean-up left these behind; they are removed with the new ones.
  const skills = (await deps.webhookSkillDefinitionService.list(flags.workspaceId, flags.agentId))
    .filter((skill) => seededRoutineSkillNames.includes(skill.skillName));
  try {
    for (const skillName of seededRoutineSkillNames.filter((name) => !skills.some((skill) => skill.skillName === name))) {
      skills.push(await deps.webhookSkillDefinitionService.create(flags.workspaceId, flags.agentId, {
        skillName,
        destinationId: destination.id,
        boundPayload: {},
        exposedPayload: {},
        enabled: true,
      }));
    }
    return await run();
  } finally {
    for (const skill of skills) {
      await deps.webhookSkillDefinitionService.remove(flags.workspaceId, flags.agentId, skill.id);
    }
  }
};

/**
 * Publishes the seeded agent and returns the published revision's id. A review case runs the
 * published revision, as the email channel does, while a live case replays the draft
 * configuration directly; publishing makes both see the seeded directives and routines.
 */
const publishSeededAgent = (deps: Deps, flags: Flags): Promise<string> =>
  withRoutineSkills(deps, flags, async () => {
    const state = await deps.agentRevisionService.state(flags.workspaceId, flags.agentId);
    if (state.status === "draft_clean" && state.publishedRevision) {
      return state.publishedRevision.id;
    }
    const candidate = await deps.agentRevisionService.createCandidate(flags.workspaceId, flags.agentId, state.draft.generation);
    const published = await deps.agentRevisionService.publish(flags.workspaceId, flags.agentId, null, {
      revisionId: candidate.id,
      expectedDraftGeneration: state.draft.generation,
      expectedPublishedRevisionId: state.publishedRevision?.id ?? null,
      idempotencyKey: `conversation-quality-${candidate.id}`,
    });
    return published.revisionId;
  });

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Blocks until every seeded document reaches the terminal `ready` status (chunked +
 * embedded, retrieval-eligible), so retrieval assertions don't race ingestion on a fresh
 * workspace. Fails loudly on a `failed` document or if processing never completes —
 * usually a sign the document worker isn't running.
 */
const waitForDocumentsReady = async (
  deps: Deps,
  workspaceId: string,
  documentIds: Map<string, string>,
  timeoutMs = 180_000,
): Promise<void> => {
  const pending = new Set(documentIds.values());
  if (pending.size === 0) {
    return;
  }
  const deadline = Date.now() + timeoutMs;
  console.log(`Waiting for ${pending.size} document(s) to finish processing…`);
  while (pending.size > 0) {
    for (const documentId of [...pending]) {
      const document = (await deps.documentIngestionService.getDocument(workspaceId, documentId)) as {
        status: string;
        failureReason?: string | null;
      };
      if (document.status === "ready") {
        pending.delete(documentId);
      } else if (document.status === "failed") {
        throw await failedIngestError(
          failedJobCodeReader(deps.connectorDb.kysely, workspaceId),
          documentId,
          `Document ${documentId} failed processing: ${document.failureReason ?? "unknown"}`,
        );
      }
    }
    if (pending.size === 0) {
      break;
    }
    if (Date.now() > deadline) {
      throw new Error(
        `Documents not processed within ${timeoutMs}ms: ${[...pending].join(", ")}. Is the document worker running?`,
      );
    }
    await sleep(2_000);
  }
};

/** What `main` settles before it seeds: the target's settings, the baseline, and the scoped cases. */
interface SeededSuiteRun {
  env: Env;
  baseline: BaselineFile;
  cases: ConversationQualityCase[];
  runsVoiceCases: boolean;
}

type SuiteJudge = ReturnType<typeof createSuiteJudge>["judge"];

/** One part of a run's results; a run's parts are scored and gated together. */
type SuiteResult = Awaited<ReturnType<typeof runConversationQualitySuiteSampled>>;

/**
 * Seeds the fixtures onto the target agent (its voice block is already in place), publishes it
 * when a case needs the published revision, and runs the cases that ground against the shared
 * corpus.
 */
const runSharedCases = async (
  deps: Deps,
  flags: Flags,
  run: SeededSuiteRun,
  judge: SuiteJudge | undefined,
): Promise<SuiteResult> => {
  console.log(`Seeding fixtures onto agent ${flags.agentId} in workspace ${flags.workspaceId}…`);
  const { documentIds, routineIds } = await seedFixtures(deps, flags);
  await waitForDocumentsReady(deps, flags.workspaceId, documentIds);
  if (run.runsVoiceCases) {
    await seedVoiceRoutines(deps, flags);
  }

  const agent = await deps.agentRepository.findByIdAndWorkspaceId(flags.agentId, flags.workspaceId);
  if (!agent) {
    throw new Error(`Agent ${flags.agentId} not found in workspace ${flags.workspaceId}.`);
  }
  const baselineAgentConfig = projectInternalAgentConfig(agent);

  const cases = remapIds(run.cases, documentIds, routineIds);
  const replayPort = createWorkbenchReplayRunnerPort(deps.workbenchReplayRunner, {
    workspaceId: flags.workspaceId,
    passages: deps.chunkRepository,
    agentId: flags.agentId,
    baselineAgentConfig,
  });
  // A voice case runs the published revision too: the voice turn port streams through the
  // same chat answer path the completions route and a real session use, which answers for
  // the agent as it is published, not the draft `WorkbenchReplayRunner` replays directly.
  const agentRevisionId = needsPublishedAgent(cases) || run.runsVoiceCases
    ? await publishSeededAgent(deps, flags)
    : null;
  const reviewPort = needsPublishedAgent(cases) && agentRevisionId
    ? createReviewTurnRunnerPort(
        { chat: deps.chatService, conversations: deps.conversationRepository, messages: deps.messageRepository },
        { workspaceId: flags.workspaceId, agentId: flags.agentId, agentRevisionId },
      )
    : {};
  // A voice case drives the real voice turn policy over `deps.voiceTurns`, never the chat
  // reply's content, so it has its own port rather than riding the replay runner's.
  const voicePort = run.runsVoiceCases
    ? createVoiceTurnRunnerPort(deps.voiceTurns, {
        workspaceId: flags.workspaceId,
        agentId: flags.agentId,
        vendor: "generic",
        fallbackLine: VOICE_EVAL_FALLBACK_LINE,
      })
    : null;
  const port = {
    ...replayPort,
    ...reviewPort,
    run: (evalCase: ConversationQualityCase) =>
      evalCase.voiceTurn && voicePort ? voicePort.run(evalCase) : replayPort.run(evalCase),
  };

  return runConversationQualitySuiteSampled(cases, port, {
    workspaceId: flags.workspaceId,
    samples: flags.samples,
    passThreshold: flags.passThreshold,
    ...(judge ? { judge } : {}),
  });
};

/**
 * Runs the reply block cases in their own workspace beside the target (`ensureReplyBlockTarget`),
 * seeded with their pages and those pages' stored images alone, on that workspace's agent, which
 * carries the seed directives as the target's agent does.
 */
const runReplyBlockCases = async (
  deps: Deps,
  flags: Flags,
  cases: ConversationQualityCase[],
  judge: SuiteJudge | undefined,
): Promise<SuiteResult> => {
  const target = await ensureReplyBlockTarget(
    { workspaces: deps.workspaceRepository, workspaceService: deps.workspaceService, agentService: deps.agentService },
    flags.workspaceId,
  );
  console.log(`Seeding the reply block pages onto agent ${target.agentId} in workspace ${target.workspaceId}…`);
  const documentIds = await ingestDocuments(deps, target.workspaceId, replyBlockDocuments);
  await seedDirectives(deps, target.workspaceId, target.agentId);
  await waitForDocumentsReady(deps, target.workspaceId, documentIds);
  const seededImages = await seedReplyBlockImages(deps.connectorDb.kysely, target.workspaceId, documentIds);
  console.log(`Seeded ${seededImages} reply block image row(s).`);

  const agent = await deps.agentRepository.findByIdAndWorkspaceId(target.agentId, target.workspaceId);
  if (!agent) {
    throw new Error(`Agent ${target.agentId} not found in workspace ${target.workspaceId}.`);
  }
  const port = createWorkbenchReplayRunnerPort(deps.workbenchReplayRunner, {
    workspaceId: target.workspaceId,
    passages: deps.chunkRepository,
    agentId: target.agentId,
    // The reply-block cases test the cards an agent shows when its "Show cards in replies"
    // switch is on, like the tool-card and routine-card runners below.
    baselineAgentConfig: { ...projectInternalAgentConfig(agent), replyCardsEnabled: true },
  });
  return runConversationQualitySuiteSampled(remapIds(cases, documentIds, new Map()), port, {
    workspaceId: target.workspaceId,
    samples: flags.samples,
    passThreshold: flags.passThreshold,
    ...(judge ? { judge } : {}),
  });
};

/** A corpus some cases ground against in a workspace of their own, and the name a repeat run finds it by. */
interface OwnCorpus {
  workspaceName: string;
  documents: ConversationQualityDocument[];
  /** Uploaded files imported beside the documents; their pages are read as an upload's are. */
  files?: ConversationQualityFileDocument[];
  /** What the seeding log line calls the documents. */
  label: string;
}

/**
 * Runs cases in their own workspace beside the target, seeded with their corpus alone, on that
 * workspace's agent, which carries the seed directives as the target's agent does: the sectioned
 * page cases on their pricing pages and plan-change help pages, in English and Italian, the
 * narrowing follow-up cases on their broad, narrowed, and constraint pages.
 */
const runOwnCorpusCases = async (
  deps: Deps,
  flags: Flags,
  cases: ConversationQualityCase[],
  judge: SuiteJudge | undefined,
  corpus: OwnCorpus,
): Promise<SuiteResult> => {
  const target = await ensureReplyBlockTarget(
    { workspaces: deps.workspaceRepository, workspaceService: deps.workspaceService, agentService: deps.agentService },
    flags.workspaceId,
    corpus.workspaceName,
  );
  console.log(`Seeding the ${corpus.label} onto agent ${target.agentId} in workspace ${target.workspaceId}…`);
  const documentIds = await ingestDocuments(deps, target.workspaceId, corpus.documents);
  for (const [fixtureId, documentId] of await importFileDocuments(deps, target.workspaceId, corpus.files ?? [])) {
    documentIds.set(fixtureId, documentId);
  }
  await seedDirectives(deps, target.workspaceId, target.agentId);
  // A PDF's page reading calls the chat model per selected page, so its import takes longer than text.
  await waitForDocumentsReady(deps, target.workspaceId, documentIds, corpus.files?.length ? 300_000 : undefined);

  const agent = await deps.agentRepository.findByIdAndWorkspaceId(target.agentId, target.workspaceId);
  if (!agent) {
    throw new Error(`Agent ${target.agentId} not found in workspace ${target.workspaceId}.`);
  }
  const port = createWorkbenchReplayRunnerPort(deps.workbenchReplayRunner, {
    workspaceId: target.workspaceId,
    passages: deps.chunkRepository,
    agentId: target.agentId,
    baselineAgentConfig: projectInternalAgentConfig(agent),
  });
  return runConversationQualitySuiteSampled(remapIds(cases, documentIds, new Map()), port, {
    workspaceId: target.workspaceId,
    samples: flags.samples,
    passThreshold: flags.passThreshold,
    ...(judge ? { judge } : {}),
  });
};

/**
 * Runs the tool-card cases on an agent of their own beside the target, whose every turn is bound
 * to the stub catalog search (`evalToolCards.ts`): the reply is written from the search's records.
 */
/**
 * The routine-card cases (#1763): an agent of their own, whose viewing routine runs the stub catalog
 * search as a tool step and shows its results as cards.
 */
const runRoutineCardCases = async (
  deps: Deps,
  flags: Flags,
  cases: ConversationQualityCase[],
  judge: SuiteJudge | undefined,
): Promise<SuiteResult> => {
  const target = await ensureReplyBlockTarget(
    { workspaces: deps.workspaceRepository, workspaceService: deps.workspaceService, agentService: deps.agentService },
    flags.workspaceId,
    ROUTINE_CARD_EVAL_WORKSPACE_NAME,
  );
  console.log(`Giving the routine-card agent ${target.agentId} in workspace ${target.workspaceId} the viewing routine…`);
  const routineIds = await seedRoutineCardAgent({ db: deps.connectorDb.kysely, routines: deps.routineDefinitionService }, target);
  const agent = await deps.agentRepository.findByIdAndWorkspaceId(target.agentId, target.workspaceId);
  if (!agent) {
    throw new Error(`Agent ${target.agentId} not found in workspace ${target.workspaceId}.`);
  }
  const port = createWorkbenchReplayRunnerPort(deps.workbenchReplayRunner, {
    workspaceId: target.workspaceId,
    passages: deps.chunkRepository,
    agentId: target.agentId,
    baselineAgentConfig: { ...projectInternalAgentConfig(agent), replyCardsEnabled: true },
  });
  return runConversationQualitySuiteSampled(remapIds(cases, new Map(), routineIds), port, {
    workspaceId: target.workspaceId,
    samples: flags.samples,
    passThreshold: flags.passThreshold,
    ...(judge ? { judge } : {}),
  });
};

const runToolCardCases = async (
  deps: Deps,
  flags: Flags,
  cases: ConversationQualityCase[],
  judge: SuiteJudge | undefined,
): Promise<SuiteResult> => {
  const target = await ensureReplyBlockTarget(
    { workspaces: deps.workspaceRepository, workspaceService: deps.workspaceService, agentService: deps.agentService },
    flags.workspaceId,
    TOOL_CARD_EVAL_WORKSPACE_NAME,
  );
  console.log(`Binding the tool-card agent ${target.agentId} in workspace ${target.workspaceId} to the stub catalog search…`);
  await seedToolCardAgent({ db: deps.connectorDb.kysely, authoredDirectives: deps.authoredDirectiveService }, target);
  const agent = await deps.agentRepository.findByIdAndWorkspaceId(target.agentId, target.workspaceId);
  if (!agent) {
    throw new Error(`Agent ${target.agentId} not found in workspace ${target.workspaceId}.`);
  }
  const port = createWorkbenchReplayRunnerPort(deps.workbenchReplayRunner, {
    workspaceId: target.workspaceId,
    passages: deps.chunkRepository,
    agentId: target.agentId,
    // On so the tool-card cases can show cards, as the reply-block agent's fixture is; a case whose
    // client declares no reply blocks is offered none.
    baselineAgentConfig: { ...projectInternalAgentConfig(agent), replyCardsEnabled: true },
  });
  return runConversationQualitySuiteSampled(cases, port, {
    workspaceId: target.workspaceId,
    samples: flags.samples,
    passThreshold: flags.passThreshold,
    ...(judge ? { judge } : {}),
  });
};

/**
 * Runs the selected cases, each part on the corpus it grounds against
 * (`partitionCasesByCorpus`), and records or gates on the baseline over all of them.
 */
const runSeededSuite = async (deps: Deps, flags: Flags, run: SeededSuiteRun): Promise<void> => {
  const suiteJudge = flags.judgeTags.length > 0 ? createSuiteJudge(run.env, flags.judgeModel) : null;
  if (suiteJudge) {
    console.log(`Grading llm_judge assertions on cases tagged ${flags.judgeTags.join(", ")} with ${suiteJudge.model}.`);
  }
  if (flags.samples > 1) {
    console.log(`Sampling each case ${flags.samples}× (pass threshold ${flags.passThreshold})…`);
  }
  const { shared, replyBlocks, toolCards, routineCards, sectionedPages, refinements, pdfFigures, specificCases, disputedClaims } = partitionCasesByCorpus(run.cases);
  const partRuns: (() => Promise<SuiteResult>)[] = [];
  const judge = suiteJudge?.judge;
  if (shared.length > 0) {
    partRuns.push(() => runSharedCases(deps, flags, { ...run, cases: shared }, judge));
  }
  if (replyBlocks.length > 0) {
    partRuns.push(() => runReplyBlockCases(deps, flags, replyBlocks, judge));
  }
  if (toolCards.length > 0) {
    partRuns.push(() => runToolCardCases(deps, flags, toolCards, judge));
  }
  if (routineCards.length > 0) {
    partRuns.push(() => runRoutineCardCases(deps, flags, routineCards, judge));
  }
  if (sectionedPages.length > 0) {
    partRuns.push(() => runOwnCorpusCases(deps, flags, sectionedPages, judge, {
      workspaceName: SECTIONED_PAGE_EVAL_WORKSPACE_NAME,
      documents: sectionedPageDocuments,
      label: "sectioned pages",
    }));
  }
  if (refinements.length > 0) {
    partRuns.push(() => runOwnCorpusCases(deps, flags, refinements, judge, {
      workspaceName: REFINEMENT_EVAL_WORKSPACE_NAME,
      documents: refinementDocuments,
      label: "narrowing follow-up pages",
    }));
  }
  if (pdfFigures.length > 0) {
    partRuns.push(() => runOwnCorpusCases(deps, flags, pdfFigures, judge, {
      workspaceName: PDF_FIGURE_EVAL_WORKSPACE_NAME,
      documents: [],
      files: pdfFigureDocuments,
      label: "PDF figure documents",
    }));
  }
  if (specificCases.length > 0) {
    partRuns.push(() => runOwnCorpusCases(deps, flags, specificCases, judge, {
      workspaceName: SPECIFIC_CASE_EVAL_WORKSPACE_NAME,
      documents: specificCaseDocuments,
      label: "specific-case pages",
    }));
  }
  if (disputedClaims.length > 0) {
    partRuns.push(() => runOwnCorpusCases(deps, flags, disputedClaims, judge, {
      workspaceName: DISPUTED_CLAIM_EVAL_WORKSPACE_NAME,
      documents: disputedClaimDocuments,
      label: "disputed-claim pages",
    }));
  }
  const { finished: parts, interrupted } = await runPartsKeepingFinished(partRuns);
  if (interrupted) {
    // A crash in a later part must not discard the earlier parts, and a provider out of credit is
    // the environment's failure: neither is compared with the baseline.
    for (const line of formatFinishedBeforeStop(parts, interrupted)) {
      console.error(line);
    }
    if (!interrupted.infrastructure) {
      throw interrupted.error;
    }
    process.exitCode = reportEvalInfrastructureFailure(interrupted.infrastructure, (line) => console.error(line));
    return;
  }
  const reports = parts.flatMap((part) => part.reports);
  const outcomes = parts.flatMap((part) => part.outcomes);

  const summary = summarizeRun(outcomes);
  const diff = diffAgainstBaseline(outcomes, run.baseline, { passThreshold: flags.passThreshold });
  console.log(`\n${formatReport(reports, diff, summary)}\n`);

  if (flags.updateBaseline) {
    if (
      flags.tags.length > 0 &&
      run.baseline.passThreshold !== undefined &&
      run.baseline.passThreshold !== flags.passThreshold
    ) {
      throw new Error(
        "A filtered baseline update cannot change the pass threshold; re-record the full suite at the new threshold.",
      );
    }
    const generatedAt = new Date().toISOString();
    const updatedBaseline = flags.tags.length > 0
      ? mergeBaselineFile(run.baseline, outcomes, generatedAt, flags.passThreshold)
      : buildBaselineFile(outcomes, generatedAt, flags.passThreshold);
    writeFileSync(
      BASELINE_PATH,
      `${JSON.stringify(updatedBaseline, null, 2)}\n`,
    );
    console.log(`Baseline updated: ${path.relative(process.cwd(), BASELINE_PATH)}`);
    return;
  }

  // An uninitialized baseline can't gate — every case reads as "new" (informational),
  // so a run where all 12 cases fail would still exit 0. Fail loudly instead until a
  // baseline is recorded.
  if (!isBaselineInitialized(run.baseline)) {
    console.error(
      "Baseline is uninitialized — regression gating is disabled. Run `pnpm run evals:update-baseline` after a known-good run to enable it.",
    );
    process.exitCode = 1;
  }

  if (hasBaselineGateFailures(diff)) {
    console.error(
      `${diff.regressions.length + diff.rateRegressions.length + diff.judgeRegressions.length + diff.underSampled.length + diff.newCases.length + (diff.thresholdMismatch ? 1 : 0)} baseline gate failure(s).`,
    );
    process.exitCode = 1;
  }
};

/** A failure to clean up after the run fails it, without hiding the run's own error. */
const reportCleanupFailure = (what: string) => (error: unknown): void => {
  console.error(what, error);
  process.exitCode = 1;
};

const main = async (): Promise<void> => {
  const flags = parseFlags(process.argv.slice(2));
  if (flags.judge) {
    // Grading is opt-in per tag (see the header): an all-case judge would add a model
    // call to every judged assertion of every nightly sample.
    console.error("--judge grades every case; pass --judge-tag <tag> to grade the cases carrying that tag.");
    process.exit(2);
  }

  const dataset = parseConversationQualityCases([...conversationQualityCases, ...voiceEvalCases]);
  // Read and scoped before the run opens a pool or registers an account, so a damaged baseline
  // (one this run reads; a full recording rewrites it) or a refused case stops it at no cost. llm_judge assertions are graded only on the cases a
  // --judge-tag opted in, a voice case is never gated on latency, and a deterministic-only one
  // does not run live.
  const baseline = readRunBaseline(BASELINE_PATH, flags, (message) => console.warn(message));
  const cases = scopeCasesForLiveRun(selectCasesByTag(dataset, flags.tags), flags.judgeTags);
  const runsVoiceCases = needsVoiceSettings(cases);
  const env = getEnv();
  if (flags.migrate) {
    console.log("Applying migrations…");
    await runMigrations(env.DATABASE_URL, createLogger("silent"));
  }
  // The routine skills' destination is a loopback address, which a default stack refuses. External
  // skills are the in-process stub catalog search, so no MCP server is ever dialled.
  const deps = buildDependencies({ ...env, WEBHOOK_DESTINATIONS_ALLOW_HTTP_LOOPBACK: true }, { modules: [toolCardStubModule()] });

  await runThenClose(async () => {
    const target = await ensureTarget(deps, flags);
    flags.workspaceId = target.workspaceId;
    flags.agentId = target.agentId;
    await assertNamedAgentMayBePublished({ revisions: deps.agentRevisionService }, target, {
      publishes: needsPublishedAgent(cases) || runsVoiceCases,
      allowRepublish: flags.allowNamedAgentRepublish,
    });

    // Voice goes on first: an agent that cannot take the lines is refused before any document is
    // ingested, and a named agent gets its own voice block back whatever the run does.
    const voice = runsVoiceCases
      ? await seedVoiceSettings({ agents: deps.agentRepository, agentSettings: deps.agentService }, target)
      : null;
    await runThenClose(
      () => runSeededSuite(deps, flags, { env, baseline, cases, runsVoiceCases }),
      async () => { await voice?.restore(); },
      reportCleanupFailure("Restoring the agent's voice settings failed:"),
    );
  }, () => closeEvalDependencies(deps), reportCleanupFailure("Closing the eval run's dependencies failed:"));
};

const invokedDirectly = process.argv[1] === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main().catch((error) => {
    const infrastructure = evalInfrastructureFailureOf(error);
    if (infrastructure) {
      process.exit(reportEvalInfrastructureFailure(infrastructure, (line) => console.error(line)));
    }
    console.error(error);
    process.exit(1);
  });
}
