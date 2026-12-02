import { z } from "zod";

import type { CopilotToolDescriptor, CopilotWorkspaceRouteKeyResolver } from "../contracts.js";
import { boundPayload } from "../payloadCompaction.js";
import { buildAbsoluteCopilotDashboardLink } from "../dashboardLinks.js";

export interface CopilotWorkspaceSettingsPort {
  getRetrievalDefaults(workspaceId: string): Promise<{
    queryRewriteEnabled: boolean;
    temporalStructuredLookupEnabled?: boolean;
    temporalBoostUpcomingEnabled?: boolean;
    temporalDeterministicSortEnabled?: boolean;
    semanticRewriteInstructions: string;
    lexicalRewriteInstructions: string;
    suggestedQuestionsEnabled: boolean;
    suggestedQuestionsCount: number;
    rerankEnabled: boolean;
    /** Absent reads as on (FR-025), matching the retrieval settings domain default. */
    citationHoldEnabled?: boolean;
    vectorTopK: number;
    similarityThreshold: number;
    rerankTopK: number;
    retrievalStrategy?: string;
    customInstruction: string;
    metadataRules: ReadonlyArray<{
      id: string;
      field: string;
      valueType: string;
      operator: string;
      combinator?: string;
      effect: string;
      enabled: boolean;
      triggerMode: string;
    }>;
  }>;
  getIngestionSettings(workspaceId: string): Promise<{
    chunkingStrategy: string;
    fixedWindowChunkSize: number;
    fixedWindowChunkOverlap: number;
    structuredMinChunkSize: number;
    structuredMaxChunkSize: number;
    embeddingModel: string;
    pendingEmbeddingModel: string | null;
    documentEnrichmentEnabled?: boolean;
    pdfPageReadingEnabled?: boolean;
    manualDocumentEnrichmentOverride?: "inherit" | "on" | "off";
  }>;
  // How much of the workspace is actually reachable by semantic search. Answers the
  // question behind most "why can't the agent find this?" reports without leaving the
  // safe-read boundary: these are counts, not content.
  getEmbeddingCoverage(workspaceId: string): Promise<{
    eligibleChunks: number;
    coveredChunks: number;
    missingChunks: number;
    hasEmbeddingProfile: boolean;
    queuedJobs: number;
    failedJobs: number;
  }>;
  listLlmModels(workspaceId: string): Promise<ReadonlyArray<{
    capability: "chat" | "rewrite" | "rerank";
    provider: string;
    model: string;
  }>>;
  /** Per capability, the model the plan runs instead of the preference; null when the workspace chooses. */
  getManagedLlmModels(workspaceId: string): Promise<Record<
    "chat" | "rewrite" | "rerank",
    { provider: string; model: string } | null
  >>;
  getProviderCredentialHealth(workspaceId: string): Promise<{
    encryptionConfigured: boolean;
    credentials: ReadonlyArray<{ provider: string; updatedAt: Date }>;
    envProviderAvailability: {
      openai: boolean;
      "openai-compatible": boolean;
      gemini: boolean;
      claude: boolean;
    };
  }>;
  getGeneralSettings(workspaceId: string): Promise<{
    /** The agent whose surface these workspace-wide settings are — the workspace's default agent. */
    agentId: string;
    assistant: {
      assistantName: string;
      greetingInstruction: string;
      assistantDefaultLocale: string | null;
      proactiveGreetingEnabled: boolean;
      assistantBootstrapActive: boolean;
      suggestedQuestionsEnabled: boolean;
      customInstruction: string;
    };
    channels: {
      anonymousChatEnabled: boolean;
      anonymousChatLastUsedAt: string | null;
      websiteEmbedEnabled: boolean;
      websiteEmbedLastUsedAt: string | null;
      websiteEmbedScriptUrl: string | null;
      websiteEmbedAllowedOrigins: ReadonlyArray<string>;
      websiteEmbedLauncherLabel: string;
      websiteEmbedLauncherPosition: string;
    };
  }>;
  getPrivacySettings(workspaceId: string): Promise<{ conversationRetentionDays: number | null }>;
  getTimeZoneSettings(workspaceId: string): Promise<{ timeZone: string | null }>;
}

