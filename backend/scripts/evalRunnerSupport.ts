/**
 * What the live conversation-quality run (`runEvals.ts`) decides and prepares, kept apart from the
 * CLI entry so the deterministic harness and the runner's tests use the same code: which cases a
 * live run gates and on what, the committed baseline file, the voice block a voice case needs, and
 * closing what the composition opened.
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { closeInOrder, dependencyCloseSteps, type ClosableDependencies } from "../src/app/server/closeDependencies.js";
import type { AppDependencies } from "../src/app/server/types.js";
import { agentVoiceSettingsInputSchema, type AgentVoiceSettings } from "../src/modules/agents/public.js";
import { DEFAULT_WORKSPACE_NAME } from "../src/modules/workspace/public.js";
import {
  isDeterministicOnlyAssertion,
  parseBaselineFile,
  type BaselineFile,
  type ConversationQualityCase,
} from "../src/modules/eval/suite/index.js";
import { isMissingFile } from "../src/shared/infra/fileErrors.js";
import { CREATE_RETURN_TICKET_SKILL } from "../tests/fixtures/conversation-quality/routines.js";
import { pdfFigureCases } from "../tests/fixtures/conversation-quality/pdfFigureCases.js";
import { refinementCases } from "../tests/fixtures/conversation-quality/refinementCases.js";
import { specificCaseCases } from "../tests/fixtures/conversation-quality/specificCaseCases.js";
import { disputedClaimCases } from "../tests/fixtures/conversation-quality/disputedClaimCases.js";
import { replyBlockCases, replyBlockImages } from "../tests/fixtures/conversation-quality/replyBlockCases.js";
import { routineCardCases } from "../tests/fixtures/conversation-quality/routineCardCases.js";
import { sectionedPageCases } from "../tests/fixtures/conversation-quality/sectionedPageCases.js";
import { toolCardCases } from "../tests/fixtures/conversation-quality/toolCardCases.js";
import { DOCUMENT_IMAGE_RENDITION_WIDTHS } from "../src/modules/documents/contracts/documentImages.js";
import { workspaceStoragePrefix } from "../src/modules/documents/contracts/storage.js";
import { toJsonb } from "../src/shared/infra/kysely/sqlHelpers.js";
import type { Db } from "../src/shared/infra/kysely/types.js";
import { VOICE_EVAL_LOCALE, voiceEvalVoiceLines } from "../tests/fixtures/voice-eval/agent.js";

/** The account and agent calls `registerDisposableAgent` makes, narrowed so a test composition can serve them. */
interface DisposableAgentPorts {
  authService: { register(input: { email: string; password: string }): Promise<{ workspaceId: string }> };
  agentService: { resolve(workspaceId: string): Promise<{ id: string }> };
}

/**
 * Registers a throwaway account and materializes its workspace's default agent: the agent a run
 * seeds when no `--workspace`/`--agent` names one, and the one the deterministic voice harness
 * runs a scripted brain's case on.
 */
export const registerDisposableAgent = async (deps: DisposableAgentPorts): Promise<{ workspaceId: string; agentId: string }> => {
  const registration = await deps.authService.register({
    email: `eval-suite+${randomUUID()}@example.invalid`,
    password: `Ev@l-${randomUUID()}`,
  });
  const agent = await deps.agentService.resolve(registration.workspaceId);
  return { workspaceId: registration.workspaceId, agentId: agent.id };
};

/** The baseline file's text, or null when there is none; any other read failure throws, naming the file. */
const readBaselineText = (baselinePath: string): string | null => {
  try {
    return readFileSync(baselinePath, "utf8");
  } catch (error) {
    if (isMissingFile(error)) {
      return null;
    }
    throw new Error(`The baseline at ${baselinePath} cannot be read: ${(error as Error).message}`, { cause: error });
  }
};

/** A baseline file that reads but is not one: the only kind a full recording may rewrite. */
class DamagedBaselineError extends Error {}

