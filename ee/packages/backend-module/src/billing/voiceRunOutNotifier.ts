import { createHash } from "node:crypto";

import { sql } from "kysely";

import { createEeKysely, type EeDb } from "../db/eeSchema.js";
import type { PeriodicTaskContext, UsageLimitDatabasePort } from "../radiosoModuleTypes.js";
import { buildVoiceMinutesRanOutEmail, resolveBillingNoticeRecipients } from "./billingEmailContent.js";

/** Run-outs claimed per batch; one run keeps claiming until a batch comes back short. */
const BATCH_SIZE = 100;

interface VoiceRunOutNotifierInput {
  database: UsageLimitDatabasePort;
  noticeMail: PeriodicTaskContext["noticeMail"];
  accountAdministrators: PeriodicTaskContext["accountAdministrators"];
  audit: PeriodicTaskContext["audit"];
  appBaseUrl: string | null;
  logger: { warn(entry: unknown, message?: string): void };
}

interface RunOut {
  accountId: string;
  ranOutAt: Date;
}

/** A fixed-length key: Resend caps idempotency keys at 256 characters, and an address may be long. */
const idempotencyKey = (runOut: RunOut, recipient: string): string =>
  `voice_run_out:${createHash("sha256").update(`${runOut.accountId}:${runOut.ranOutAt.getTime()}:${recipient}`).digest("hex")}`;

/**
 * Tells an account's owners and admins, once per run-out, that its prepaid voice balance ran out
 * (`ee_usage_limit_voice_balances.ran_out_at`, marked by the debit; a grant that refills the
 * balance clears it). Runs after the auto top-up sweep, so a balance voice auto top-up refilled
 * first is never reported. Like every billing notice it is a courtesy: the run-out is claimed
 * before sending, and a failed send is logged and audited, never retried.
 */
export class VoiceRunOutNotifier {
  private readonly db: EeDb;

  constructor(private readonly input: VoiceRunOutNotifierInput) {
    this.db = createEeKysely(input.database.pool);
  }

  async run(): Promise<void> {
    for (;;) {
      const claimed = await this.claimDue();
      for (const runOut of claimed) {
        await this.notify(runOut);
      }
      if (claimed.length < BATCH_SIZE) {
        return;
      }
    }
  }

  private async claimDue(): Promise<RunOut[]> {
    const rows = await this.db
      .updateTable("ee_usage_limit_voice_balances")
      .set({ ran_out_notified_at: sql<Date>`now()` })
      .where(
        sql<boolean>`account_id IN (
          SELECT account_id FROM ee_usage_limit_voice_balances
          WHERE ran_out_at IS NOT NULL AND ran_out_notified_at IS NULL
          ORDER BY ran_out_at
          LIMIT ${BATCH_SIZE}
          FOR UPDATE SKIP LOCKED
        )`,
      )
      .returning(["account_id", "ran_out_at"])
      .execute();
    return rows.flatMap((row) => (row.ran_out_at ? [{ accountId: row.account_id, ranOutAt: row.ran_out_at }] : []));
  }

  private async notify(runOut: RunOut): Promise<void> {
    try {
      const recipients = resolveBillingNoticeRecipients(await this.input.accountAdministrators.list(runOut.accountId));
      if (recipients.length === 0) {
        return;
      }
      const email = buildVoiceMinutesRanOutEmail({ accountId: runOut.accountId, appBaseUrl: this.input.appBaseUrl });
      const results = await Promise.allSettled(
        recipients.map((to) =>
          this.input.noticeMail.send({ to, subject: email.subject, kind: "billing_notice", content: email.content, idempotencyKey: idempotencyKey(runOut, to) }),
        ),
      );
      let failed = false;
      for (const result of results) {
        if (result.status === "rejected") {
          failed = true;
          this.input.logger.warn({ accountId: runOut.accountId, err: result.reason }, "Voice minutes ran-out notice failed");
        }
      }
      await this.input.audit.record({
        accountId: runOut.accountId,
        workspaceId: null,
        eventType: "billing.voice_minutes_ran_out_notice",
        eventStatus: failed ? "failure" : "success",
        metadata: {
          recipientCount: recipients.length,
          dispatchedCount: results.filter((result) => result.status === "fulfilled" && result.value.dispatched).length,
        },
      });
    } catch (error) {
      this.input.logger.warn({ accountId: runOut.accountId, err: error }, "Voice minutes ran-out notice failed");
    }
  }
}
