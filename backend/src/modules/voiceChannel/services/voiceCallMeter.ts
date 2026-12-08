import { VOICE_BEHAVIOR } from "../../../shared/domain/behaviorConfig.js";
import { isUsageLimitExceededError, type UsageLimitPolicy } from "../../../shared/domain/usageLimitPolicy.js";
import type { VoiceVendorAccount } from "../../../shared/domain/voiceVendor.js";
import { errorClassOf } from "../../../shared/observability/errorClass.js";
import type { AppLogger } from "../../../shared/observability/logger.js";
import { VoiceCallNotStartedRefusal } from "../callMeterDomain.js";
import type { VoiceAgentAccountReader, VoiceCallCharge, VoiceCallMeterPort, VoiceCallMeterStore, VoiceSessionRef } from "../domain.js";
import {
  recordVoiceCallMeterFailed,
  recordVoiceCallSeconds,
  type VoiceCallMeterFailureStage,
  type VoiceTurnMetricsSink,
} from "./voiceTurnMetrics.js";

class VoiceCallMeterTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`Voice call charge took longer than ${timeoutMs} ms`);
    this.name = "VoiceCallMeterTimeoutError";
  }
}

const FAILURE_MESSAGES: Readonly<Record<VoiceCallMeterFailureStage, string>> = {
  advance: "Voice call meter could not be read; the turn runs unmetered",
  record: "Voice call time could not be recorded for the account; the turn runs",
  timeout: "Voice call charge took longer than its timeout; the turn runs unmetered",
};

interface VoiceCallMeterDependencies {
  store: VoiceCallMeterStore;
  /** The account the agent's calls run on now, which a call Radioso did not start is metered on. */
  accounts: VoiceAgentAccountReader;
  usage: Pick<UsageLimitPolicy, "recordVoiceTime">;
  logger: Pick<AppLogger, "warn">;
  metrics?: VoiceTurnMetricsSink | null;
  now?: () => number;
  /** Overrides `VOICE_BEHAVIOR.callMeterTimeoutMs`; tests only. */
  timeoutMs?: number;
}

/** One turn's charge as it goes: the call's credential, once its meter has named it. */
interface ChargeAttempt {
  vendorCredential: VoiceVendorAccount | "unknown";
}

/**
 * Charges each caller turn the time its call ran since the last one, before the turn's answer runs:
 * the call's meter advances to now, and the account records the seconds on the call's credential.
 * The tail after the last turn (the last reply playing, the hang-up) is never charged.
 *
 * The account's refusal rejects, so the turn speaks the agent's fallback line in the answer's
 * place, and so does a turn on Radioso's account whose session Radioso did not start. Anything else the meter or the ledger fails on, or a charge slower than its timeout, lets
 * the turn run, logged and counted: a caller is never cut off, or kept waiting, because metering is
 * down. Only a platform call whose seconds the account recorded prices its answer by them.
 */
export class VoiceCallMeter implements VoiceCallMeterPort {
  private readonly now: () => number;
  private readonly timeoutMs: number;

  constructor(private readonly dependencies: VoiceCallMeterDependencies) {
    this.now = dependencies.now ?? Date.now;
    this.timeoutMs = dependencies.timeoutMs ?? VOICE_BEHAVIOR.callMeterTimeoutMs;
  }

  async chargeTurn(input: { session: VoiceSessionRef }): Promise<VoiceCallCharge | null> {
    const attempt: ChargeAttempt = { vendorCredential: "unknown" };
    const charging = this.charge(input.session, attempt);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<"timed_out">((resolve) => {
      timer = setTimeout(() => resolve("timed_out"), this.timeoutMs);
    });
    try {
      const settled = await Promise.race([charging, timedOut]);
      if (settled !== "timed_out") return settled;
      // The charge goes on and may still record; a refusal that comes after the turn moved on is dropped.
      charging.catch(() => undefined);
      this.failed(input.session, "timeout", attempt.vendorCredential, new VoiceCallMeterTimeoutError(this.timeoutMs));
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  private async charge(session: VoiceSessionRef, attempt: ChargeAttempt): Promise<VoiceCallCharge | null> {
    let advanced: Awaited<ReturnType<VoiceCallMeterStore["advance"]>>;
    try {
      const unstartedAccount = await this.dependencies.accounts.vendorAccountOf({ workspaceId: session.workspaceId, agentId: session.agentId }) ?? "workspace";
      advanced = await this.dependencies.store.advance({
        session,
        at: new Date(this.now()),
        maxChargeSeconds: VOICE_BEHAVIOR.callMeterMaxChargeSeconds,
        unstartedAccount,
      });
    } catch (error) {
      this.failed(session, "advance", "unknown", error);
      return null;
    }
    if (advanced === "not_started") {
      this.dependencies.logger.warn(
        { event: "voice.call_not_started_refused", workspaceId: session.workspaceId, agentId: session.agentId, vendor: session.vendor },
        "Voice turn refused: a call on Radioso's account runs only on a session Radioso started",
      );
      throw new VoiceCallNotStartedRefusal();
    }
    const { seconds, vendorCredential } = advanced;
    attempt.vendorCredential = vendorCredential;
    const charge: VoiceCallCharge = { seconds, vendorCredential };
    if (seconds === 0) return charge;
    try {
      await this.dependencies.usage.recordVoiceTime({ workspaceId: session.workspaceId, seconds, vendorCredential });
    } catch (error) {
      if (isUsageLimitExceededError(error)) throw error;
      this.failed(session, "record", vendorCredential, error, { meteredSeconds: seconds });
      return charge;
    }
    recordVoiceCallSeconds(this.dependencies.metrics, seconds, vendorCredential);
    // The call's recorded minutes pay for its answers on Radioso's account, so chat does not charge them again.
    return vendorCredential === "platform" ? { ...charge, answerUsage: "voice_call_turn" } : charge;
  }

  /** Ids and closed values only. */
  private failed(
    session: VoiceSessionRef,
    stage: VoiceCallMeterFailureStage,
    vendorCredential: VoiceVendorAccount | "unknown",
    error: unknown,
    extra: { meteredSeconds?: number } = {},
  ): void {
    recordVoiceCallMeterFailed(this.dependencies.metrics, stage, vendorCredential);
    this.dependencies.logger.warn(
      { event: "voice.call_meter_failed", stage, vendorCredential, workspaceId: session.workspaceId, agentId: session.agentId, ...extra, errorClass: errorClassOf(error) },
      FAILURE_MESSAGES[stage],
    );
  }
}
