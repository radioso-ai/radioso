import { z } from "zod";

import { backgroundJobHandler, type BackgroundJobHandlerRegistration } from "../../shared/background-jobs/index.js";
import { renderPromptTemplate } from "../../shared/infra/prompts/promptLoader.js";
import { slotOf } from "./briefFacts.js";
import type { BriefRecord, BriefSlotRecord, BriefStore } from "./contracts/briefs.js";
import type { DraftAnswerProbe, OnboardingModelCalls } from "./contracts/reading.js";
import { NAME_MAX_LENGTH, VOICE_LINE_MAX_LENGTH, VOICE_STYLE_MAX_LENGTH, type SlotValue } from "./contracts/slots.js";
import { identityOptionsJob, questionDigest } from "./jobs.js";
import { completed, logModelFailure, runOnboardingJob, skipped, type OnboardingJobResult, type OnboardingObservability } from "./observability.js";
import { clipAtSentence, serializeForPrompt } from "./promptData.js";

const IDENTITY_OPTIONS_PROMPT_PATH = "onboarding/identity-options.md";
const OPTIONS_PER_KIND = 3;

interface IdentityOptionsJobDependencies extends OnboardingObservability {
  readonly briefs: BriefStore;
  readonly answers: Pick<DraftAnswerProbe, "readAnswer">;
  readonly models: OnboardingModelCalls;
}

type Payload = { workspaceId: string; briefId: string; questionDigest: string | null };

const text = z.string().trim().min(1);
const identityOutputSchema = z.object({
  voices: z.array(z.object({ label: text, line: text, style: text, greeting: text, sample: text.nullable(), sourceSample: z.string().nullable() })).min(1),
  names: z.array(z.object({ text, reason: text })).min(1),
});

const stringField = { type: "string" };
const nullableString = { anyOf: [stringField, { type: "null" }] };
const object = (properties: Record<string, unknown>) => ({ type: "object", additionalProperties: false, required: Object.keys(properties), properties });
const IDENTITY_RESPONSE_SCHEMA = object({
  voices: { type: "array", items: object({ label: stringField, line: stringField, style: stringField, greeting: stringField, sample: nullableString, sourceSample: nullableString }) },
  names: { type: "array", items: object({ text: stringField, reason: stringField }) },
});

class IdentityOptionsOutputError extends Error {
  constructor() {
    super("The identity options' model answer did not match its schema");
    this.name = "IdentityOptionsOutputError";
  }
}

const sampleId = (index: number): string => `V${index + 1}`;

/**
 * The model's options as the slot stores them: at most three of each, every text clipped at a
 * sentence to its share, and each voice tied to the page of the sample it follows.
 */
const toOptions = (raw: string, input: { samples: SlotValue<"voice_samples"> | null; operatorLanguage: string | null; agentLanguage: string | null }): SlotValue<"voice_options"> | null => {
  let parsed;
  try {
    parsed = identityOutputSchema.safeParse(JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "")));
  } catch {
    return null;
  }
  if (!parsed.success) return null;
  const samples = input.samples?.samples ?? [];
  const operator = (value: string, max: number) => clipAtSentence(value, max, input.operatorLanguage);
  const visitor = (value: string, max: number) => clipAtSentence(value, max, input.agentLanguage);
  return {
    voices: parsed.data.voices.slice(0, OPTIONS_PER_KIND).map((voice) => ({
      label: operator(voice.label, 80),
      line: operator(voice.line, VOICE_LINE_MAX_LENGTH),
      style: operator(voice.style, VOICE_STYLE_MAX_LENGTH),
      greeting: visitor(voice.greeting, 500),
      sample: voice.sample === null ? null : visitor(voice.sample, 1500),
      sourceRef: samples.find((_sample, index) => sampleId(index) === voice.sourceSample)?.sourceRef ?? null,
    })),
    names: parsed.data.names.slice(0, OPTIONS_PER_KIND).map((name) => ({ text: visitor(name.text, NAME_MAX_LENGTH), reason: operator(name.reason, 300) })),
    noVoiceInSource: !input.samples?.found || samples.length === 0,
  };
};

/** The first answer this job was asked about, while it is still the brief's; "gone" when the brief has moved on. */
const answerFor = (slots: readonly BriefSlotRecord[], digest: string | null): SlotValue<"first_answer"> | null | "gone" => {
  const answer = slotOf(slots, "first_answer")?.value ?? null;
  if (digest === null) return answer === null ? null : "gone";
  return answer && questionDigest(answer.question) === digest ? answer : "gone";
};

