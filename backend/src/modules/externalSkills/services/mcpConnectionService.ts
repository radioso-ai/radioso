import { AppError, badRequest, conflict, notFound, serviceUnavailable } from "../../../shared/domain/errors.js";
import { skillTargetInUseError, UNNAMED_AGENT_LABEL, type SkillTargetUse, type SkillTargetUseReader } from "../../../shared/domain/skillTargetUses.js";
import {
  encryptField,
  decryptField,
  type FieldEncryptionKeyRing,
} from "../../../shared/infra/crypto/fieldEncryption.js";
import { fetchPublicUrl } from "../../../shared/infra/http/publicUrlFetch.js";
import type { AppLogger } from "../../../shared/observability/logger.js";
import {
  buildAuthorizationUrl,
  createOauthState,
  createPkcePair,
  decryptOauthClientConfig,
  decryptOauthFlow,
  encryptOauthClientConfig,
  encryptOauthFlow,
  encryptOauthTokens,
  exchangeAuthorizationCode,
  OauthClientError,
  OauthNotAuthorizedError,
  resolveFreshAccessToken,
  type FetchLike,
} from "../../integrationOauth/public.js";
import { isForeignKeyViolationOn } from "../../../shared/infra/kysely/sqlHelpers.js";
import type {
  McpConnectionRecord,
  McpConnectionRepositoryPort,
} from "../../../db/repositories/mcpConnectionRepository.js";
import {
  McpCredentialsRejectedError,
  McpServerUnavailableError,
  type McpConnectionInput,
  type McpConnectionUpdateInput,
  type StoredOauthClientConfig,
} from "../domain.js";
import type { ToolServiceFactory } from "../executor/mcpSkillExecutor.js";

/** Non-secret view of a connection (the only shape returned to clients). */
interface McpConnectionSummary {
  id: string;
  displayName: string;
  serverUrl: string;
  authMethod: McpConnectionRecord["authMethod"];
  status: McpConnectionRecord["status"];
  hasCredential: boolean;
  /**
   * Every agent whose draft or published release has a skill on this connection, so a change to
   * it can be weighed first. The same uses keep the connection from being deleted.
   */
  usedByAgents: Array<{ id: string; name: string }>;
  createdAt: string;
  updatedAt: string;
}

interface DiscoveredTool {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

/** Each agent with a skill on the connection, once, in the uses' order (by agent name). */
const agentsUsing = (uses: readonly SkillTargetUse[]): McpConnectionSummary["usedByAgents"] => {
  const agents = new Map<string, string>();
  for (const use of uses) {
    if (!agents.has(use.agentId)) agents.set(use.agentId, use.agentName.trim() || UNNAMED_AGENT_LABEL);
  }
  return [...agents].map(([id, name]) => ({ id, name }));
};

const toSummary = (record: McpConnectionRecord, uses: readonly SkillTargetUse[]): McpConnectionSummary => ({
  id: record.id,
  displayName: record.displayName,
  serverUrl: record.serverUrl,
  authMethod: record.authMethod,
  status: record.status,
  hasCredential: Boolean(record.credentialCiphertext),
  usedByAgents: agentsUsing(uses),
  createdAt: record.createdAt.toISOString(),
  updatedAt: record.updatedAt.toISOString(),
});

export class EncryptionNotConfiguredError extends AppError {
  constructor() {
    super(
      503,
      "encryption_not_configured",
      "CONNECTOR_ENCRYPTION_KEY must be set before storing MCP connection credentials",
    );
  }
}

interface McpConnectionServiceOptions {
  repository: McpConnectionRepositoryPort;
  toolServiceFactory: ToolServiceFactory;
  encryptionKey?: FieldEncryptionKeyRing;
  /**
   * Public-URL / SSRF guard, enforced on create AND before every outbound
   * connection. Rejects loopback/private/link-local hosts and resolves DNS, so a
   * user cannot point a connection at internal infrastructure.
   */
  assertPublicUrl?: (url: string) => void | Promise<void>;
  /**
   * Absolute redirect URI registered with OAuth providers (the front-end callback
   * page). Required to start an OAuth authorization. Derived from APP_BASE_URL in
   * composition.
   */
  oauthRedirectUri?: string;
  /** Injectable token-endpoint fetch (defaults to global fetch); test seam. */
  fetchImpl?: FetchLike;
  /** Optional logger for status-transition signals (identity-only, no secrets). */
  logger?: AppLogger;
  /** The skills that use a connection, which keep it from being deleted. */
  skillTargetUses: SkillTargetUseReader;
}

/** The refusal to delete a connection skills use, in an agent's draft or its published release. */
const connectionInUse = (uses: readonly SkillTargetUse[]): AppError =>
  skillTargetInUseError({ code: "conflict", targetLabel: "MCP connection", uses });

/** Adapt Node's global fetch to the narrow {@link FetchLike} the OAuth client expects. */
const globalFetchAdapter: FetchLike = async (url, init) => {
  const response = await fetchPublicUrl(url, {
    method: init.method,
    headers: init.headers,
    body: init.body,
    signal: init.signal,
  });
  return { ok: response.ok, status: response.status, json: () => response.json() };
};

/**
 * Owns the connection lifecycle: encrypts credentials on write, never returns
 * them (summaries only), and discovers a server's tools by building the MCP
 * client with the decrypted credential. The encryption key never leaves this
 * layer.
 */
export class McpConnectionService {
  constructor(private readonly options: McpConnectionServiceOptions) {}

