import { VOICE_BEHAVIOR } from "../../../shared/domain/behaviorConfig.js";
import { VOICE_VENDORS, type VoiceVendor, type VoiceVendorRegion } from "../../../shared/domain/voiceVendor.js";
import { errorClassOf } from "../../../shared/observability/errorClass.js";
import type { AppLogger } from "../../../shared/observability/logger.js";
import type { MetricsRegistry } from "../../../shared/observability/metrics/metricsRegistry.js";
import {
  VoiceRuntimeConnectionError,
  VoiceVendorRequestError,
  isMaintainedRuntime,
  readAccountKey,
  type VoicePlatformAccounts,
  type VoiceRuntimeAgentEnsured,
  type VoiceRuntimeAgentProfileSource,
  type VoiceRuntimeAgentLimits,
  type VoiceRuntimeAgentSpec,
  type VoiceRuntimeBinder,
  type VoiceRuntimeBinding,
  type VoiceRuntimeChannelCredentials,
  type VoiceRuntimeCompletionsAddress,
  type VoiceRuntimeConnection,
  type VoiceRuntimeConnectionActor,
  type VoiceRuntimeConnectionAudit,
  type VoiceRuntimeConnectionFailure,
  type VoiceRuntimeConnectionLock,
  type VoiceRuntimeConnectionPort,
  type VoiceRuntimeConnectionStatus,
  type VoiceRuntimeConnectionStore,
  type VoiceRuntimeDisconnection,
  type VoiceRuntimeHeldCredential,
  type VoiceRuntimeProvisioner,
  type VoiceVendorAccount,
  type VoiceVendorCredential,
  type VoiceVendorCredentialReader,
  type VoiceVendorCredentialReading,
} from "../domain.js";

/** The vendor Radioso connects. There is one; a second makes connect name which. */
const CONNECT_VENDOR: VoiceVendor = VOICE_VENDORS[0];

const FAILURE_OF_VENDOR_REASON: Readonly<Record<VoiceVendorRequestError["reason"], VoiceRuntimeConnectionFailure>> = {
  rejected: "vendor_key_rejected",
  insufficient_permissions: "vendor_key_lacks_agents_permission",
  refused: "vendor_failed",
  unreachable: "vendor_unreachable",
  timeout: "vendor_unreachable",
  malformed_response: "vendor_failed",
};

type ConnectionOperation = "connect" | "disconnect" | "channel_on" | "channel_off" | "sync" | "agent_deleted" | "workspace_deleted";
type ConnectionOutcome =
  | "created"
  | "repaired"
  | "released"
  | "unbound"
  | "vendor_agent_left"
  | "synced"
  | "switched"
  | "needs_connect"
  | "error"
  | VoiceRuntimeConnectionFailure;

interface VoiceRuntimeConnectionServiceDependencies {
  /** Serializes Connect, Disconnect and a language sync per agent, across instances. */
  lock: VoiceRuntimeConnectionLock;
  agents: VoiceRuntimeAgentProfileSource;
  connections: VoiceRuntimeConnectionStore;
  /** The workspace's own vendor keys. */
  credentials: VoiceVendorCredentialReader;
  /** Radioso's own vendor accounts, and whether a workspace that stores no key may connect to them. */
  platform: Pick<VoicePlatformAccounts, "accountFor" | "mayConnect">;
  provisioners: Readonly<Record<VoiceVendor, VoiceRuntimeProvisioner>>;
  channelCredentials: VoiceRuntimeChannelCredentials;
  binder: VoiceRuntimeBinder;
  /** Null when the deployment has no public origin a vendor can reach: nothing can be connected. */
  completionsAddress: VoiceRuntimeCompletionsAddress | null;
  audit: VoiceRuntimeConnectionAudit;
  metrics?: Pick<MetricsRegistry, "incrementCounter"> | null;
  logger: Pick<AppLogger, "info" | "warn">;
}

type AgentRef = { workspaceId: string; agentId: string };
type VoiceRuntimeAgentProfile = NonNullable<Awaited<ReturnType<VoiceRuntimeAgentProfileSource["findRuntimeProfile"]>>>;
/** The vendor and account an operation works on, for its log and count; the account once it is known. */
type Attempt = { vendor: VoiceVendor; account: VoiceVendorAccount | null };
/** A vendor account Connect works on: its key and the data residency region it lives in. */
type ConnectAccount = { account: VoiceVendorAccount; credential: VoiceVendorCredential; region: VoiceVendorRegion };

/** No person: the credential goes because its agent does. */
const SYSTEM_ACTOR: VoiceRuntimeConnectionActor = { accountId: null, userId: null };

/** Failures that name the workspace's own key, which an operator fixes under Settings → Providers. */
const WORKSPACE_KEY_FAILURES: ReadonlySet<VoiceRuntimeConnectionFailure> = new Set([
  "vendor_key_missing",
  "vendor_key_unreadable",
  "vendor_key_rejected",
  "vendor_key_lacks_agents_permission",
]);

/**
 * A failure as the operator's reason on the account it happened on. On Radioso's account the key is
 * the deployment's, which no operator can fix: a key the vendor refuses, or one the deployment no
 * longer holds, is the vendor's failure there.
 */
