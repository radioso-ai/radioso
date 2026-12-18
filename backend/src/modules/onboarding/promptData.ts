/**
 * Untrusted material as prompt data: JSON whose `<`, `>` and `&` are escaped, so nothing inside a
 * page, a file or a question can close the block it sits in or open a new one.
 */
export const serializeForPrompt = (value: unknown): string =>
  JSON.stringify(value, null, 2)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