/**
 * Reads the committed baseline. A missing file reads as an empty baseline, so the first recording
 * can create it and a run against it fails as uninitialized. A file that cannot be read, does not
 * parse, or does not fit the shape the recorder writes (`parseBaselineFile`) throws, naming it:
 * read as empty, it would gate nothing, and a tag-filtered `--update-baseline` would write every
 * other case's entry away.
 */
export const loadBaseline = (baselinePath: string): BaselineFile => {
  const text = readBaselineText(baselinePath);
  if (text === null) {
    return { cases: {} };
  }
  try {
    return parseBaselineFile(JSON.parse(text));
  } catch (error) {
    throw new DamagedBaselineError(
      `The baseline at ${baselinePath} is no baseline file (${(error as Error).message}); restore it from git before running.`,
      { cause: error },
    );
  }
};

/**
 * The baseline a run compares against, read once. A file `loadBaseline` refuses stops a gating
 * run and a tag-filtered recording, which merges into it. A full recording rewrites the file
 * whole, so over a damaged file it warns and compares against an empty baseline; a file it cannot
 * read at all it could not write either, so that still stops it.
 */
export const readRunBaseline = (
  baselinePath: string,
  run: { updateBaseline: boolean; tags: readonly string[] },
  warn: (message: string) => void,
): BaselineFile => {
  try {
    return loadBaseline(baselinePath);
  } catch (error) {
    const rewritesWhole = run.updateBaseline && run.tags.length === 0;
    if (!rewritesWhole || !(error instanceof DamagedBaselineError)) {
      throw error;
    }
    warn(`${error.message} A full recording rewrites it, so this run compares against an empty baseline.`);
    return { cases: {} };
  }
};

/**
 * Keeps `llm_judge` assertions only on cases carrying one of `judgeTags`, so a run grades
 * exactly the cases it opted in and the rest score their deterministic layer.
 */
export const scopeJudgeAssertions = (
  cases: readonly ConversationQualityCase[],
  judgeTags: readonly string[],
): ConversationQualityCase[] =>
  cases.map((evalCase) => (evalCase.tags ?? []).some((tag) => judgeTags.includes(tag))
    ? evalCase
    : {
        ...evalCase,
        assertions: evalCase.assertions.filter((assertion) => assertion.type !== "llm_judge"),
      });

/** A case whose every assertion is deterministic-only has nothing a live run can check. */
const isDeterministicOnlyCase = (evalCase: ConversationQualityCase): boolean =>
  evalCase.assertions.length > 0 && evalCase.assertions.every(isDeterministicOnlyAssertion);

/**
 * What a live run drives, and gates each case on. Takes cases as `parseConversationQualityCases`
 * returns them, so each voice assertion carries the scope its definition gives it
 * (`withDefinedVoiceScope`). A case whose every assertion is deterministic-only is skipped.
 * `llm_judge` assertions stay only on the cases `judgeTags` opts in (`scopeJudgeAssertions`), and
 * every case drops its deterministic-only assertions. A case left with nothing to gate, text or
 * voice, would pass whatever the agent did, so it is refused; the runner scopes before it opens a
 * database pool or registers an account, so a refused run costs nothing.
 */
export const scopeCasesForLiveRun = (
  cases: readonly ConversationQualityCase[],
  judgeTags: readonly string[],
): ConversationQualityCase[] =>
  scopeJudgeAssertions(cases.filter((evalCase) => !isDeterministicOnlyCase(evalCase)), judgeTags)
    .map((evalCase) => {
      const assertions = evalCase.assertions.filter((assertion) => !isDeterministicOnlyAssertion(assertion));
      if (assertions.length === 0) {
        throw new Error(
          `Case "${evalCase.id}" gates nothing live once its deterministic-only assertions and the judges this run does not grade are dropped; give it an assertion a live turn can check, grade its judge with --judge-tag, or mark every assertion deterministicOnly.`,
        );
      }
      return assertions.length === evalCase.assertions.length ? evalCase : { ...evalCase, assertions };
    });

/**
 * The cases a run's `--tag` flags select: those carrying any of the tags, and a case whose id is
 * given as one, so a single case runs at its own sample count. No tag selects every case.
 */
