import type { PdfPageBox, PdfPageLayout } from "@radioso/document-parser";

import type { PageReadingBlock } from "../../../../shared/domain/documentPageReading.js";

/**
 * A reading's block and a picture or a grid on the page are the same thing when this share of the
 * smaller of the two boxes overlaps: a model's box is rough, but it lands on what it describes.
 */
export const MIN_OVERLAP = 0.3;

export const boxArea = (box: PdfPageBox): number => Math.max(0, box.right - box.left) * Math.max(0, box.bottom - box.top);

/** The share of the smaller of two boxes that the other covers. */
export const overlapShare = (left: PdfPageBox, right: PdfPageBox): number => {
  const intersection = boxArea({
    left: Math.max(left.left, right.left),
    top: Math.max(left.top, right.top),
    right: Math.min(left.right, right.right),
    bottom: Math.min(left.bottom, right.bottom),
  });
  const smaller = Math.min(boxArea(left), boxArea(right));
  return smaller > 0 ? intersection / smaller : 0;
};

/** A reading's box, given as shares of the page, in the page's points. */
export const blockBoxOnPage = (block: Pick<PageReadingBlock, "box">, page: Pick<PdfPageLayout, "width" | "height">): PdfPageBox => ({
  left: block.box.left * page.width,
  top: block.box.top * page.height,
  right: block.box.right * page.width,
  bottom: block.box.bottom * page.height,
});
