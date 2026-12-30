import { decodeJsonStringPrefix, findTopLevelStringFieldStart } from "../../../shared/infra/llm/structuredJsonFields.js";

/** Incrementally decodes one top-level JSON string field without exposing the
 * surrounding structured response. The full raw object stays available for the
 * terminal schema parser. */
export class StructuredAnswerFieldReader {
  private rawValue = "";
  private emittedLength = 0;
  private decodedAnswer = "";

  push(chunk: string): string {
    this.rawValue += chunk;
    const start = findTopLevelStringFieldStart(this.rawValue, "answer");
    if (start === null) {
      return "";
    }
    this.decodedAnswer = decodeJsonStringPrefix(this.rawValue, start);
    const delta = this.decodedAnswer.slice(this.emittedLength);
    this.emittedLength = this.decodedAnswer.length;
    return delta;
  }

  get raw(): string {
    return this.rawValue;
  }

  get answer(): string {
    return this.decodedAnswer;
  }
}