export const selectCasesByTag = (
  cases: readonly ConversationQualityCase[],
  tags: readonly string[],
): ConversationQualityCase[] =>
  tags.length === 0
    ? [...cases]
    : cases.filter((evalCase) => tags.includes(evalCase.id) || (evalCase.tags ?? []).some((tag) => tags.includes(tag)));

/** Only a review case runs the published revision, so only a run that selects one publishes the agent. */
export const needsPublishedAgent = (cases: readonly ConversationQualityCase[]): boolean =>
  cases.some((evalCase) => evalCase.executionMode === "review");

/** Only a voice case drives the voice turn policy, so only a run that selects one turns voice on. */
export const needsVoiceSettings = (cases: readonly ConversationQualityCase[]): boolean =>
  cases.some((evalCase) => evalCase.voiceTurn !== undefined);

/** The agent reads and writes `seedVoiceSettings` makes, narrowed so a test can hand it fakes. */
interface VoiceSettingsSeedPorts {
  agents: {
    findByIdAndWorkspaceId(agentId: string, workspaceId: string): Promise<{ voice: AgentVoiceSettings; assistantDefaultLocale: string | null } | null>;
  };
  agentSettings: { update(workspaceId: string, agentId: string, input: { voice: AgentVoiceSettings }): Promise<unknown> };
}

/** A seeded voice block, and how to put the agent's own back. */
interface SeededVoiceSettings {
  restore(): Promise<void>;
}

/**
 * Turns voice on for the seeded agent with the lines the voice cases need: a bridge line so a
 * case that searches has one to speak, and the fallback line `evalRunnerAdapter.ts`'s
 * `observeVoiceTurn` reads a turn's whole spoken text against to tell the turn limit apart from
 * a real answer (see `VOICE_EVAL_FALLBACK_LINE`). A case's call reports no language, so it speaks
 * the agent's default language, else English: the lines go in both, merged into the agent's own
 * lines, and its recording notice and language switching stay.
 *
 * The run binds no vendor runtime: the voice turn port never starts a vendor session, and a
 * session start needs one, so an agent the run turns voice on for is never callable, even when a
 * restore fails. `restore` writes a named agent's own block back, runtime binding included, once
 * the run is done; a disposable agent's block stays as the run left it. The merged block is
 * checked as a write is before anything is written, so an agent that cannot take the lines (one
 * with lines in the most languages a block holds) is refused by name.
 */
export const seedVoiceSettings = async (
  ports: VoiceSettingsSeedPorts,
  target: { workspaceId: string; agentId: string; disposable: boolean },
): Promise<SeededVoiceSettings> => {
  const agent = await ports.agents.findByIdAndWorkspaceId(target.agentId, target.workspaceId);
  if (!agent) {
    throw new Error(`Agent ${target.agentId} not found in workspace ${target.workspaceId}.`);
  }
  const ownVoice = agent.voice;
  const lines = voiceEvalVoiceLines([...new Set([VOICE_EVAL_LOCALE, agent.assistantDefaultLocale ?? VOICE_EVAL_LOCALE])]);
  const seeded: AgentVoiceSettings = {
    ...ownVoice,
    enabled: lines.enabled,
    runtime: null,
    bridgeLines: { ...ownVoice.bridgeLines, ...lines.bridgeLines },
    fallbackLine: { ...ownVoice.fallbackLine, ...lines.fallbackLine },
  };
  const check = agentVoiceSettingsInputSchema.safeParse(seeded);
  if (!check.success) {
    const problems = check.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; ");
    throw new Error(`Agent ${target.agentId} cannot take the voice cases' lines (${problems}); point the run at another agent.`);
  }
  await ports.agentSettings.update(target.workspaceId, target.agentId, { voice: seeded });
  return {
    restore: async () => {
      if (!target.disposable) {
        await ports.agentSettings.update(target.workspaceId, target.agentId, { voice: ownVoice });
      }
    },
  };
};

/**
 * Refuses a run that would publish over the revision a named agent serves. Publishing the seeded
 * routines, directives and corpus makes them the agent's live behaviour, and the runner has no
 * clean way to put the previous revision back, so a named agent with a published revision is
 * refused unless the run is told to accept that (`--allow-named-agent-republish`). A disposable
 * agent, an agent with nothing published, and a run that publishes nothing go on.
 */