const onAccount = (failure: VoiceRuntimeConnectionFailure, account: VoiceVendorAccount | null): VoiceRuntimeConnectionFailure =>
  account === "platform" && WORKSPACE_KEY_FAILURES.has(failure) ? "vendor_failed" : failure;

const failureOf = (error: unknown, account: VoiceVendorAccount | null = null): VoiceRuntimeConnectionFailure | null => {
  if (error instanceof VoiceRuntimeConnectionError) return onAccount(error.reason, account);
  if (error instanceof VoiceVendorRequestError) return onAccount(FAILURE_OF_VENDOR_REASON[error.reason], account);
  return null;
};

/** A key that could not be read, as the failure it is on its account. */
const keyFailureOf = (reading: Exclude<VoiceVendorCredentialReading, { kind: "present" }>, account: VoiceVendorAccount): VoiceRuntimeConnectionFailure =>
  onAccount(reading.kind === "missing" ? "vendor_key_missing" : "vendor_key_unreadable", account);

/** Radioso bounds the calls of a vendor agent on its own account; the workspace's own vendor agents keep their account's settings. */
const limitsOn = (account: VoiceVendorAccount): VoiceRuntimeAgentLimits | null =>
  account === "platform" ? { maxCallSeconds: VOICE_BEHAVIOR.platformCallMaxSeconds, concurrentCalls: VOICE_BEHAVIOR.platformAgentConcurrentCalls } : null;

const vendorErrorFields = (error: unknown) => ({
  errorClass: errorClassOf(error),
  ...(error instanceof VoiceVendorRequestError ? { reason: error.reason } : {}),
  ...(error instanceof VoiceVendorRequestError && error.vendorStatus !== undefined ? { vendorStatus: error.vendorStatus } : {}),
});

type ConnectionMetrics = Pick<MetricsRegistry, "incrementCounter"> | null | undefined;

/** Labels are closed values: the vendor, the account (`none` before one is known), the operation and how it ended. */
const countConnection = (metrics: ConnectionMetrics, on: Attempt, operation: ConnectionOperation, outcome: ConnectionOutcome): void => {
  metrics?.incrementCounter("voice_runtime_connection_total", {
    help: "Voice runtime connection operations, by vendor, vendor account, operation and how each ended",
    labels: { vendor: on.vendor, operation, outcome, account: on.account ?? "none" },
  });
};

/**
 * Lets go of the vendor agents Radioso's own account holds for workspaces that were deleted, each
 * with Radioso's key in the region it lives in. The workspace's cascade has taken the connection
 * rows, the agents' credentials and the audit trail by then, so a vendor agent left behind (the
 * vendor refused, or the deployment no longer reaches the account) is logged by its vendor id, for
 * staff to delete, and counted. Never rejects. A workspace's own account is the workspace's: its
 * vendor agents are not Radioso's to delete.
 */
export const releaseVendorAgentsOfDeletedWorkspaces = (deps: {
  platform: Pick<VoicePlatformAccounts, "accountFor">;
  provisioners: Readonly<Record<VoiceVendor, Pick<VoiceRuntimeProvisioner, "releaseAgent">>>;
  metrics?: ConnectionMetrics;
  logger: Pick<AppLogger, "info" | "warn">;
}) => async (held: readonly VoiceRuntimeConnection[]): Promise<void> => {
  const release = async (connection: VoiceRuntimeConnection): Promise<void> => {
    const { workspaceId, agentId, vendor, account, region, vendorAgentId } = connection;
    const fields = { workspaceId, agentId, vendor, account, region, vendorAgentId, operation: "workspace_deleted" };
    try {
      const platform = await deps.platform.accountFor(vendor);
      if (!platform) throw new VoiceRuntimeConnectionError("vendor_failed");
      await deps.provisioners[vendor].releaseAgent({ region, credential: platform.credential, vendorAgentId });
      deps.logger.info({ ...fields, outcome: "released" }, "Voice vendor agent on Radioso's account released after its workspace was deleted");
      countConnection(deps.metrics, connection, "workspace_deleted", "released");
    } catch (error) {
      deps.logger.warn(
        { ...fields, outcome: "vendor_agent_left", ...vendorErrorFields(error) },
        "Voice vendor agent on Radioso's account left at the vendor after its workspace was deleted",
      );
      countConnection(deps.metrics, connection, "workspace_deleted", "vendor_agent_left");
    }
  };
  await Promise.all(held.map(release));
};

