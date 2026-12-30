import {
  decodeJsonStringPrefix,
  findJsonStringEnd,
  findTopLevelStringFieldStart,
} from "../../../shared/infra/llm/structuredJsonFields.js";

/** A streaming guard over plain text, such as the link guard's. */
interface PlainTextGuard {
  push(chunk: string): string;
  flush(): string;
}

const asJsonStringContent = (text: string): string => JSON.stringify(text).slice(1, -1);

/**
 * Passes one string property of a JSON object through a plain-text guard while the object is
 * still being written, and the rest of the object as it arrives. The result is again the
 * object, holding the value the guard allowed. A completion without the property passes through
 * unchanged, which shows nothing: its reader takes the property by the same rule.
 */
export class StructuredVisitorText {
  private raw = "";
  private valueStart: number | null = null;
  private guarded = 0;
  private closed = false;

  constructor(private readonly field: string, private readonly guard: PlainTextGuard) {}

  push(chunk: string): string {
    const arrived = this.raw.length;
    this.raw += chunk;
    if (this.closed) {
      return chunk;
    }
    let head = "";
    if (this.valueStart === null) {
      this.valueStart = findTopLevelStringFieldStart(this.raw, this.field);
      if (this.valueStart === null) {
        return chunk;
      }
      head = this.raw.slice(arrived, this.valueStart);
    }
    const value = decodeJsonStringPrefix(this.raw, this.valueStart);
    let released = this.guard.push(value.slice(this.guarded));
    this.guarded = value.length;
    const closingQuote = findJsonStringEnd(this.raw, this.valueStart - 1);
    if (closingQuote === -1) {
      return head + asJsonStringContent(released);
    }
    this.closed = true;
    released += this.guard.flush();
    return head + asJsonStringContent(released) + this.raw.slice(closingQuote);
  }

  /** What the guard still holds of a value whose closing quote never arrived. */
  flush(): string {
    return this.valueStart === null || this.closed ? "" : asJsonStringContent(this.guard.flush());
  }
}
