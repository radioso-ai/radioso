import { z } from "zod";

import { backgroundJobHandler, type BackgroundJobHandlerRegistration } from "../../shared/background-jobs/index.js";
import { renderPromptTemplate } from "../../shared/infra/prompts/promptLoader.js";
import { slotOf } from "./briefFacts.js";
import type { BriefRecord, BriefSlotRecord, BriefStore, OnboardingMessages } from "./contracts/briefs.js";
import { offerAwaitedJobDescription } from "./jobDescriptionOffer.js";
import type { DraftAnswerProbe, OnboardingModelCalls } from "./contracts/reading.js";
import { NAME_MAX_LENGTH, VOICE_LINE_MAX_LENGTH, VOICE_STYLE_MAX_LENGTH, type SlotSkipReason, type SlotValue } from "./contracts/slots.js";
import { identityOptionsJob, questionDigest } from "./jobs.js";
import { completed, logModelFailure, runOnboardingJob, skipped, type OnboardingJobResult, type OnboardingObservability } from "./observability.js";
import { clipAtSentence, serializeForPrompt } from "./promptData.js";

const IDENTITY_OPTIONS_PROMPT_PATH = "onboarding/identity-options.md";
const OPTIONS_PER_KIND = 3;
const LABEL_MAX_LENGTH = 80;
const GREETING_MAX_LENGTH = 500;
const SAMPLE_MAX_LENGTH = 1500;
const NAME_REASON_MAX_LENGTH = 300;
/** The JSON around the text: keys, quotes and the source ids. */
const STRUCTURE_TOKENS = 600;

/**
 * The output budget for the characters the options may take. A token per character covers the
 * scripts that spend one on every letter or two, so a Greek sample never cuts the JSON short; the
 * budget is a ceiling, and the model is billed only for what it writes.
 */
const outputTokensFor = (withSamples: boolean): number =>
  OPTIONS_PER_KIND * (LABEL_MAX_LENGTH + VOICE_LINE_MAX_LENGTH + VOICE_STYLE_MAX_LENGTH + GREETING_MAX_LENGTH + (withSamples ? SAMPLE_MAX_LENGTH : 0))
  + OPTIONS_PER_KIND * (NAME_MAX_LENGTH + NAME_REASON_MAX_LENGTH)
  + STRUCTURE_TOKENS;

interface IdentityOptionsJobDependencies extends OnboardingObservability {
  readonly briefs: BriefStore;
  readonly answers: Pick<DraftAnswerProbe, "readAnswer">;
  readonly models: OnboardingModelCalls;
  /** The brief's thread, where a job description Ray waited for is offered once the options land. */
  readonly messages?: OnboardingMessages | null;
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
      label: operator(voice.label, LABEL_MAX_LENGTH),
      line: operator(voice.line, VOICE_LINE_MAX_LENGTH),
      style: operator(voice.style, VOICE_STYLE_MAX_LENGTH),
      greeting: visitor(voice.greeting, GREETING_MAX_LENGTH),
      sample: voice.sample === null ? null : visitor(voice.sample, SAMPLE_MAX_LENGTH),
      sourceRef: samples.find((_sample, index) => sampleId(index) === voice.sourceSample)?.sourceRef ?? null,
    })),
    names: parsed.data.names.slice(0, OPTIONS_PER_KIND).map((name) => ({ text: visitor(name.text, NAME_MAX_LENGTH), reason: operator(name.reason, NAME_REASON_MAX_LENGTH) })),
    noVoiceInSource: !input.samples?.found || samples.length === 0,
  };
};

/** The first answer this job was asked about, while it is still the brief's; "gone" when the brief has moved on. */
const answerFor = (slots: readonly BriefSlotRecord[], digest: string | null): SlotValue<"first_answer"> | null | "gone" => {
  const answer = slotOf(slots, "first_answer")?.value ?? null;
  if (digest === null) return answer === null ? null : "gone";
  return answer && questionDigest(answer.question) === digest ? answer : "gone";
};

const askModel = async (deps: IdentityOptionsJobDependencies, brief: BriefRecord, payload: Payload, input: { prompt: string; withSamples: boolean }, signal: AbortSignal): Promise<string> =>
  deps.models.complete({
    workspaceId: brief.workspaceId,
    agentId: brief.agentId,
    operation: "identity_options",
    attemptKey: `${identityOptionsJob.kind}:${brief.id}:${payload.questionDigest ?? "unanswered"}`,
    prompt: input.prompt,
    schemaName: "onboarding_identity_options",
    schema: IDENTITY_RESPONSE_SCHEMA,
    maxOutputTokens: outputTokensFor(input.withSamples),
    signal,
  }).catch((error: unknown) => {
    logModelFailure(deps, { workspaceId: brief.workspaceId, briefId: brief.id, job: identityOptionsJob.kind, failure: "model_failed", error });
    throw error;
  });

/** Writes the options skipped with why, only while the brief holds none: options already written stay. */
const skipOptions = async (deps: IdentityOptionsJobDependencies, briefId: string, skipReason: SlotSkipReason): Promise<void> => {
  await deps.briefs.writeSlot({ briefId, key: "voice_options", value: { skipReason }, origin: "generated", status: "skipped", sourceRef: null, replaceOnlyOrigins: [] });
};

const identityOptions = async (deps: IdentityOptionsJobDependencies, payload: Payload, signal: AbortSignal): Promise<OnboardingJobResult> => {
  const brief = await deps.briefs.find(payload);
  if (!brief) return skipped("brief_gone");
  if (brief.signedAt !== null) return skipped("already_done");
  const slots = await deps.briefs.listSlots(brief.id);
  const answer = answerFor(slots, payload.questionDigest);
  if (answer === "gone") return skipped("stale_question");
  const samples = slotOf(slots, "voice_samples")?.value ?? null;
  const businessName = slotOf(slots, "business_name")?.value?.text ?? null;
  // Without an answer, a sample or a name there is nothing to suggest a voice from: the options are
  // skipped, so the job description goes on without them, and sync asks again once a first read lands.
  if (answer === null && samples === null && businessName === null) {
    await skipOptions(deps, brief.id, "nothing_to_suggest_from");
    return skipped("not_ready");
  }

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
  const options = toOptions(await askModel(deps, brief, payload, { prompt, withSamples: answerText !== null }, signal), { samples, operatorLanguage: brief.operatorLanguage, agentLanguage: brief.agentLanguage });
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
    (payload, context) => runOnboardingJob(deps, { kind: identityOptionsJob.kind, ...payload }, context, async () => {
      const result = await identityOptions(deps, payload, context.signal);
      await offerAwaitedJobDescription(deps, payload);
      return result;
    }),
    {
      // Options that never came are skipped, so the job description stops waiting for them. A skip
      // for want of material becomes a failure, so sync stops asking again.
      onDeadLetter: async (payload) => {
        if (!payload || !(await deps.briefs.find(payload))) return;
        const current = slotOf(await deps.briefs.listSlots(payload.briefId), "voice_options");
        if (!current || current.record.status === "skipped") {
          await deps.briefs.writeSlot({ briefId: payload.briefId, key: "voice_options", value: { skipReason: "options_failed" }, origin: "generated", status: "skipped", sourceRef: null });
        }
        await offerAwaitedJobDescription(deps, payload);
      },
    },
  );
