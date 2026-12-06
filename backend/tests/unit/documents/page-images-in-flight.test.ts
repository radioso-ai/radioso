import { describe, expect, it } from "vitest";

import { PageImagesInFlight } from "../../../src/modules/documents/services/pageImagesInFlight.js";

/** Whether `promise` settles before the tasks already queued have run. */
const settlesNow = async (promise: Promise<unknown>): Promise<boolean> => {
  let settled = false;
  void promise.then(() => { settled = true; });
  await new Promise((resolve) => setImmediate(resolve));
  return settled;
};

describe("PageImagesInFlight", () => {
  it("gives the next page its turn only once the page drawn before it has ended its turn", async () => {
    const inFlight = new PageImagesInFlight(1024);
    const first = await inFlight.turn();
    const second = inFlight.turn();

    expect(await settlesNow(second)).toBe(false);
    first.end();
    expect(await settlesNow(second)).toBe(true);
  });

  it("keeps the next page waiting while the reads in flight hold the limit or more, and lets it in once one ends", async () => {
    const inFlight = new PageImagesInFlight(10);
    const release = (await inFlight.turn()).hold(10);
    const next = inFlight.turn();

    expect(await settlesNow(next)).toBe(false);
    release();
    expect(await settlesNow(next)).toBe(true);
  });

  it("lets a page in while the reads in flight hold less than the limit", async () => {
    const inFlight = new PageImagesInFlight(10);
    (await inFlight.turn()).hold(9);

    expect(await settlesNow(inFlight.turn())).toBe(true);
  });

  it("counts a page's images once: an end after its hold, and a second release, change nothing", async () => {
    const inFlight = new PageImagesInFlight(10);
    const first = await inFlight.turn();
    const releaseFirst = first.hold(5);
    first.end();
    (await inFlight.turn()).hold(5);
    releaseFirst();
    releaseFirst();
    (await inFlight.turn()).hold(5);

    expect(await settlesNow(inFlight.turn())).toBe(false);
  });

  it("lets a second end of a turn leave the turn of the page after it alone", async () => {
    const inFlight = new PageImagesInFlight(10);
    const unused = await inFlight.turn();
    unused.end();
    await inFlight.turn();
    unused.end();

    expect(await settlesNow(inFlight.turn())).toBe(false);
  });
});
