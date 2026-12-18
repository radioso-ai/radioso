import { randomUUID } from "node:crypto";

import { z } from "zod";

import { canonicalLocaleTagOf } from "../../shared/domain/locale.js";
import { renderPromptTemplate } from "../../shared/infra/prompts/promptLoader.js";
import type { LanguageDetector, OnboardingModelCalls } from "./contracts/reading.js";
import { serializeForPrompt } from "./promptData.js";

const LANGUAGE_PROMPT_PATH = "onboarding/detect-language.md";
const LANGUAGE_RESPONSE_SCHEMA = { type: "object", additionalProperties: false, required: ["tag"], properties: { tag: { type: ["string", "null"] } } };
const languageOutputSchema = z.object({ tag: z.string().nullable() });

/** The tag a model answer names, canonical; null for an answer that is no BCP 47 tag, such as a language's name. */
const tagOf = (raw: string): string | null => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const output = languageOutputSchema.safeParse(parsed);
  return output.success ? canonicalLocaleTagOf(output.data.tag) ?? null : null;
};

/**
 * The brief's language detector: the language of the operator's material, or of their question,
 * as a BCP 47 tag the brief stores and signing writes as the agent's locale. The tag is asked for
 * by the prompt's schema and checked against the runtime's own locale rules, so a model that names
 * the language instead is read as not knowing it.
 */
export const createLanguageDetector = (models: Pick<OnboardingModelCalls, "complete">): LanguageDetector => ({
  detect: async ({ workspaceId, agentId, text, signal }) => tagOf(await models.complete({
    workspaceId,
    agentId,
    operation: "language",
    attemptKey: `onboarding.language:${randomUUID()}`,
    prompt: renderPromptTemplate(LANGUAGE_PROMPT_PATH, { text: serializeForPrompt(text) }),
    schemaName: "onboarding_language",
    schema: LANGUAGE_RESPONSE_SCHEMA,
    maxOutputTokens: 32,
    signal,
  })),
});
