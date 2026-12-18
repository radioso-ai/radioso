import { randomUUID } from "node:crypto";

import type { ModelCallUsageContext } from "../../shared/domain/modelCallUsageContext.js";
import { normalizeLocaleTag } from "../../shared/domain/locale.js";
import { renderPromptTemplate } from "../../shared/infra/prompts/promptLoader.js";
import { ProviderConfigurationError } from "../../shared/infra/llm/providerTypes.js";
import {
  AgentWizardError,
  assertSafeWebsiteUrl,
  readKeyPages,
  type AgentWizardProgressEvent,
  type CrawlerPort,
} from "./keyPages.js";

export { AgentWizardError, type AgentWizardErrorCode, type AgentWizardProgressEvent, type CrawlerPort } from "./keyPages.js";

interface AgentWizardAgentServicePort {
  create(workspaceId: string, input: {
    name: string;
    customInstruction?: string;
    greetingInstruction?: string;
    retrievalEnabled?: boolean;
  }): Promise<{ id: string; name: string }>;
  update(workspaceId: string, agentId: string, input: Record<string, unknown>): Promise<{ id: string }>;
}

interface AgentWizardDocumentStoragePort {
  upload(input: {
    workspaceId: string;
    documentId: string;
    filename: string;
    mimeType: string;
    buffer: Buffer;
  }): Promise<{ bucket: string; objectPath: string; generation?: string | null; sizeBytes: number }>;
}

interface AgentWizardWebsiteCrawlerPort {
  enqueue(input: {
    accountId?: string | null;
    workspaceId: string;
    url: string;
    limit: number;
  }): Promise<{ jobId: string; sourceId: string | null }>;
}

export interface AgentWizardTextGenerationPort {
  complete(input: {
    operation: ModelCallUsageContext;
    prompt: string;
    systemPrompt?: string;
    temperature?: number;
    maxOutputTokens?: number;
    signal?: AbortSignal;
  }): Promise<string>;
}

type AgentWizardUrlPolicy = (url: string) => Promise<void>;

interface AgentWizardCrawlerLimits {
  defaultLimit: number;
  maxLimit: number;
}

interface WizardAnalysisResult {
  suggestedName: string;
  suggestedCustomInstruction: string;
  suggestedGreetingMessage: string;
  suggestedChunkingStrategy: {
    strategy: "fixed_window" | "structured_semantic";
    reasoning: string;
  };
  screenshotBase64: string | null;
  screenshotUnavailableReason: string | null;
  faviconUrl: string | null;
  pagesAnalyzed: Array<{ url: string; title: string | null }>;
  sourceUrl: string;
  suggestedLocale: string | null;
  suggestedPrivacyPolicyUrl: string | null;
  suggestedContactEmail: string | null;
}

interface WizardCreateInput {
  websiteUrl: string;
  name: string;
  customInstruction?: string;
  greetingInstruction?: string;
  chunkingStrategy?: "fixed_window" | "structured_semantic";
  faviconUrl?: string | null;
  assistantDefaultLocale?: string | null;
  privacyPolicyUrl?: string | null;
  contactEmail?: string | null;
}

/**
 * What did not finish after the agent row already existed. The agent is real either way, so a
 * failure in one of the steps that decorate or feed it is reported rather than thrown: throwing
 * loses the id of an agent that now exists, which leaves the caller unable to link to it, finish it
 * by hand, or tell an operator not to create it a second time.
 */
interface WizardCreateIncomplete {
  step: "configuration" | "ingestion";
  reason: string;
}

interface WizardCreateResult {
  agentId: string;
  crawlJobId: string | null;
  incomplete?: WizardCreateIncomplete;
}

interface AgentWizardDependencies {
  textGenerationClient: AgentWizardTextGenerationPort;
  agentService: AgentWizardAgentServicePort;
  documentStorage: AgentWizardDocumentStoragePort;
  websiteCrawlJobService: AgentWizardWebsiteCrawlerPort;
  crawlerProvider: CrawlerPort;
  assertPublicWebsiteUrl: AgentWizardUrlPolicy;
  crawlerLimits: AgentWizardCrawlerLimits;
  auditService: {
    record(input: {
      accountId?: string | null;
      workspaceId?: string | null;
      eventType: string;
      eventStatus: "success" | "failure";
      metadata?: Record<string, unknown>;
    }): Promise<void>;
  };
  fetchImpl?: typeof fetch;
}

const MAX_CONTENT_LENGTH = 30_000;
const MAX_CANDIDATE_LINKS = 80;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const MIN_MEANINGFUL_CONTENT_LENGTH = 120;