const workspaceSettingsInputSchema = z.object({}).strict();
const workspaceSettingsOutputSchema = z.object({
  retrieval: z.object({
    queryRewriteEnabled: z.boolean(),
    temporalStructuredLookupEnabled: z.boolean(),
    temporalBoostUpcomingEnabled: z.boolean(),
    temporalDeterministicSortEnabled: z.boolean(),
    semanticRewriteInstructions: z.string(),
    lexicalRewriteInstructions: z.string(),
    suggestedQuestionsEnabled: z.boolean(),
    suggestedQuestionsCount: z.number().int().nonnegative(),
    rerankEnabled: z.boolean(),
    citationHoldEnabled: z.boolean(),
    vectorTopK: z.number().int().nonnegative(),
    similarityThreshold: z.number(),
    rerankTopK: z.number().int().nonnegative(),
    retrievalStrategy: z.string().nullable(),
    customInstruction: z.string(),
    metadataRules: z.array(z.object({
      id: z.string(),
      field: z.string(),
      valueType: z.string(),
      operator: z.string(),
      combinator: z.string().nullable(),
      effect: z.string(),
      enabled: z.boolean(),
      triggerMode: z.string(),
    }).strict()),
  }).strict(),
  ingestion: z.object({
    chunkingStrategy: z.string(),
    fixedWindowChunkSize: z.number().int().nonnegative(),
    fixedWindowChunkOverlap: z.number().int().nonnegative(),
    structuredMinChunkSize: z.number().int().nonnegative(),
    structuredMaxChunkSize: z.number().int().nonnegative(),
    embeddingModel: z.string(),
    pendingEmbeddingModel: z.string().nullable(),
    documentEnrichmentEnabled: z.boolean(),
    pdfPageReadingEnabled: z.boolean(),
    manualDocumentEnrichmentOverride: z.enum(["inherit", "on", "off"]),
  }).strict(),
  embeddingCoverage: z.object({
    eligibleChunks: z.number().int().nonnegative(),
    coveredChunks: z.number().int().nonnegative(),
    missingChunks: z.number().int().nonnegative(),
    hasEmbeddingProfile: z.boolean(),
    queuedJobs: z.number().int().nonnegative(),
    failedJobs: z.number().int().nonnegative(),
  }).strict(),
  llmModels: z.object({
    chat: z.object({ provider: z.string(), model: z.string() }).strict().nullable(),
    rewrite: z.object({ provider: z.string(), model: z.string() }).strict().nullable(),
    rerank: z.object({ provider: z.string(), model: z.string() }).strict().nullable(),
    managed: z.object({
      chat: z.object({ provider: z.string(), model: z.string() }).strict().nullable(),
      rewrite: z.object({ provider: z.string(), model: z.string() }).strict().nullable(),
      rerank: z.object({ provider: z.string(), model: z.string() }).strict().nullable(),
    }).strict(),
  }).strict(),
  credentials: z.object({
    encryptionConfigured: z.boolean(),
    configuredProviders: z.array(z.object({ provider: z.string(), updatedAt: z.string() }).strict()),
    envProviderAvailability: z.object({
      openai: z.boolean(),
      "openai-compatible": z.boolean(),
      gemini: z.boolean(),
      claude: z.boolean(),
    }).strict(),
  }).strict(),
  general: z.object({
    assistant: z.object({
      assistantName: z.string(),
      greetingInstruction: z.string(),
      assistantDefaultLocale: z.string().nullable(),
      proactiveGreetingEnabled: z.boolean(),
      assistantBootstrapActive: z.boolean(),
      suggestedQuestionsEnabled: z.boolean(),
      customInstruction: z.string(),
    }).strict(),
    channels: z.object({
      anonymousChatEnabled: z.boolean(),
      anonymousChatLastUsedAt: z.string().nullable(),
      websiteEmbedEnabled: z.boolean(),
      websiteEmbedLastUsedAt: z.string().nullable(),
      websiteEmbedScriptUrl: z.string().nullable(),
      websiteEmbedAllowedOrigins: z.array(z.string()),
      websiteEmbedLauncherLabel: z.string(),
      websiteEmbedLauncherPosition: z.string(),
      /** Dashboard page where a signed-in operator copies the embed's install snippet. The
       * snippet itself carries the embed token and is never returned over this surface. */
      websiteEmbedSnippetUrl: z.string(),
    }).strict(),
  }).strict(),
  privacy: z.object({
    /** Days a conversation is kept after its last activity before the retention sweep erases it; null keeps it until deleted. */
    conversationRetentionDays: z.number().int().nullable(),
  }).strict(),
  timeZone: z.object({
    /** The IANA zone the workspace reads today's date in for visitors whose client reports none; null is UTC. */
    timeZone: z.string().nullable(),
  }).strict(),
}).strict();