  isEncryptionConfigured(): boolean {
    return Boolean(this.options.encryptionKey);
  }

  async create(workspaceId: string, input: McpConnectionInput): Promise<McpConnectionSummary> {
    // SSRF guard: reject loopback/private/internal targets before persisting.
    await this.options.assertPublicUrl?.(input.serverUrl);

    let credentialCiphertext: string | null = null;
    let oauthClientCiphertext: string | null = null;
    let status: McpConnectionRecord["status"] = "unconfigured";

    if (input.authMethod === "access_token") {
      if (!input.accessToken) {
        throw new Error("accessToken is required for access_token connections");
      }
      if (!this.options.encryptionKey) {
        throw new EncryptionNotConfiguredError();
      }
      credentialCiphertext = encryptField(input.accessToken, this.options.encryptionKey);
      status = "authorized";
    }

    if (input.authMethod === "oauth") {
      if (!input.oauth) {
        throw badRequest("oauth config is required for oauth connections");
      }
      if (!this.options.encryptionKey) {
        throw new EncryptionNotConfiguredError();
      }
      // SSRF guard for the authorization server endpoints too.
      await this.options.assertPublicUrl?.(input.oauth.authorizationEndpoint);
      await this.options.assertPublicUrl?.(input.oauth.tokenEndpoint);
      oauthClientCiphertext = encryptOauthClientConfig(input.oauth, this.options.encryptionKey);
      // Stays unconfigured until the one-time consent flow completes.
      status = "unconfigured";
    }

    const record = await this.options.repository.create({
      workspaceId,
      displayName: input.displayName,
      serverUrl: input.serverUrl,
      authMethod: input.authMethod,
      credentialCiphertext,
      oauthClientCiphertext,
      status,
    });
    return toSummary(record, []);
  }

  async list(workspaceId: string): Promise<McpConnectionSummary[]> {
    const records = await this.options.repository.listByWorkspace(workspaceId);
    return Promise.all(records.map((record) => this.summarize(workspaceId, record)));
  }

  async get(workspaceId: string, id: string): Promise<McpConnectionSummary> {
    const record = await this.options.repository.findById(workspaceId, id);
    if (!record) {
      throw notFound("MCP connection not found");
    }
    return this.summarize(workspaceId, record);
  }

  private async summarize(workspaceId: string, record: McpConnectionRecord): Promise<McpConnectionSummary> {
    return toSummary(record, await this.skillUses(workspaceId, record.id));
  }

  /** Rename a connection and/or rotate its access token (re-encrypted). */
  async update(workspaceId: string, id: string, input: McpConnectionUpdateInput): Promise<McpConnectionSummary> {
    const existing = await this.options.repository.findById(workspaceId, id);
    if (!existing) {
      throw notFound("MCP connection not found");
    }

    let credentialCiphertext: string | undefined;
    let status: McpConnectionRecord["status"] | undefined;
    if (input.accessToken !== undefined) {
      if (existing.authMethod !== "access_token") {
        throw badRequest("accessToken rotation is only valid for access-token connections");
      }
      if (!this.options.encryptionKey) {
        throw new EncryptionNotConfiguredError();
      }
      credentialCiphertext = encryptField(input.accessToken, this.options.encryptionKey);
      status = "authorized";
    }

    const updated = await this.options.repository.update(workspaceId, id, {
      displayName: input.displayName,
      credentialCiphertext,
      status,
    });
    if (!updated) {
      throw notFound("MCP connection not found");
    }
    return this.summarize(workspaceId, updated);
  }

