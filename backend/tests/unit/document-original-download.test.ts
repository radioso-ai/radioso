import { describe, expect, it } from "vitest";

import { originalDownloadHeaders } from "../../src/app/http/routes/documentOriginalDownload.js";

describe("originalDownloadHeaders", () => {
  it("serves a PDF as a PDF and anything else as bytes, by what the bytes are", () => {
    expect(originalDownloadHeaders({ filename: "a.pdf", bytes: Buffer.from("%PDF-1.4\n") })["Content-Type"]).toBe("application/pdf");
    expect(originalDownloadHeaders({ filename: "a.pdf", bytes: Buffer.from("<html></html>") })["Content-Type"]).toBe("application/octet-stream");
    expect(originalDownloadHeaders({ filename: "a.txt", bytes: Buffer.from("%PDF") })["Content-Type"]).toBe("application/octet-stream");
  });

  it("always sends the file as a sandboxed, unsniffed, uncached attachment", () => {
    expect(originalDownloadHeaders({ filename: "harbour-light.pdf", bytes: Buffer.from("%PDF-1.4\n") })).toEqual({
      "Content-Type": "application/pdf",
      "Content-Length": "9",
      "Content-Disposition": "attachment; filename=\"harbour-light.pdf\"; filename*=UTF-8''harbour-light.pdf",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "sandbox; default-src 'none'",
      "Cache-Control": "private, no-store",
    });
  });

  it("keeps the name whole in the encoded form and safe in the plain one", () => {
    const disposition = (filename: string) => originalDownloadHeaders({ filename, bytes: Buffer.alloc(0) })["Content-Disposition"];

    expect(disposition("Price list (2026)*'final'.pdf")).toBe(
      "attachment; filename=\"Price list (2026)*'final'.pdf\"; filename*=UTF-8''Price%20list%20%282026%29%2A%27final%27.pdf",
    );
    expect(disposition("say \"hi\"\\\r\n.txt")).toBe("attachment; filename=\"say _hi____.txt\"; filename*=UTF-8''say%20%22hi%22%5C%0D%0A.txt");
    expect(disposition("価格表.pdf")).toBe("attachment; filename=\"___.pdf\"; filename*=UTF-8''%E4%BE%A1%E6%A0%BC%E8%A1%A8.pdf");
  });

  it("names a file whose name is empty after all", () => {
    expect(originalDownloadHeaders({ filename: "", bytes: Buffer.alloc(0) })["Content-Disposition"]).toBe(
      "attachment; filename=\"document\"; filename*=UTF-8''document",
    );
  });
});
