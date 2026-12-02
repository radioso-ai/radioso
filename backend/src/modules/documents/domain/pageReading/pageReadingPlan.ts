import { createHash } from "node:crypto";

import type { PdfPageLayout } from "@radioso/document-parser";

/**
 * The pages worth reading: those that carry a picture of their own content or draw a ruled table.
 * The rule reads layout alone, never words, so it holds for every language.
 */
export const selectPagesToRead = (pages: readonly Pick<PdfPageLayout, "pageNumber" | "pictures" | "tables">[]): number[] =>
  pages.filter((page) => page.pictures.length > 0 || page.tables.length > 0).map((page) => page.pageNumber);

/**
 * What a page's reading was made from: the file's bytes, the page, and the reader's profile (its
 * model and how it is asked). A stored reading under the same key is the reading this run would
 * make, so it is reused instead of read again.
 */
export const pageReadingInputKey = (input: { fileSha256: string; pageNumber: number; profile: string }): string =>
  createHash("sha256").update(`${input.fileSha256}\u0000${input.pageNumber}\u0000${input.profile}`).digest("hex");
