import { readFile } from "node:fs/promises";

import { describe, expect, it } from "vitest";

import { STAFF_PRIVILEGED_CHANGE_LOG_EVENT, STAFF_SIGN_IN_LOG_EVENT } from "./staffSecurityEvents.js";

/**
 * The staff console alerts find these lines by their `event` field, so the names logged here and
 * the names the Terraform filters match are one contract. Rewording a line's message leaves the
 * alerts working; renaming an event without this file failing would silence them.
 */
describe("the staff console log lines the Cloud alerts match", () => {
  it("are the events infra/terraform/monitoring.tf filters on", async () => {
    const monitoring = await readFile(new URL("../../../../../infra/terraform/monitoring.tf", import.meta.url), "utf8");

    expect(monitoring).toContain(`jsonPayload.event=\\"${STAFF_SIGN_IN_LOG_EVENT}\\" AND jsonPayload.outcome=\\"failure\\"`);
    expect(monitoring).toContain(`jsonPayload.event=\\"${STAFF_PRIVILEGED_CHANGE_LOG_EVENT}\\"`);
  });

  // `loginWithGoogle` checks the address is verified before it checks the Workspace domain, so any
  // Google account can reach `email_unverified` as well as `wrong_workspace`. Refusals that need an
  // account inside the domain (`not_staff`, `disabled`, `subject_mismatch`) still count.
  it("leaves out refusals any Google account outside the Workspace can produce", async () => {
    const monitoring = await readFile(new URL("../../../../../infra/terraform/monitoring.tf", import.meta.url), "utf8");

    expect(monitoring).toContain(
      'NOT jsonPayload.reason=(\\"provider_error\\" OR \\"invalid_state\\" OR \\"oauth_exchange_failed\\" OR \\"email_unverified\\" OR \\"wrong_workspace\\")',
    );
  });
});
