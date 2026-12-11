import Stripe from "stripe";
import { describe, expect, it, vi } from "vitest";

import { StripeSdkGateway } from "./stripeSdkGateway.js";

const WEBHOOK_SECRET = "whsec_test_gateway";

/** The gateway's own SDK client, so a test can stub the follow-up reads an event needs. */
const sdkClientOf = (gateway: StripeSdkGateway): Stripe => (gateway as unknown as { client: Stripe }).client;

const createGateway = (): { gateway: StripeSdkGateway; client: Stripe } => {
  const gateway = new StripeSdkGateway({ secretKey: "sk_test_gateway", webhookSecret: WEBHOOK_SECRET });
  return { gateway, client: sdkClientOf(gateway) };
};

const signedEvent = (event: { id: string; type: string; object: Record<string, unknown> }): [Buffer, string] => {
  const payload = JSON.stringify({ id: event.id, object: "event", type: event.type, data: { object: event.object } });
  const signature = new Stripe("sk_test_signer").webhooks.generateTestHeaderString({ payload, secret: WEBHOOK_SECRET });
  return [Buffer.from(payload), signature];
};

const packSessionObject = (paymentStatus: string): Record<string, unknown> => ({
  id: "cs_pack",
  object: "checkout.session",
  mode: "payment",
  payment_status: paymentStatus,
  customer: "cus_1",
  client_reference_id: "acct_1",
  subscription: null,
  payment_intent: null,
  metadata: { accountId: "acct_1", kind: "topup" },
  line_items: { data: [{ price: { id: "price_topup", lookup_key: "radioso_topup", product: "prod_topup", recurring: null } }] },
});

