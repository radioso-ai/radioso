import { currentTimestamp, toJsonb } from "../../../shared/infra/kysely/sqlHelpers.js";
import type { Db } from "../../../shared/infra/kysely/types.js";
import { parseStoredBlocks, type PageReadingStore, type StoredPageReading } from "../domain/pageReading/pageReadingStore.js";

const isOutcome = (value: string): value is StoredPageReading["outcome"] => value === "read" || value === "failed";

/** `document_page_readings`: the latest reading of each page of a document, deleted with it. */
export class DocumentPageReadingRepository implements PageReadingStore {
  constructor(private readonly db: Db) {}

  async listForDocument(input: { workspaceId: string; documentId: string }): Promise<StoredPageReading[]> {
    const rows = await this.db
      .selectFrom("document_page_readings")
      .select(["page_number", "input_key", "outcome", "document_revision", "blocks"])
      .where("document_id", "=", input.documentId)
      .where("workspace_id", "=", input.workspaceId)
      .execute();
    return rows.flatMap((row) => {
      const blocks = parseStoredBlocks(row.blocks);
      if (!blocks || !isOutcome(row.outcome)) return [];
      return [{
        pageNumber: row.page_number,
        inputKey: row.input_key,
        outcome: row.outcome,
        documentRevision: row.document_revision,
        blocks,
      }];
    });
  }

  async save(input: { workspaceId: string; documentId: string; reading: StoredPageReading }): Promise<void> {
    const { reading } = input;
    const values = {
      input_key: reading.inputKey,
      outcome: reading.outcome,
      document_revision: reading.documentRevision,
      blocks: toJsonb(reading.blocks),
      updated_at: currentTimestamp(),
    };
    await this.db
      .insertInto("document_page_readings")
      .values({ document_id: input.documentId, workspace_id: input.workspaceId, page_number: reading.pageNumber, ...values })
      .onConflict((conflict) => conflict.columns(["document_id", "page_number"]).doUpdateSet(values))
      .execute();
  }
}
