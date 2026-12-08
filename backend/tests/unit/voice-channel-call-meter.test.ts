import { describe, expect, it, vi } from "vitest";

import { VOICE_BEHAVIOR } from "../../src/shared/domain/behaviorConfig.js";
import { isUsageLimitExceededError } from "../../src/shared/domain/usageLimitPolicy.js";
import type { VoiceCallMeterStore } from "../../src/modules/voiceChannel/domain.js";
import { VoiceCallMeter } from "../../src/modules/voiceChannel/services/voiceCallMeter.js";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const agentId = "22222222-2222-4222-8222-222222222222";
const session = { workspaceId, agentId, vendor: "elevenlabs", sessionKey: "conv_abc" };
const now = new Date("2026-12-07T10:00:00.000Z");

const store = (charge: Awaited<ReturnType<VoiceCallMeterStore["advance"]>>) => ({ advance: vi.fn().mockResolvedValue(charge) });
const usage = () => ({ recordVoiceTime: vi.fn().mockResolvedValue(undefined) });
const metrics = () => ({ incrementCounter: vi.fn(), observeHistogram: vi.fn() });
const logger = () => ({ warn: vi.fn() });
const never = <T>(): Promise<T> => new Promise<T>(() => undefined);
/** The account the agent's calls run on now, as the account reader names it. */
const agentOn = (account: "workspace" | "platform" | null) => ({ vendorAccountOf: vi.fn(async () => account) });

const failedCounts = (sink: ReturnType<typeof metrics>) =>
  sink.incrementCounter.mock.calls.filter(([name]) => name === "voice_call_meter_failed_total").map(([, options]) => (options as { labels: unknown }).labels);
const recordedSeconds = (sink: ReturnType<typeof metrics>) =>
  sink.incrementCounter.mock.calls.filter(([name]) => name === "voice_call_seconds_total");