export const assertNamedAgentMayBePublished = async (
  ports: { revisions: { state(workspaceId: string, agentId: string): Promise<{ publishedRevision: { id: string } | null }> } },
  target: { workspaceId: string; agentId: string; disposable: boolean },
  run: { publishes: boolean; allowRepublish: boolean },
): Promise<void> => {
  if (target.disposable || !run.publishes || run.allowRepublish) {
    return;
  }
  const { publishedRevision } = await ports.revisions.state(target.workspaceId, target.agentId);
  if (publishedRevision) {
    throw new Error(
      `Agent ${target.agentId} serves published revision ${publishedRevision.id}, and this run would publish the seeded fixtures over it; point the run at a disposable agent, or pass --allow-named-agent-republish to accept that.`,
    );
  }
};

/**
 * The skills the seeded routines dispatch. Publishing refuses a routine whose tool step names a
 * skill the agent lacks, so the agent holds these skills while it is published.
 */
export const seededRoutineSkillNames: readonly string[] = [CREATE_RETURN_TICKET_SKILL];

/**
 * Closes what the composition opened, as every runtime does (`dependencyCloseSteps`), then ends
 * the database pool, each step even after one before it fails, so the process exits once the run
 * is done.
 */
export const closeEvalDependencies = (
  deps: ClosableDependencies & Pick<AppDependencies, "connectorDb">,
): Promise<void> =>
  closeInOrder(
    [...dependencyCloseSteps(deps), { name: "database pool", close: () => deps.connectorDb.close() }],
    deps.logger,
  );

/**
 * Runs `run`, then `close`, whatever `run` did. A failure to close goes to `reportCloseFailure`
 * and is never thrown, so it cannot take the place of the run's own error or of its result.
 */
export const runThenClose = async <T>(
  run: () => Promise<T>,
  close: () => Promise<void>,
  reportCloseFailure: (error: unknown) => void,
): Promise<T> => {
  try {
    return await run();
  } finally {
    try {
      await close();
    } catch (error) {
      reportCloseFailure(error);
    }
  }
};

/**
 * Splits a run's cases by the corpus they ground against. The reply block cases run in a
 * workspace of their own, seeded with their pages alone; every other case runs in the run's
 * target, which never holds those pages. The pages carry `Source:` addresses, which the
 * invented-link checks assume no document has, and hiking books, which a mountain-course
 * question could otherwise retrieve. The sectioned page cases run in one of their own too: their
 * pages describe other products' plans, which every "which plans" question in the target would
 * otherwise read beside the target's own. So do the narrowing follow-up cases: each needs the broad
 * page, the narrowed page, and the constraint's page alone, and the target's security page and
 * seeded routines would answer their messages too.
 */