/**
 * Connects an agent's voice channel to a vendor agent Radioso creates and maintains: on the
 * workspace's own vendor account while it stores the vendor's key, else on Radioso's own account
 * when the platform policy lets the workspace use it. The operator never meets the vendor agent's
 * id, its LLM URL, its secrets or the account's region.
 *
 * Connect decides the account once, for a connection it creates, and records it; every later read
 * of the connection (a repair, a sync, the switch's key check, Disconnect, the release when its
 * agent is deleted) uses the key of that account, whatever key the workspace stores now. Only
 * Disconnect, then turning voice on again, moves an agent to another account. A vendor agent on
 * Radioso's account opens only sessions Radioso signed, takes
 * `VOICE_BEHAVIOR.platformAgentConcurrentCalls` at once, and ends each at
 * `VOICE_BEHAVIOR.platformCallMaxSeconds`.
 *
 * Connecting finds the key's region, keeps the REST credential the vendor agent carries (reused
 * while the vendor's copy of its secret still works, else a new one), creates or repairs the vendor
 * agent, records the connection, revokes a credential it replaced, and binds the agent's
 * `voice.runtime` to it. A credential goes only once no vendor agent holds it (one minted for a
 * vendor call that failed, or for an agent this attempt created and deleted again because it could
 * not be recorded) or once no record can name it: a repair that could not be recorded revokes what
 * it minted and what the record names, so the next Connect issues a fresh one. Pressing Connect
 * again repairs: the vendor agent's settings, a binding a save cleared, a credential that was
 * revoked or rotated. A key that now belongs to another region's account gets a new vendor agent
 * there; the old one is out of the key's reach and its credential is revoked.
 *
 * Disconnecting deletes the vendor agent Radioso created and its credential, and unbinds. A runtime
 * the operator bound by hand is only unbound: Radioso never deletes a vendor agent it did not create.
 *
 * The voice channel switch turns the agent's voice on or off. Turning it on with no runtime bound
 * runs Connect's work first and binds the runtime and turns voice on in the same agent write, so
 * the operator never presses Connect; a failure leaves voice off and names why. Turning it off
 * keeps the runtime and its vendor agent, so turning it on again calls no vendor.
 */
export class VoiceRuntimeConnectionService implements VoiceRuntimeConnectionPort {
  constructor(private readonly dependencies: VoiceRuntimeConnectionServiceDependencies) {}

  async status(agent: AgentRef): Promise<VoiceRuntimeConnectionStatus> {
    const profile = await this.requireProfile(agent);
    const connection = await this.dependencies.connections.find(agent);
    return this.statusOf(agent.workspaceId, profile, connection);
  }

  async connect(input: AgentRef & { actor: VoiceRuntimeConnectionActor }): Promise<VoiceRuntimeConnectionStatus> {
    const attempt: Attempt = { vendor: CONNECT_VENDOR, account: null };
    try {
      const held = await this.dependencies.lock.run(input, () => this.connectHoldingLock(input, attempt));
      if (!held.ran) throw new VoiceRuntimeConnectionError("connection_busy");
      return held.value;
    } catch (error) {
      throw this.failed("connect", input, attempt, error);
    }
  }

  async switchChannel(input: AgentRef & { actor: VoiceRuntimeConnectionActor; enabled: boolean }): Promise<VoiceRuntimeConnectionStatus> {
    const attempt: Attempt = { vendor: CONNECT_VENDOR, account: null };
    const operation = input.enabled ? "channel_on" : "channel_off";
    try {
      const held = await this.dependencies.lock.run(input, () => this.switchHoldingLock(input, attempt));
      if (!held.ran) throw new VoiceRuntimeConnectionError("connection_busy");
      const { workspaceId, agentId } = input;
      this.dependencies.logger.info({ workspaceId, agentId, vendor: attempt.vendor, account: attempt.account ?? "none", operation, outcome: "switched" }, "Voice channel switched");
      this.record(attempt, operation, "switched");
      return held.value;
    } catch (error) {
      throw this.failed(operation, input, attempt, error);
    }
  }

  /**
   * The switch's own work, run while the agent's lock is held: Connect's when voice goes on with
   * nothing bound. Voice goes on for a bound runtime only once the vendor accepts the key of the
   * account the runtime lives on, and on Radioso's account only while the plan includes voice on it,
   * so the switch never reads on while every call would fail. `attempt.account` is the account the
   * bound runtime lives on, `none` with nothing bound.
   */
  private async switchHoldingLock(
    input: AgentRef & { actor: VoiceRuntimeConnectionActor; enabled: boolean },
    attempt: Attempt,
  ): Promise<VoiceRuntimeConnectionStatus> {
    const profile = await this.requireProfile(input);
    if (input.enabled && profile.runtime === null) return this.connectHoldingLock(input, attempt, { profile, turnVoiceOn: true });
    const vendor = profile.runtime?.vendor ?? CONNECT_VENDOR;
    attempt.vendor = vendor;
    const { workspaceId, agentId, enabled } = input;
    if (profile.runtime) {
      const connection = await this.dependencies.connections.find(input);
      // A vendor agent bound by hand lives on the workspace's own account.
      attempt.account = isMaintainedRuntime(profile.runtime, connection) && connection ? connection.account : "workspace";
    }
    if (enabled && attempt.account) {
      if (attempt.account === "platform") await this.requirePlatformAllowed(workspaceId);
      const credential = await this.requireKey(workspaceId, vendor, attempt.account);
      await this.dependencies.provisioners[vendor].locateAccount({ credential });
    }
    await this.dependencies.binder.bind({ workspaceId, agentId, runtime: profile.runtime, enabled });
    const connection = await this.dependencies.connections.find(input);
    return this.statusOf(workspaceId, { runtime: profile.runtime, enabled }, connection);
  }

