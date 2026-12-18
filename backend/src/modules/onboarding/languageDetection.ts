import { randomUUID } from "node:crypto";

import { z } from "zod";

import { CHAT_BEHAVIOR } from "../../shared/domain/behaviorConfig.js";
import { canonicalLocaleTagOf } from "../../shared/domain/locale.js";
import { renderPromptTemplate } from "../../shared/infra/prompts/promptLoader.js";
import type { LanguageDetector, OnboardingModelCalls } from "./contracts/reading.js";
import type { OnboardingObservability } from "./observability.js";
import { serializeForPrompt } from "./promptData.js";

const LANGUAGE_PROMPT_PATH = "onboarding/detect-language.md";
const LANGUAGE_RESPONSE_SCHEMA = { type: "object", additionalProperties: false, required: ["tag"], properties: { tag: { type: ["string", "null"] } } };
const languageOutputSchema = z.object({ tag: z.string().nullable() });
/** Room for the tag and the JSON around it, with the reasoning a minimal effort still spends. */
const LANGUAGE_OUTPUT_TOKENS = 128;

/** Why a detection answered no language: the model call failed, its answer was out of shape, or it named something that is no tag. */
type DetectionFailure = "model_failed" | "unparseable" | "not_a_tag";

/** The tag a model answer names, canonical; null when the model cannot tell, and the failure otherwise. */
const tagOf = (raw: string): { readonly tag: string | null } | { readonly failure: DetectionFailure } => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { failure: "unparseable" };
  }
  const output = languageOutputSchema.safeParse(parsed);
  if (!output.success) return { failure: "unparseable" };
  if (output.data.tag === null) return { tag: null };
  const tag = canonicalLocaleTagOf(output.data.tag);
  return tag === undefined ? { failure: "not_a_tag" } : { tag };
};

/**
 * The brief's language detector: the language of the operator's material, or of their question,
 * as a BCP 47 tag the brief stores and signing writes as the agent's locale. The tag is asked for
 * by the prompt's schema and checked against the runtime's own locale rules, so a model that names
 * the language instead is read as not knowing it. A detection that fails answers null, so the brief
 * reads on, and is logged by its reason alone.
 */
export const createLanguageDetector = (models: Pick<OnboardingModelCalls, "complete">, observability: Pick<OnboardingObservability, "logger"> = {}): LanguageDetector => ({
  detect: async ({ workspaceId, agentId, text, signal }) => {
    const result = await models.complete({
      workspaceId,
      agentId,
      operation: "language",
      attemptKey: `onboarding.language:${randomUUID()}`,
      prompt: renderPromptTemplate(LANGUAGE_PROMPT_PATH, { text: serializeForPrompt(text) }),
      schemaName: "onboarding_language",
      schema: LANGUAGE_RESPONSE_SCHEMA,
      maxOutputTokens: LANGUAGE_OUTPUT_TOKENS,
      reasoningEffort: CHAT_BEHAVIOR.intentRouting.reasoningEffort,
      signal,
    }).then(tagOf, (): { failure: DetectionFailure } => ({ failure: "model_failed" }));
    if ("tag" in result) return result.tag;
    observability.logger?.warn({ workspaceId, agentId, reason: result.failure }, "onboarding_language_detection_failed");
    return null;
  },
});
