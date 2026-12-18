import { z } from "zod";

import { backgroundJobHandler, type BackgroundJobHandlerRegistration } from "../../shared/background-jobs/index.js";
import { renderPromptTemplate } from "../../shared/infra/prompts/promptLoader.js";
import { readBriefFacts, slotOf } from "./briefFacts.js";
import type { BriefRecord, BriefStore } from "./contracts/briefs.js";
import type { DocumentExcerpts, KeyPageReader, KeyPageText, LanguageDetector, OnboardingModelCalls, SourceProgress } from "./contracts/reading.js";
import { OPERATOR_ORIGINS, slotOrigins, type SlotKey, type SlotSourceRef } from "./contracts/slots.js";
import { firstReadJob } from "./jobs.js";
import { completed, logModelFailure, runOnboardingJob, skipped, type OnboardingJobResult, type OnboardingObservability } from "./observability.js";
import { serializeForPrompt } from "./promptData.js";

const FIRST_READ_PROMPT_PATH = "onboarding/first-read.md";

const CHUNKS_PER_DOCUMENT = 12;
const PAGE_TEXT_LIMIT = 1_500;
const CHUNK_TEXT_LIMIT = 800;
const NOTE_TEXT_LIMIT = 1_000;
const EXCERPTS_TEXT_BUDGET = 24_000;
const LANGUAGE_SAMPLE_LENGTH = 2_000;
/** Each site's key pages get this long, whatever the other sites do, inside the job's 120 seconds. */
const SITE_READ_BUDGET_MS = 30_000;

interface FirstReadJobDependencies extends OnboardingObservability {
  readonly briefs: BriefStore;
  readonly progress: SourceProgress;
  readonly keyPages: KeyPageReader;
  readonly excerpts: DocumentExcerpts;
  readonly languages: LanguageDetector;
  readonly models: OnboardingModelCalls;
}

interface Excerpt {
  readonly id: string;
  readonly source: "page" | "document" | "notes";
  readonly title: string | null;
  readonly page: number | null;
  readonly text: string;
  readonly ref: SlotSourceRef;
}

const confidence = z.enum(["high", "medium", "low"]);
const clipped = (max: number) => z.string().trim().min(1).transform((value) => value.slice(0, max));

/** What the model returns, as the prompt asks for it; every finding names the excerpt it came from. */
const firstReadOutputSchema = z.object({
  businessName: z.object({ text: clipped(200), confidence, excerptId: z.string() }).nullable(),
  contactEmail: z.object({ email: z.string().trim(), confidence, excerptId: z.string() }).nullable(),
  likelyQuestions: z.array(z.object({ text: clipped(300), confidence, excerptId: z.string() })).transform((items) => items.slice(0, 3)),
  needsPerson: z.array(z.object({ situation: clipped(300), quote: z.string().trim().transform((value) => value.slice(0, 300)), confidence, excerptId: z.string() })).transform((items) => items.slice(0, 2)),
  voice: z.object({
    found: z.boolean(),
    samples: z.array(z.object({ label: clipped(80), excerpt: clipped(400), excerptId: z.string() })).transform((items) => items.slice(0, 3)),
  }),
});

const stringField = { type: "string" };
const confidenceField = { type: "string", enum: ["high", "medium", "low"] };
const object = (properties: Record<string, unknown>) => ({ type: "object", additionalProperties: false, required: Object.keys(properties), properties });
const nullable = (schema: Record<string, unknown>) => ({ anyOf: [schema, { type: "null" }] });

const FIRST_READ_RESPONSE_SCHEMA = object({
  businessName: nullable(object({ text: stringField, confidence: confidenceField, excerptId: stringField })),
  contactEmail: nullable(object({ email: stringField, confidence: confidenceField, excerptId: stringField })),
  likelyQuestions: { type: "array", items: object({ text: stringField, confidence: confidenceField, excerptId: stringField }) },
  needsPerson: { type: "array", items: object({ situation: stringField, quote: stringField, confidence: confidenceField, excerptId: stringField }) },
  voice: object({ found: { type: "boolean" }, samples: { type: "array", items: object({ label: stringField, excerpt: stringField, excerptId: stringField }) } }),
});

class FirstReadOutputError extends Error {
  constructor() {
    super("The first read's model answer did not match its schema");
    this.name = "FirstReadOutputError";
  }
}