const errorReason = (error: unknown, fallback: string): string =>
  error instanceof Error && error.message.trim().length > 0 ? error.message : fallback;

const createAnalysisSignal = (
  parentSignal: AbortSignal | undefined,
  timeoutMs: number,
) => {
  const controller = new AbortController();
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  const abortFromParent = () => controller.abort();
  parentSignal?.addEventListener("abort", abortFromParent, { once: true });
  if (parentSignal?.aborted) {
    controller.abort();
  }

  return {
    signal: controller.signal,
    get timedOut() {
      return timedOut;
    },
    cleanup() {
      clearTimeout(timeout);
      parentSignal?.removeEventListener("abort", abortFromParent);
    },
  };
};

// Strip characters that could be used to escape prompt structure when a
// URL is interpolated outside the <untrusted_crawled_content> fence.
// Valid HTTP URLs don't contain raw "<" or ">" — Node's URL constructor
// percent-encodes them — but only the parsed form is safe. Be defensive
// and strip them again at the prompt boundary.
const sanitizeUrlForPrompt = (url: string): string =>
  url.replace(/[<>"]/g, "");

const buildAnalysisPrompt = (
  websiteUrl: string,
  pageCount: number,
  content: string,
  candidateLinks: string[],
): string => {
  return renderPromptTemplate("agent-wizard/analyze-website.md", {
    website_url: sanitizeUrlForPrompt(websiteUrl),
    page_count: String(pageCount),
    website_content: content,
    candidate_links: candidateLinks.map(sanitizeUrlForPrompt).join("\n"),
  });
};

const normalizeComparableUrl = (url: string): string | null => {
  try {
    return new URL(url).toString();
  } catch {
    return null;
  }
};

const collectCandidateLinks = (
  pages: Array<{ links?: string[] }>,
  baseUrl: string,
): string[] => {
  const baseOrigin = new URL(baseUrl).origin;
  const seen = new Set<string>();
  const selected: string[] = [];
  for (const page of pages) {
    for (const rawLink of page.links ?? []) {
      if (selected.length >= MAX_CANDIDATE_LINKS) return selected;
      let parsed: URL;
      try {
        parsed = new URL(rawLink, baseUrl);
      } catch {
        continue;
      }
      if (parsed.origin !== baseOrigin) continue;
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
      const normalized = parsed.toString();
      if (seen.has(normalized)) continue;
      seen.add(normalized);
      selected.push(normalized);
    }
  }
  return selected;
};

const normalizeOptionalLocale = (value: unknown): string | null => {
  try {
    return normalizeLocaleTag(value, "language");
  } catch {
    return null;
  }
};

const normalizeOptionalEmail = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 320 || !EMAIL_PATTERN.test(trimmed)) return null;
  return trimmed;
};

interface LlmAnalysisResponse {
  agentName: string;
  customInstruction: string;
  greetingMessage: string;
  contentType: string;
  chunkingStrategy: string;
  chunkingRationale: string;
  language?: string | null;
  privacyPolicyUrl?: string | null;
  contactEmail?: string | null;
}

