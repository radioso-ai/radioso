import { describe, expect, it } from "vitest";

import { createReplyImageUrls } from "../../../src/app/http/routes/replyImageAddress.js";
import { DOCUMENT_IMAGE_DEFAULT_WIDTH, DOCUMENT_IMAGE_RENDITION_WIDTHS } from "../../../src/modules/documents/contracts/index.js";

describe("createReplyImageUrls", () => {
  const urls = createReplyImageUrls("https://api.example").forImage("img-1");

  it("names the default width as src, not the widest", () => {
    expect(DOCUMENT_IMAGE_RENDITION_WIDTHS).toContain(DOCUMENT_IMAGE_DEFAULT_WIDTH);
    expect(urls.src).toBe("https://api.example/api/v1/public/reply-images/img-1/640");
  });

  it("lists the card widths in srcSet and names the full-size copy apart", () => {
    expect(urls.srcSet).toBe([320, 640].map((width) => `https://api.example/api/v1/public/reply-images/img-1/${width} ${width}w`).join(", "));
    expect(urls.fullSizeSrc).toBe("https://api.example/api/v1/public/reply-images/img-1/2048");
  });
});
