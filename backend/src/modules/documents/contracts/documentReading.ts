/**
 * A document's stored text as the agent reads it, in the sections an operator sees: what the
 * chunks are cut from, with what was read from page images and the pictures in their place.
 */
export type DocumentReadingSection =
  /** Text extracted from a file: plain text, its line breaks kept. */
  | { kind: "text"; text: string }
  /** Markdown its author or Radioso wrote. */
  | { kind: "markdown"; markdown: string }
  /** A table or a figure read from a page's image; a table's description is empty. */
  | { kind: "table" | "figure"; description: string; markdown: string }
  /** A stored picture of the document, by its image id. */
  | { kind: "picture"; imageId: string };

export interface DocumentReadingPage {
  /** Null for a text with no pages, which reads as one. */
  pageNumber: number | null;
  sections: DocumentReadingSection[];
}

export interface DocumentReading {
  documentId: string;
  /** At least one. */
  pages: DocumentReadingPage[];
}
