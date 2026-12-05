const PDF_SIGNATURE = Buffer.from("%PDF-", "latin1");

/** A stored file's type, by its first bytes: a PDF as a PDF, anything else as bytes no browser renders. */
const contentTypeOf = (bytes: Buffer): string =>
  bytes.subarray(0, PDF_SIGNATURE.length).equals(PDF_SIGNATURE) ? "application/pdf" : "application/octet-stream";

/** RFC 5987's encoding: percent-encoded UTF-8, including the characters its `attr-char` leaves out. */
const encodedFilename = (filename: string): string =>
  encodeURIComponent(filename).replace(/['()*]/g, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);

/** The name a client reading only `filename` sees: printable ASCII, a quote or a backslash replaced. */
const plainFilename = (filename: string): string => filename.replace(/[^\x20-\x7e]|["\\]/g, "_");

/**
 * The headers an uploaded file is downloaded with. Its bytes are the uploader's, so the type comes
 * from the bytes, never from what the upload declared, and the response can never run in the
 * dashboard's origin: always an attachment, never sniffed, sandboxed with nothing allowed, and
 * never cached.
 */
export const originalDownloadHeaders = (input: { filename: string; bytes: Buffer }): Record<string, string> => {
  // A lone surrogate would make the encoding throw; UTF-8 has no way to spell it.
  const filename = Buffer.from(input.filename, "utf8").toString("utf8") || "document";
  return {
    "Content-Type": contentTypeOf(input.bytes),
    "Content-Length": String(input.bytes.length),
    "Content-Disposition": `attachment; filename="${plainFilename(filename)}"; filename*=UTF-8''${encodedFilename(filename)}`,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "sandbox; default-src 'none'",
    "Cache-Control": "private, no-store",
  };
};