  /**
   * Connect's own work, run while the agent's lock is held. `attempt.vendor` follows the vendor it
   * connects, for the caller's log. `profile` is the agent as the caller already read it under the
   * lock; `turnVoiceOn` turns voice on in the write that binds the runtime.
   */
  private async connectHoldingLock(
    input: AgentRef & { actor: VoiceRuntimeConnectionActor },
    attempt: Attempt,
    options: { profile?: VoiceRuntimeAgentProfile; turnVoiceOn?: true } = {},
  ): Promise<VoiceRuntimeConnectionStatus> {
    const { workspaceId, agentId, actor } = input;
    const completionsAddress = this.dependencies.completionsAddress;
    if (!completionsAddress) throw new VoiceRuntimeConnectionError("connection_unavailable");
    const profile = options.profile ?? await this.requireProfile(input);
    const vendor = profile.runtime?.vendor ?? CONNECT_VENDOR;
    attempt.vendor = vendor;
    const provisioner = this.dependencies.provisioners[vendor];
    const stored = await this.dependencies.connections.find(input);
    const previous = stored?.vendor === vendor ? stored : null;
    const { account, credential, region } = await this.connectAccount(workspaceId, vendor, previous, attempt);

    if (previous && previous.region !== region) {
      this.dependencies.logger.warn(
        { workspaceId, agentId, vendor, previousRegion: previous.region, region, vendorAgentId: previous.vendorAgentId },
        "Voice runtime key belongs to another region now; creating a vendor agent there and leaving the old one",
      );
    }
    const kept = previous && previous.region === region ? previous : null;
    const reusable = kept?.channelCredential
      ? await this.dependencies.channelCredentials.admitsHeldSecret({ workspaceId, agentId, credential: kept.channelCredential })
      : false;
    const spec: VoiceRuntimeAgentSpec = {
      displayName: profile.name,
      completionsBaseUrl: completionsAddress({ agentId, vendor }),
      primaryLocale: profile.defaultLocale,
      limits: limitsOn(account),
    };

    const { ensured, minted } = await this.ensureAgent({ ...input, provisioner, region, credential, spec, kept, reusable });
    const channelCredential = minted ?? kept?.channelCredential ?? null;
    const connection: VoiceRuntimeConnection = { workspaceId, agentId, vendor, account, region, vendorAgentId: ensured.vendorAgentId, channelCredential };
    try {
      await this.dependencies.connections.save(connection);
    } catch (error) {
      await this.undoUnrecorded({ ...input, connection, ensured, minted, previous, credential, error });
      throw error;
    }
    // The saved row makes the minted credential the connection's, so the one it replaced goes
    // now: a binding that fails below would otherwise lose its id with it still active.
    const replaced = previous?.channelCredential?.id;
    if (minted && replaced && replaced !== minted.id) await this.revokeQuietly({ ...input, credentialId: replaced });
    const runtime: VoiceRuntimeBinding = { vendor, agentId: ensured.vendorAgentId, region };
    await this.dependencies.binder.bind({ workspaceId, agentId, runtime, ...(options.turnVoiceOn ? { enabled: true } : {}) });

    if (!ensured.primaryLocaleSupported) {
      this.dependencies.logger.warn(
        { workspaceId, agentId, vendor, defaultLocale: profile.defaultLocale },
        "Voice runtime vendor speaks no language of the agent's default locale; calls start in English",
      );
    }
    await this.dependencies.audit.connected({
      accountId: actor.accountId,
      workspaceId,
      agentId,
      vendor,
      vendorAccount: account,
      region,
      outcome: ensured.outcome,
      credential: minted ? "issued" : "reused",
    });
    this.dependencies.logger.info(
      { workspaceId, agentId, vendor, account, region, operation: "connect", outcome: ensured.outcome, credential: minted ? "issued" : "reused" },
      "Voice runtime connected",
    );
    this.record({ vendor, account }, "connect", ensured.outcome);
    return this.statusOf(workspaceId, { runtime, enabled: options.turnVoiceOn ?? profile.enabled }, connection);
  }

  /**
   * The account Connect works on, its key and its region. A connection already recorded keeps its
   * account, and one on Radioso's is repaired only while the workspace's plan includes voice on it.
   * A new one goes on the workspace's own account while it stores a key (one it cannot decrypt
   * included: the operator enters it again), else on Radioso's when the workspace may use it, else
   * asks for the workspace's key. On Radioso's account the deployment must reach it: no key there is
   * the operator's to store, so an account it cannot reach is the vendor's failure. The workspace's
   * key's region is the vendor's answer; Radioso's account's is known already.
   */
  private async connectAccount(workspaceId: string, vendor: VoiceVendor, previous: VoiceRuntimeConnection | null, attempt: Attempt): Promise<ConnectAccount> {
    const located = async (account: VoiceVendorAccount, credential: VoiceVendorCredential): Promise<ConnectAccount> =>
      ({ account, credential, ...await this.dependencies.provisioners[vendor].locateAccount({ credential }) });
    const onPlatform = async (): Promise<ConnectAccount> => {
      attempt.account = "platform";
      const platform = await this.dependencies.platform.accountFor(vendor);
      if (!platform) throw new VoiceRuntimeConnectionError("vendor_failed");
      return { account: "platform", ...platform };
    };
    if (previous?.account === "platform") {
      attempt.account = "platform";
      await this.requirePlatformAllowed(workspaceId);
      return onPlatform();
    }
    attempt.account = "workspace";
    const reading = await this.dependencies.credentials.read({ workspaceId, vendor });
    if (reading.kind === "present") return located("workspace", reading.credential);
    if (reading.kind === "missing" && !previous) {
      if (await this.dependencies.platform.mayConnect({ workspaceId })) return onPlatform();
      attempt.account = null;
    }
    throw new VoiceRuntimeConnectionError(keyFailureOf(reading, "workspace"));
  }