describe("VoiceCallMeter", () => {
  it("advances the call's meter to now, capped, and records the seconds for the account on the call's credential", async () => {
    const calls = store({ seconds: 42, vendorCredential: "workspace" });
    const policy = usage();
    const meter = new VoiceCallMeter({ accounts: agentOn("workspace"), store: calls, usage: policy, metrics: metrics(), logger: logger(), now: () => now.getTime() });

    const charge = await meter.chargeTurn({ session });

    expect(calls.advance).toHaveBeenCalledWith({
      session,
      at: now,
      maxChargeSeconds: VOICE_BEHAVIOR.callMeterMaxChargeSeconds,
      unstartedAccount: "workspace",
    });
    expect(policy.recordVoiceTime).toHaveBeenCalledWith({ workspaceId, seconds: 42, vendorCredential: "workspace" });
    // A call on the workspace's own vendor key keeps chat's own price for its answers.
    expect(charge).toEqual({ seconds: 42, vendorCredential: "workspace" });
  });

  it("prices the answers of a call Radioso pays the vendor for by the call's minutes, once they are recorded", async () => {
    const meter = new VoiceCallMeter({ accounts: agentOn("workspace"), store: store({ seconds: 7, vendorCredential: "platform" }), usage: usage(), logger: logger() });

    await expect(meter.chargeTurn({ session })).resolves.toEqual({
      seconds: 7,
      vendorCredential: "platform",
      answerUsage: "voice_call_turn",
    });
  });

  it("leaves a platform call's answer on chat's own price when the ledger fails, so the answer is still paid for", async () => {
    const sink = metrics();
    const log = logger();
    const meter = new VoiceCallMeter({ accounts: agentOn("workspace"),
      store: store({ seconds: 15, vendorCredential: "platform" }),
      usage: { recordVoiceTime: vi.fn().mockRejectedValue(new Error("ledger unavailable")) },
      metrics: sink,
      logger: log,
    });

    await expect(meter.chargeTurn({ session })).resolves.toEqual({ seconds: 15, vendorCredential: "platform" });
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: "voice.call_meter_failed", stage: "record", vendorCredential: "platform", meteredSeconds: 15 }),
      expect.any(String),
    );
    expect(failedCounts(sink)).toEqual([{ stage: "record", vendor_credential: "platform" }]);
    // Seconds the ledger never took are not counted as recorded.
    expect(recordedSeconds(sink)).toEqual([]);
  });

  it("counts the recorded seconds by credential, and asks the account for nothing when no time passed", async () => {
    const sink = metrics();
    const policy = usage();
    const idle = new VoiceCallMeter({ accounts: agentOn("workspace"), store: store({ seconds: 0, vendorCredential: "platform" }), usage: policy, metrics: sink, logger: logger() });

    // No seconds were recorded, so a platform call's answer keeps chat's own price.
    await expect(idle.chargeTurn({ session })).resolves.toEqual({ seconds: 0, vendorCredential: "platform" });
    expect(policy.recordVoiceTime).not.toHaveBeenCalled();
    expect(sink.incrementCounter).not.toHaveBeenCalled();

    const counted = new VoiceCallMeter({ accounts: agentOn("workspace"), store: store({ seconds: 30, vendorCredential: "workspace" }), usage: usage(), metrics: sink, logger: logger() });
    await counted.chargeTurn({ session });
    expect(sink.incrementCounter).toHaveBeenCalledWith("voice_call_seconds_total", expect.objectContaining({
      labels: { vendor_credential: "workspace" },
      value: 30,
    }));
  });

  it("rejects with the account's refusal, so the turn speaks its fallback line, and counts no seconds", async () => {
    const sink = metrics();
    const refusal = Object.assign(new Error("Usage limit exceeded"), { code: "usage_limit_exceeded", statusCode: 429 });
    const meter = new VoiceCallMeter({ accounts: agentOn("workspace"),
      store: store({ seconds: 12, vendorCredential: "platform" }),
      usage: { recordVoiceTime: vi.fn().mockRejectedValue(refusal) },
      metrics: sink,
      logger: logger(),
    });

    await expect(meter.chargeTurn({ session })).rejects.toBe(refusal);
    expect(sink.incrementCounter).not.toHaveBeenCalled();
  });

  it("lets the turn run unmetered when the meter cannot be read, and says so", async () => {
    const sink = metrics();
    const log = logger();
    const meter = new VoiceCallMeter({ accounts: agentOn("workspace"),
      store: { advance: vi.fn().mockRejectedValue(new Error("connection reset")) },
      usage: usage(),
      metrics: sink,
      logger: log,
    });

    await expect(meter.chargeTurn({ session })).resolves.toBeNull();
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: "voice.call_meter_failed", stage: "advance", workspaceId, agentId, errorClass: "Error" }),
      expect.any(String),
    );
    // The credential is the meter's to name, and it was never read.
    expect(failedCounts(sink)).toEqual([{ stage: "advance", vendor_credential: "unknown" }]);
  });

  it("gives up on a slow meter or ledger after its timeout, so the turn never waits on metering", async () => {
    const sink = metrics();
    const log = logger();
    const slowLedger = new VoiceCallMeter({ accounts: agentOn("workspace"),
      store: store({ seconds: 9, vendorCredential: "platform" }),
      usage: { recordVoiceTime: vi.fn(() => never<void>()) },
      metrics: sink,
      logger: log,
      timeoutMs: 5,
    });

    await expect(slowLedger.chargeTurn({ session })).resolves.toBeNull();
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: "voice.call_meter_failed", stage: "timeout", vendorCredential: "platform" }),
      expect.any(String),
    );

    const slowStore = new VoiceCallMeter({ accounts: agentOn("workspace"), store: { advance: vi.fn(() => never<{ seconds: number; vendorCredential: "workspace" }>()) }, usage: usage(), metrics: sink, logger: log, timeoutMs: 5 });
    await expect(slowStore.chargeTurn({ session })).resolves.toBeNull();
    expect(failedCounts(sink)).toEqual([
      { stage: "timeout", vendor_credential: "platform" },
      { stage: "timeout", vendor_credential: "unknown" },
    ]);
  });

  describe("a call Radioso did not start", () => {
    it("names the agent's account now to the meter, for a session no Radioso start minted, and the workspace's with no runtime bound", async () => {
      const onPlatform = agentOn("platform");
      const calls = store({ seconds: 3, vendorCredential: "platform" });
      await new VoiceCallMeter({ accounts: onPlatform, store: calls, usage: usage(), logger: logger() }).chargeTurn({ session });

      expect(onPlatform.vendorAccountOf).toHaveBeenCalledWith({ workspaceId, agentId });
      expect(calls.advance).toHaveBeenCalledWith(expect.objectContaining({ unstartedAccount: "platform" }));

      const unbound = store({ seconds: 3, vendorCredential: "workspace" });
      await new VoiceCallMeter({ accounts: agentOn(null), store: unbound, usage: usage(), logger: logger() }).chargeTurn({ session });
      expect(unbound.advance).toHaveBeenCalledWith(expect.objectContaining({ unstartedAccount: "workspace" }));
    });

    it("refuses a turn on Radioso's account whose session Radioso did not start, the way the account refuses one, and charges nothing", async () => {
      const policy = usage();
      const log = logger();
      const meter = new VoiceCallMeter({ accounts: agentOn("platform"), store: store("not_started"), usage: policy, logger: log });

      const refusal = await meter.chargeTurn({ session }).then(() => null, (error: unknown) => error);

      expect(isUsageLimitExceededError(refusal)).toBe(true);
      expect(policy.recordVoiceTime).not.toHaveBeenCalled();
      expect(log.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "voice.call_not_started_refused", workspaceId, agentId }), expect.any(String));
    });

    it("runs the turn unmetered, logged and counted, when the agent's account cannot be read", async () => {
      const sink = metrics();
      const log = logger();
      const calls = store({ seconds: 3, vendorCredential: "workspace" });
      const meter = new VoiceCallMeter({
        accounts: { vendorAccountOf: vi.fn().mockRejectedValue(new TypeError("pool exhausted")) },
        store: calls,
        usage: usage(),
        metrics: sink,
        logger: log,
      });

      await expect(meter.chargeTurn({ session })).resolves.toBeNull();
      expect(calls.advance).not.toHaveBeenCalled();
      expect(failedCounts(sink)).toEqual([{ stage: "advance", vendor_credential: "unknown" }]);
    });
  });
});
