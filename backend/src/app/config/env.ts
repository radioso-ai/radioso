import { z } from "zod";
import { isProductAnalyticsEventName } from "../../shared/analytics/productAnalyticsTypes.js";
import { hasConfiguredSink, parseConfiguredSinks } from "../../shared/observability/configuredSinks.js";
import { parseRealtimeConfig, realtimeEnvShape } from "../../modules/realtime/infrastructure/config.js";
import { AGENT_BUNDLE_IMPORT_ORPHAN_AGE_MS_DEFAULT } from "../../modules/agentBundle/public.js";
import {
  COPILOT_CONVERSATION_RETENTION_DAYS_DEFAULT,
  COPILOT_PROBE_BUDGET_PER_TURN_DEFAULT,
} from "../../modules/operatorCopilot/public.js";
import { SLACK_INBOUND_EVENT_RETENTION_DAYS } from "../../modules/slack/public.js";
import { resolveMailDriverName } from "../../modules/mail/public.js";
import { OPENAI_DATA_RESIDENCIES } from "../../shared/infra/llm/providerTypes.js";
import { LLM_DEFAULTS } from "../../shared/domain/behaviorConfig.js";
import {
  previousFieldEncryptionKeyProblems,
  type FieldEncryptionKeyRing,
} from "../../shared/infra/crypto/fieldEncryption.js";
import {
  isAzureOpenAIHost,
  isNormalizableAzureOpenAIPath,
  normalizeAzureOpenAIEndpoint,
  tryParseUrl,
} from "../../shared/infra/llm/azureOpenAIEndpoint.js";

/** Shared default for both agent-revision test/eval evidence retention knobs; see their env entries. */
const AGENT_TEST_EVIDENCE_RETENTION_DAYS_DEFAULT = 90;

const emptyStringToUndefined = <T extends z.ZodTypeAny>(schema: T) =>
  z.preprocess((value) => (value === "" ? undefined : value), schema.optional());
const emptyStringToDefault = <T extends z.ZodTypeAny>(schema: T, defaultValue: z.input<T>) =>
  z.preprocess((value) => (value === "" ? undefined : value), schema.prefault(defaultValue));

const booleanish = (defaultValue: boolean) =>
  z.preprocess((value) => {
    if (value === undefined || value === null || value === "") {
      return defaultValue;
    }

    if (typeof value === "boolean") {
      return value;
    }

    if (typeof value === "string") {
      return value.toLowerCase() === "true";
    }

    return value;
  }, z.boolean());

const splitKeyList = (value: string): string[] =>
  value.split(",").map((entry) => entry.trim()).filter((entry) => entry.length > 0);

const CONNECTOR_KEY_NAMES = {
  current: "CONNECTOR_ENCRYPTION_KEY",
  previous: "CONNECTOR_ENCRYPTION_PREVIOUS_KEYS",
} as const;

/** CONNECTOR_ENCRYPTION_KEY's own format is checked on its field. */
const connectorEncryptionKeyRingProblems = (value: {
  CONNECTOR_ENCRYPTION_KEY?: string;
  CONNECTOR_ENCRYPTION_PREVIOUS_KEYS?: string;
}): string[] => {
  const previous = splitKeyList(value.CONNECTOR_ENCRYPTION_PREVIOUS_KEYS ?? "");
  if (previous.length === 0) return [];
  if (!value.CONNECTOR_ENCRYPTION_KEY) {
    return ["CONNECTOR_ENCRYPTION_PREVIOUS_KEYS only decrypts, so it needs CONNECTOR_ENCRYPTION_KEY to encrypt new values"];
  }
  return previousFieldEncryptionKeyProblems({ current: value.CONNECTOR_ENCRYPTION_KEY, previous }, CONNECTOR_KEY_NAMES);
};

