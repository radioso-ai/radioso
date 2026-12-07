import { VOICE_BEHAVIOR } from "../../../shared/domain/behaviorConfig.js";
import { isUsageLimitExceededError, type UsageLimitPolicy } from "../../../shared/domain/usageLimitPolicy.js";
import type { VoiceVendorCredential } from "../../../shared/domain/voiceVendor.js";
import { errorClassOf } from "../../../shared/observability/errorClass.js";
import type { AppLogger } from "../../../shared/observability/logger.js";
import type { VoiceCallCharge, VoiceCallMeterPort, VoiceCallMeterStore, VoiceSessionRef } from "../domain.js";
import { recordVoiceCallSeconds, type VoiceTurnMetricsSink } from "./voiceTurnMetrics.js";

/**
 * The vendor account a call's meter starts on. Every session Radioso starts opens on the workspace's
 * own vendor key, so every call is a `workspace` call; the meter keeps the credential a call started
 * on for the rest of it.
 */
const CALL_CREDENTIAL: VoiceVendorCredential = "workspace";

interface VoiceCallMeterDependencies {
  store: VoiceCallMeterStore;
  usage: Pick<UsageLimitPolicy, "reserveVoiceTime">;
  logger: Pick<AppLogger, "warn">;
  metrics?: VoiceTurnMetricsSink | null;
  now?: () => number;
}

/**
 * Charges each caller turn the time its call ran since the last one, before the turn runs: the
 * call's meter advances to now, and the account is charged the seconds on the call's credential.
 * The tail after the last turn (the last reply playing, the hang-up) is never charged.
 *
 * The account's refusal rejects, so the turn speaks the agent's fallback line in the answer's
 * place. Anything else the meter or the ledger fails on lets the turn run, logged: a caller is
 * never cut off because metering is down.
 */
export class VoiceCallMeter implements VoiceCallMeterPort {
  private readonly now: () => number;

  constructor(private readonly dependencies: VoiceCallMeterDependencies) {
    this.now = dependencies.now ?? Date.now;
  }

  async chargeTurn(input: { session: VoiceSessionRef; conversationId: string | null }): Promise<VoiceCallCharge | null> {
    const { session, conversationId } = input;
    let advanced: Awaited<ReturnType<VoiceCallMeterStore["advance"]>>;
    try {
      advanced = await this.dependencies.store.advance({
        session,
        at: new Date(this.now()),
        maxChargeSeconds: VOICE_BEHAVIOR.callMeterMaxChargeSeconds,
        credentialIfNew: CALL_CREDENTIAL,
      });
    } catch (error) {
      this.warnFailed(session, "advance", error);
      return null;
    }
    const charge: VoiceCallCharge = {
      ...advanced,
      // The call's minutes pay for its answers on Radioso's account, so chat does not charge them again.
      ...(advanced.vendorCredential === "platform" ? { answerUsage: "voice_call_turn" as const } : {}),
    };
    if (advanced.seconds === 0) return charge;
    recordVoiceCallSeconds(this.dependencies.metrics, advanced.seconds, advanced.vendorCredential);
    try {
      const reservation = await this.dependencies.usage.reserveVoiceTime({
        workspaceId: session.workspaceId,
        conversationId,
        seconds: advanced.seconds,
        vendorCredential: advanced.vendorCredential,
      });
      await reservation.commit();
    } catch (error) {
      if (isUsageLimitExceededError(error)) throw error;
      this.warnFailed(session, "reserve", error, { meteredSeconds: advanced.seconds });
    }
    return charge;
  }

  /** Ids and closed values only. */
  private warnFailed(session: VoiceSessionRef, stage: "advance" | "reserve", error: unknown, extra: { meteredSeconds?: number } = {}): void {
    this.dependencies.logger.warn(
      { event: "voice.call_meter_failed", stage, workspaceId: session.workspaceId, agentId: session.agentId, ...extra, errorClass: errorClassOf(error) },
      stage === "advance"
        ? "Voice call meter could not be read; the turn runs unmetered"
        : "Voice call time could not be charged to the account; the turn runs",
    );
  }
}