describe("StripeSdkGateway", () => {
  it("lets a subscription checkout take a promotion code and a pack checkout refuse one", async () => {
    const { gateway, client } = createGateway();
    const create = vi
      .spyOn(client.checkout.sessions, "create")
      .mockResolvedValue({ url: "https://checkout.stripe.example/session" } as never);
    const shared = {
      customerId: "cus_1",
      clientReferenceId: "acct_1",
      successUrl: "https://app.example.com/usage?checkout=success",
      cancelUrl: "https://app.example.com/usage?checkout=canceled",
      lineItems: [{ price: "price_1", quantity: 1 }],
    };

    await gateway.createCheckoutSession({ ...shared, mode: "subscription", allowPromotionCodes: true });
    await gateway.createCheckoutSession({ ...shared, mode: "payment", allowPromotionCodes: false });

    expect(create.mock.calls.map(([params]) => params?.allow_promotion_codes)).toEqual([true, false]);
  });

  it("carries a checkout session's payment status on completed and async payment events", async () => {
    const { gateway, client } = createGateway();
    vi.spyOn(client.checkout.sessions, "retrieve")
      .mockResolvedValueOnce(packSessionObject("unpaid") as never)
      .mockResolvedValueOnce(packSessionObject("paid") as never)
      .mockResolvedValueOnce(packSessionObject("unpaid") as never);

    const completed = await gateway.constructWebhookEvent(
      ...signedEvent({ id: "evt_1", type: "checkout.session.completed", object: packSessionObject("unpaid") }),
    );
    const succeeded = await gateway.constructWebhookEvent(
      ...signedEvent({ id: "evt_2", type: "checkout.session.async_payment_succeeded", object: packSessionObject("paid") }),
    );
    const failed = await gateway.constructWebhookEvent(
      ...signedEvent({ id: "evt_3", type: "checkout.session.async_payment_failed", object: packSessionObject("unpaid") }),
    );

    expect(completed).toMatchObject({ type: "checkout.session.completed", session: { id: "cs_pack", paymentStatus: "unpaid" } });
    expect(succeeded).toMatchObject({
      type: "checkout.session.async_payment_succeeded",
      session: { id: "cs_pack", mode: "payment", priceLookupKey: "radioso_topup", paymentStatus: "paid" },
    });
    expect(failed).toMatchObject({ type: "checkout.session.async_payment_failed", session: { paymentStatus: "unpaid" } });
  });

  it("resolves a refunded charge to the pack checkout its payment intent came from", async () => {
    const { gateway, client } = createGateway();
    const list = vi.spyOn(client.checkout.sessions, "list").mockResolvedValue({ data: [{ id: "cs_pack" }] } as never);
    vi.spyOn(client.checkout.sessions, "retrieve").mockResolvedValue(packSessionObject("paid") as never);

    const event = await gateway.constructWebhookEvent(
      ...signedEvent({
        id: "evt_refund",
        type: "charge.refunded",
        object: { id: "ch_1", object: "charge", amount: 5_000, amount_refunded: 2_500, payment_intent: "pi_1" },
      }),
    );

    expect(list).toHaveBeenCalledWith({ payment_intent: "pi_1", limit: 1 });
    expect(event).toMatchObject({
      type: "charge.refunded",
      charge: {
        id: "ch_1",
        amount: 5_000,
        amountRefunded: 2_500,
        purchase: { kind: "checkout_session", session: { id: "cs_pack", clientReferenceId: "acct_1" } },
      },
    });
  });

  it("resolves a refunded charge with no checkout session to the invoice its payment intent paid", async () => {
    const { gateway, client } = createGateway();
    vi.spyOn(client.checkout.sessions, "list").mockResolvedValue({ data: [] } as never);
    const invoicePayments = vi.spyOn(client.invoicePayments, "list").mockResolvedValue({
      data: [
        {
          invoice: {
            id: "in_auto",
            object: "invoice",
            customer: "cus_1",
            metadata: { radioso_kind: "auto_top_up", account_id: "acct_1" },
            hosted_invoice_url: null,
          },
        },
      ],
    } as never);

    const event = await gateway.constructWebhookEvent(
      ...signedEvent({
        id: "evt_auto_refund",
        type: "charge.refunded",
        object: { id: "ch_2", object: "charge", amount: 5_000, amount_refunded: 5_000, payment_intent: "pi_2" },
      }),
    );

    expect(invoicePayments).toHaveBeenCalledWith(
      expect.objectContaining({ payment: { type: "payment_intent", payment_intent: "pi_2" } }),
    );
    expect(event).toMatchObject({
      charge: { purchase: { kind: "invoice", invoice: { id: "in_auto", metadata: { radioso_kind: "auto_top_up" } } } },
    });
  });

  it("reads a pack checkout's kind and what its charge has had back so far", async () => {
    const { gateway, client } = createGateway();
    vi.spyOn(client.checkout.sessions, "retrieve").mockResolvedValue({ ...packSessionObject("paid"), payment_intent: "pi_pack" } as never);
    const paymentIntent = vi.spyOn(client.paymentIntents, "retrieve").mockResolvedValue({
      id: "pi_pack",
      latest_charge: { id: "ch_pack", object: "charge", amount: 5_000, amount_refunded: 1_000, disputed: false },
    } as never);

    const event = await gateway.constructWebhookEvent(
      ...signedEvent({ id: "evt_paid", type: "checkout.session.completed", object: packSessionObject("paid") }),
    );

    expect(paymentIntent).toHaveBeenCalledWith("pi_pack", { expand: ["latest_charge"] });
    expect(event).toMatchObject({
      session: {
        metadata: { kind: "topup" },
        payment: { id: "ch_pack", amount: 5_000, amountRefunded: 1_000, amountDisputed: 0 },
      },
    });
  });

  it("counts only disputes that withdrew funds, never an inquiry or a won dispute", async () => {
    const { gateway, client } = createGateway();
    const retrieve = vi.spyOn(client.charges, "retrieve").mockResolvedValue({
      id: "ch_3",
      object: "charge",
      amount: 5_000,
      amount_refunded: 0,
      disputed: true,
      payment_intent: null,
    } as never);
    const disputes = vi.spyOn(client.disputes, "list").mockResolvedValue({
      data: [
        { id: "dp_1", amount: 3_000, status: "needs_response" },
        { id: "dp_2", amount: 1_000, status: "warning_needs_response" },
        { id: "dp_3", amount: 700, status: "won" },
      ],
    } as never);

    const event = await gateway.constructWebhookEvent(
      ...signedEvent({
        id: "evt_dispute",
        type: "charge.dispute.funds_withdrawn",
        object: { id: "dp_1", object: "dispute", amount: 3_000, charge: "ch_3", status: "needs_response" },
      }),
    );

    expect(retrieve).toHaveBeenCalledWith("ch_3");
    expect(disputes).toHaveBeenCalledWith(expect.objectContaining({ charge: "ch_3" }));
    expect(event).toEqual({
      id: "evt_dispute",
      type: "charge.dispute.funds_withdrawn",
      dispute: { id: "dp_1", charge: { id: "ch_3", amount: 5_000, amountRefunded: 0, amountDisputed: 3_000, purchase: null } },
    });
  });
});