const otelTraceSampler = emptyStringToUndefined(z.enum([
  "always_on",
  "always_off",
  "traceidratio",
  "parentbased_always_on",
  "parentbased_always_off",
  "parentbased_traceidratio",
]));
const otelLogsMinLevel = emptyStringToUndefined(z.enum(["trace", "debug", "info", "warn", "error", "fatal"]));
const httpWebhookUrl = z.string().url().refine((value) => {
  try {
    const protocol = new URL(value).protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}, { message: "must be an HTTP(S) URL" });
const redisUrl = z.string().url().refine((value) => {
  try {
    return ["redis:", "rediss:"].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}, { message: "must be a redis:// or rediss:// URL" });

const RESEND_CHANNEL_REGIONS = ["us-east-1", "eu-west-1", "sa-east-1", "ap-northeast-1"] as const;
// Structural DNS hostname: two or more letter-digit-hyphen labels, checked after lower-casing.
const DNS_HOSTNAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;

type EmailChannelProviderConfig =
  | { kind: "local" }
  | { kind: "resend"; apiKey: string; region: (typeof RESEND_CHANNEL_REGIONS)[number] }
  | { kind: "lettermint"; projectToken: string; teamToken: string; projectId: string };

type EmailChannelConfig = {
  provider: EmailChannelProviderConfig;
  inboundDomain: string;
  webhookSecret: string;
  /** Still accepted while the provider rotates its signing key. */
  previousWebhookSecret?: string;
  workersEnabled: boolean;
  /** Cloud Tasks queue for drain pushes; unset leaves draining to the interval worker. */
  taskQueueName?: string;
};

const emailChannelEnvShape = {
  EMAIL_CHANNEL_PROVIDER: emptyStringToUndefined(z.enum(["resend", "lettermint", "local"])),
  EMAIL_CHANNEL_INBOUND_DOMAIN: emptyStringToUndefined(z.string().trim().toLowerCase()),
  EMAIL_CHANNEL_WEBHOOK_SECRET: emptyStringToUndefined(z.string().min(1)),
  EMAIL_CHANNEL_WEBHOOK_SECRET_PREVIOUS: emptyStringToUndefined(z.string().min(1)),
  EMAIL_CHANNEL_WORKERS_ENABLED: booleanish(false),
  EMAIL_CHANNEL_TASK_QUEUE_NAME: emptyStringToUndefined(z.string().min(1)),
  RESEND_CHANNEL_API_KEY: emptyStringToUndefined(z.string().min(1)),
  /** Transactional mail's key, which the channel uses when it has none of its own. */
  RESEND_MAIL_API_KEY: emptyStringToUndefined(z.string().min(1)),
  RESEND_CHANNEL_REGION: emptyStringToDefault(z.enum(RESEND_CHANNEL_REGIONS), "us-east-1"),
  /** Sends both transactional and channel mail; also the transactional driver's Lettermint credential. */
  LETTERMINT_PROJECT_TOKEN: emptyStringToUndefined(z.string().min(1)),
  /** Channel only: reads messages, manages domains and inbound routes. */
  LETTERMINT_TEAM_TOKEN: emptyStringToUndefined(z.string().min(1)),
  /** Channel only: the Lettermint project the team token's domain and route calls act on. */
  LETTERMINT_PROJECT_ID: emptyStringToUndefined(z.string().min(1)),
  /** Transactional driver selector, read directly by `createMailService`; named here only so the
   * notification webhook route can read it from the parsed `Env` to pick its delivery verifier. */
  MAIL_DRIVER: emptyStringToUndefined(z.string().min(1)),
} as const;

const emailChannelEnvSchema = z.object(emailChannelEnvShape);

/** A named provider whose required settings are not all present. Setting names only, never values. */
type EmailChannelConfigGap = {
  provider: "resend" | "lettermint" | "local";
  /** Each unmet requirement, in the order the channel needs it. */
  unmet: readonly string[];
};

/**
 * `EMAIL_CHANNEL_PROVIDER` is the only switch. The other settings may be provisioned ahead of it
 * (secrets, the queue) without turning the channel on. Once a provider is named, every setting it
 * needs must be present; a gap keeps the channel off and is reported at startup rather than
 * stopping the process, so a half-provisioned deployment still serves everything else. The
 * channel's timings and limits are not deployment settings: each is a constant of the module that
 * owns it.
 */
const emailChannelOf = (
  value: z.infer<typeof emailChannelEnvSchema>,
): { config: EmailChannelConfig | undefined; gap: EmailChannelConfigGap | null } => {
  const providerName = value.EMAIL_CHANNEL_PROVIDER;
  if (!providerName) {
    return { config: undefined, gap: null };
  }

  const unmet: string[] = [];
  const apiKey = value.RESEND_CHANNEL_API_KEY ?? value.RESEND_MAIL_API_KEY;
  if (providerName === "resend" && apiKey === undefined) {
    unmet.push("RESEND_CHANNEL_API_KEY or RESEND_MAIL_API_KEY");
  }
  if (providerName === "lettermint" && value.LETTERMINT_PROJECT_TOKEN === undefined) {
    unmet.push("LETTERMINT_PROJECT_TOKEN");
  }
  if (providerName === "lettermint" && value.LETTERMINT_TEAM_TOKEN === undefined) {
    unmet.push("LETTERMINT_TEAM_TOKEN");
  }
  if (providerName === "lettermint" && value.LETTERMINT_PROJECT_ID === undefined) {
    unmet.push("LETTERMINT_PROJECT_ID");
  }
  // Transactional mail's delivery events arrive on the channel's webhook, verified as the
  // channel provider's, so the two providers must be one; the log and noop drivers send none.
  const mailDriver = resolveMailDriverName(value);
  if (providerName !== "local" && (mailDriver === "resend" || mailDriver === "lettermint") && mailDriver !== providerName) {
    unmet.push(`MAIL_DRIVER must be ${providerName}: transactional mail and the channel share one delivery webhook`);
  }
  const inboundDomain = value.EMAIL_CHANNEL_INBOUND_DOMAIN;
  if (inboundDomain === undefined) {
    unmet.push("EMAIL_CHANNEL_INBOUND_DOMAIN");
  } else if (!DNS_HOSTNAME.test(inboundDomain)) {
    unmet.push("EMAIL_CHANNEL_INBOUND_DOMAIN must be a DNS hostname");
  }
  const webhookSecret = value.EMAIL_CHANNEL_WEBHOOK_SECRET;
  if (webhookSecret === undefined) {
    unmet.push("EMAIL_CHANNEL_WEBHOOK_SECRET");
  }
  if (unmet.length > 0 || inboundDomain === undefined || webhookSecret === undefined) {
    return { config: undefined, gap: { provider: providerName, unmet } };
  }

  const provider: EmailChannelProviderConfig =
    providerName === "resend" && apiKey !== undefined
      ? { kind: "resend", apiKey, region: value.RESEND_CHANNEL_REGION }
      : providerName === "lettermint" &&
          value.LETTERMINT_PROJECT_TOKEN !== undefined &&
          value.LETTERMINT_TEAM_TOKEN !== undefined &&
          value.LETTERMINT_PROJECT_ID !== undefined
        ? {
            kind: "lettermint",
            projectToken: value.LETTERMINT_PROJECT_TOKEN,
            teamToken: value.LETTERMINT_TEAM_TOKEN,
            projectId: value.LETTERMINT_PROJECT_ID,
          }
        : { kind: "local" };

  return {
    config: {
      provider,
      inboundDomain,
      webhookSecret,
      previousWebhookSecret: value.EMAIL_CHANNEL_WEBHOOK_SECRET_PREVIOUS,
      workersEnabled: value.EMAIL_CHANNEL_WORKERS_ENABLED,
      taskQueueName: value.EMAIL_CHANNEL_TASK_QUEUE_NAME,
    },
    gap: null,
  };
};

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(8080),
  // The deploy stamps the release it ships onto the image. An unstamped build says so
  // rather than borrowing the last release's number and reporting a version it is not.
  RADIOSO_RELEASE: emptyStringToDefault(z.string().min(1), "development"),
  RADIOSO_COMMIT: emptyStringToDefault(z.string().min(1), "unknown"),
  OBSERVABILITY_ENABLED: booleanish(true),
  OBSERVABILITY_SERVICE_NAME: z.string().min(1).default("radioso-api"),
  OBSERVABILITY_ENVIRONMENT: emptyStringToUndefined(z.string().min(1)),
  OBSERVABILITY_VERSION: emptyStringToUndefined(z.string().min(1)),
  METRICS_ENABLED: booleanish(false),
  METRICS_PATH: z.string().min(1).default("/metrics"),
  METRICS_AUTH_TOKEN: emptyStringToUndefined(z.string().min(16)),
  OTEL_ENABLED: booleanish(false),
  OTEL_EXPORTER_OTLP_ENDPOINT: emptyStringToUndefined(z.string().url()),
  OTEL_TRACES_SAMPLER: otelTraceSampler,
  OTEL_TRACES_SAMPLER_ARG: emptyStringToUndefined(z.string().min(1)),
  OTEL_LOGS_ENABLED: booleanish(false),
  OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: emptyStringToUndefined(z.string().url()),
  OTEL_EXPORTER_OTLP_LOGS_AUTH_BEARER: emptyStringToUndefined(z.string().min(1)),
  OTEL_LOGS_MIN_LEVEL: otelLogsMinLevel,
  PRODUCT_ANALYTICS_SINKS: z.string().min(1).default("audit"),
  ERROR_SINKS: z.string().min(1).default("audit"),
  OPS_EVENT_WEBHOOK_URL: emptyStringToUndefined(httpWebhookUrl),
  OPS_EVENT_WEBHOOK_SECRET: emptyStringToUndefined(z.string().min(16)),
  OPS_EVENT_WEBHOOK_EVENTS: emptyStringToUndefined(z.string().min(1)),
  OPS_EVENT_WEBHOOK_MIN_ERROR_SEVERITY: emptyStringToDefault(z.enum(["info", "warn", "error"]), "error"),
  OPS_EVENT_WEBHOOK_QUEUE_LIMIT: emptyStringToDefault(z.coerce.number().int().positive(), 500),
  RADIOSO_EDITION: z.enum(["oss", "enterprise"]).default("oss"),
  ...realtimeEnvShape,
  ...emailChannelEnvShape,
  NOTIFICATION_RECIPIENT_CONFIRMATION_ENABLED: booleanish(true),
  GOOGLE_CLOUD_PROJECT: emptyStringToUndefined(z.string().min(1)),
  RADIOSO_CDN_URL_MAP: emptyStringToUndefined(z.string().min(1)),
  DATABASE_URL: z.string().min(1),
  DB_POOL_MAX: z.coerce.number().int().positive().default(10),
  DB_POOL_IDLE_TIMEOUT_MS: z.coerce.number().int().nonnegative().default(30_000),
  DB_POOL_CONNECTION_TIMEOUT_MS: z.coerce.number().int().positive().default(5_000),
  DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().positive().default(15_000),
  DB_QUERY_TIMEOUT_MS: z.coerce.number().int().positive().default(20_000),
  DB_MIGRATION_LOCK_TIMEOUT_MS: z.coerce.number().int().positive().default(10_000),
  DB_MIGRATION_STATEMENT_TIMEOUT_MS: z.coerce.number().int().positive().default(25_000),
  ABUSE_CONTROL_REDIS_URL: emptyStringToUndefined(redisUrl),
  ABUSE_CONTROL_REDIS_COMMAND_TIMEOUT_MS: z.coerce.number().int().positive().default(1_000),
  OPENAI_API_KEY: emptyStringToUndefined(z.string().min(1)),
  OPENAI_CHAT_MODEL: emptyStringToUndefined(z.string().min(1)),
  OPENAI_RERANK_MODEL: emptyStringToUndefined(z.string().min(1)),
  OPENAI_VECTOR_MODEL: emptyStringToUndefined(z.string().min(1)),
  OPENAI_COMPATIBLE_API_KEY: emptyStringToUndefined(z.string().min(1)),
  OPENAI_COMPATIBLE_BASE_URL: emptyStringToUndefined(z.string().url()),
  // Which OpenAI endpoint the platform-held OPENAI_API_KEY calls: the global default, or an
  // explicit US or EU data-residency endpoint. Never applies to a workspace's own (BYOK) key.
  OPENAI_DATA_RESIDENCY: emptyStringToDefault(z.enum(OPENAI_DATA_RESIDENCIES), "global"),
  // An Azure OpenAI resource endpoint the platform-held OPENAI_API_KEY (then an Azure key)
  // calls instead of OpenAI's own host. Only takes effect at the default (global)
  // OPENAI_DATA_RESIDENCY; see the superRefine check below. Accepts either form the Azure
  // portal shows (the bare resource host, or the host with /openai/v1) and normalizes to the
  // latter. Never applies to a workspace's own (BYOK) key.
  AZURE_OPENAI_ENDPOINT: emptyStringToUndefined(
    z
      .string()
      .trim()
      .url()
      // Each refine below returns `true` (no issue of its own) when the value isn't a parseable
      // URL at all — the preceding `.url()` check has already reported that case, and zod still
      // runs every refine after an earlier one failed, so skipping here (rather than calling
      // `new URL()` unguarded) is what keeps a malformed value from surfacing as a raw
      // `TypeError` instead of a normal, variable-naming zod issue.
      .refine(
        (value) => {
          const url = tryParseUrl(value);
          return url === undefined || isAzureOpenAIHost(url.hostname);
        },
        {
          message:
            "AZURE_OPENAI_ENDPOINT must use an Azure OpenAI host (a hostname ending in openai.azure.com, services.ai.azure.com, or cognitiveservices.azure.com)",
        },
      )
      .refine(
        (value) => {
          const url = tryParseUrl(value);
          return url === undefined || isNormalizableAzureOpenAIPath(url.pathname);
        },
        { message: "AZURE_OPENAI_ENDPOINT must be the resource host, optionally followed by /openai/v1" },
      )
      .transform((value) => (tryParseUrl(value) === undefined ? value : normalizeAzureOpenAIEndpoint(value))),
  ),
  GEMINI_API_KEY: emptyStringToUndefined(z.string().min(1)),
  ANTHROPIC_API_KEY: emptyStringToUndefined(z.string().min(1)),
  LLM_PROVIDER: emptyStringToUndefined(z.enum(["openai", "openai-compatible", "gemini", "claude"])),
  LLM_CHAT_PROVIDER: emptyStringToUndefined(z.enum(["openai", "openai-compatible", "gemini", "claude"])),
  LLM_CHAT_MODEL: emptyStringToUndefined(z.string().min(1)),
  LLM_REWRITE_PROVIDER: emptyStringToUndefined(z.enum(["openai", "openai-compatible", "gemini", "claude"])),
  LLM_REWRITE_MODEL: emptyStringToUndefined(z.string().min(1)),
  LLM_RERANK_PROVIDER: emptyStringToUndefined(z.enum(["openai", "openai-compatible", "gemini", "claude"])),
  LLM_RERANK_MODEL: emptyStringToUndefined(z.string().min(1)),
  LLM_EMBEDDING_PROVIDER: emptyStringToUndefined(z.enum(["openai", "openai-compatible", "gemini", "claude"])),
  LLM_EMBEDDING_MODEL: emptyStringToUndefined(z.string().min(1)),
  // Most model calls conversation turns may have in flight at once on one API instance;
  // past it a call waits briefly, then the turn fails with a typed busy error.
  LLM_MAX_CONCURRENT_TURN_CALLS: emptyStringToDefault(
    z.coerce.number().int().positive(),
    LLM_DEFAULTS.turnCalls.maxConcurrent,
  ),
  SESSION_COOKIE_NAME: z.string().min(1).default("radioso_session"),
  SESSION_COOKIE_SECRET: z.string().min(16),
  WORKSPACE_TOKEN_SECRET: emptyStringToUndefined(z.string().min(16)),
  WORKSPACE_TOKEN_SECRET_PREVIOUS: emptyStringToUndefined(z.string().min(16)),
  PUBLIC_CHAT_SESSION_SECRET: emptyStringToUndefined(z.string().min(16)),
  WEBSITE_EMBED_SECRET: emptyStringToUndefined(z.string().min(16)),
  SESSION_TTL_HOURS: z.coerce.number().int().positive().default(168),
  AUTH_AUTO_VERIFY_EMAIL: booleanish(false),
  AUTH_EXPOSE_EMAIL_VERIFICATION_LINK: booleanish(false),
  AUTH_PENDING_REGISTRATION_TTL_MINUTES: z.coerce.number().int().positive().max(60).default(15),
  CONNECTOR_ENCRYPTION_KEY: emptyStringToUndefined(
    z
      .string()
      .min(1)
      .refine(
        (value) => {
          try {
            return Buffer.from(value, "base64").length === 32;
          } catch {
            return false;
          }
        },
        {
          message:
            "CONNECTOR_ENCRYPTION_KEY must be base64 of 32 bytes (use `openssl rand -base64 32`). The same key encrypts connector secrets and workspace provider API keys at rest.",
        },
      ),
  ),
  // Keys CONNECTOR_ENCRYPTION_KEY replaced, comma-separated: they decrypt values stored under them
  // until the credential re-encryption command moves those values onto the current key.
  CONNECTOR_ENCRYPTION_PREVIOUS_KEYS: emptyStringToUndefined(z.string()),
  CONNECTOR_PUBLIC_BASE_URL: emptyStringToUndefined(z.string().url()),
  WEBHOOK_DESTINATIONS_ALLOW_HTTP_LOOPBACK: booleanish(false),
  AUTH_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  AUTH_RATE_LIMIT_MAX_ATTEMPTS: z.coerce.number().int().positive().default(10),
  OPERATOR_MCP_OAUTH_SOURCE_RATE_LIMIT_MAX_ATTEMPTS: z.coerce.number().int().positive().default(300),
  PASSWORD_RESET_TOKEN_TTL_MINUTES: z.coerce.number().int().positive().default(30),
  EMAIL_VERIFICATION_TOKEN_TTL_MINUTES: z.coerce.number().int().positive().default(30),
  UPLOAD_RATE_LIMIT_MAX_ATTEMPTS: z.coerce.number().int().positive().default(20),
  WORKSPACE_RATE_LIMIT_MAX_ATTEMPTS: z.coerce.number().int().positive().default(30),
  EXPENSIVE_AUTHENTICATED_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  EXPENSIVE_AUTHENTICATED_RATE_LIMIT_MAX_ATTEMPTS: z.coerce.number().int().positive().default(60),
  // Probe-shaped Ray tools spend real provider budget per call (a replayed agent turn, an eval
  // suite run). This bounds how many one turn may spend; the turn's own step budget bounds only
  // how many calls it makes, not what they cost.
  COPILOT_PROBE_BUDGET_PER_TURN: z.coerce.number().int().positive().default(COPILOT_PROBE_BUDGET_PER_TURN_DEFAULT),
  // Days a copilot conversation is kept after its last activity. 0 keeps them indefinitely.
  COPILOT_CONVERSATION_RETENTION_DAYS: z.coerce.number().int().nonnegative().default(COPILOT_CONVERSATION_RETENTION_DAYS_DEFAULT),
  // Days a private agent-revision test execution (full transcript) is kept after its last
  // activity. Operator-only evidence, same story as copilot retention: long enough to find last
  // quarter's test, short enough not to be an indefinite archive. 0 keeps them indefinitely.
  AGENT_TEST_EXECUTION_RETENTION_DAYS: z.coerce.number().int().nonnegative().default(AGENT_TEST_EVIDENCE_RETENTION_DAYS_DEFAULT),
  // Days a private revision-eval run (frozen candidate + case snapshots) is kept after its last
  // activity. 0 keeps them indefinitely.
  AGENT_REVISION_EVAL_RUN_RETENTION_DAYS: z.coerce.number().int().nonnegative().default(AGENT_TEST_EVIDENCE_RETENTION_DAYS_DEFAULT),
  /** Days a Slack inbound event id is kept for deduplication; 0 keeps the ledger forever. */
  SLACK_INBOUND_EVENT_RETENTION_DAYS: z.coerce.number().int().nonnegative().default(SLACK_INBOUND_EVENT_RETENTION_DAYS),
  // Applying imports older than this are treated as crashed work and compensated by the worker.
  AGENT_BUNDLE_IMPORT_ORPHAN_AGE_MS: z.coerce.number().int().positive().default(AGENT_BUNDLE_IMPORT_ORPHAN_AGE_MS_DEFAULT),
  PUBLIC_CHAT_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  PUBLIC_CHAT_SESSION_RATE_LIMIT_MAX_ATTEMPTS: z.coerce.number().int().positive().default(10),
  // Messages one request source may send a workspace per window, across every visitor behind it.
  // The per-visitor budget above follows a cookie or a public session, both of which the server
  // hands to anyone who asks, so this is what bounds a caller that keeps discarding them. Generous,
  // because one school, office, or carrier address can carry many visitors. Skipped where the
  // backend sees only the relaying frontend's address.
  PUBLIC_CHAT_SOURCE_RATE_LIMIT_MAX_ATTEMPTS: z.coerce.number().int().positive().default(120),
  PUBLIC_CHAT_GLOBAL_RATE_LIMIT_MAX_ATTEMPTS: z.coerce.number().int().positive().default(600),
  // Read/poll traffic (conversation list, tail, history, live-event connect) is far
  // more frequent than turn creation in normal use, so it gets its own, more
  // generous budget on the same window rather than sharing the turn-creation cap.
  PUBLIC_CHAT_SESSION_READ_RATE_LIMIT_MAX_ATTEMPTS: z.coerce.number().int().positive().default(120),
  // A voice session start opens a session on the workspace's own vendor account, which the vendor
  // bills, so it has its own small budgets: per visitor session (its signed public session id and
  // request source together) and per workspace.
  PUBLIC_VOICE_SESSION_START_RATE_LIMIT_MAX_ATTEMPTS: z.coerce.number().int().positive().default(3),
  PUBLIC_VOICE_SESSION_START_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(600_000),
  // The same budget per request source, across every public session it holds: minting a fresh
  // public session for each start refills the session budget, never this one.
  PUBLIC_VOICE_SESSION_START_SOURCE_RATE_LIMIT_MAX_ATTEMPTS: z.coerce.number().int().positive().default(3),
  PUBLIC_VOICE_SESSION_START_WORKSPACE_RATE_LIMIT_MAX_ATTEMPTS: z.coerce.number().int().positive().default(30),
  PUBLIC_VOICE_SESSION_START_WORKSPACE_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  // Agent-channel turns spend provider and retrieval budget. A single credential
  // cannot exhaust a workspace, and credential rotation cannot evade the shared cap.
  AGENT_CHANNEL_CHAT_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  AGENT_CHANNEL_CHAT_SOURCE_RATE_LIMIT_MAX_ATTEMPTS: z.coerce.number().int().positive().default(300),
  AGENT_CHANNEL_CHAT_GRANT_RATE_LIMIT_MAX_ATTEMPTS: z.coerce.number().int().positive().default(30),
  AGENT_CHANNEL_CHAT_WORKSPACE_RATE_LIMIT_MAX_ATTEMPTS: z.coerce.number().int().positive().default(300),
  // MCP session exchange is pre-authentication: source is the bounded gate and
  // a token hash prevents one valid credential from being replayed freely.
  MCP_CONVERSE_SESSION_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60_000),
  MCP_CONVERSE_SESSION_SOURCE_RATE_LIMIT_MAX_ATTEMPTS: z.coerce.number().int().positive().default(60),
  MCP_CONVERSE_SESSION_TOKEN_RATE_LIMIT_MAX_ATTEMPTS: z.coerce.number().int().positive().default(10),
  // A skill-invoked external MCP tool call can be a full remote turn (e.g. a
  // Radioso-to-Radioso `converse` call), not just a round trip — this bounds only
  // `callTool`, separate from the shorter connect/discovery timeout.
  // Bounds ONE `callTool`, not a whole turn: a step is at most connect + this (~100s at the
  // cap). A routine that makes several external calls in one turn can still exceed the private
  // test attempt lease (see DEFAULT_ATTEMPT_LEASE_MS); the cap keeps a single call's own bound
  // sane, the lease is sized separately for the multi-step case.
  EXTERNAL_MCP_TOOL_CALL_TIMEOUT_MS: z.coerce.number().int().positive().max(90_000).default(30_000),
  RADIOSO_MCP_SIGNING_SECRET: emptyStringToUndefined(z.string().min(32)),
  RADIOSO_TRUSTED_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),
  // Spec 1277 (FR-020/FR-050): shared with the frontend proxy so both ends of the
  // `@radioso/edge-proof` envelope agree on a secret. Optional — unconfigured means
  // an edge marker can never verify (`observedVia: "unproven"`), never a forged fact.
  RADIOSO_EDGE_PROOF_SECRET: emptyStringToUndefined(z.string().min(32)),
  OPERATOR_MCP_RESOURCE_URL: emptyStringToUndefined(z.string().url()),
  OPERATOR_MCP_ISSUER_URL: emptyStringToUndefined(z.string().url()),
  OPERATOR_MCP_INTERNAL_SECRET: emptyStringToUndefined(z.string().min(32)),
  OPERATOR_MCP_CREDENTIAL_EPOCH: emptyStringToUndefined(z.string().regex(/^[1-9]\d*$/u)),
  OPERATOR_MCP_ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().max(900).default(900),
  OPERATOR_MCP_AUTHORIZATION_CODE_TTL_SECONDS: z.coerce.number().int().positive().max(300).default(300),
  OPERATOR_MCP_REFRESH_IDLE_TTL_DAYS: z.coerce.number().int().positive().max(30).default(30),
  OPERATOR_MCP_REFRESH_ABSOLUTE_TTL_DAYS: z.coerce.number().int().positive().max(90).default(90),
  DOCUMENT_STORAGE_DRIVER: z.enum(["local", "gcs"]).default("local"),
  DOCUMENT_STORAGE_LOCAL_PATH: z.string().min(1).default("../.context/document-storage"),
  DOCUMENT_STORAGE_BUCKET: emptyStringToUndefined(z.string().min(1)),
  DOCUMENT_UPLOAD_MAX_BYTES: z.coerce.number().int().positive().default(10 * 1024 * 1024),
  WORKER_DISPATCH_DRIVER: z.enum(["noop", "cloud-tasks", "amqp"]).default("noop"),
  WORKER_TASKS_QUEUE_LOCATION: emptyStringToUndefined(z.string().min(1)),
  WORKER_TASKS_QUEUE_NAME: emptyStringToUndefined(z.string().min(1)),
  WORKER_TASKS_CRAWL_QUEUE_NAME: emptyStringToUndefined(z.string().min(1)),
  // Deliberately independent of the WORKER_DISPATCH_DRIVER=cloud-tasks requiredness
  // check below: unlike document/crawl dispatch, action-outbox push is an optional
  // low-latency accelerant, not the only drain path (the interval-loop poller and the
  // recovery sweep both drain without it). Leaving this unset degrades to a no-op wake
  // rather than failing startup, so the backend can deploy ahead of the Terraform
  // queue/scheduler that provisions it.
  ACTION_DISPATCH_TASK_QUEUE_NAME: emptyStringToUndefined(z.string().min(1)),
  // Same optional shape as the action queue: unset, a background job waits for the worker's poll
  // loop or the scheduled sweep instead of being pushed, and startup never fails on it.
  BACKGROUND_JOB_TASK_QUEUE_NAME: emptyStringToUndefined(z.string().min(1)),
  WORKER_TASKS_SERVICE_URL: emptyStringToUndefined(z.string().url()),
  WORKER_TASKS_CRAWL_SERVICE_URL: emptyStringToUndefined(z.string().url()),
  WORKER_TASKS_INVOKER_SERVICE_ACCOUNT: emptyStringToUndefined(z.string().email()),
  WORKER_TASK_AUTH_TOKEN: emptyStringToUndefined(z.string().min(32)),
  WORKER_AMQP_URL: emptyStringToUndefined(z.string().url()),
  WORKER_AMQP_QUEUE_NAME: emptyStringToUndefined(z.string().min(1)),
  WORKER_AMQP_CRAWL_QUEUE_NAME: emptyStringToUndefined(z.string().min(1)),
  WORKER_AMQP_DLQ_NAME: emptyStringToUndefined(z.string().min(1)),
  WORKER_AMQP_CRAWL_DLQ_NAME: emptyStringToUndefined(z.string().min(1)),
  WORKER_AMQP_PREFETCH: z.coerce.number().int().positive().default(1),
  DOCUMENT_PROCESSING_JOB_LEASE_MS: z.coerce.number().int().positive().default(300_000),
  WEBSITE_CRAWL_JOB_LEASE_MS: z.coerce.number().int().positive().default(900_000),
  WEBSITE_CRAWL_WORKER_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(5_000),
  // Per-message facet extraction is batch analytics drained by a polling claim loop:
  // nothing user-facing waits on it, so the poll interval can be generous.
  FACET_EXTRACTION_WORKER_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(5_000),
  FACET_EXTRACTION_WORKER_BATCH_SIZE: z.coerce.number().int().positive().max(500).default(10),
  FACET_EXTRACTION_JOB_LEASE_MS: z.coerce.number().int().positive().default(300_000),
  WEBSITE_CRAWLER_ENABLED: booleanish(true),
  // Runs the separate pre-compose coverage assessor (#1260) concurrently with
  // compose, off the critical path, to record how often it agrees with the
  // answer envelope head. It costs one extra model call per grounded turn, so
  // it is off unless a deployment that wants the second opinion turns it on.
  ANSWER_COVERAGE_SHADOW_ASSESSOR_ENABLED: booleanish(false),
  // The quick-reply lane's rollback lever. "off" plans every turn without the lane, so
  // the planner prompt carries no quick-reply wording and every direct turn is composed.
  CHAT_QUICK_REPLY_LANE: emptyStringToDefault(z.enum(["on", "off"]), "on"),
  APP_BASE_URL: emptyStringToUndefined(z.string().url()),
  GOOGLE_MAIL_OAUTH_CLIENT_ID: emptyStringToUndefined(z.string().min(1)),
  GOOGLE_MAIL_OAUTH_CLIENT_SECRET: emptyStringToUndefined(z.string().min(1)),
  MICROSOFT_GRAPH_MAIL_OAUTH_CLIENT_ID: emptyStringToUndefined(z.string().min(1)),
  MICROSOFT_GRAPH_MAIL_OAUTH_CLIENT_SECRET: emptyStringToUndefined(z.string().min(1)),
  SLACK_OAUTH_CLIENT_ID: emptyStringToUndefined(z.string().min(1)),
  SLACK_OAUTH_CLIENT_SECRET: emptyStringToUndefined(z.string().min(1)),
  SLACK_SIGNING_SECRET: emptyStringToUndefined(z.string().min(1)),
  PUBLIC_CHAT_BASE_URL: emptyStringToUndefined(z.string().min(1)),
  /**
   * Public MCP endpoint base, e.g. `https://mcp.example.com/mcp`. One agent's endpoint is
   * this plus `/a/{publicId}`. Discovery documents refuse to render without it.
   */
  PUBLIC_MCP_CONVERSE_URL: emptyStringToUndefined(z.string().url()),
  RADIOSO_WIDGET_ORIGIN: emptyStringToUndefined(z.string().min(1)),
  RADIOSO_APPLICATION_MODULES: emptyStringToUndefined(z.string().min(1)),
}).superRefine((value, ctx) => {
  for (const message of connectorEncryptionKeyRingProblems(value)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["CONNECTOR_ENCRYPTION_PREVIOUS_KEYS"], message });
  }

  if (value.METRICS_ENABLED && !value.METRICS_AUTH_TOKEN) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["METRICS_AUTH_TOKEN"],
      message: "METRICS_AUTH_TOKEN is required when METRICS_ENABLED is true",
    });
  }

  if (value.AZURE_OPENAI_ENDPOINT && value.OPENAI_DATA_RESIDENCY !== "global") {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["AZURE_OPENAI_ENDPOINT"],
      message:
        "AZURE_OPENAI_ENDPOINT cannot be set together with a non-global OPENAI_DATA_RESIDENCY; Azure OpenAI is reached only at the default (global) residency.",
    });
  }

  if (value.OTEL_ENABLED && !value.OTEL_EXPORTER_OTLP_ENDPOINT) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["OTEL_EXPORTER_OTLP_ENDPOINT"],
      message: "OTEL_EXPORTER_OTLP_ENDPOINT is required when OTEL_ENABLED is true",
    });
  }

  if (value.OTEL_ENABLED) {
    const samplerNeedsRatio =
      value.OTEL_TRACES_SAMPLER === "traceidratio" ||
      value.OTEL_TRACES_SAMPLER === "parentbased_traceidratio";

    if (samplerNeedsRatio) {
      const ratio = Number(value.OTEL_TRACES_SAMPLER_ARG);
      if (!value.OTEL_TRACES_SAMPLER_ARG || !Number.isFinite(ratio) || ratio < 0 || ratio > 1) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["OTEL_TRACES_SAMPLER_ARG"],
          message: "OTEL_TRACES_SAMPLER_ARG must be a number from 0 to 1 for ratio samplers",
        });
      }
    } else if (value.OTEL_TRACES_SAMPLER_ARG) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["OTEL_TRACES_SAMPLER_ARG"],
        message: "OTEL_TRACES_SAMPLER_ARG is only supported with traceidratio samplers",
      });
    }
  }

  const opsWebhookConfigured =
    hasConfiguredSink(value.PRODUCT_ANALYTICS_SINKS, "ops_webhook") ||
    hasConfiguredSink(value.ERROR_SINKS, "ops_webhook");

  if (opsWebhookConfigured && !value.OPS_EVENT_WEBHOOK_URL) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["OPS_EVENT_WEBHOOK_URL"],
      message: "OPS_EVENT_WEBHOOK_URL is required when a sink list includes ops_webhook",
    });
  }

  if (opsWebhookConfigured && !value.OPS_EVENT_WEBHOOK_SECRET) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["OPS_EVENT_WEBHOOK_SECRET"],
      message: "OPS_EVENT_WEBHOOK_SECRET is required when a sink list includes ops_webhook",
    });
  }

  if (value.OPS_EVENT_WEBHOOK_EVENTS) {
    const unknownEvents = parseConfiguredSinks(value.OPS_EVENT_WEBHOOK_EVENTS)
      .filter((name) => !isProductAnalyticsEventName(name));
    if (unknownEvents.length > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["OPS_EVENT_WEBHOOK_EVENTS"],
        message: `Unknown product analytics event names: ${unknownEvents.join(", ")}`,
      });
    }
  }

  if (value.OTEL_LOGS_ENABLED && !value.OTEL_EXPORTER_OTLP_LOGS_ENDPOINT) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["OTEL_EXPORTER_OTLP_LOGS_ENDPOINT"],
      message: "OTEL_EXPORTER_OTLP_LOGS_ENDPOINT is required when OTEL_LOGS_ENABLED is true",
    });
  }

  if (value.DOCUMENT_STORAGE_DRIVER === "gcs" && !value.DOCUMENT_STORAGE_BUCKET) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["DOCUMENT_STORAGE_BUCKET"],
      message: "DOCUMENT_STORAGE_BUCKET is required when DOCUMENT_STORAGE_DRIVER is gcs",
    });
  }

  if (value.WORKER_DISPATCH_DRIVER === "cloud-tasks") {
    for (const [field, message] of [
      ["WORKER_TASKS_QUEUE_LOCATION", "WORKER_TASKS_QUEUE_LOCATION is required when WORKER_DISPATCH_DRIVER is cloud-tasks"],
      ["GOOGLE_CLOUD_PROJECT", "GOOGLE_CLOUD_PROJECT is required when WORKER_DISPATCH_DRIVER is cloud-tasks"],
      ["WORKER_TASKS_QUEUE_NAME", "WORKER_TASKS_QUEUE_NAME is required when WORKER_DISPATCH_DRIVER is cloud-tasks"],
      ["WORKER_TASKS_SERVICE_URL", "WORKER_TASKS_SERVICE_URL is required when WORKER_DISPATCH_DRIVER is cloud-tasks"],
      // Crawl tasks only run on the crawler worker; the document worker answers them with a permanent 410.
      [
        "WORKER_TASKS_CRAWL_SERVICE_URL",
        "WORKER_TASKS_CRAWL_SERVICE_URL is required when WORKER_DISPATCH_DRIVER is cloud-tasks",
      ],
      [
        "WORKER_TASKS_INVOKER_SERVICE_ACCOUNT",
        "WORKER_TASKS_INVOKER_SERVICE_ACCOUNT is required when WORKER_DISPATCH_DRIVER is cloud-tasks",
      ],
      ["WORKER_TASK_AUTH_TOKEN", "WORKER_TASK_AUTH_TOKEN is required when WORKER_DISPATCH_DRIVER is cloud-tasks"],
    ] as const) {
      if (!value[field]) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [field],
          message,
        });
      }
    }
  }

  if (value.WORKER_DISPATCH_DRIVER === "amqp") {
    for (const [field, message] of [
      ["WORKER_AMQP_URL", "WORKER_AMQP_URL is required when WORKER_DISPATCH_DRIVER is amqp"],
      ["WORKER_AMQP_QUEUE_NAME", "WORKER_AMQP_QUEUE_NAME is required when WORKER_DISPATCH_DRIVER is amqp"],
    ] as const) {
      if (!value[field]) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: [field],
          message,
        });
      }
    }
  }

  if (value.NODE_ENV === "production" && value.WEBHOOK_DESTINATIONS_ALLOW_HTTP_LOOPBACK) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["WEBHOOK_DESTINATIONS_ALLOW_HTTP_LOOPBACK"],
      message: "WEBHOOK_DESTINATIONS_ALLOW_HTTP_LOOPBACK cannot be enabled in production",
    });
  }

  if (value.NODE_ENV !== "development" && value.AUTH_AUTO_VERIFY_EMAIL) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["AUTH_AUTO_VERIFY_EMAIL"],
      message: "AUTH_AUTO_VERIFY_EMAIL can only be enabled when NODE_ENV is development",
    });
  }
  if (value.NODE_ENV !== "development" && value.AUTH_EXPOSE_EMAIL_VERIFICATION_LINK) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["AUTH_EXPOSE_EMAIL_VERIFICATION_LINK"],
      message: "AUTH_EXPOSE_EMAIL_VERIFICATION_LINK can only be enabled when NODE_ENV is development",
    });
  }

  const operatorMcpFields = [
    "OPERATOR_MCP_RESOURCE_URL",
    "OPERATOR_MCP_ISSUER_URL",
    "OPERATOR_MCP_INTERNAL_SECRET",
    "OPERATOR_MCP_CREDENTIAL_EPOCH",
  ] as const;
  if (operatorMcpFields.some((field) => value[field] !== undefined)) {
    for (const field of operatorMcpFields) {
      if (!value[field]) ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [field],
        message: `${field} is required when Operator MCP is configured`,
      });
    }
    if (value.OPERATOR_MCP_RESOURCE_URL) {
      const resource = new URL(value.OPERATOR_MCP_RESOURCE_URL);
      if (resource.pathname !== "/operator/mcp" || resource.search || resource.hash) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["OPERATOR_MCP_RESOURCE_URL"],
          message: "OPERATOR_MCP_RESOURCE_URL must be the canonical /operator/mcp resource without query or fragment",
        });
      }
    }
    if (value.OPERATOR_MCP_ISSUER_URL) {
      const issuer = new URL(value.OPERATOR_MCP_ISSUER_URL);
      if ((issuer.pathname !== "/" && issuer.pathname !== "") || issuer.search || issuer.hash) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["OPERATOR_MCP_ISSUER_URL"],
          message: "OPERATOR_MCP_ISSUER_URL must be an origin without path, query, or fragment",
        });
      }
    }
    for (const field of ["OPERATOR_MCP_RESOURCE_URL", "OPERATOR_MCP_ISSUER_URL"] as const) {
      const rawUrl = value[field];
      if (!rawUrl) continue;
      const url = new URL(rawUrl);
      if (url.protocol === "https:") continue;
      if (value.NODE_ENV !== "development") {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [field], message: `${field} must use https outside development` });
        continue;
      }
      if (!new Set(["localhost", "127.0.0.1", "[::1]"]).has(url.hostname)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [field], message: `${field} may use http only on a development loopback host` });
      }
    }
  }

});

