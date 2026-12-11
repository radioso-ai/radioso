import { describe, expect, it, vi } from "vitest";

import { createBillingSweep } from "./billingSweep.js";
import { topUpPackSales, type TopUpPackKind } from "./topUpPacks.js";

const sweepOn = (offered: boolean, failing: readonly string[] = []) => {
  const ran: string[] = [];
  const step = (name: string) => ({
    run: vi.fn(async () => {
      ran.push(name);
      if (failing.includes(name)) throw new Error(`${name} failed`);
    }),
  });
  const autoTopUp = vi.fn((pack: TopUpPackKind) => step(pack));
  const voiceRunOuts = vi.fn(() => step("voice_run_outs"));
  const logger = { warn: vi.fn() };
  const sweep = createBillingSweep({ sales: topUpPackSales({ offered }), autoTopUp, voiceRunOuts, logger });
  return { sweep, ran, autoTopUp, voiceRunOuts, logger };
};

describe("the billing sweep", () => {
  it("tops up each pack in turn, then sends the voice run-out notices, where the stack sells voice minutes", async () => {
    const { sweep, ran } = sweepOn(true);

    await sweep.run();

    expect(ran).toEqual(["conversations", "voice_minutes", "voice_run_outs"]);
  });

  it("builds no voice-minute auto top-up and sends no run-out notice where the stack sells no voice minutes", async () => {
    const { sweep, ran, autoTopUp, voiceRunOuts } = sweepOn(false);

    await sweep.run();

    expect(autoTopUp.mock.calls).toEqual([["conversations"]]);
    expect(voiceRunOuts).not.toHaveBeenCalled();
    expect(ran).toEqual(["conversations"]);
  });

  it("still runs the other steps of the tick when one throws, and logs the one that failed", async () => {
    const { sweep, ran, logger } = sweepOn(true, ["conversations"]);

    await expect(sweep.run()).resolves.toBeUndefined();

    expect(ran).toEqual(["conversations", "voice_minutes", "voice_run_outs"]);
    expect(logger.warn).toHaveBeenCalledOnce();
    expect(logger.warn).toHaveBeenCalledWith(
      expect.objectContaining({ step: "auto_top_up", pack: "conversations", err: expect.any(Error) }),
      expect.any(String),
    );
  });

  it("logs a failed run-out notice by its own step", async () => {
    const { sweep, logger } = sweepOn(true, ["voice_run_outs"]);

    await sweep.run();

    expect(logger.warn).toHaveBeenCalledWith(expect.objectContaining({ step: "voice_run_outs" }), expect.any(String));
  });
});
