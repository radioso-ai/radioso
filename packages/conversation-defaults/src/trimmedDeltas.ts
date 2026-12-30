/**
 * Passes a completion's deltas on as the text `.trim()` would leave: leading whitespace is
 * dropped and trailing whitespace held back until more text follows it. Returns the text it
 * passed on, empty when the completion was blank.
 */
export async function* trimmedDeltas(deltas: AsyncIterable<string>): AsyncGenerator<string, string> {
  let shown = "";
  let heldWhitespace = "";
  for await (const delta of deltas) {
    const text = shown ? heldWhitespace + delta : (heldWhitespace + delta).trimStart();
    const visible = text.trimEnd();
    heldWhitespace = text.slice(visible.length);
    if (visible) {
      shown += visible;
      yield visible;
    }
  }
  return shown;
}
