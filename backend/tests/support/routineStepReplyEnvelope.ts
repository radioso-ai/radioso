import type { ChatGatewayInput } from "../../src/modules/chat/contracts/chatGateway.js";

/** Whether a call asks for a routine step reply as the object that says whether it needs a fact. */
const isStepReplyCall = (input: ChatGatewayInput): boolean =>
  input.generation?.responseFormat?.name === "routine_step_reply";

const HEAD = '{"lookupFor":"none","lookupQuery":"","message":"';
const asJsonStringContent = (text: string): string => JSON.stringify(text).slice(1, -1);

/**
 * A scripted model's text as it writes it for this call: a step reply that needs no fact comes
 * as that object. A blank completion stays blank, as a provider returns it.
 */
export const asStepReply = (input: ChatGatewayInput, text: string): string =>
  isStepReplyCall(input) && text.trim() ? `${HEAD}${asJsonStringContent(text)}"}` : text;

/** {@link asStepReply} for a streamed completion, each delta passed on as it arrives. */
export async function* asStepReplyDeltas(input: ChatGatewayInput, deltas: AsyncIterable<string>): AsyncIterable<string> {
  if (!isStepReplyCall(input)) {
    yield* deltas;
    return;
  }
  let held = "";
  let opened = false;
  for await (const delta of deltas) {
    if (opened) {
      yield asJsonStringContent(delta);
      continue;
    }
    held += delta;
    if (held.trim()) {
      opened = true;
      yield HEAD + asJsonStringContent(held);
    }
  }
  yield opened ? '"}' : held;
}
