import { z } from "zod";
import type { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";

import type { OpenApiSchemas } from "../openApiRegistry.js";
import { REPLY_IMAGE_OPENAPI_PATH, REPLY_IMAGE_WIDTHS } from "../../routes/replyImageAddress.js";

const servedWidths = REPLY_IMAGE_WIDTHS.join(" or ");

const replyImageParamsSchema = z.object({
  imageId: z.string().uuid().openapi({ description: "The image's id, from the `image.src` of a reply block item." }),
  width: z.enum(REPLY_IMAGE_WIDTHS).openapi({ description: `The rendition width in pixels, spelled exactly: ${servedWidths}. The 2048-pixel copy is the full-size one.` }),
});

export const registerReplyImagePaths = (registry: OpenAPIRegistry, schemas: OpenApiSchemas) => {
  registry.registerPath({
    method: "get",
    path: REPLY_IMAGE_OPENAPI_PATH,
    tags: ["Assistant"],
    summary: "Read a reply block's image",
    description: "Unauthenticated: the image id is an unguessable capability, so a page embedding the chat loads it cross-origin and a messaging provider can fetch it. Clients take the address from a reply block's `image.src`, `image.srcSet` or `image.fullSizeSrc` rather than building it. A width answers with the widest stored copy no wider than the one asked for, so a picture stored before the 2048-pixel copy existed answers that width with its 640-pixel copy. Responses are WebP, `Cache-Control: private`, and `Cross-Origin-Resource-Policy: cross-origin`. The picture on a card built from a skill's records is copied the first time it is asked for, so that request can take up to 6 seconds. Once the document the image came from is deleted, the image answers 404.",
    operationId: "getPublicReplyImage",
    request: {
      params: replyImageParamsSchema,
    },
    responses: {
      200: {
        description: "The image, re-encoded as WebP at the requested width",
        content: {
          "image/webp": { schema: { type: "string", format: "binary" } },
        },
      },
      404: {
        description: `Unknown image, an image whose document was deleted, a skill card's picture that could not be copied, or a width other than ${servedWidths}. A skill card's picture not copied within the request's time answers 404 too; a later request may serve it`,
        content: {
          "application/json": {
            schema: schemas.ErrorResponseSchema,
          },
        },
      },
      429: {
        description: "The calling source has used its budget of public reads for the window",
        content: {
          "application/json": {
            schema: schemas.ErrorResponseSchema,
          },
        },
      },
    },
  });
};