const parseOutput = (raw: string): z.infer<typeof firstReadOutputSchema> | null => {
  try {
    const parsed = firstReadOutputSchema.safeParse(JSON.parse(raw.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "")));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
};

class SiteReadTimeoutError extends Error {
  constructor() {
    super("A site's key pages took longer than their budget");
    this.name = "SiteReadTimeoutError";
  }
}

/**
 * One site's key pages within its own budget. A site that fails or runs out of time gives no
 * pages, logged by its error class, so the other sources' findings still land; only the job's own
 * stop ends the read.
 */
const readSite = async (deps: FirstReadJobDependencies, brief: BriefRecord, source: { id: string; url: string }, signal: AbortSignal): Promise<KeyPageText[]> => {
  const budget = new AbortController();
  const timer = setTimeout(() => budget.abort(new SiteReadTimeoutError()), SITE_READ_BUDGET_MS);
  const siteSignal = AbortSignal.any([signal, budget.signal]);
  const stopped = new Promise<never>((_, reject) => {
    siteSignal.addEventListener("abort", () => reject(siteSignal.reason instanceof Error ? siteSignal.reason : new SiteReadTimeoutError()), { once: true });
  });
  try {
    return await Promise.race([deps.keyPages.read({ url: source.url, signal: siteSignal }), stopped]);
  } catch (error) {
    if (signal.aborted) throw error;
    deps.logger?.warn(
      { workspaceId: brief.workspaceId, briefId: brief.id, job: firstReadJob.kind, sourceId: source.id, errorClass: error instanceof Error ? error.name : typeof error },
      "Onboarding first read could not read a site's key pages",
    );
    return [];
  } finally {
    clearTimeout(timer);
  }
};

/**
 * The excerpts of every source, each with its reference: key pages for sites, first chunks for
 * ready files, settled notes; and the documents they came from.
 */
const collectExcerpts = async (deps: FirstReadJobDependencies, brief: BriefRecord, signal: AbortSignal): Promise<{ excerpts: Excerpt[]; documentIds: string[] }> => {
  const facts = await readBriefFacts(deps, brief);
  const perSource = await Promise.all(facts.sources.map(async (source): Promise<Omit<Excerpt, "id">[]> => {
    if (source.record.kind === "website" && source.website?.url) {
      const pages = await readSite(deps, brief, { id: source.record.id, url: source.website.url }, signal);
      return pages.map((page) => ({ source: "page" as const, title: page.title, page: null, text: page.text.slice(0, PAGE_TEXT_LIMIT), ref: { kind: "page" as const, documentId: null, url: page.url } }));
    }
    if (source.document?.status === "ready") {
      const { documentId, title } = source.document;
      const chunks = await deps.excerpts.firstExcerpts({ workspaceId: brief.workspaceId, documentId, limit: CHUNKS_PER_DOCUMENT });
      return chunks.map((chunk) => ({ source: "document" as const, title, page: chunk.page, text: chunk.text.slice(0, CHUNK_TEXT_LIMIT), ref: { kind: "document" as const, documentId, page: chunk.page } }));
    }
    return [];
  }));
  const excerpts = perSource.flat();
  for (const note of slotOf(facts.slots, "notes")?.value?.items ?? []) {
    excerpts.push({ source: "notes", title: null, page: null, text: note.text.slice(0, NOTE_TEXT_LIMIT), ref: { kind: "operator", copilotMessageId: null } });
  }
  let budget = EXCERPTS_TEXT_BUDGET;
  return {
    excerpts: excerpts
      .filter((excerpt) => excerpt.text.trim().length > 0)
      .filter((excerpt) => (budget -= excerpt.text.length) >= 0)
      .map((excerpt, index) => ({ ...excerpt, id: `E${index + 1}` })),
    documentIds: facts.sources.flatMap((source) => source.document?.status === "ready" ? [source.document.documentId] : []),
  };
};

