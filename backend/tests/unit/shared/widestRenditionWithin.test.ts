import { describe, expect, it } from "vitest";

import { widestRenditionWithin } from "../../../src/shared/domain/widestRenditionWithin.js";

const copies = (...widths: number[]) => widths.map((width) => ({ width }));

describe("widestRenditionWithin", () => {
  it("returns the copy at exactly the asked width", () => {
    expect(widestRenditionWithin(copies(320, 640, 2048), 640)).toEqual({ width: 640 });
    expect(widestRenditionWithin(copies(320, 640, 2048), 2048)).toEqual({ width: 2048 });
  });

  it("falls back to the widest copy no wider than asked", () => {
    expect(widestRenditionWithin(copies(320, 640), 2048)).toEqual({ width: 640 });
    expect(widestRenditionWithin(copies(640, 320), 2048)).toEqual({ width: 640 });
  });

  it("never returns a wider copy than asked", () => {
    expect(widestRenditionWithin(copies(640, 2048), 320)).toBeNull();
  });

  it("returns null when there are no copies", () => {
    expect(widestRenditionWithin([], 640)).toBeNull();
  });
});
