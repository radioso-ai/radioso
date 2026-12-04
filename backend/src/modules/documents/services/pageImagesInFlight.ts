/** A page's turn to be drawn, ended by `hold` once it is drawn or by `end` when it is not. */
interface DrawingTurn {
  /** Ends the turn, counting the page's images until the returned release is called, once its read ends. */
  hold(bytes: number): () => void;
  /** Ends the turn with nothing counted; does nothing once the turn has ended. */
  end(): void;
}

/**
 * The bytes of the images that page reads in flight hold. A model call holds its page's images
 * several times over while it waits (as they are, as base64, and in the request's JSON and its
 * bytes), so the number of pages read at once alone does not bound the memory reading takes: a
 * page with a poster and four pictures drawn closer holds many times what a page of text with one
 * screenshot does. Pages are drawn in turn, one at a time, so each page's images are counted
 * before the next page is let in, and a page waits for its turn while the reads in flight hold
 * `limit` bytes or more. It never waits while none is in flight, so one page heavier than the
 * limit is still read.
 */
export class PageImagesInFlight {
  private bytes = 0;
  private reads = 0;
  private drawing = false;
  private waiting: Array<() => void> = [];

  constructor(private readonly limit: number) {}

  async turn(): Promise<DrawingTurn> {
    while (this.drawing || (this.reads > 0 && this.bytes >= this.limit)) {
      await new Promise<void>((resolve) => {
        this.waiting.push(resolve);
      });
    }
    this.drawing = true;
    let ended = false;
    const endTurn = (): void => {
      ended = true;
      this.drawing = false;
      this.wake();
    };
    return {
      hold: (bytes) => {
        if (ended) throw new Error("The page's drawing turn has already ended");
        this.bytes += bytes;
        this.reads += 1;
        endTurn();
        let released = false;
        return () => {
          if (released) return;
          released = true;
          this.bytes -= bytes;
          this.reads -= 1;
          this.wake();
        };
      },
      end: () => {
        if (!ended) endTurn();
      },
    };
  }

  private wake(): void {
    const waiting = this.waiting;
    this.waiting = [];
    for (const wake of waiting) wake();
  }
}
