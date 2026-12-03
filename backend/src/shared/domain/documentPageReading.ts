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

/** An image of a page, or of part of one: a PNG, or a JPEG for one too heavy as a PNG. */
export interface PageReadingImage {
  data: Buffer;
  mediaType: "image/png" | "image/jpeg";
}

/** A picture on the page drawn again on its own, closer than the whole page shows it, so its small print stays legible. */
export interface PageReadingPicture {
  image: PageReadingImage;
  /** Where the picture sits on the page. */
  box: PageReadingBox;
}

export interface PageReadingRequest {
  /** The whole page drawn as an image. */
  pageImage: PageReadingImage;
  /** The page's own pictures, each drawn closer, in reading order; empty when the page has none. */
  pictures: PageReadingPicture[];
  /** The page's text layer, which a reading never repeats. */
  textLayer: string;
  /**
   * Set when the page is read a second time because its first reading wrote a large figure as a
   * bare list of labels, with no table row and no path: the reader asks for the rows and paths.
   */
  rereadOf?: "bare_label_list";
  usage: ModelCallUsageContext;
}

export interface DocumentPageReader {
  /**
   * What would read a workspace's pages (its model and how it is asked), as a stable string; a
   * reading made under another profile is not reused. Null when the workspace's model cannot read
   * images.
   */
  profileFor(workspaceId: string): Promise<string | null>;
  /**
   * How a page read a second time is asked beyond its profile (the second-read note), as a stable
   * string: a change to it reads again only the pages already read twice.
   */
  rereadFingerprint(): string;
  /** The page's tables and figures; none when the page shows nothing its text layer lacks. Throws when the page could not be read. */
  read(request: PageReadingRequest): Promise<PageReadingBlock[]>;
}
