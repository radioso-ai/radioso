import { describe, expect, it, vi } from "vitest";

import { recordNotificationSuppression } from "../../../src/modules/operatorNotifications/providerSuppression.js";

const record = (emailKind: string | null, status: { type: string; bounce?: { type: string } | null }) => {
  const suppress = vi.fn(async () => undefined);
  return recordNotificationSuppression({
    event: { providerEventId: "evt-1", recipients: ["owner@example.com"], emailKind, status },
    provider: "resend",
    store: { suppress },
    logger: { info: vi.fn(), error: vi.fn() },
  }).then(() => suppress);
};

describe("recordNotificationSuppression", () => {
  it.each(["contact_notification", "operator_notice", "recipient_confirmation", "notification_alert"])(
    "records a permanent bounce and a complaint about %s mail",
    async (kind) => {
      expect(await record(kind, { type: "bounced", bounce: { type: "Permanent" } })).toHaveBeenCalledWith(
        expect.objectContaining({ email: "owner@example.com", reason: "hard_bounce" }),
      );
      expect(await record(kind, { type: "complained" })).toHaveBeenCalledWith(
        expect.objectContaining({ email: "owner@example.com", reason: "complaint" }),
      );
    },
  );

  it("leaves mail that is not a notification alone", async () => {
    expect(await record("password_reset", { type: "bounced", bounce: { type: "Permanent" } })).not.toHaveBeenCalled();
    expect(await record(null, { type: "complained" })).not.toHaveBeenCalled();
  });

  describe("when the provider project is shared with other deployments", () => {
    const recordFrom = async (sendingDeployment: string | null, own: string | null) => {
      const suppress = vi.fn(async () => undefined);
      await recordNotificationSuppression({
        event: {
          providerEventId: "evt-1",
          recipients: ["owner@example.com"],
          emailKind: "operator_notice",
          sendingDeployment,
          status: { type: "bounced", bounce: { type: "Permanent" } },
        },
        provider: "lettermint",
        ownSendingDeployment: own,
        store: { suppress },
        logger: { info: vi.fn(), error: vi.fn() },
      });
      return suppress;
    };

    it("records a bounce about mail this deployment sent", async () => {
      expect(await recordFrom("app-eu-example", "app-eu-example")).toHaveBeenCalled();
    });

    it("ignores a bounce about mail another deployment sent", async () => {
      expect(await recordFrom("staging-example", "app-eu-example")).not.toHaveBeenCalled();
    });

    it("ignores a bounce about mail that names no deployment", async () => {
      expect(await recordFrom(null, "app-eu-example")).not.toHaveBeenCalled();
    });

    it("records every bounce when this deployment has no identity to compare", async () => {
      expect(await recordFrom("staging-example", null)).toHaveBeenCalled();
    });
  });
});
