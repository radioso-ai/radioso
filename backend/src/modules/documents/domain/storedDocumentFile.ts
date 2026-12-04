import { detectDocumentType, type SupportedDocumentType } from "@radioso/document-parser";

import type { DocumentOriginal, DocumentRecord } from "../contracts/documentContracts.js";

interface UploadedFileFields {
  sourceKind?: string | null;
  sourceFilename?: string | null;
  sourceMimeType?: string | null;
}

/**
 * The type an uploaded document's file is read as, by the name and type it was uploaded with, as
 * the worker's parser reads it; null for a document that is not an upload, or one no parser reads.
 */
export const uploadedFileTypeOf = (document: UploadedFileFields): SupportedDocumentType | null => {
  if (document.sourceKind !== "uploaded_file") return null;
  try {
    return detectDocumentType({ filename: document.sourceFilename, mimeType: document.sourceMimeType });
  } catch {
    return null;
  }
};

/** The uploaded file a document keeps in document storage; null for a document that keeps none. */
export const storedOriginalOf = (
  document: UploadedFileFields &
    Pick<DocumentRecord, "title" | "sourceStorageBucket" | "sourceStorageObject" | "sourceSizeBytes" | "contentSizeBytes">,
): DocumentOriginal | null => {
  if (document.sourceKind !== "uploaded_file" || !document.sourceStorageBucket || !document.sourceStorageObject) return null;
  return {
    filename: document.sourceFilename || document.title,
    // An upload records the stored object's size in both; the source size is the file's own.
    sizeBytes: document.sourceSizeBytes ?? document.contentSizeBytes ?? 0,
    kind: uploadedFileTypeOf(document) === "pdf" ? "pdf" : "other",
  };
};