type ParsedEnv = z.infer<typeof envSchema>;

type RealtimeEnvInputKey = Extract<keyof ParsedEnv, `REALTIME_${string}`>;
type OperatorMcpEnvInputKey = Extract<keyof ParsedEnv, `OPERATOR_MCP_${string}`>;
type EmailChannelEnvInputKey = Extract<keyof ParsedEnv, keyof typeof emailChannelEnvShape>;
type AbuseControlEnvInputKey = Extract<keyof ParsedEnv, `ABUSE_CONTROL_${string}`>;
type OptionalEnvInputKey = RealtimeEnvInputKey | OperatorMcpEnvInputKey | EmailChannelEnvInputKey | AbuseControlEnvInputKey;

// Realtime and the email channel are opt-in runtimes: existing API/worker test compositions may
// omit their inputs, and each one's parser supplies the defaults.
export type Env = Omit<ParsedEnv, "OBSERVABILITY_ENVIRONMENT" | OptionalEnvInputKey>
  & Partial<Pick<ParsedEnv, OptionalEnvInputKey>> & {
  OBSERVABILITY_ENVIRONMENT: string;
};

/**
 * The email channel as one typed object, or `undefined` when `EMAIL_CHANNEL_PROVIDER` is unset
 * (no email plugin, routes or workers). Read this rather than the raw `EMAIL_CHANNEL_*` fields.
 */
