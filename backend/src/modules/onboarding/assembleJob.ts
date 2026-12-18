import { z } from "zod";

import { backgroundJobHandler, type BackgroundJobHandlerRegistration } from "../../shared/background-jobs/index.js";
import { renderPromptTemplate } from "../../shared/infra/prompts/promptLoader.js";
import { slotOf } from "./briefFacts.js";
import type { BriefRecord, BriefStore } from "./contracts/briefs.js";
import type { OnboardingModelCalls, PackDraft, PackDrafter } from "./contracts/reading.js";
import { OPERATOR_ORIGINS, PURPOSE_MAX_LENGTH, slotOrigins, type SlotKey, type SlotValue } from "./contracts/slots.js";
import { assembleJob, procedureDigest } from "./jobs.js";
import { completed, logModelFailure, runOnboardingJob, skipped, type OnboardingJobResult, type OnboardingObservability } from "./observability.js";
import { serializeForPrompt } from "./promptData.js";

const PURPOSE_PROMPT_PATH = "onboarding/purpose.md";

interface AssembleJobDependencies extends OnboardingObservability {
  readonly briefs: BriefStore;
  readonly packs: PackDrafter;
  readonly models: OnboardingModelCalls;
}

const purposeOutputSchema = z.object({ text: z.string().trim().min(1) });
const PURPOSE_RESPONSE_SCHEMA = { type: "object", additionalProperties: false, required: ["text"], properties: { text: { type: "string" } } };

class PurposeOutputError extends Error {
  constructor() {
    super("The purpose's model answer did not match its schema");
    this.name = "PurposeOutputError";
  }
}

const segmenter = (granularity: "sentence" | "grapheme", language: string | null): Intl.Segmenter => {
  try {
    return new Intl.Segmenter(language ?? undefined, { granularity });
  } catch {
    return new Intl.Segmenter(undefined, { granularity });
  }
};

/**
 * The longest run of whole sentences within `max` characters, by the language's own sentence rules.
 * A first sentence that is itself too long is cut at a character boundary, never inside a surrogate pair.
 */
const clipAtSentence = (text: string, max: number, language: string | null): string => {
  if (text.length <= max) return text;
  let kept = "";
  for (const { segment } of segmenter("sentence", language).segment(text)) {
    if ((kept + segment).length > max) break;
    kept += segment;
  }
  if (kept.trim().length > 0) return kept.trimEnd();
  let cut = "";
  for (const { segment } of segmenter("grapheme", language).segment(text)) {
    if ((cut + segment).length > max) break;
    cut += segment;
  }
  return cut.trimEnd();
};

const parsePurpose = (raw: string, language: string | null): string | null => {
  try {
    const parsed = purposeOutputSchema.safeParse(JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "")));
    return parsed.success ? clipAtSentence(parsed.data.text, PURPOSE_MAX_LENGTH, language) : null;
  } catch {
    return null;
  }
};

/** The operator's current procedure while it is the one this job was asked about; null once it changed or went. */
const currentProcedure = async (briefs: BriefStore, brief: BriefRecord, digest: string): Promise<{ text: string } | null | "gone"> => {
  const slot = slotOf(await briefs.listSlots(brief.id), "procedure");
  if (!slot || slot.record.status !== "settled" || !slot.value) return "gone";
  return procedureDigest(slot.value.text) === digest ? slot.value : null;
};

const businessFacts = async (briefs: BriefStore, briefId: string) => {
  const slots = await briefs.listSlots(briefId);
  const businessName = slotOf(slots, "business_name")?.value?.text;
  const firstQuestion = slotOf(slots, "first_question")?.value?.text;
  const handOffSituations = (slotOf(slots, "needs_person")?.value?.items ?? []).map((item) => item.situation);
  return {
    ...(businessName ? { businessName } : {}),
    ...(firstQuestion ? { firstQuestion } : {}),
    ...(handOffSituations.length > 0 ? { handOffSituations } : {}),
  };
};

const replaceOnlyOrigins = slotOrigins.filter((origin) => !OPERATOR_ORIGINS.includes(origin));

/** A job writes what it generated and replaces only what a job wrote before: never the operator's edits. */
const writeGenerated = (deps: AssembleJobDependencies, briefId: string, key: SlotKey, value: unknown, status: "proposed" | "skipped") =>
  deps.briefs.writeSlot({ briefId, key, value, origin: "generated", status, sourceRef: null, replaceOnlyOrigins });

const writePack = async (deps: AssembleJobDependencies, briefId: string, pack: PackDraft): Promise<void> => {
  if (pack.routine) await writeGenerated(deps, briefId, "routine", pack.routine, "proposed");
  else await writeGenerated(deps, briefId, "routine", {}, "skipped");
  const neverList: SlotValue<"never_list"> = {
    items: pack.directives.map((directive, index) => ({ itemKey: `directive-${index + 1}`, directive, origin: "generated", kept: true })),
  };
  await writeGenerated(deps, briefId, "never_list", neverList, "proposed");
};

