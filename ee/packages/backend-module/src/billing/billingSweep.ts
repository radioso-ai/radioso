import type { TopUpPackKind, TopUpPackSales } from "./topUpPacks.js";

/** One step of a sweep tick: a pack's auto top-up, or the voice-minutes ran-out notice. */
interface SweepStep {
  run(): Promise<void>;
}

interface BillingSweepInput {
  sales: Pick<TopUpPackSales, "packs">;
  autoTopUp(pack: TopUpPackKind): SweepStep;
  voiceRunOuts(): SweepStep;
  logger: { warn(entry: unknown, message?: string): void };
}

/**
 * One tick of the billing sweep: auto top-up for each pack this stack sells, one after the other,
 * then, where it sells voice minutes, the ran-out notice, after the voice sweep so a balance that
 * sweep refilled is never reported as run out. Each step stands alone: one that throws (Stripe
 * unreachable, say) is logged by its step and the rest still run this tick.
 */
export const createBillingSweep = (input: BillingSweepInput): SweepStep => {
  const steps = [
    ...input.sales.packs.map((pack) => ({ facts: { step: "auto_top_up", pack }, task: input.autoTopUp(pack) })),
    ...(input.sales.packs.includes("voice_minutes") ? [{ facts: { step: "voice_run_outs" }, task: input.voiceRunOuts() }] : []),
  ];
  return {
    async run() {
      for (const { facts, task } of steps) {
        try {
          await task.run();
        } catch (error) {
          input.logger.warn({ ...facts, err: error }, "Billing sweep step failed");
        }
      }
    },
  };
};