const writeFindings = async (deps: FirstReadJobDependencies, briefId: string, excerpts: readonly Excerpt[], output: z.infer<typeof firstReadOutputSchema>) => {
  const refOf = (excerptId: string): SlotSourceRef | null => excerpts.find((excerpt) => excerpt.id === excerptId)?.ref ?? null;
  // A job proposes; it replaces only what a job proposed before, never an operator's answer.
  const replaceOnlyOrigins = slotOrigins.filter((origin) => !OPERATOR_ORIGINS.includes(origin));
  const propose = (key: SlotKey, value: unknown, sourceRef: SlotSourceRef | null) =>
    deps.briefs.writeSlot({ briefId, key, value, origin: "source", status: "proposed", sourceRef, replaceOnlyOrigins });

  if (output.businessName) {
    await propose("business_name", { text: output.businessName.text, confidence: output.businessName.confidence }, refOf(output.businessName.excerptId));
  }
  if (output.contactEmail && z.string().email().max(254).safeParse(output.contactEmail.email).success) {
    await propose("contact_email", { email: output.contactEmail.email, confidence: output.contactEmail.confidence }, refOf(output.contactEmail.excerptId));
  }
  await propose("likely_questions", { items: output.likelyQuestions.map((item) => ({ text: item.text, confidence: item.confidence, sourceRef: refOf(item.excerptId) })) }, null);
  await propose("needs_person", { items: output.needsPerson.map((item) => ({ situation: item.situation, quote: item.quote, confidence: item.confidence, sourceRef: refOf(item.excerptId) })) }, null);
  await propose("voice_samples", {
    found: output.voice.found,
    samples: output.voice.found ? output.voice.samples.map((sample) => ({ label: sample.label, excerpt: sample.excerpt, sourceRef: refOf(sample.excerptId) })) : [],
  }, null);
};

const firstRead = async (deps: FirstReadJobDependencies, payload: { workspaceId: string; briefId: string }, signal: AbortSignal): Promise<OnboardingJobResult> => {
  const brief = await deps.briefs.find(payload);
  if (!brief) return skipped("brief_gone");
  const { excerpts, documentIds } = await collectExcerpts(deps, brief, signal);
  if (excerpts.length === 0) return skipped("not_ready");

  const sample = excerpts.map((excerpt) => excerpt.text).join("\n").slice(0, LANGUAGE_SAMPLE_LENGTH);
  const detected = await deps.languages.detect({ workspaceId: brief.workspaceId, agentId: brief.agentId, text: sample, signal }).catch(() => null);
  if (detected) {
    await deps.briefs.setAgentLanguage({ briefId: brief.id, tag: detected });
    await deps.briefs.writeSlot({ briefId: brief.id, key: "agent_language", value: { tag: detected }, origin: "source", status: "proposed", sourceRef: null, replaceOnlyOrigins: ["source"] });
  }
  const agentLanguage = brief.agentLanguage ?? detected;

  const prompt = renderPromptTemplate(FIRST_READ_PROMPT_PATH, {
    operator_language: brief.operatorLanguage ?? "unknown",
    agent_language: agentLanguage ?? "unknown",
    excerpts: serializeForPrompt(excerpts.map(({ id, source, title, page, text }) => ({ id, source, title, page, text }))),
  });
  const raw = await deps.models.complete({
    workspaceId: brief.workspaceId,
    agentId: brief.agentId,
    operation: "first_read",
    attemptKey: `onboarding.first_read:${brief.id}:${brief.version}`,
    prompt,
    schemaName: "onboarding_first_read",
    schema: FIRST_READ_RESPONSE_SCHEMA,
    maxOutputTokens: 1_500,
    signal,
  }).catch((error: unknown) => {
    logModelFailure(deps, { workspaceId: brief.workspaceId, briefId: brief.id, job: firstReadJob.kind, failure: "model_failed", error });
    throw error;
  });
  const output = parseOutput(raw);
  if (!output) {
    logModelFailure(deps, { workspaceId: brief.workspaceId, briefId: brief.id, job: firstReadJob.kind, failure: "invalid_output" });
    throw new FirstReadOutputError();
  }
  await writeFindings(deps, brief.id, excerpts, output);
  // Read now, so a sync that sees these files ready asks for no second read.
  if (documentIds.length > 0) await deps.briefs.markDocumentsRead({ briefId: brief.id, documentIds });
  return completed;
};

/** `onboarding.first_read`: the source-neutral first read, from the excerpts to typed, referenced findings. */
export const createFirstReadJobHandler = (deps: FirstReadJobDependencies): BackgroundJobHandlerRegistration =>
  backgroundJobHandler(firstReadJob, (payload, context) =>
    runOnboardingJob(deps, { kind: firstReadJob.kind, ...payload }, context, () => firstRead(deps, payload, context.signal)));