export const partitionCasesByCorpus = (
  cases: readonly ConversationQualityCase[],
): {
  shared: ConversationQualityCase[];
  replyBlocks: ConversationQualityCase[];
  toolCards: ConversationQualityCase[];
  routineCards: ConversationQualityCase[];
  sectionedPages: ConversationQualityCase[];
  refinements: ConversationQualityCase[];
  pdfFigures: ConversationQualityCase[];
  specificCases: ConversationQualityCase[];
  disputedClaims: ConversationQualityCase[];
} => {
  const replyBlockIds = new Set(replyBlockCases.map((evalCase) => evalCase.id));
  // The tool-card cases bind every turn of their agent to a search, so they need an agent of their own.
  const toolCardIds = new Set(toolCardCases.map((evalCase) => evalCase.id));
  // The routine-card cases need the search as a routine's tool step, with no directive claiming the turn.
  const routineCardIds = new Set(routineCardCases.map((evalCase) => evalCase.id));
  const sectionedPageIds = new Set(sectionedPageCases.map((evalCase) => evalCase.id));
  const refinementIds = new Set(refinementCases.map((evalCase) => evalCase.id));
  // The PDF figure case needs its one uploaded PDF alone, so no other document answers its question.
  const pdfFigureIds = new Set(pdfFigureCases.map((evalCase) => evalCase.id));
  // The specific-case cases need their manuals alone, so no shared document answers their questions.
  const specificCaseIds = new Set(specificCaseCases.map((evalCase) => evalCase.id));
  // The disputed-claim cases need their Italian-only course pages alone: the shared yoga courses would answer them too.
  const disputedClaimIds = new Set(disputedClaimCases.map((evalCase) => evalCase.id));
  const apart = (evalCase: ConversationQualityCase) =>
    replyBlockIds.has(evalCase.id)
    || toolCardIds.has(evalCase.id)
    || routineCardIds.has(evalCase.id)
    || sectionedPageIds.has(evalCase.id)
    || refinementIds.has(evalCase.id)
    || pdfFigureIds.has(evalCase.id)
    || specificCaseIds.has(evalCase.id)
    || disputedClaimIds.has(evalCase.id);
  return {
    shared: cases.filter((evalCase) => !apart(evalCase)),
    replyBlocks: cases.filter((evalCase) => replyBlockIds.has(evalCase.id)),
    toolCards: cases.filter((evalCase) => toolCardIds.has(evalCase.id)),
    routineCards: cases.filter((evalCase) => routineCardIds.has(evalCase.id)),
    sectionedPages: cases.filter((evalCase) => sectionedPageIds.has(evalCase.id)),
    refinements: cases.filter((evalCase) => refinementIds.has(evalCase.id)),
    pdfFigures: cases.filter((evalCase) => pdfFigureIds.has(evalCase.id)),
    specificCases: cases.filter((evalCase) => specificCaseIds.has(evalCase.id)),
    disputedClaims: cases.filter((evalCase) => disputedClaimIds.has(evalCase.id)),
  };
};

/** The name of the workspace the reply block cases run in, so a repeat run finds it. */
export const REPLY_BLOCK_EVAL_WORKSPACE_NAME = "Conversation-quality reply blocks";

/** The name of the workspace the tool-card cases run in. */
export const TOOL_CARD_EVAL_WORKSPACE_NAME = "Conversation-quality tool cards";

/** The name of the workspace the routine-card cases run in. */
export const ROUTINE_CARD_EVAL_WORKSPACE_NAME = "Conversation-quality routine cards";

/** The name of the workspace the sectioned page cases run in. */
export const SECTIONED_PAGE_EVAL_WORKSPACE_NAME = "Conversation-quality sectioned pages";

/** The name of the workspace the narrowing follow-up cases run in. */
/** The name of the workspace the specific-case cases run in. */
export const SPECIFIC_CASE_EVAL_WORKSPACE_NAME = "Conversation-quality specific cases";

/** The name of the workspace the disputed-claim cases run in. */
export const DISPUTED_CLAIM_EVAL_WORKSPACE_NAME = "Conversation-quality disputed claims";

export const REFINEMENT_EVAL_WORKSPACE_NAME = "Conversation-quality narrowing follow-ups";

/** The name of the workspace the PDF figure case runs in. */
export const PDF_FIGURE_EVAL_WORKSPACE_NAME = "Conversation-quality PDF figures";

/**
 * Which earlier import of a fixture file a run reuses, out of those under the fixture's title: the
 * first one not failed whose stored file has the fixture's bytes, by sha256. Every other one is
 * stale, for the run to remove, so a fixture that changed is imported and read again and no
 * answer grounds on a file the fixture no longer builds. A stored file that cannot be read counts
 * as changed.
 */
export const pickFileImport = async <T extends { id: string; status: string }>(
  earlier: readonly T[],
  fixtureSha256: string,
  storedSha256: (document: T) => Promise<string | null>,
): Promise<{ reuse: T | null; stale: T[] }> => {
  let reuse: T | null = null;
  const stale: T[] = [];
  for (const document of earlier) {
    if (!reuse && document.status !== "failed" && (await storedSha256(document)) === fixtureSha256) reuse = document;
    else stale.push(document);
  }
  return { reuse, stale };
};

