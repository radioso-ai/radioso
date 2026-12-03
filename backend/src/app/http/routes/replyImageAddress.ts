import { z } from "zod";

import type { ReplyImageUrls } from "../../../modules/chat/contracts/index.js";
import {
  DOCUMENT_IMAGE_CARD_WIDTHS,
  DOCUMENT_IMAGE_DEFAULT_WIDTH,
  DOCUMENT_IMAGE_FULL_SIZE_WIDTH,
  DOCUMENT_IMAGE_RENDITION_WIDTHS,
} from "../../../modules/documents/contracts/index.js";
import type { StoredDocumentObject } from "../../../modules/documents/contracts/storage.js";
import type { ToolImageMiss } from "../../../modules/toolImages/contracts/index.js";

/**
 * The one owner of a reply image's address: where the route is mounted, the widths it serves, and
 * the `src` and `srcSet` a presented block carries. A stored block keeps only the image id, so the
 * address can change without breaking a card already sent.
 */

/** Where the image route is mounted; an image is served at `/{imageId}/{width}` below it. */
export const REPLY_IMAGE_ROUTE_PATH = "/api/v1/public/reply-images";

/** The route's address in OpenAPI form. */
export const REPLY_IMAGE_OPENAPI_PATH = `${REPLY_IMAGE_ROUTE_PATH}/{imageId}/{width}`;

type SpelledWidths<T extends readonly number[]> = { readonly [K in keyof T]: `${T[K]}` };

/**
 * The widths the route serves: the rendition widths, spelled exactly as the address spells them,
 * smallest first. Any other spelling of the same number (`0640`, `6.4e2`) is a different address
 * and is not served.
 */
export const REPLY_IMAGE_WIDTHS = DOCUMENT_IMAGE_RENDITION_WIDTHS.map(String) as readonly string[] as SpelledWidths<
  typeof DOCUMENT_IMAGE_RENDITION_WIDTHS
>;

/** The route's path parameters. */
export const replyImageParamsSchema = z.object({
  imageId: z.string().uuid(),
  width: z.enum(REPLY_IMAGE_WIDTHS),
});

const DEFAULT_WIDTH = String(DOCUMENT_IMAGE_DEFAULT_WIDTH);

/**
 * The served addresses of a reply block's image under `publicBaseUrl`, the backend address a
 * browser loads cross-origin and a messaging provider fetches: `src` at the default width,
 * `srcSet` at the card widths, and `fullSizeSrc` at the full-size width.
 */
export const createReplyImageUrls = (publicBaseUrl: string): ReplyImageUrls => {
  const at = (imageId: string, width: string) =>
    `${publicBaseUrl}${REPLY_IMAGE_ROUTE_PATH}/${encodeURIComponent(imageId)}/${width}`;
  return {
    forImage: (imageId) => ({
      src: at(imageId, DEFAULT_WIDTH),
      srcSet: DOCUMENT_IMAGE_CARD_WIDTHS.map((width) => `${at(imageId, String(width))} ${width}w`).join(", "),
      fullSizeSrc: at(imageId, String(DOCUMENT_IMAGE_FULL_SIZE_WIDTH)),
    }),
  };
};

/**
 * Finds the stored object behind a reply image's address, or says why there is none and whether a
 * later request may find one. The route serves by this port alone, under its own name, so its
 * handler never learns whether an image came from a document. `recordMiss` counts and logs a miss;
 * only the route, which answers a browser's request, asks for it.
 */
export interface ReplyImageObjectLookup {
  find(
    input: { imageId: string; width: number },
    options?: { readonly recordMiss?: boolean },
  ): Promise<{ readonly kind: "found"; readonly object: StoredDocumentObject } | ToolImageMiss>;
}