  /** A connection on Radioso's account is set up or turned on only while the workspace's plan includes voice on it. */
  private async requirePlatformAllowed(workspaceId: string): Promise<void> {
    if (!await this.dependencies.platform.mayConnect({ workspaceId })) throw new VoiceRuntimeConnectionError("platform_unavailable");
  }

  /** Radioso's account, when the deployment reaches it and the workspace may connect to it. */
  private async platformToConnect(workspaceId: string, vendor: VoiceVendor) {
    if (!await this.dependencies.platform.mayConnect({ workspaceId })) return null;
    return this.dependencies.platform.accountFor(vendor);
  }

  async disconnect(input: AgentRef & { actor: VoiceRuntimeConnectionActor }): Promise<VoiceRuntimeDisconnection> {
    const attempt: Attempt = { vendor: CONNECT_VENDOR, account: null };
    try {
      const held = await this.dependencies.lock.run(input, () => this.disconnectHoldingLock(input, attempt));
      if (!held.ran) throw new VoiceRuntimeConnectionError("connection_busy");
      return held.value;
    } catch (error) {
      throw this.failed("disconnect", input, attempt, error);
    }
  }

  /** Disconnect's own work, run while the agent's lock is held. `attempt` follows the vendor and account it disconnects, for the caller's log. */
  private async disconnectHoldingLock(
    input: AgentRef & { actor: VoiceRuntimeConnectionActor },
    attempt: Attempt,
  ): Promise<VoiceRuntimeDisconnection> {
    const { workspaceId, agentId, actor } = input;
    const profile = await this.requireProfile(input);
    const connection = await this.dependencies.connections.find(input);
    const vendor = profile.runtime?.vendor ?? connection?.vendor ?? CONNECT_VENDOR;
    attempt.vendor = vendor;
    attempt.account = connection?.account ?? null;
    if (!connection && !profile.runtime) return { ...await this.statusOf(workspaceId, profile, null), vendorAgentLeft: false };

    const released = connection ? await this.forget(connection, actor) : false;
    const vendorAgentLeft = connection !== null && !released;
    // Voice goes off with the runtime: an agent never reads as on with nothing to take its calls.
    if (profile.runtime || profile.enabled) await this.dependencies.binder.bind({ workspaceId, agentId, runtime: null, enabled: false });
    await this.dependencies.audit.disconnected({
      accountId: actor.accountId,
      workspaceId,
      agentId,
      vendor,
      vendorAccount: connection?.account ?? null,
      region: connection?.region ?? profile.runtime?.region ?? null,
      released,
      vendorAgentLeft,
      cause: "operator",
    });
    const outcome: ConnectionOutcome = vendorAgentLeft ? "vendor_agent_left" : released ? "released" : "unbound";
    this.dependencies.logger.info({ workspaceId, agentId, vendor, account: attempt.account, operation: "disconnect", outcome }, "Voice runtime disconnected");
    this.record(attempt, "disconnect", outcome);
    return { ...await this.statusOf(workspaceId, { runtime: null, enabled: false }, null), vendor, vendorAgentLeft };
  }

  /**
   * Sets the vendor agent Radioso maintains up again after the agent's default locale changed, so
   * calls start in the new language. Never rejects: a sync that fails is logged and counted, and
   * Connect repairs it. It mints nothing: a vendor agent that is gone needs Connect.
   *
   * Most agents carry no voice runtime connection, so this reads the connection row unlocked
   * first and returns before taking the agent's connection lock — which pins a pool connection —
   * when there is plainly nothing to sync. `syncHoldingLock` repeats the same check once the lock
   * is held, against a possibly stale read.
   */
  async syncPrimaryLanguage(agent: AgentRef): Promise<void> {
    const { workspaceId, agentId } = agent;
    const sync: Attempt = { vendor: CONNECT_VENDOR, account: null };
    const warn = (outcome: ConnectionOutcome, fields: Record<string, unknown> = {}) => {
      this.dependencies.logger.warn(
        { workspaceId, agentId, vendor: sync.vendor, account: sync.account, operation: "sync", outcome, ...fields },
        "Voice runtime language sync failed",
      );
      this.record(sync, "sync", outcome);
    };
    try {
      if (!(await this.maintainedConnection(agent, sync))) return;
      // A Connect or Disconnect running now sets the vendor agent up itself, or removes it.
      const held = await this.dependencies.lock.run(agent, () => this.syncHoldingLock(agent, sync));
      if (!held.ran) return warn("connection_busy");
      if (held.value === "not_maintained") return;
      if (held.value !== "synced") return warn(held.value);
      this.dependencies.logger.info(
        { workspaceId, agentId, vendor: sync.vendor, account: sync.account, operation: "sync", outcome: "synced" },
        "Voice runtime language synced",
      );
      this.record(sync, "sync", "synced");
    } catch (error) {
      warn(failureOf(error, sync.account) ?? "error", vendorErrorFields(error));
    }
  }

