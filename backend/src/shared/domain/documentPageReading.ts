import type { ModelCallUsageContext } from "./modelCallUsageContext.js";

/**
 * Reading a document page's tables and figures: the port document processing asks, and the model
 * adapter in `shared/infra/llm` implements. The page's own text layer is kept as it is; a reading
 * adds only what that text misses.
 */

/** Where a block sits on its page, as shares of the page's width and height (0 at the top left, 1 at the bottom right). */
export interface PageReadingBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** A table, as a Markdown table; or a figure (a screenshot, diagram, poster or photo), transcribed. */
export interface PageReadingBlock {
  kind: "table" | "figure";
  box: PageReadingBox;
  /** One sentence saying what a figure shows, in the page's language; empty for a table. */
  description: string;
  /** The block's content as Markdown: a table's rows, or every label, value and setting a figure shows. */
  markdown: string;
}

export interface PageReadingRequest {
  /** The page drawn as an image: a PNG, or a JPEG for a page too heavy as a PNG. */
  pageImage: { data: Buffer; mediaType: "image/png" | "image/jpeg" };
  /** The page's text layer, which a reading never repeats. */
  textLayer: string;
  usage: ModelCallUsageContext;
}

export interface DocumentPageReader {
  /**
   * What would read a workspace's pages (its model and how it is asked), as a stable string; a
   * reading made under another profile is not reused. Null when the workspace's model cannot read
   * images.
   */
  profileFor(workspaceId: string): Promise<string | null>;
  /** The page's tables and figures; none when the page shows nothing its text layer lacks. Throws when the page could not be read. */
  read(request: PageReadingRequest): Promise<PageReadingBlock[]>;
}