  async remove(workspaceId: string, id: string): Promise<void> {
    const uses = await this.skillUses(workspaceId, id);
    if (uses.length > 0) throw connectionInUse(uses);
    let removed: boolean;
    try {
      removed = await this.options.repository.remove(workspaceId, id);
    } catch (error) {
      // A skill took the connection after the check above, and the database's guard refused.
      if (isForeignKeyViolationOn(error, "agent_skills_external_mcp_target_fk")) {
        throw connectionInUse(await this.skillUses(workspaceId, id));
      }
      throw error;
    }
    if (!removed) {
      throw notFound("MCP connection not found");
    }
  }

  private skillUses(workspaceId: string, connectionId: string): Promise<SkillTargetUse[]> {
    return this.options.skillTargetUses.listSkillTargetUses({ workspaceId, targetType: "mcp_connection", targetId: connectionId });
  }

  /** Live `tools/list` for the skill builder; requires a usable credential. */
  async discoverTools(workspaceId: string, id: string): Promise<DiscoveredTool[]> {
    const record = await this.options.repository.findById(workspaceId, id);
    if (!record) {
      throw notFound("MCP connection not found");
    }
    // Re-check immediately before the outbound fetch (defense against a record
    // whose host has since become non-public).
    await this.options.assertPublicUrl?.(record.serverUrl);
    let accessToken: string | undefined;
    let oauthAccessTokenProvider: (() => Promise<string>) | undefined;
    if (record.authMethod === "access_token" && record.credentialCiphertext && this.options.encryptionKey) {
      accessToken = decryptField(record.credentialCiphertext, this.options.encryptionKey);
    }
    if (record.authMethod === "oauth") {
      if (!this.options.encryptionKey) {
        throw new EncryptionNotConfiguredError();
      }
      oauthAccessTokenProvider = () =>
        resolveFreshAccessToken({
          subjectId: workspaceId,
          record,
          reloadRecord: () => this.options.repository.findById(workspaceId, record.id),
          repository: this.options.repository,
          encryptionKey: this.options.encryptionKey!,
          assertPublicUrl: this.options.assertPublicUrl,
          fetchImpl: this.options.fetchImpl,
          logger: this.options.logger,
          logContext: { integration: "external_skill_mcp", workspaceId },
        });
    }

    const service = this.options.toolServiceFactory.create({
      id: record.id,
      serverUrl: record.serverUrl,
      authMethod: record.authMethod,
      ...(accessToken ? { accessToken } : {}),
      ...(oauthAccessTokenProvider ? { oauthAccessTokenProvider } : {}),
    });
    try {
      const tools = await service.listTools();
      return tools.map((tool) => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema }));
    } catch (error) {
      if (error instanceof OauthNotAuthorizedError) {
        throw conflict("This connection needs re-authorization before tools can be discovered.");
      }
      // resolveFreshAccessToken only lets an OauthClientError escape when it marked itself
      // retryable (transient 5xx/429/network failure) — a permanent one is already converted
      // to OauthNotAuthorizedError above, so this is never a "needs reauth" case.
      if (error instanceof OauthClientError) {
        throw serviceUnavailable("The OAuth provider is temporarily unavailable. Try again shortly.");
      }
      if (error instanceof McpCredentialsRejectedError) {
        await this.options.repository.updateStatus(workspaceId, record.id, "needs_reauth").catch(() => undefined);
        this.options.logger?.warn(
          { event: "external_skill.discovery", outcome: "credentials_rejected", upstreamStatus: error.status, workspaceId, connectionId: record.id },
          "MCP server rejected the connection's credentials",
        );
        throw conflict(record.authMethod === "oauth"
          ? "The MCP server rejected this connection's authorization. Re-authorize the connection to continue."
          : "The MCP server rejected this connection's access token. Replace the token on the connection to continue.");
      }
      if (error instanceof McpServerUnavailableError) {
        this.options.logger?.warn(
          { event: "external_skill.discovery", outcome: "server_unavailable", workspaceId, connectionId: record.id },
          "MCP server did not complete tool discovery",
        );
        throw new AppError(502, "bad_gateway", "The MCP server did not complete tool discovery. Check that it is reachable, then try again.");
      }
      throw error;
    } finally {
      await (service as { close?: () => Promise<void> }).close?.().catch(() => undefined);
    }
  }

  private requireOauthConnection(record: McpConnectionRecord | null): {
    record: McpConnectionRecord;
    config: StoredOauthClientConfig;
    key: FieldEncryptionKeyRing;
  } {
    if (!record) {
      throw notFound("MCP connection not found");
    }
    if (record.authMethod !== "oauth") {
      throw badRequest("Connection is not an OAuth connection");
    }
    if (!this.options.encryptionKey) {
      throw new EncryptionNotConfiguredError();
    }
    if (!record.oauthClientCiphertext) {
      throw badRequest("OAuth connection is missing its client configuration");
    }
    return {
      record,
      config: decryptOauthClientConfig(record.oauthClientCiphertext, this.options.encryptionKey),
      key: this.options.encryptionKey,
    };
  }

  /**
   * Start the one-time consent flow: generate PKCE + state, persist the in-flight
   * flow, and return the provider authorization URL for the author's browser.
   */
  async startOauthAuthorization(workspaceId: string, id: string): Promise<{ authorizationUrl: string }> {
    const { record, config, key } = this.requireOauthConnection(
      await this.options.repository.findById(workspaceId, id),
    );
    const redirectUri = this.options.oauthRedirectUri;
    if (!redirectUri) {
      throw new AppError(
        503,
        "oauth_redirect_not_configured",
        "APP_BASE_URL must be set so MCP OAuth connections have a redirect URI",
      );
    }
    // SSRF re-check immediately before handing the author an outbound URL.
    await this.options.assertPublicUrl?.(config.authorizationEndpoint);
    await this.options.assertPublicUrl?.(config.tokenEndpoint);

    const { codeVerifier, codeChallenge } = createPkcePair();
    const state = createOauthState();
    await this.options.repository.setOauthFlow(
      workspaceId,
      id,
      encryptOauthFlow({ state, codeVerifier, redirectUri }, key),
    );
    const authorizationUrl = buildAuthorizationUrl({ config, redirectUri, state, codeChallenge });
    this.options.logger?.info(
      { event: "external_skill.oauth", phase: "authorize_started", workspaceId, connectionId: record.id },
      "MCP OAuth authorization started",
    );
    return { authorizationUrl };
  }

  /**
   * Complete the consent flow: validate state, exchange the code for tokens, store
   * them encrypted, and mark the connection authorized. Sanitized on failure — no
   * provider error text or secret reaches the caller.
   */
  async completeOauthAuthorization(
    workspaceId: string,
    id: string,
    code: string,
    state: string,
  ): Promise<McpConnectionSummary> {
    const { record, config, key } = this.requireOauthConnection(
      await this.options.repository.findById(workspaceId, id),
    );
    if (!record.oauthFlowCiphertext) {
      throw badRequest("No pending authorization for this connection");
    }
    const flow = decryptOauthFlow(record.oauthFlowCiphertext, key);
    if (!state || state !== flow.state) {
      throw badRequest("OAuth state mismatch");
    }
    await this.options.assertPublicUrl?.(config.tokenEndpoint);

    let tokens;
    try {
      tokens = await exchangeAuthorizationCode({
        config,
        code,
        codeVerifier: flow.codeVerifier,
        redirectUri: flow.redirectUri,
        fetchImpl: this.options.fetchImpl ?? globalFetchAdapter,
      });
    } catch {
      // Sanitized: do not surface the provider's raw error.
      throw badRequest("Authorization could not be completed");
    }

    const updated = await this.options.repository.setOauthTokens(
      workspaceId,
      id,
      encryptOauthTokens(tokens, key),
    );
    if (!updated) {
      throw notFound("MCP connection not found");
    }
    this.options.logger?.info(
      { event: "external_skill.oauth", phase: "authorized", workspaceId, connectionId: record.id },
      "MCP OAuth connection authorized",
    );
    return this.summarize(workspaceId, updated);
  }
}
