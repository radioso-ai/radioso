/**
 * The bytes of the images that page reads in flight hold. A model call holds its page's images
 * several times over while it waits (as they are, as base64, and in the request's JSON and its
 * bytes), so the number of pages read at once alone does not bound the memory reading takes: a
 * page with a poster and four pictures drawn closer holds many times what a page of text with one
 * screenshot does. `room` waits while the reads in flight hold `limit` bytes or more, and never
 * while none is in flight, so one page heavier than the limit is still read.
 */
export class PageImagesInFlight {
  private bytes = 0;
  private reads = 0;
  private waiting: Array<() => void> = [];

  constructor(private readonly limit: number) {}

  async room(): Promise<void> {
    while (this.reads > 0 && this.bytes >= this.limit) {
      await new Promise<void>((resolve) => {
        this.waiting.push(resolve);
      });
    }
  }

  /** Counts a read's images until the returned release is called, once its call has ended. */
  hold(bytes: number): () => void {
    this.bytes += bytes;
    this.reads += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.bytes -= bytes;
      this.reads -= 1;
      const waiting = this.waiting;
      this.waiting = [];
      for (const wake of waiting) wake();
    };
  }
}
