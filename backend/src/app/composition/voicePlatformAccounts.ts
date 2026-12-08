import { createVoiceRuntimeProvisioners } from "./voiceChannel.js";
import type { VoicePlatformAccount, VoicePlatformAccounts, VoiceRuntimeProvisioner } from "../../modules/voiceChannel/public.js";
import { VOICE_BEHAVIOR } from "../../shared/domain/behaviorConfig.js";
import { VOICE_VENDORS, type VoiceVendor, type VoiceVendorRegion } from "../../shared/domain/voiceVendor.js";
import type { OpenAIDataResidency } from "../../shared/infra/llm/providerTypes.js";
import type { Env } from "../config/env.js";
import type { VoicePlatformPolicy } from "../../shared/domain/voicePlatformPolicy.js";
import { errorClassOf } from "../../shared/observability/errorClass.js";
import type { AppLogger } from "../../shared/observability/logger.js";

/** Where a vendor's account stands in this process: never asked, being located, located, or not located at `at`. */
type Located =
  | { kind: "locating"; account: Promise<VoicePlatformAccount | null> }
  | { kind: "located"; account: VoicePlatformAccount }
  | { kind: "failed"; at: number };

/**
 * Radioso's own vendor accounts, from the deployment's key per vendor and the platform policy. The
 * region each account lives in is found with the vendor's region probe once per process; a probe
 * that fails turns platform voice off for the vendor, with a warning, until a later read locates it
 * again (no sooner than `VOICE_BEHAVIOR.platformAccountRelocateAfterMs`). A deployment held to EU
 * data residency (`OPENAI_DATA_RESIDENCY=eu`) treats an account found outside the EU the same way,
 * so no call leaves the region on Radioso's account. Logs name the vendor, whether a key is
 * configured and the region, never the key.
 */
export const createVoicePlatformAccounts = (deps: {
  apiKeys: Partial<Record<VoiceVendor, string>>;
  locators: Readonly<Record<VoiceVendor, Pick<VoiceRuntimeProvisioner, "locateAccount">>>;
  policy: VoicePlatformPolicy;
  /** The deployment's `OPENAI_DATA_RESIDENCY`. */
  dataResidency: OpenAIDataResidency;
  logger: Pick<AppLogger, "info" | "warn">;
  now?: () => number;
}): VoicePlatformAccounts => {
  const now = deps.now ?? Date.now;
  const requiredRegion: VoiceVendorRegion | null = deps.dataResidency === "eu" ? "eu" : null;
  const located = new Map<VoiceVendor, Located>();
  const configured = VOICE_VENDORS.some((vendor) => deps.apiKeys[vendor] !== undefined);

  const locate = async (vendor: VoiceVendor, apiKey: string): Promise<VoicePlatformAccount | null> => {
    const credential = { apiKey };
    try {
      const { region } = await deps.locators[vendor].locateAccount({ credential });
      if (requiredRegion !== null && region !== requiredRegion) {
        located.set(vendor, { kind: "failed", at: now() });
        deps.logger.warn(
          { vendor, configured: true, region, requiredRegion },
          "Radioso's voice vendor account is outside the deployment's data residency region; voice on it is off",
        );
        return null;
      }
      const account = { credential, region };
      located.set(vendor, { kind: "located", account });
      deps.logger.info({ vendor, configured: true, region }, "Radioso's voice vendor account located");
      return account;
    } catch (error) {
      located.set(vendor, { kind: "failed", at: now() });
      deps.logger.warn({ vendor, configured: true, errorClass: errorClassOf(error) }, "Radioso's voice vendor account could not be located; voice on it is off");
      return null;
    }
  };

  return {
    accountFor: async (vendor) => {
      const apiKey = deps.apiKeys[vendor];
      if (apiKey === undefined) return null;
      const state = located.get(vendor);
      if (state?.kind === "located") return state.account;
      if (state?.kind === "locating") return state.account;
      if (state?.kind === "failed" && now() - state.at < VOICE_BEHAVIOR.platformAccountRelocateAfterMs) return null;
      const account = locate(vendor, apiKey);
      located.set(vendor, { kind: "locating", account });
      return account;
    },
    mayConnect: async (workspace) => configured && deps.policy.mayUsePlatformVoice(workspace),
    mayStartCall: (workspace) => deps.policy.mayStartPlatformCall(workspace),
  };
};

/**
 * The voice vendors as every voice composition reaches them: `fetch` through its own receiver, each
 * vendor's provisioner built once, and Radioso's own accounts. Locating each configured account
 * starts at boot, so its region, or why it could not be found, is logged once per process.
 */
export const wireVoiceVendors = (deps: {
  /** `ELEVENLABS_API_KEY`: Radioso's own ElevenLabs key, unset where every workspace brings its own. `OPENAI_DATA_RESIDENCY` bounds where its account may be. */
  env: Pick<Env, "ELEVENLABS_API_KEY" | "OPENAI_DATA_RESIDENCY">;
  policy: VoicePlatformPolicy;
  logger: Pick<AppLogger, "info" | "warn">;
}) => {
  // Called through its own receiver, never detached from globalThis.
  const fetch: typeof globalThis.fetch = (url, init) => globalThis.fetch(url, init);
  const provisioners = createVoiceRuntimeProvisioners(fetch);
  const apiKey = deps.env.ELEVENLABS_API_KEY;
  const apiKeys: Partial<Record<VoiceVendor, string>> = apiKey === undefined ? {} : { elevenlabs: apiKey };
  const platform = createVoicePlatformAccounts({
    apiKeys,
    locators: provisioners,
    policy: deps.policy,
    dataResidency: deps.env.OPENAI_DATA_RESIDENCY,
    logger: deps.logger,
  });
  for (const vendor of VOICE_VENDORS) {
    if (apiKeys[vendor] === undefined) deps.logger.info({ vendor, configured: false }, "Radioso's voice vendor account is not configured");
    else void platform.accountFor(vendor);
  }
  return { fetch, provisioners, platform };
};
