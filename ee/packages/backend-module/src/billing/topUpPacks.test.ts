import { describe, expect, it, vi } from "vitest";

import { PLAN_CATALOG } from "@radioso/plan-catalog";

import { grantTopUpPack, planSellsTopUpPack, topUpPackForLookupKey, topUpPackGrantFacts, topUpPackLookupKey, topUpPackOf } from "./topUpPacks.js";

describe("the packs an account tops up with", () => {
  it("prices each pack by its own catalog lookup key, and reads a key back to its pack", () => {
    expect(topUpPackLookupKey("conversations")).toBe(PLAN_CATALOG.topUp.stripeLookupKey);
    expect(topUpPackLookupKey("voice_minutes")).toBe(PLAN_CATALOG.voiceMinutes.stripeLookupKey);
    expect(topUpPackForLookupKey(PLAN_CATALOG.topUp.stripeLookupKey)).toBe("conversations");
    expect(topUpPackForLookupKey(PLAN_CATALOG.voiceMinutes.stripeLookupKey)).toBe("voice_minutes");
    expect(topUpPackForLookupKey("satellite_month")).toBeNull();
    expect(topUpPackForLookupKey(null)).toBeNull();
  });

  it("sells each pack on the plans the catalog flags for it, and none on a plan it does not list", () => {
    expect(planSellsTopUpPack("comet", "conversations")).toBe(false);
    expect(planSellsTopUpPack("comet", "voice_minutes")).toBe(false);
    expect(planSellsTopUpPack("satellite", "voice_minutes")).toBe(true);
    expect(planSellsTopUpPack("planet", "voice_minutes")).toBe(true);
    expect(planSellsTopUpPack("satellite", "conversations")).toBe(true);
    expect(planSellsTopUpPack("starter_100", "voice_minutes")).toBe(false);
  });

  it("reads an invoice's pack, taking one that names none for conversations", () => {
    expect(topUpPackOf("voice_minutes")).toBe("voice_minutes");
    expect(topUpPackOf(undefined)).toBe("conversations");
    expect(topUpPackOf("conversations")).toBe("conversations");
  });

  it("grants a voice pack as its minutes in seconds and a conversation pack as its conversations", async () => {
    const usage = {
      addCredits: vi.fn(async () => ({ credits: 300, applied: true })),
      addVoiceSeconds: vi.fn(async () => ({ balanceSeconds: 15_000, applied: false })),
    };

    await expect(grantTopUpPack(usage, "voice_minutes", { accountId: "acct", reference: "evt_1", source: "purchase" })).resolves.toEqual({ applied: false });
    expect(usage.addVoiceSeconds).toHaveBeenCalledWith({
      accountId: "acct",
      seconds: PLAN_CATALOG.voiceMinutes.packMinutes * 60,
      reference: "evt_1",
      source: "purchase",
    });
    await expect(grantTopUpPack(usage, "conversations", { accountId: "acct", reference: "evt_2", source: "auto_top_up" })).resolves.toEqual({ applied: true });
    expect(usage.addCredits).toHaveBeenCalledWith({ accountId: "acct", conversations: PLAN_CATALOG.topUp.conversations, reference: "evt_2" });
  });

  it("names what a granted pack held for its audit event", () => {
    expect(topUpPackGrantFacts("conversations")).toEqual({ conversations: PLAN_CATALOG.topUp.conversations });
    expect(topUpPackGrantFacts("voice_minutes")).toEqual({ voiceMinutes: PLAN_CATALOG.voiceMinutes.packMinutes });
  });
});