export const parseEmailChannelConfig = (
  env: Partial<Pick<ParsedEnv, EmailChannelEnvInputKey>>,
): EmailChannelConfig | undefined => emailChannelOf(emailChannelEnvSchema.parse(env)).config;

/**
 * Why the email channel is off although `EMAIL_CHANNEL_PROVIDER` names a provider, or null when
 * the provider is unset or the channel is complete. Startup logs it; nothing else decides on it.
 */
export const emailChannelConfigGaps = (
  env: Partial<Pick<ParsedEnv, EmailChannelEnvInputKey>>,
): EmailChannelConfigGap | null => emailChannelOf(emailChannelEnvSchema.parse(env)).gap;

/**
 * The credential key ring, or `undefined` when `CONNECTOR_ENCRYPTION_KEY` is unset. Hand this to
 * whatever encrypts or decrypts stored credentials, rather than the raw key, so values under a
 * previous key stay readable.
 */
/**
 * Whether an outbound webhook client may post plain http to this machine: outside production, where
 * WEBHOOK_DESTINATIONS_ALLOW_HTTP_LOOPBACK is set (local development, e2e). Every webhook sender
 * asks here, so the rule is one.
 */
export const allowsHttpLoopbackWebhooks = (
  env: Pick<Env, "NODE_ENV" | "WEBHOOK_DESTINATIONS_ALLOW_HTTP_LOOPBACK">,
): boolean => env.NODE_ENV !== "production" && env.WEBHOOK_DESTINATIONS_ALLOW_HTTP_LOOPBACK === true;

