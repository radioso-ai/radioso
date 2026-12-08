import { describe, expect, it } from "vitest";

import { failureCauseOf } from "../../../src/shared/infra/failureLogFields.js";

describe("failureCauseOf", () => {
  it("returns no fields rather than throwing when reading the error throws", () => {
    const hostile = new Proxy(new Error("x"), {
      get() {
        throw new Error("getter failure");
      },
      getPrototypeOf() {
        throw new Error("prototype failure");
      },
    });

    expect(failureCauseOf(hostile)).toEqual({});
  });

  it("leaves the code to err when the line also carries the error", () => {
    const error = Object.assign(new Error("terminating connection"), { code: "57P01" });

    expect(failureCauseOf(error)).toMatchObject({ reason: "server_unavailable", sqlState: "57P01" });
    expect(failureCauseOf(error, { alongsideErr: true })).not.toHaveProperty("sqlState");
  });
});