  /**
   * Whether the agent has a voice runtime connection Radioso maintains, read without the lock.
   * Sets `sync` to the connection's vendor and account once one is found, for the caller's log.
   */
  private async maintainedConnection(agent: AgentRef, sync: Attempt): Promise<boolean> {
    const connection = await this.dependencies.connections.find(agent);
    if (!connection) return false;
    sync.vendor = connection.vendor;
    sync.account = connection.account;
    const profile = await this.dependencies.agents.findRuntimeProfile(agent);
    return profile !== null && isMaintainedRuntime(profile.runtime, connection);
  }

  /** The sync's own work, run while the agent's lock is held. `sync` follows the connection's vendor and account, for the caller's log. */
  private async syncHoldingLock(
    agent: AgentRef,
    sync: Attempt,
  ): Promise<"synced" | "not_maintained" | "needs_connect" | VoiceRuntimeConnectionFailure> {
    const { workspaceId, agentId } = agent;
    const connection = await this.dependencies.connections.find(agent);
    if (!connection) return "not_maintained";
    const { vendor, account } = connection;
    sync.vendor = vendor;
    sync.account = account;
    const profile = await this.dependencies.agents.findRuntimeProfile(agent);
    if (!profile || !isMaintainedRuntime(profile.runtime, connection)) return "not_maintained";
    const completionsAddress = this.dependencies.completionsAddress;
    if (!completionsAddress) return "connection_unavailable";
    const reading = await this.readKey(workspaceId, vendor, account);
    if (reading.kind !== "present") return keyFailureOf(reading, account);
    const ensured = await this.dependencies.provisioners[vendor].ensureAgent({
      region: connection.region,
      credential: reading.credential,
      spec: {
        displayName: profile.name,
        completionsBaseUrl: completionsAddress({ agentId, vendor }),
        primaryLocale: profile.defaultLocale,
        limits: limitsOn(account),
      },
      vendorAgentId: connection.vendorAgentId,
      bearer: null,
    });
    return ensured.outcome === "needs_bearer" ? "needs_connect" : "synced";
  }

  /**
   * Lets go of the vendor agent Radioso created for an agent about to be deleted. In the deletion's
   * own time it does only database work: it revokes the credential, so the vendor agent can no
   * longer reach Radioso, and forgets the connection. The vendor agent itself is deleted in the
   * background, so the deletion never waits on the vendor; how that ends is logged, counted and
   * audited. Never rejects.
   */
  async releaseForDeletedAgent(agent: AgentRef): Promise<void> {
    const { workspaceId, agentId } = agent;
    let connection: VoiceRuntimeConnection | null;
    try {
      connection = await this.dependencies.connections.find(agent);
      if (!connection) return;
      if (connection.channelCredential) {
        await this.revokeQuietly({ workspaceId, agentId, actor: SYSTEM_ACTOR, credentialId: connection.channelCredential.id });
      }
      await this.dependencies.connections.remove(connection);
    } catch (error) {
      this.dependencies.logger.warn(
        { workspaceId, agentId, operation: "agent_deleted", outcome: "error", errorClass: errorClassOf(error) },
        "Voice runtime release before agent deletion failed",
      );
      this.record({ vendor: CONNECT_VENDOR, account: null }, "agent_deleted", "error");
      return;
    }
    void this.releaseDeletedAgentsVendorAgent(connection);
  }

  /** The background half of `releaseForDeletedAgent`. Never rejects. */
  private async releaseDeletedAgentsVendorAgent(connection: VoiceRuntimeConnection): Promise<void> {
    const { workspaceId, agentId, vendor, account, region } = connection;
    try {
      const reading = await this.readKey(workspaceId, vendor, account).catch(() => ({ kind: "unreadable" as const }));
      const released = reading.kind === "present"
        ? await this.releaseQuietly(connection, reading.credential)
        : this.vendorAgentLeftWithoutKey(connection, reading.kind);
      await this.dependencies.audit.disconnected({
        accountId: null,
        workspaceId,
        agentId,
        vendor,
        vendorAccount: account,
        region,
        released,
        vendorAgentLeft: !released,
        cause: "agent_deleted",
      });
      const outcome: ConnectionOutcome = released ? "released" : "vendor_agent_left";
      this.dependencies.logger.info(
        { workspaceId, agentId, vendor, account, region, operation: "agent_deleted", outcome },
        "Voice runtime released after its agent was deleted",
      );
      this.record(connection, "agent_deleted", outcome);
    } catch (error) {
      this.dependencies.logger.warn(
        { workspaceId, agentId, vendor, account, operation: "agent_deleted", outcome: "error", errorClass: errorClassOf(error) },
        "Voice runtime release after agent deletion failed",
      );
      this.record(connection, "agent_deleted", "error");
    }
  }