const parseLlmResponse = (raw: string): LlmAnalysisResponse | null => {
  try {
    const cleaned = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```\s*$/, "").trim();
    const parsed = JSON.parse(cleaned);
    if (
      typeof parsed.agentName === "string" &&
      typeof parsed.customInstruction === "string" &&
      typeof parsed.greetingMessage === "string" &&
      typeof parsed.chunkingStrategy === "string"
    ) {
      return parsed as LlmAnalysisResponse;
    }
    return null;
  } catch {
    return null;
  }
};

export class AgentWizardService {
  constructor(private readonly dependencies: AgentWizardDependencies) {}

  async analyzeWebsite(input: {
    url: string;
    workspaceId: string;
    accountId?: string | null;
    signal?: AbortSignal;
    timeoutMs?: number;
    onProgress?: (event: AgentWizardProgressEvent) => void;
  }): Promise<WizardAnalysisResult> {
    const analysisSignal = createAnalysisSignal(input.signal, input.timeoutMs ?? 90_000);
    const analysisRunId = randomUUID();

    const throwIfAborted = () => {
      if (!analysisSignal.signal.aborted) return;
      throw new AgentWizardError(
        analysisSignal.timedOut ? "analysis_timeout" : "cancelled",
        analysisSignal.timedOut
          ? "Website analysis timed out. Try again, or reduce the amount of content to analyze."
          : "Website analysis was cancelled.",
        analysisSignal.timedOut ? 504 : 499,
      );
    };

    try {
      const { homepage, pages: allPages, additionalPages, screenshotUnavailableReason } = await readKeyPages(
        { crawler: this.dependencies.crawlerProvider, assertPublicWebsiteUrl: this.dependencies.assertPublicWebsiteUrl },
        { url: input.url, signal: analysisSignal.signal, throwIfAborted, ...(input.onProgress ? { onProgress: input.onProgress } : {}) },
      );
      const baseForFollowUp = homepage.url;

      let combinedContent = "";
      for (const page of allPages) {
        const header = `\n\n--- Page: ${page.url} ---\n`;
        const remaining = MAX_CONTENT_LENGTH - combinedContent.length - header.length;
        if (remaining <= 0) break;
        combinedContent += header + page.text.slice(0, remaining);
      }

      if (combinedContent.trim().length < MIN_MEANINGFUL_CONTENT_LENGTH) {
        throw new AgentWizardError(
          "content_too_sparse",
          "We could not find enough public content on that website. Upload documents instead, or try a URL with more visible content.",
        );
      }

      input.onProgress?.({ type: "progress", step: "analyzing" });
      const candidateLinks = collectCandidateLinks([
        { links: homepage.links },
        ...additionalPages.map((page) => ({ links: page.links })),
      ], baseForFollowUp);
      const prompt = buildAnalysisPrompt(input.url, allPages.length, combinedContent.trim(), candidateLinks);
      input.onProgress?.({ type: "progress", step: "generating" });
      let analysis = await this.callLlm(prompt, analysisSignal.signal, {
        accountId: input.accountId ?? null,
        workspaceId: input.workspaceId,
        requestId: analysisRunId,
        surface: "agent_wizard",
        operation: "analyze_website",
        attemptKey: "primary",
      });
      throwIfAborted();
      if (!analysis) {
        analysis = await this.callLlm(prompt + "\n\nIMPORTANT: You must return valid JSON only.", analysisSignal.signal, {
          accountId: input.accountId ?? null,
          workspaceId: input.workspaceId,
          requestId: analysisRunId,
          surface: "agent_wizard",
          operation: "analyze_website",
          attemptKey: "json_retry",
        });
        throwIfAborted();
      }
      if (!analysis) {
        throw new AgentWizardError(
          "llm_unavailable",
          "We crawled the website, but could not generate assistant settings. Try again in a few minutes.",
          503,
        );
      }
      const result = analysis;

      const screenshotBase64 = homepage.screenshot
        ? Buffer.from(homepage.screenshot).toString("base64")
        : null;

      const chunkingStrategy = result.chunkingStrategy === "fixed_window" ? "fixed_window" as const : "structured_semantic" as const;
      const suggestedLocale = normalizeOptionalLocale(result.language);
      const suggestedPrivacyPolicyUrl = await this.validateSuggestedPrivacyPolicyUrl(
        result.privacyPolicyUrl,
        candidateLinks,
      );
      const suggestedContactEmail = normalizeOptionalEmail(result.contactEmail);

      await this.dependencies.auditService.record({
        accountId: input.accountId,
        workspaceId: input.workspaceId,
        eventType: "agent_wizard.analyze_website",
        eventStatus: "success",
        metadata: {
          url: input.url,
          pagesAnalyzed: allPages.length,
          suggestedStrategy: chunkingStrategy,
          detectedLocale: suggestedLocale !== null,
          detectedPrivacyPolicy: suggestedPrivacyPolicyUrl !== null,
          detectedContactEmail: suggestedContactEmail !== null,
        },
      }).catch(() => {});

      const resultPayload = {
        suggestedName: result.agentName.slice(0, 200),
        suggestedCustomInstruction: result.customInstruction.slice(0, 2000),
        suggestedGreetingMessage: result.greetingMessage.slice(0, 200),
        suggestedChunkingStrategy: {
          strategy: chunkingStrategy,
          reasoning: result.chunkingRationale ?? "",
        },
        screenshotBase64,
        screenshotUnavailableReason,
        faviconUrl: homepage.faviconUrl,
        pagesAnalyzed: allPages.map((p) => ({ url: p.url, title: p.title })),
        sourceUrl: input.url,
        suggestedLocale,
        suggestedPrivacyPolicyUrl,
        suggestedContactEmail,
      };
      input.onProgress?.({ type: "progress", step: "complete" });
      return resultPayload;
    } finally {
      analysisSignal.cleanup();
    }
  }

  async createAgentFromWizard(input: {
    workspaceId: string;
    accountId?: string | null;
    config: WizardCreateInput;
    signal?: AbortSignal;
  }): Promise<WizardCreateResult> {
    if (input.config.websiteUrl) {
      await this.assertSafeUrl(input.config.websiteUrl);
    }
    if (input.config.faviconUrl) {
      await this.assertSafeUrl(input.config.faviconUrl);
    }
    if (input.config.privacyPolicyUrl) {
      await this.assertSafeUrl(input.config.privacyPolicyUrl);
    }

    const agent = await this.dependencies.agentService.create(input.workspaceId, {
      name: input.config.name,
      customInstruction: input.config.customInstruction,
      greetingInstruction: input.config.greetingInstruction,
      retrievalEnabled: true,
    });
    const updatePayload: Record<string, unknown> = {};
    if (input.config.faviconUrl || input.config.websiteUrl) {
      const logo = await this.uploadFaviconAsLogo(
        input.workspaceId,
        agent.id,
        {
          faviconUrl: input.config.faviconUrl ?? null,
          websiteUrl: input.config.websiteUrl,
        },
        input.signal,
      ).catch(() => null);
      if (logo) {
        updatePayload.logo = logo;
      }
    }
    const normalizedLocale = normalizeOptionalLocale(input.config.assistantDefaultLocale);
    if (normalizedLocale) {
      updatePayload.assistantDefaultLocale = normalizedLocale;
    }
    if (input.config.privacyPolicyUrl) {
      updatePayload.branding = {
        hidePoweredBy: false,
        privacyPolicyUrl: new URL(input.config.privacyPolicyUrl).toString(),
      };
    }
    const contactEmail = normalizeOptionalEmail(input.config.contactEmail);
    if (contactEmail) {
      updatePayload.contactRequestDelivery = {
        recipientEmails: [contactEmail],
        webhook: null,
      };
    }
    let incomplete: WizardCreateIncomplete | undefined;
    if (Object.keys(updatePayload).length > 0) {
      try {
        await this.dependencies.agentService.update(input.workspaceId, agent.id, updatePayload);
      } catch (error) {
        incomplete = { step: "configuration", reason: errorReason(error, "Agent settings could not be applied") };
      }
    }

    // The LLM-suggested chunking strategy is captured in the audit event
    // below but NOT applied to the workspace's IngestionSettings here.
    // chunkingStrategy is workspace-scoped, so writing it would silently
    // change retrieval behavior for every other agent and every previously
    // ingested document in this workspace — based on the content of a
    // single new site. The user can pick up the suggestion explicitly from
    // the agent settings page if they want it applied.

    let crawlJobId: string | null = null;
    if (input.config.websiteUrl) {
      const { defaultLimit, maxLimit } = this.dependencies.crawlerLimits;
      const limit = Math.max(1, Math.min(defaultLimit, maxLimit));
      try {
        const crawlResult = await this.dependencies.websiteCrawlJobService.enqueue({
          accountId: input.accountId,
          workspaceId: input.workspaceId,
          url: input.config.websiteUrl,
          limit,
        });
        crawlJobId = crawlResult.jobId;
      } catch (error) {
        // An ingestion failure is the more common of the two and the more recoverable: the site can
        // be queued again from Knowledge, or by asking Ray to crawl it, without touching the agent.
        incomplete ??= { step: "ingestion", reason: errorReason(error, "The website could not be queued for ingestion") };
      }
    }

    await this.dependencies.auditService.record({
      accountId: input.accountId,
      workspaceId: input.workspaceId,
      eventType: "agent_wizard.create_agent",
      eventStatus: incomplete ? "failure" : "success",
      metadata: {
        agentId: agent.id,
        ...(incomplete ? { incompleteStep: incomplete.step, incompleteReason: incomplete.reason } : {}),
        agentName: input.config.name,
        websiteUrl: input.config.websiteUrl,
        chunkingStrategy: input.config.chunkingStrategy,
        crawlJobId,
        appliedLocale: normalizedLocale !== null,
        appliedPrivacyPolicy: Boolean(input.config.privacyPolicyUrl),
        appliedContactEmail: contactEmail !== null,
      },
    }).catch(() => {});

    return { agentId: agent.id, crawlJobId, ...(incomplete ? { incomplete } : {}) };
  }


  private assertSafeUrl(value: string): Promise<void> {
    return assertSafeWebsiteUrl(this.dependencies.assertPublicWebsiteUrl, value);
  }

  private async callLlm(
    prompt: string,
    signal: AbortSignal,
    operation: ModelCallUsageContext,
  ): Promise<LlmAnalysisResponse | null> {
    try {
      const raw = await this.dependencies.textGenerationClient.complete({
        operation,
        prompt,
        temperature: 0,
        maxOutputTokens: 1024,
        signal,
      });
      return parseLlmResponse(raw);
    } catch (error) {
      // Configuration failures are actionable (the dashboard maps this to its
      // existing connect-an-AI-provider state); only malformed/transient model
      // responses get the JSON retry.
      if (error instanceof ProviderConfigurationError) throw error;
      return null;
    }
  }

  private async validateSuggestedPrivacyPolicyUrl(
    value: unknown,
    candidateLinks: string[],
  ): Promise<string | null> {
    if (typeof value !== "string") return null;
    const normalized = normalizeComparableUrl(value.trim());
    if (!normalized) return null;
    const candidateSet = new Set(candidateLinks.map(normalizeComparableUrl).filter((url): url is string => Boolean(url)));
    if (!candidateSet.has(normalized)) return null;
    try {
      await this.assertSafeUrl(normalized);
      return normalized;
    } catch {
      return null;
    }
  }

  private async uploadFaviconAsLogo(
    workspaceId: string,
    agentId: string,
    input: {
      faviconUrl?: string | null;
      websiteUrl: string;
    },
    signal?: AbortSignal,
  ): Promise<Record<string, unknown> | null> {
    const candidates = this.buildFaviconCandidates(input);
    for (const candidateUrl of candidates) {
      const logo = await this.uploadFaviconCandidateAsLogo(workspaceId, agentId, candidateUrl, signal);
      if (logo) {
        return logo;
      }
    }
    return null;
  }

  private buildFaviconCandidates(input: {
    faviconUrl?: string | null;
    websiteUrl: string;
  }): string[] {
    const candidates: string[] = [];
    if (input.faviconUrl) {
      candidates.push(input.faviconUrl);
    }
    try {
      candidates.push(new URL("/favicon.ico", input.websiteUrl).toString());
    } catch {
      // websiteUrl is validated before agent creation; this is defensive.
    }

    const seen = new Set<string>();
    return candidates.filter((candidate) => {
      const normalized = normalizeComparableUrl(candidate);
      if (!normalized || seen.has(normalized)) return false;
      seen.add(normalized);
      return true;
    });
  }

  private async uploadFaviconCandidateAsLogo(
    workspaceId: string,
    agentId: string,
    faviconUrl: string,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown> | null> {
    // Favicon hosts often redirect (CDNs, default /favicon.ico). We can't
    // use redirect:"follow" because the browser would issue a request to a
    // private host on a redirect before we get a chance to validate. Instead,
    // walk the redirect chain manually: validate each URL before fetching,
    // and bail silently on policy failures (favicon is optional).
    const fetchFn = this.dependencies.fetchImpl ?? fetch;
    const MAX_HOPS = 5;
    let currentUrl = faviconUrl;
    let response: Response | null = null;
    for (let hop = 0; hop < MAX_HOPS; hop++) {
      try {
        await this.assertSafeUrl(currentUrl);
      } catch {
        return null;
      }
      const timeoutSignal = AbortSignal.timeout(10_000);
      response = await fetchFn(currentUrl, {
        signal: signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal,
        redirect: "manual",
      });
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (!location) return null;
        try {
          currentUrl = new URL(location, currentUrl).toString();
        } catch {
          return null;
        }
        continue;
      }
      break;
    }
    if (!response || !response.ok) return null;

    const contentType = response.headers.get("content-type") ?? "image/png";
    const allowedTypes = ["image/png", "image/jpeg", "image/webp", "image/gif", "image/x-icon", "image/vnd.microsoft.icon"];
    if (!allowedTypes.some((t) => contentType.startsWith(t))) return null;

    const buffer = new Uint8Array(await response.arrayBuffer());
    if (buffer.length === 0 || buffer.length > 1_048_576) return null;

    const extension = contentType.includes("png") ? "png"
      : contentType.includes("jpeg") ? "jpg"
      : contentType.includes("webp") ? "webp"
      : contentType.includes("gif") ? "gif"
      : "ico";

    const uploadResult = await this.dependencies.documentStorage.upload({
      workspaceId,
      documentId: `assistant-logo-${agentId}-${crypto.randomUUID()}`,
      filename: `favicon.${extension}`,
      mimeType: contentType,
      buffer: Buffer.from(buffer),
    });

    return {
      bucket: uploadResult.bucket,
      objectPath: uploadResult.objectPath,
      generation: uploadResult.generation ?? null,
      mimeType: contentType,
      filename: `favicon.${extension}`,
      sizeBytes: uploadResult.sizeBytes,
    };
  }
}
