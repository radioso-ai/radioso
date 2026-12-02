import { z } from "zod";

import type { PageReadingBlock } from "../../../../shared/domain/documentPageReading.js";

/**
 * A page a model read, or failed to read, kept by what it was read from (`inputKey`). A reading is
 * reused whenever its key matches; a failure stands only for the revision it happened on, so the
 * next revision tries the page again.
 */
export interface StoredPageReading {
  pageNumber: number;
  inputKey: string;
  outcome: "read" | "failed";
  documentRevision: number;
  blocks: PageReadingBlock[];
}

/** The pages a document's processing has read so far: one row per page, the latest attempt. */
export interface PageReadingStore {
  listForDocument(input: { workspaceId: string; documentId: string }): Promise<StoredPageReading[]>;
  save(input: { workspaceId: string; documentId: string; reading: StoredPageReading }): Promise<void>;
}

const shareSchema = z.number().min(0).max(1);

const storedBlocksSchema = z.array(z.object({
  kind: z.enum(["table", "figure"]),
  box: z.object({ left: shareSchema, top: shareSchema, right: shareSchema, bottom: shareSchema }),
  description: z.string(),
  markdown: z.string(),
}));

/** Stored blocks read back through the reading's own shape; anything else is no reading at all. */
export const parseStoredBlocks = (value: unknown): PageReadingBlock[] | null => {
  const parsed = storedBlocksSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
};