const askPurpose = async (
  deps: AssembleJobDependencies,
  brief: BriefRecord,
  digest: string,
  procedure: string,
  facts: { businessName?: string; firstQuestion?: string },
  signal: AbortSignal,
): Promise<string> => {
  const raw = await deps.models.complete({
    workspaceId: brief.workspaceId,
    agentId: brief.agentId,
    operation: "purpose",
    attemptKey: `${assembleJob.kind}:${brief.id}:${digest}`,
    prompt: renderPromptTemplate(PURPOSE_PROMPT_PATH, {
      operator_language: serializeForPrompt(brief.operatorLanguage ?? "unknown"),
      agent_language: serializeForPrompt(brief.agentLanguage ?? "unknown"),
      business_name: serializeForPrompt(facts.businessName ?? null),
      first_question: serializeForPrompt(facts.firstQuestion ?? null),
      procedure: serializeForPrompt(procedure),
    }),
    schemaName: "onboarding_purpose",
    schema: PURPOSE_RESPONSE_SCHEMA,
    maxOutputTokens: 600,
    signal,
  }).catch((error: unknown) => {
    logModelFailure(deps, { workspaceId: brief.workspaceId, briefId: brief.id, job: assembleJob.kind, failure: "model_failed", error });
    throw error;
  });
  const purpose = parsePurpose(raw, brief.operatorLanguage);
  if (!purpose) {
    logModelFailure(deps, { workspaceId: brief.workspaceId, briefId: brief.id, job: assembleJob.kind, failure: "invalid_output" });
    throw new PurposeOutputError();
  }
  return purpose;
};

const assemble = async (
  deps: AssembleJobDependencies,
  payload: { workspaceId: string; briefId: string; procedureDigest: string },
  signal: AbortSignal,
): Promise<OnboardingJobResult> => {
  const brief = await deps.briefs.find(payload);
  if (!brief) return skipped("brief_gone");
  const procedure = await currentProcedure(deps.briefs, brief, payload.procedureDigest);
  if (procedure === "gone") return skipped("not_ready");
  if (procedure === null) return skipped("stale_answer");
  const facts = await businessFacts(deps.briefs, brief.id);

  // The purpose and the pack are independent: either may fail without losing the other's result.
  const [purpose, pack] = await Promise.allSettled([
    askPurpose(deps, brief, payload.procedureDigest, procedure.text, facts, signal),
    deps.packs.draft({
      workspaceId: brief.workspaceId,
      agentId: brief.agentId,
      purpose: procedure.text,
      procedure: procedure.text,
      facts,
      language: brief.agentLanguage,
      signal,
    }),
  ]);
  // The draft takes a while: if the operator changed the procedure meanwhile, the next job owns the write.
  if ((await currentProcedure(deps.briefs, brief, payload.procedureDigest)) === null) return skipped("stale_answer");

  if (pack.status === "fulfilled") {
    await writePack(deps, brief.id, pack.value);
    deps.metrics?.incrementCounter("onboarding_routine_origin_total", {
      help: "Routines drafted for a job description, by how they came to be.",
      labels: { origin: pack.value.routine?.origin ?? "none" },
    });
  }
  if (purpose.status === "fulfilled") await writeGenerated(deps, brief.id, "purpose", { text: purpose.value }, "proposed");
  // A failure retries the whole job, which redoes the other half; the dead-letter hook ends it.
  if (pack.status === "rejected") throw pack.reason;
  if (purpose.status === "rejected") throw purpose.reason;
  return completed;
};

/** What the job leaves when it gives up: each slot it did not write is skipped, so the brief never waits on it. */
const giveUp = async (deps: AssembleJobDependencies, payload: { workspaceId: string; briefId: string; procedureDigest: string } | null): Promise<void> => {
  if (!payload) return;
  const brief = await deps.briefs.find(payload);
  if (!brief) return;
  // A newer procedure has its own job.
  const current = await currentProcedure(deps.briefs, brief, payload.procedureDigest);
  if (typeof current !== "object" || current === null) return;
  const present = new Set((await deps.briefs.listSlots(brief.id)).map((slot) => slot.key));
  for (const key of ["routine", "never_list", "purpose"] as const) {
    if (!present.has(key)) await writeGenerated(deps, brief.id, key, {}, "skipped");
  }
};

/** `onboarding.assemble`: the routine, the never list and the purpose, drafted from the operator's procedure. */
export const createAssembleJobHandler = (deps: AssembleJobDependencies): BackgroundJobHandlerRegistration =>
  backgroundJobHandler(
    assembleJob,
    (payload, context) => runOnboardingJob(deps, { kind: assembleJob.kind, ...payload }, context, () => assemble(deps, payload, context.signal)),
    { onDeadLetter: (payload) => giveUp(deps, payload) },
  );
