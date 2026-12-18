import { z } from "zod";

import { backgroundJobHandler, type BackgroundJobHandlerRegistration } from "../../shared/background-jobs/index.js";
import { renderPromptTemplate } from "../../shared/infra/prompts/promptLoader.js";
import { slotOf } from "./briefFacts.js";
import type { BriefRecord, BriefStore } from "./contracts/briefs.js";
import type { OnboardingModelCalls, PackDraft, PackDrafter } from "./contracts/reading.js";
import { OPERATOR_ORIGINS, PURPOSE_MAX_LENGTH, slotOrigins, type SlotValue } from "./contracts/slots.js";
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

const parsePurpose = (raw: string): string | null => {
  try {
    const parsed = purposeOutputSchema.safeParse(JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "")));
    return parsed.success ? parsed.data.text.slice(0, PURPOSE_MAX_LENGTH).trimEnd() : null;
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

const writeAssembled = async (deps: AssembleJobDependencies, briefId: string, pack: PackDraft, purpose: string): Promise<void> => {
  // A job writes what it generated and replaces only what a job wrote before: never the operator's edits.
  const replaceOnlyOrigins = slotOrigins.filter((origin) => !OPERATOR_ORIGINS.includes(origin));
  if (pack.routine) {
    await deps.briefs.writeSlot({ briefId, key: "routine", value: pack.routine, origin: "generated", status: "proposed", sourceRef: null, replaceOnlyOrigins });
  } else {
    await deps.briefs.writeSlot({ briefId, key: "routine", value: {}, origin: "generated", status: "skipped", sourceRef: null, replaceOnlyOrigins });
  }
  const neverList: SlotValue<"never_list"> = {
    items: pack.directives.map((directive, index) => ({ itemKey: `directive-${index + 1}`, directive, origin: "generated", kept: true })),
  };
  await deps.briefs.writeSlot({ briefId, key: "never_list", value: neverList, origin: "generated", status: "proposed", sourceRef: null, replaceOnlyOrigins });
  await deps.briefs.writeSlot({ briefId, key: "purpose", value: { text: purpose }, origin: "generated", status: "proposed", sourceRef: null, replaceOnlyOrigins });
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

  // The cheap call first: a failure here retries the job before the draft is paid for.
  const raw = await deps.models.complete({
    workspaceId: brief.workspaceId,
    agentId: brief.agentId,
    operation: "purpose",
    attemptKey: `${assembleJob.kind}:${brief.id}:${payload.procedureDigest}`,
    prompt: renderPromptTemplate(PURPOSE_PROMPT_PATH, {
      operator_language: serializeForPrompt(brief.operatorLanguage ?? "unknown"),
      agent_language: serializeForPrompt(brief.agentLanguage ?? "unknown"),
      business_name: serializeForPrompt(facts.businessName ?? null),
      first_question: serializeForPrompt(facts.firstQuestion ?? null),
      procedure: serializeForPrompt(procedure.text),
    }),
    schemaName: "onboarding_purpose",
    schema: PURPOSE_RESPONSE_SCHEMA,
    maxOutputTokens: 600,
    signal,
  }).catch((error: unknown) => {
    logModelFailure(deps, { workspaceId: brief.workspaceId, briefId: brief.id, job: assembleJob.kind, failure: "model_failed", error });
    throw error;
  });
  const purpose = parsePurpose(raw);
  if (!purpose) {
    logModelFailure(deps, { workspaceId: brief.workspaceId, briefId: brief.id, job: assembleJob.kind, failure: "invalid_output" });
    throw new PurposeOutputError();
  }

  const pack = await deps.packs.draft({
    workspaceId: brief.workspaceId,
    agentId: brief.agentId,
    purpose: procedure.text,
    procedure: procedure.text,
    facts,
    language: brief.agentLanguage,
    signal,
  });
  // The draft takes a while: if the operator changed the procedure meanwhile, the next job owns the write.
  if ((await currentProcedure(deps.briefs, brief, payload.procedureDigest)) === null) return skipped("stale_answer");

  await writeAssembled(deps, brief.id, pack, purpose);
  deps.metrics?.incrementCounter("onboarding_routine_origin_total", {
    help: "Routines drafted for a job description, by how they came to be.",
    labels: { origin: pack.routine?.origin ?? "none" },
  });
  return completed;
};

/** `onboarding.assemble`: the routine, the never list and the purpose, drafted from the operator's procedure. */
export const createAssembleJobHandler = (deps: AssembleJobDependencies): BackgroundJobHandlerRegistration =>
  backgroundJobHandler(assembleJob, (payload, context) =>
    runOnboardingJob(deps, { kind: assembleJob.kind, ...payload }, context, () => assemble(deps, payload, context.signal)));
