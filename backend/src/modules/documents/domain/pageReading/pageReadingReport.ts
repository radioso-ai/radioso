import { z } from "zod";

/**
 * What reading a PDF's pages did for the document's current revision, as `documents.page_reading`
 * stores it and the document API shows it. `read`: every selected page was read. `degraded`: some
 * pages kept only their text, because reading them failed twice or the plan's usage ran out.
 * `skipped`: no page was read, because the workspace's model cannot read images or the file's
 * layout could not be read in time. Absent when the document has no page worth reading or the
 * stage is off.
 */
export const documentPageReadingReportSchema = z.object({
  outcome: z.enum(["read", "degraded", "skipped"]),
  reason: z.enum(["model_cannot_read", "layout_unreadable"]).nullable(),
  pagesSelected: z.number().int().nonnegative(),
  pagesRead: z.number().int().nonnegative(),
  pagesFailed: z.number().int().nonnegative(),
  pagesOverQuota: z.number().int().nonnegative(),
});

export type DocumentPageReadingReport = z.infer<typeof documentPageReadingReportSchema>;

export const parseDocumentPageReadingReport = (value: unknown): DocumentPageReadingReport | null => {
  const parsed = documentPageReadingReportSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
};

export const sameDocumentPageReadingReport = (
  left: DocumentPageReadingReport | null | undefined,
  right: DocumentPageReadingReport | null | undefined,
): boolean => JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