/** The workspace reads and writes `ensureReplyBlockTarget` makes, narrowed so a test can hand it fakes. */
interface ReplyBlockTargetPorts {
  workspaces: { findById(workspaceId: string): Promise<{ accountId: string } | null> };
  workspaceService: {
    listForAccount(accountId: string): Promise<Array<{ id: string; name: string }>>;
    create(accountId: string, name: string): Promise<{ id: string }>;
  };
  agentService: { resolve(workspaceId: string): Promise<{ id: string }> };
}

/**
 * The workspace and agent the reply block cases (or, by name, the tool-card cases) run on: a
 * workspace in the run target's own account, created on the first run and found by name after. It goes through the account rather
 * than registering one, since a single-organization install closes registration after its first
 * account. A sign-in lands on an account's newest workspace when none is named
 * `DEFAULT_WORKSPACE_NAME`, so in such an account it refuses to create one rather than become
 * where its people sign in.
 */
export const ensureReplyBlockTarget = async (
  ports: ReplyBlockTargetPorts,
  targetWorkspaceId: string,
  workspaceName: string = REPLY_BLOCK_EVAL_WORKSPACE_NAME,
): Promise<{ workspaceId: string; agentId: string }> => {
  const target = await ports.workspaces.findById(targetWorkspaceId);
  if (!target) {
    throw new Error(`Workspace ${targetWorkspaceId} not found; the "${workspaceName}" cases run in a workspace beside it.`);
  }
  const workspaces = await ports.workspaceService.listForAccount(target.accountId);
  const existing = workspaces.find((workspace) => workspace.name === workspaceName);
  if (!existing && !workspaces.some((workspace) => workspace.name === DEFAULT_WORKSPACE_NAME)) {
    throw new Error(
      `The account of workspace ${targetWorkspaceId} has no "${DEFAULT_WORKSPACE_NAME}" workspace, so a new "${workspaceName}" workspace would become where it signs in; point the run at a disposable account.`,
    );
  }
  const workspaceId = existing?.id
    ?? (await ports.workspaceService.create(target.accountId, workspaceName)).id;
  const agent = await ports.agentService.resolve(workspaceId);
  return { workspaceId, agentId: agent.id };
};

/**
 * Seeds the reply block fixtures' stored images once their documents are processed, written as
 * image capture would leave them: stored, a cover as its document's primary image, a photo from
 * within a page anchored to the page's first chunk. The renditions name objects no eval reads, since a turn only offers the
 * images and never serves them. Returns how many rows it wrote.
 */
export const seedReplyBlockImages = async (
  db: Db,
  workspaceId: string,
  documentIds: ReadonlyMap<string, string>,
): Promise<number> => {
  let seeded = 0;
  for (const [fixtureDocumentId, images] of Object.entries(replyBlockImages)) {
    const documentId = documentIds.get(fixtureDocumentId);
    if (!documentId) {
      continue;
    }
    const firstChunk = await db.selectFrom("chunks").select("id")
      .where("document_id", "=", documentId)
      .orderBy("chunk_index")
      .executeTakeFirst();
    for (const [position, image] of images.entries()) {
      const chunkId = image.role === "inline" ? firstChunk?.id ?? null : null;
      const objectPath = `${workspaceStoragePrefix(workspaceId)}document-image-eval-${position}`;
      const result = await db.insertInto("document_images")
        .values({
          workspace_id: workspaceId,
          document_id: documentId,
          chunk_id: chunkId,
          role: image.role,
          status: "stored",
          position,
          source_url: image.sourceUrl,
          alt: image.alt,
          caption: image.caption ?? null,
          width: image.width,
          height: image.height,
          sha256: createHash("sha256").update(image.sourceUrl).digest("hex"),
          renditions: toJsonb(DOCUMENT_IMAGE_RENDITION_WIDTHS.map((width) => ({ width, bucket: "eval", objectPath: `${objectPath}-w${width}`, generation: null, sizeBytes: 1 }))),
        })
        .onConflict((conflict) => conflict.columns(["document_id", "source_url"]).doUpdateSet({ chunk_id: chunkId }))
        .executeTakeFirst();
      seeded += Number(result.numInsertedOrUpdatedRows ?? 0n);
    }
  }
  return seeded;
};
