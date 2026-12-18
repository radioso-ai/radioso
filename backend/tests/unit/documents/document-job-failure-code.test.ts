import { DocumentParserError } from "@radioso/document-parser";
import { describe, expect, it } from "vitest";

import { jobFailureCode } from "../../../src/modules/documents/services/documentJobFailureCode.js";
import { AppError } from "../../../src/shared/domain/errors.js";

describe("jobFailureCode", () => {
  it("names a file the parser found no text in, so a scanned PDF keeps its reason", () => {
    expect(jobFailureCode(new DocumentParserError("empty_content", "The uploaded file did not contain extractable text"))).toBe("empty_content");
  });

  it("names each parser refusal by its own code", () => {
    for (const code of ["document_too_large", "invalid_archive", "archive_too_large", "unsupported_type", "empty_file"]) {
      expect(jobFailureCode(new DocumentParserError(code, "refused"))).toBe(code);
    }
  });

  it("keeps an application error's code and leaves an unclassified error without one", () => {
    expect(jobFailureCode(new AppError(429, "usage_limit_exceeded", "limit"))).toBe("usage_limit_exceeded");
    expect(jobFailureCode(new Error("Invalid PDF structure"))).toBeNull();
  });
});
