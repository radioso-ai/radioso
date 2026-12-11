/**
 * Tells a corpus document that failed because the model provider ran out of credit from one that
 * failed for a reason of its own. The worker records the typed code `provider_quota_exhausted` on the
 * failed job (`document_processing_jobs.last_error_code`); this reads that code, never the failure text.
 */
import { EvalProviderQuotaExhaustedError } from "../../src/modules/eval/suite/index.js";
import { PROVIDER_QUOTA_EXHAUSTED_CODE } from "../../src/modules/documents/services/documentProcessingWorker.js";
import type { Db } from "../../src/shared/infra/kysely/types.js";

/** The error codes of a document's failed jobs. */
export type FailedJobCodeReader = (documentId: string) => Promise<readonly (string | null)[]>;

export const failedJobCodeReader = (db: Db, workspaceId: string): FailedJobCodeReader => async (documentId) => {
  const rows = await db
    .selectFrom("document_processing_jobs")
    .select("last_error_code")
    .where("workspace_id", "=", workspaceId)
    .where("document_id", "=", documentId)
    .where("status", "=", "failed")
    .execute();
  return rows.map((row) => row.last_error_code);
};

/**
 * The error a failed corpus document stands for: {@link EvalProviderQuotaExhaustedError} when its
 * failed job carries the quota code, otherwise an ordinary error with `message`.
 */
export const failedIngestError = async (read: FailedJobCodeReader, documentId: string, message: string): Promise<Error> =>
  (await read(documentId)).includes(PROVIDER_QUOTA_EXHAUSTED_CODE) ? new EvalProviderQuotaExhaustedError() : new Error(message);