const DESCRIPTION = "Read safe workspace retrieval, ingestion, model, credential-health, embedding-coverage, general, privacy, and time zone configuration (privacy.conversationRetentionDays: days a conversation is kept after its last activity, null to keep it until deleted; timeZone.timeZone: the IANA zone relative dates resolve in for visitors whose client reports none, null for UTC). Use workspace_usage_limits in Enterprise workspaces for plan limits and current usage. Tokens, secrets, credential values, and connection strings are excluded. For the website embed, general.channels.websiteEmbedSnippetUrl is the dashboard page where a signed-in operator copies the install snippet; the snippet itself is never returned here.";

export const createWorkspaceSettingsCopilotTools = (deps: {
  readonly workspaceSettings: CopilotWorkspaceSettingsPort;
  readonly workspaceRouteKeyResolver: CopilotWorkspaceRouteKeyResolver;
  readonly appBaseUrl?: string | null;
}): ReadonlyArray<CopilotToolDescriptor> => [
  {
    name: "workspace_settings", shape: "read", verificationCost: () => 0, uiLabel: "Reading workspace settings", contributingModule: "settings", dashboardSubject: { type: "workspace_settings" }, requiredPermissions: ["workspace.settings.read"],
    description: DESCRIPTION,
    inputSchema: workspaceSettingsInputSchema, outputSchema: workspaceSettingsOutputSchema,
    createTool: (context) => ({
      name: "workspace_settings",
      description: DESCRIPTION,
      inputSchema: workspaceSettingsInputSchema,
      outputSchema: workspaceSettingsOutputSchema,
      invoke: async () => {
        const [
          retrieval,
          ingestion,
          preferences,
          credentialHealth,
          general,
          embeddingCoverage,
          managedModels,
          workspaceKey,
          privacy,
          timeZone,
        ] = await Promise.all([
          deps.workspaceSettings.getRetrievalDefaults(context.workspaceId),
          deps.workspaceSettings.getIngestionSettings(context.workspaceId),
          deps.workspaceSettings.listLlmModels(context.workspaceId),
          deps.workspaceSettings.getProviderCredentialHealth(context.workspaceId),
          deps.workspaceSettings.getGeneralSettings(context.workspaceId),
          deps.workspaceSettings.getEmbeddingCoverage(context.workspaceId),
          deps.workspaceSettings.getManagedLlmModels(context.workspaceId),
          deps.workspaceRouteKeyResolver.resolveWorkspaceKey(context.workspaceId),
          deps.workspaceSettings.getPrivacySettings(context.workspaceId),
          deps.workspaceSettings.getTimeZoneSettings(context.workspaceId),
        ]);
        const managedSelection = (capability: "chat" | "rewrite" | "rerank") => {
          const selection = managedModels[capability];
          return selection ? { provider: selection.provider, model: selection.model } : null;
        };
        const preferencesByCapability = new Map(preferences.map((preference) => [
          preference.capability,
          { provider: preference.provider, model: preference.model },
        ]));

        // Do not spread values from settings services. Some settings endpoints
        // intentionally include public-channel tokens and future additions must
        // remain outside the MCP/model boundary by default.
        return boundPayload({
          retrieval: {
            queryRewriteEnabled: retrieval.queryRewriteEnabled,
            temporalStructuredLookupEnabled: retrieval.temporalStructuredLookupEnabled ?? true,
            temporalBoostUpcomingEnabled: retrieval.temporalBoostUpcomingEnabled ?? true,
            temporalDeterministicSortEnabled: retrieval.temporalDeterministicSortEnabled ?? true,
            semanticRewriteInstructions: retrieval.semanticRewriteInstructions,
            lexicalRewriteInstructions: retrieval.lexicalRewriteInstructions,
            suggestedQuestionsEnabled: retrieval.suggestedQuestionsEnabled,
            suggestedQuestionsCount: retrieval.suggestedQuestionsCount,
            rerankEnabled: retrieval.rerankEnabled,
            citationHoldEnabled: retrieval.citationHoldEnabled ?? true,
            vectorTopK: retrieval.vectorTopK,
            similarityThreshold: retrieval.similarityThreshold,
            rerankTopK: retrieval.rerankTopK,
            retrievalStrategy: retrieval.retrievalStrategy ?? null,
            customInstruction: retrieval.customInstruction,
            metadataRules: retrieval.metadataRules.map((rule) => ({
              id: rule.id,
              field: rule.field,
              valueType: rule.valueType,
              operator: rule.operator,
              combinator: rule.combinator ?? null,
              effect: rule.effect,
              enabled: rule.enabled,
              triggerMode: rule.triggerMode,
            })),
          },
          ingestion: {
            chunkingStrategy: ingestion.chunkingStrategy,
            fixedWindowChunkSize: ingestion.fixedWindowChunkSize,
            fixedWindowChunkOverlap: ingestion.fixedWindowChunkOverlap,
            structuredMinChunkSize: ingestion.structuredMinChunkSize,
            structuredMaxChunkSize: ingestion.structuredMaxChunkSize,
            embeddingModel: ingestion.embeddingModel,
            pendingEmbeddingModel: ingestion.pendingEmbeddingModel,
            documentEnrichmentEnabled: ingestion.documentEnrichmentEnabled ?? false,
            pdfPageReadingEnabled: ingestion.pdfPageReadingEnabled ?? true,
            manualDocumentEnrichmentOverride: ingestion.manualDocumentEnrichmentOverride ?? "inherit",
          },
          embeddingCoverage: {
            eligibleChunks: embeddingCoverage.eligibleChunks,
            coveredChunks: embeddingCoverage.coveredChunks,
            missingChunks: embeddingCoverage.missingChunks,
            hasEmbeddingProfile: embeddingCoverage.hasEmbeddingProfile,
            queuedJobs: embeddingCoverage.queuedJobs,
            failedJobs: embeddingCoverage.failedJobs,
          },
          llmModels: {
            chat: preferencesByCapability.get("chat") ?? null,
            rewrite: preferencesByCapability.get("rewrite") ?? null,
            rerank: preferencesByCapability.get("rerank") ?? null,
            managed: {
              chat: managedSelection("chat"),
              rewrite: managedSelection("rewrite"),
              rerank: managedSelection("rerank"),
            },
          },
          credentials: {
            encryptionConfigured: credentialHealth.encryptionConfigured,
            configuredProviders: credentialHealth.credentials.map((credential) => ({
              provider: credential.provider,
              updatedAt: credential.updatedAt.toISOString(),
            })),
            envProviderAvailability: {
              openai: credentialHealth.envProviderAvailability.openai,
              "openai-compatible": credentialHealth.envProviderAvailability["openai-compatible"],
              gemini: credentialHealth.envProviderAvailability.gemini,
              claude: credentialHealth.envProviderAvailability.claude,
            },
          },
          general: {
            assistant: {
              assistantName: general.assistant.assistantName,
              greetingInstruction: general.assistant.greetingInstruction,
              assistantDefaultLocale: general.assistant.assistantDefaultLocale,
              proactiveGreetingEnabled: general.assistant.proactiveGreetingEnabled,
              assistantBootstrapActive: general.assistant.assistantBootstrapActive,
              suggestedQuestionsEnabled: general.assistant.suggestedQuestionsEnabled,
              customInstruction: general.assistant.customInstruction,
            },
            channels: {
              anonymousChatEnabled: general.channels.anonymousChatEnabled,
              anonymousChatLastUsedAt: general.channels.anonymousChatLastUsedAt,
              websiteEmbedEnabled: general.channels.websiteEmbedEnabled,
              websiteEmbedLastUsedAt: general.channels.websiteEmbedLastUsedAt,
              websiteEmbedScriptUrl: general.channels.websiteEmbedScriptUrl,
              websiteEmbedAllowedOrigins: [...general.channels.websiteEmbedAllowedOrigins],
              websiteEmbedLauncherLabel: general.channels.websiteEmbedLauncherLabel,
              websiteEmbedLauncherPosition: general.channels.websiteEmbedLauncherPosition,
              websiteEmbedSnippetUrl: buildAbsoluteCopilotDashboardLink(
                workspaceKey,
                { type: "website_embed", agentId: general.agentId },
                deps.appBaseUrl,
              ),
            },
          },
          privacy: { conversationRetentionDays: privacy.conversationRetentionDays },
          timeZone: { timeZone: timeZone.timeZone },
        });
      },
    }),
  },
];
