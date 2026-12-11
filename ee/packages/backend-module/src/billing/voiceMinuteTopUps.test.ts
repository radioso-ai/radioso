import { describe, expect, it, vi } from "vitest";

import type { UsageLimitDatabasePort } from "../radiosoModuleTypes.js";
import { topUpPackSales } from "./topUpPacks.js";
import { voiceMinuteTopUpsOnLowBalance } from "./voiceMinuteTopUps.js";

describe("voice auto top-up on a low balance", () => {
  it("buys nothing, and reads nothing, where the stack sells no voice minutes", async () => {
    const pool = { connect: vi.fn(async () => { throw new Error("no database in this test"); }) };
    const database = { query: vi.fn(), pool } as unknown as UsageLimitDatabasePort;
    const gateway = {
      findPriceByLookupKey: vi.fn(),
      createTopUpInvoiceDraft: vi.fn(),
      chargeTopUpInvoice: vi.fn(),
      voidInvoice: vi.fn(),
      isInvoicePaid: vi.fn(),
    };
    const listener = voiceMinuteTopUpsOnLowBalance(
      { database, gateway, audit: { record: vi.fn() }, logger: { warn: vi.fn() } },
      topUpPackSales({ offered: false }),
    );

    listener.voiceBalanceLow("account-1");
    await new Promise((resolve) => setImmediate(resolve));

    expect(pool.connect).not.toHaveBeenCalled();
    expect(gateway.findPriceByLookupKey).not.toHaveBeenCalled();
    expect(gateway.createTopUpInvoiceDraft).not.toHaveBeenCalled();
  });
});