const askModel = async (deps: IdentityOptionsJobDependencies, brief: BriefRecord, payload: Payload, prompt: string, signal: AbortSignal): Promise<string> =>
  deps.models.complete({
    workspaceId: brief.workspaceId,
    agentId: brief.agentId,
    operation: "identity_options",
    attemptKey: `${identityOptionsJob.kind}:${brief.id}:${payload.questionDigest ?? "unanswered"}`,
    prompt,
    schemaName: "onboarding_identity_options",
    schema: IDENTITY_RESPONSE_SCHEMA,
    maxOutputTokens: 2400,
    signal,
  }).catch((error: unknown) => {
    logModelFailure(deps, { workspaceId: brief.workspaceId, briefId: brief.id, job: identityOptionsJob.kind, failure: "model_failed", error });
    throw error;
  });

const identityOptions = async (deps: IdentityOptionsJobDependencies, payload: Payload, signal: AbortSignal): Promise<OnboardingJobResult> => {
  const brief = await deps.briefs.find(payload);
  if (!brief) return skipped("brief_gone");
  if (brief.signedAt !== null) return skipped("already_done");
  const slots = await deps.briefs.listSlots(brief.id);
  const answer = answerFor(slots, payload.questionDigest);
  if (answer === "gone") return skipped("stale_question");
  const samples = slotOf(slots, "voice_samples")?.value ?? null;
  const businessName = slotOf(slots, "business_name")?.value?.text ?? null;
  // Without an answer, a sample or a name there is nothing to suggest a voice from yet.
  if (answer === null && samples === null && businessName === null) return skipped("not_ready");

  const answerText = answer
    ? await deps.answers.readAnswer({ workspaceId: brief.workspaceId, agentId: brief.agentId, testSessionId: answer.testSessionId, turnId: answer.turnId })
    : null;
  const prompt = renderPromptTemplate(IDENTITY_OPTIONS_PROMPT_PATH, {
    operator_language: serializeForPrompt(brief.operatorLanguage ?? "unknown"),
    agent_language: serializeForPrompt(brief.agentLanguage ?? "unknown"),
    business_name: serializeForPrompt(businessName),
    voice_samples: serializeForPrompt((samples?.samples ?? []).map((sample, index) => ({ id: sampleId(index), label: sample.label, excerpt: sample.excerpt }))),
    first_question: serializeForPrompt(answer?.question ?? null),
    first_answer: serializeForPrompt(answerText),
  });
  const options = toOptions(await askModel(deps, brief, payload, prompt, signal), { samples, operatorLanguage: brief.operatorLanguage, agentLanguage: brief.agentLanguage });
  if (!options) {
    logModelFailure(deps, { workspaceId: brief.workspaceId, briefId: brief.id, job: identityOptionsJob.kind, failure: "invalid_output" });
    throw new IdentityOptionsOutputError();
  }
  // A question asked again while the model ran has its own job.
  if (answerFor(await deps.briefs.listSlots(brief.id), payload.questionDigest) === "gone") return skipped("stale_question");
  await deps.briefs.writeSlot({ briefId: brief.id, key: "voice_options", value: options, origin: "generated", status: "proposed", sourceRef: null });
  return completed;
};

/** `onboarding.identity_options`: the voices and names the operator chooses from, written for the brief's two languages. */
export const createIdentityOptionsJobHandler = (deps: IdentityOptionsJobDependencies): BackgroundJobHandlerRegistration =>
  backgroundJobHandler(
    identityOptionsJob,
    (payload, context) => runOnboardingJob(deps, { kind: identityOptionsJob.kind, ...payload }, context, () => identityOptions(deps, payload, context.signal)),
    {
      // Options that never came are skipped, so the job description stops waiting for them.
      onDeadLetter: async (payload) => {
        if (!payload || !(await deps.briefs.find(payload))) return;
        if ((await deps.briefs.listSlots(payload.briefId)).some((slot) => slot.key === "voice_options")) return;
        await deps.briefs.writeSlot({ briefId: payload.briefId, key: "voice_options", value: {}, origin: "generated", status: "skipped", sourceRef: null });
      },
    },
  );
