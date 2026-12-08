import type { VoiceVendor, VoiceVendorAccount, VoiceVendorRegion } from "../../shared/domain/voiceVendor.js";

import type { VoiceRuntimeBinding, VoiceVendorCredentialPresence } from "./runtimeConnectionDomain.js";

/**
 * The vendor accounts the voice channel works on, and the key it reaches each with. A connection,
 * a call and a recording each live on one account, recorded when they are made: the workspace's
 * own (`workspace`), reached with the key it stores, or Radioso's own account at the vendor
 * (`platform`), reached with the deployment's key. Every reader uses the account recorded, never
 * whichever key is stored now. Re-exported by `domain.ts`.
 */
export type { VoiceVendorAccount };

/** A vendor's API key: a workspace's own, or the deployment's for Radioso's account. Never logged, stored or shown. */
export interface VoiceVendorCredential {
  apiKey: string;
}

/** `unreadable`: a key is stored but cannot be decrypted, so the workspace must enter it again. */
export type VoiceVendorCredentialReading =
  | { kind: "present"; credential: VoiceVendorCredential }
  | { kind: "missing" }
  | { kind: "unreadable" };

/** The workspace's own vendor keys, as its credential store holds them. */
export interface VoiceVendorCredentialReader {
  /** Rejects only when the credential store cannot be read at all. */
  read(input: { workspaceId: string; vendor: VoiceVendor }): Promise<VoiceVendorCredentialReading>;
  /** Presence only: it decrypts nothing. Rejects only when the credential store cannot be read. */
  presence(input: { workspaceId: string; vendor: VoiceVendor }): Promise<VoiceVendorCredentialPresence>;
}

/** Radioso's own account at a vendor: the deployment's key for it, and the data residency region it lives in. */
export interface VoicePlatformAccount {
  credential: VoiceVendorCredential;
  region: VoiceVendorRegion;
}

/**
 * Radioso's own vendor accounts, and who may run calls on them. Composition assembles it from the
 * deployment's key per vendor, the region each account lives in, and the platform policy's answer
 * per workspace; the voice channel never learns plans, prices or where the key is configured.
 */
export interface VoicePlatformAccounts {
  /**
   * The deployment's account at the vendor; null when the deployment holds no key for the vendor,
   * or its account could not be located. It asks nothing of any workspace, so what already lives on
   * the account (a vendor agent, a recording) stays reachable whatever the workspace's plan.
   */
  accountFor(vendor: VoiceVendor): Promise<VoicePlatformAccount | null>;
  /** Whether a workspace that stores no key of its own may connect an agent to Radioso's account. */
  mayConnect(workspace: { workspaceId: string }): Promise<boolean>;
  /** Whether a call on Radioso's account may start for the workspace now. */
  mayStartCall(workspace: { workspaceId: string }): Promise<boolean>;
}

/**
 * The key of the account a connection, call or recording lives on: the workspace's stored key on
 * its own account, the deployment's on Radioso's. Radioso's reads as `missing` when the deployment
 * no longer reaches its account. Rejects only when the workspace's credential store cannot be read.
 */
export const readAccountKey = async (
  keys: { credentials: Pick<VoiceVendorCredentialReader, "read">; platform: Pick<VoicePlatformAccounts, "accountFor"> },
  input: { workspaceId: string; vendor: VoiceVendor; account: VoiceVendorAccount },
): Promise<VoiceVendorCredentialReading> => {
  if (input.account === "workspace") return keys.credentials.read({ workspaceId: input.workspaceId, vendor: input.vendor });
  const platform = await keys.platform.accountFor(input.vendor);
  return platform ? { kind: "present", credential: platform.credential } : { kind: "missing" };
};

/**
 * The vendor account an agent's calls run on now, by its bound runtime: the account of the
 * connection Radioso maintains for that runtime, the workspace's own for a runtime bound by hand,
 * and none while no runtime is bound. Read-only; Ray and the call meter read it.
 */
export interface VoiceAgentAccountReader {
  vendorAccountOf(agent: { workspaceId: string; agentId: string }): Promise<VoiceVendorAccount | null>;
}

/** The runtime an agent is bound to, as its voice settings store it; null when none is bound or the agent is gone. */
export interface VoiceAgentRuntimeSource {
  findRuntime(agent: { workspaceId: string; agentId: string }): Promise<VoiceRuntimeBinding | null>;
}