  /**
   * Creates or repairs the vendor agent with the credential it should carry: the kept one while it
   * works, else one minted here. A credential minted for a vendor call that fails is revoked again:
   * no vendor agent holds it.
   */
  private async ensureAgent(input: AgentRef & {
    actor: VoiceRuntimeConnectionActor;
    provisioner: VoiceRuntimeProvisioner;
    region: VoiceVendorRegion;
    credential: VoiceVendorCredential;
    spec: VoiceRuntimeAgentSpec;
    kept: VoiceRuntimeConnection | null;
    reusable: boolean;
  }): Promise<{ ensured: Extract<VoiceRuntimeAgentEnsured, { vendorAgentId: string }>; minted: VoiceRuntimeHeldCredential | null }> {
    const { provisioner, region, credential, spec, kept } = input;
    const issued: { credential: VoiceRuntimeHeldCredential | null } = { credential: null };
    const mint = async (): Promise<string> => {
      const { credential: minted, secret } = await this.dependencies.channelCredentials.issue({ workspaceId: input.workspaceId, agentId: input.agentId, actor: input.actor });
      issued.credential = minted;
      return secret;
    };
    try {
      let ensured = kept
        ? await provisioner.ensureAgent({ region, credential, spec, vendorAgentId: kept.vendorAgentId, bearer: input.reusable ? null : await mint() })
        : await provisioner.ensureAgent({ region, credential, spec, vendorAgentId: null, bearer: await mint() });
      if (ensured.outcome === "needs_bearer" && kept && !issued.credential) {
        ensured = await provisioner.ensureAgent({ region, credential, spec, vendorAgentId: kept.vendorAgentId, bearer: await mint() });
      }
      if (ensured.outcome === "needs_bearer") throw new VoiceRuntimeConnectionError("vendor_failed");
      return { ensured, minted: issued.credential };
    } catch (error) {
      if (issued.credential) await this.revokeQuietly({ ...input, credentialId: issued.credential.id });
      throw error;
    }
  }

  /**
   * Takes back what an attempt gave the vendor when the connection it set up could not be
   * recorded, so no credential it minted is left admitting turns untracked and the next Connect
   * starts over. An agent this attempt created is deleted again, and its credential revoked
   * either way: a vendor agent the vendor would not delete is inert once its one credential can
   * no longer admit turns. A repaired agent keeps running on the secret just minted while the
   * record names the credential it replaced, so both are revoked: its calls stop, and the next
   * Connect finds no credential that works, issues a fresh one and points the agent at it.
   */
  private async undoUnrecorded(input: AgentRef & {
    actor: VoiceRuntimeConnectionActor;
    connection: VoiceRuntimeConnection;
    ensured: Extract<VoiceRuntimeAgentEnsured, { vendorAgentId: string }>;
    minted: VoiceRuntimeHeldCredential | null;
    previous: VoiceRuntimeConnection | null;
    credential: VoiceVendorCredential;
    error: unknown;
  }): Promise<void> {
    const { connection, ensured, minted } = input;
    let cleanup: "vendor_agent_deleted" | "vendor_agent_left" | "credentials_revoked" | "none";
    if (ensured.outcome === "created") {
      const released = await this.releaseQuietly(connection, input.credential);
      // Revoked whether or not the vendor agent itself could be deleted: a vendor agent left
      // behind is inert once its one credential cannot admit turns, so nothing is left active
      // and untracked.
      if (minted) await this.revokeQuietly({ ...input, credentialId: minted.id });
      cleanup = released ? "vendor_agent_deleted" : "vendor_agent_left";
    } else if (minted) {
      await this.revokeQuietly({ ...input, credentialId: minted.id });
      const recorded = input.previous?.channelCredential?.id;
      if (recorded && recorded !== minted.id) await this.revokeQuietly({ ...input, credentialId: recorded });
      cleanup = "credentials_revoked";
    } else {
      cleanup = "none";
    }
    const { workspaceId, agentId, vendor, region, vendorAgentId } = connection;
    this.dependencies.logger.warn(
      { workspaceId, agentId, vendor, region, vendorAgentId, outcome: ensured.outcome, cleanup, errorClass: errorClassOf(input.error) },
      "Voice runtime connection could not be recorded",
    );
  }

  /**
   * Releases the connection's vendor agent, revokes its credential and drops the record. True when
   * the vendor agent is gone; false when it may still be there (no key to ask with, or the vendor
   * did not delete it), which is logged.
   */
  private async forget(connection: VoiceRuntimeConnection, actor: VoiceRuntimeConnectionActor): Promise<boolean> {
    const { workspaceId, agentId, vendor, account } = connection;
    const reading = await this.readKey(workspaceId, vendor, account).catch(() => ({ kind: "unreadable" as const }));
    const released = reading.kind === "present"
      ? await this.releaseQuietly(connection, reading.credential)
      : this.vendorAgentLeftWithoutKey(connection, reading.kind);
    if (connection.channelCredential) await this.revokeQuietly({ workspaceId, agentId, actor, credentialId: connection.channelCredential.id });
    await this.dependencies.connections.remove(connection);
    return released;
  }

  /** Logs a vendor agent there was no key to delete with; false, for "not released". */
  private vendorAgentLeftWithoutKey(connection: VoiceRuntimeConnection, credential: "missing" | "unreadable"): false {
    const { workspaceId, agentId, vendor, account, region, vendorAgentId } = connection;
    this.dependencies.logger.warn(
      { workspaceId, agentId, vendor, account, region, vendorAgentId, credential },
      "Voice runtime vendor agent left at the vendor: no key to delete it with",
    );
    return false;
  }