export const connectorEncryptionKeys = (
  env: Pick<Env, "CONNECTOR_ENCRYPTION_KEY" | "CONNECTOR_ENCRYPTION_PREVIOUS_KEYS">,
): FieldEncryptionKeyRing | undefined =>
  env.CONNECTOR_ENCRYPTION_KEY
    ? { current: env.CONNECTOR_ENCRYPTION_KEY, previous: splitKeyList(env.CONNECTOR_ENCRYPTION_PREVIOUS_KEYS ?? "") }
    : undefined;

let cachedEnv: Env | null = null;

/**
 * `TRUST_PROXY_HOPS` once drove Express `trust proxy`. A deployment that still
 * sets it to a non-zero value expects forwarded client addresses, and would
 * silently key every source budget on its proxy if startup ignored it. A zero
 * asks for exactly the default, so an `.env` copied from an older example
 * keeps starting.
 */
const rejectRetiredProxyHopSetting = (source: NodeJS.ProcessEnv): void => {
  const value = source.TRUST_PROXY_HOPS?.trim();
  if (value && value !== "0") {
    throw new Error(
      "TRUST_PROXY_HOPS is no longer read; set RADIOSO_TRUSTED_PROXY_HOPS to the number of trusted proxy hops instead.",
    );
  }
};

export const getEnv = (source: NodeJS.ProcessEnv = process.env): Env => {
  if (!cachedEnv || source !== process.env) {
    rejectRetiredProxyHopSetting(source);
    const parsed = envSchema.parse(source);
    parseRealtimeConfig(parsed);
    cachedEnv = {
      ...parsed,
      OBSERVABILITY_ENVIRONMENT: parsed.OBSERVABILITY_ENVIRONMENT ?? parsed.NODE_ENV,
    };
  }

  return cachedEnv;
};
