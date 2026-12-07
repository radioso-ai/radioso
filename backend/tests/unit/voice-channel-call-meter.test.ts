import { describe, expect, it, vi } from "vitest";

import { VOICE_BEHAVIOR } from "../../src/shared/domain/behaviorConfig.js";
import type { VoiceCallMeterStore } from "../../src/modules/voiceChannel/domain.js";
import { VoiceCallMeter } from "../../src/modules/voiceChannel/services/voiceCallMeter.js";

const workspaceId = "11111111-1111-4111-8111-111111111111";
const agentId = "22222222-2222-4222-8222-222222222222";
const conversationId = "55555555-5555-4555-8555-555555555555";
const session = { workspaceId, agentId, vendor: "elevenlabs", sessionKey: "conv_abc" };
const now = new Date("2026-12-07T10:00:00.000Z");

const store = (charge: Awaited<ReturnType<VoiceCallMeterStore["advance"]>>) => ({ advance: vi.fn().mockResolvedValue(charge) });

const usage = () => {
  const reservation = { commit: vi.fn().mockResolvedValue(undefined), release: vi.fn().mockResolvedValue(undefined) };
  return { reserveVoiceTime: vi.fn().mockResolvedValue(reservation), reservation };
};

const metrics = () => ({ incrementCounter: vi.fn(), observeHistogram: vi.fn() });
const logger = () => ({ warn: vi.fn() });

describe("VoiceCallMeter", () => {
  it("advances the call's meter to now, capped, and charges the seconds to the account on the call's credential", async () => {
    const calls = store({ seconds: 42, vendorCredential: "workspace" });
    const policy = usage();
    const meter = new VoiceCallMeter({ store: calls, usage: policy, metrics: metrics(), logger: logger(), now: () => now.getTime() });

    const charge = await meter.chargeTurn({ session, conversationId });

    expect(calls.advance).toHaveBeenCalledWith({
      session,
      at: now,
      maxChargeSeconds: VOICE_BEHAVIOR.callMeterMaxChargeSeconds,
      credentialIfNew: "workspace",
    });
    expect(policy.reserveVoiceTime).toHaveBeenCalledWith({ workspaceId, conversationId, seconds: 42, vendorCredential: "workspace" });
    expect(policy.reservation.commit).toHaveBeenCalledOnce();
    // A call on the workspace's own vendor key keeps chat's own price for its answers.
    expect(charge).toEqual({ seconds: 42, vendorCredential: "workspace" });
  });

  it("prices the answers of a call Radioso pays the vendor for by the call's minutes", async () => {
    const meter = new VoiceCallMeter({ store: store({ seconds: 7, vendorCredential: "platform" }), usage: usage(), logger: logger() });

    await expect(meter.chargeTurn({ session, conversationId: null })).resolves.toEqual({
      seconds: 7,
      vendorCredential: "platform",
      answerUsage: "voice_call_turn",
    });
  });

  it("counts the metered seconds by credential, and asks the account for nothing when no time passed", async () => {
    const sink = metrics();
    const policy = usage();
    const meter = new VoiceCallMeter({ store: store({ seconds: 0, vendorCredential: "workspace" }), usage: policy, metrics: sink, logger: logger() });

    await meter.chargeTurn({ session, conversationId });
    expect(policy.reserveVoiceTime).not.toHaveBeenCalled();
    expect(sink.incrementCounter).not.toHaveBeenCalled();

    const counted = new VoiceCallMeter({ store: store({ seconds: 30, vendorCredential: "platform" }), usage: usage(), metrics: sink, logger: logger() });
    await counted.chargeTurn({ session, conversationId });
    expect(sink.incrementCounter).toHaveBeenCalledWith("voice_call_seconds_total", expect.objectContaining({
      labels: { vendor_credential: "platform" },
      value: 30,
    }));
  });

  it("rejects with the account's refusal, so the turn speaks its fallback line", async () => {
    const refusal = Object.assign(new Error("Usage limit exceeded"), { code: "usage_limit_exceeded", statusCode: 429 });
    const policy = { reserveVoiceTime: vi.fn().mockRejectedValue(refusal) };
    const meter = new VoiceCallMeter({ store: store({ seconds: 12, vendorCredential: "platform" }), usage: policy, logger: logger() });

    await expect(meter.chargeTurn({ session, conversationId })).rejects.toBe(refusal);
  });

  it("lets the turn run unmetered when the meter cannot be read, and says so", async () => {
    const log = logger();
    const meter = new VoiceCallMeter({
      store: { advance: vi.fn().mockRejectedValue(new Error("connection reset")) },
      usage: usage(),
      logger: log,
    });

    await expect(meter.chargeTurn({ session, conversationId })).resolves.toBeNull();
    expect(log.warn).toHaveBeenCalledWith(
      expect.objectContaining({ event: "voice.call_meter_failed", stage: "advance", workspaceId, agentId, errorClass: "Error" }),
      expect.any(String),
    );
  });

  it("keeps the call's charge when the account's ledger cannot record it, and says so", async () => {
    const log = logger();
    const meter = new VoiceCallMeter({
      store: store({ seconds: 15, vendorCredential: "workspace" }),
      usage: { reserveVoiceTime: vi.fn().mockRejectedValue(new Error("ledger unavailable")) },
      logger: log,
    });

    await expect(meter.chargeTurn({ session, conversationId })).resolves.toEqual({ seconds: 15, vendorCredential: "workspace" });
    expect(log.warn).toHaveBeenCalledWith(expect.objectContaining({ event: "voice.call_meter_failed", stage: "reserve", meteredSeconds: 15 }), expect.any(String));
  });
});