  private async releaseQuietly(connection: VoiceRuntimeConnection, credential: VoiceVendorCredential): Promise<boolean> {
    const { workspaceId, agentId, vendor, region, vendorAgentId } = connection;
    try {
      await this.dependencies.provisioners[vendor].releaseAgent({ region, credential, vendorAgentId });
      return true;
    } catch (error) {
      this.dependencies.logger.warn(
        { workspaceId, agentId, vendor, region, vendorAgentId, ...vendorErrorFields(error) },
        "Voice runtime vendor agent left at the vendor: deleting it failed",
      );
      return false;
    }
  }

  /** A credential that cannot be revoked now is logged; it admits only this agent's turns. */
  private async revokeQuietly(input: AgentRef & { actor: VoiceRuntimeConnectionActor; credentialId: string }): Promise<void> {
    try {
      await this.dependencies.channelCredentials.revoke({ credentialId: input.credentialId, actor: input.actor });
    } catch (error) {
      this.dependencies.logger.warn(
        { workspaceId: input.workspaceId, agentId: input.agentId, credentialId: input.credentialId, errorClass: errorClassOf(error) },
        "Voice runtime credential could not be revoked",
      );
    }
  }

  private async requireProfile(agent: AgentRef) {
    const profile = await this.dependencies.agents.findRuntimeProfile(agent);
    if (!profile) throw new VoiceRuntimeConnectionError("agent_not_found");
    return profile;
  }

  /** The key of the account a connection lives on. Rejects only when the workspace's credential store cannot be read. */
  private readKey(workspaceId: string, vendor: VoiceVendor, account: VoiceVendorAccount): Promise<VoiceVendorCredentialReading> {
    return readAccountKey(this.dependencies, { workspaceId, vendor, account });
  }

  private async requireKey(workspaceId: string, vendor: VoiceVendor, account: VoiceVendorAccount): Promise<VoiceVendorCredential> {
    const reading = await this.readKey(workspaceId, vendor, account);
    if (reading.kind !== "present") throw new VoiceRuntimeConnectionError(keyFailureOf(reading, account));
    return reading.credential;
  }

  private async statusOf(
    workspaceId: string,
    voice: { runtime: VoiceRuntimeBinding | null; enabled: boolean },
    connection: VoiceRuntimeConnection | null,
  ): Promise<VoiceRuntimeConnectionStatus> {
    const { runtime, enabled } = voice;
    const vendor = runtime?.vendor ?? connection?.vendor ?? CONNECT_VENDOR;
    const vendorKey = await this.dependencies.credentials.presence({ workspaceId, vendor });
    const state = runtime === null ? "not_connected" : isMaintainedRuntime(runtime, connection) ? "connected" : "connected_externally";
    return {
      vendor,
      state,
      vendorAccount: await this.vendorAccountOf({ workspaceId, vendor, state, connection, vendorKey }),
      region: runtime?.region ?? null,
      vendorKey,
      connectAvailable: this.dependencies.completionsAddress !== null,
      runtime,
      enabled,
    };
  }

  /**
   * The account the agent's calls run on, for the Voice card: the maintained connection's, the
   * workspace's own for a vendor agent bound by hand, and with nothing bound, the one Connect would
   * choose now. A connection recorded with its binding cleared keeps its account, as Connect does.
   * The status follows Connect, Disconnect and the switch once their work is committed, so a policy
   * or account that cannot be read names the workspace's account, with a warning, and fails nothing.
   */
  private async vendorAccountOf(input: {
    workspaceId: string;
    vendor: VoiceVendor;
    state: VoiceRuntimeConnectionStatus["state"];
    connection: VoiceRuntimeConnection | null;
    vendorKey: VoiceRuntimeConnectionStatus["vendorKey"];
  }): Promise<VoiceVendorAccount> {
    const { connection, state } = input;
    if (state === "connected_externally") return "workspace";
    if (connection?.vendor === input.vendor) return connection.account;
    if (input.vendorKey !== "missing") return "workspace";
    try {
      return (await this.platformToConnect(input.workspaceId, input.vendor)) ? "platform" : "workspace";
    } catch (error) {
      this.dependencies.logger.warn(
        { workspaceId: input.workspaceId, vendor: input.vendor, errorClass: errorClassOf(error) },
        "Voice account turning voice on would connect could not be read; showing the workspace's",
      );
      return "workspace";
    }
  }

  /**
   * Logs and counts a Connect or Disconnect that failed, and hands back what to throw: a vendor's
   * refusal as the operator's reason on the account it happened on, anything else as it came.
   */
  private failed(operation: Exclude<ConnectionOperation, "sync" | "agent_deleted">, agent: AgentRef, attempt: Attempt, error: unknown): unknown {
    const failure = failureOf(error, attempt.account);
    this.dependencies.logger.warn(
      {
        workspaceId: agent.workspaceId,
        agentId: agent.agentId,
        vendor: attempt.vendor,
        account: attempt.account,
        operation,
        outcome: failure ?? "error",
        ...vendorErrorFields(error),
      },
      `Voice runtime ${operation} failed`,
    );
    this.record(attempt, operation, failure ?? "error");
    if (!failure || (error instanceof VoiceRuntimeConnectionError && error.reason === failure)) return error;
    return new VoiceRuntimeConnectionError(failure);
  }

  private record(on: Attempt, operation: ConnectionOperation, outcome: ConnectionOutcome): void {
    countConnection(this.dependencies.metrics, on, operation, outcome);
  }
}
