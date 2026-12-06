import { parseDocument, type ParsedDocument } from "@radioso/document-parser";

import type { DocumentRecord } from "./documentIngestionService.js";
import type { DocumentStoragePort } from "../contracts/storage.js";
import { sanitizeInlineDocumentContent } from "./inlineDocumentContentSanitizer.js";

export interface MaterializedDocumentContent {
  sourceContent: string;
  markdownContent: string;
  /** The uploaded file the content was parsed from, for stages that read more than its text. */
  file?: { buffer: Buffer; fileType: ParsedDocument["fileType"] };
}

type DocumentParser = (input: {
  buffer: Buffer;
  filename?: string | null;
  mimeType?: string | null;
}) => Promise<ParsedDocument>;

export class DocumentSourceContentService {
  constructor(
    private readonly storage: DocumentStoragePort,
    private readonly parser: DocumentParser = parseDocument,
  ) {}

  async materialize(document: DocumentRecord): Promise<MaterializedDocumentContent> {
    if (document.sourceKind === "inline_text") {
      return sanitizeInlineDocumentContent({
        title: document.title,
        sourceContent: document.sourceContent,
        markdownContent: document.markdownContent,
        metadata: document.metadata,
      });
    }

    if (!document.sourceStorageBucket || !document.sourceStorageObject) {
      throw new Error("Uploaded document is missing storage metadata");
    }

    const buffer = await this.storage.read({
      bucket: document.sourceStorageBucket,
      objectPath: document.sourceStorageObject,
      generation: document.sourceStorageGeneration ?? null,
    });
    const parsed = await this.parser({
      buffer,
      filename: document.sourceFilename,
      mimeType: document.sourceMimeType,
    });

    return {
      sourceContent: parsed.text,
      markdownContent: parsed.markdown,
      file: { buffer, fileType: parsed.fileType },
    };
  }
}
