import type {
  ConversationModelGateway,
  ConversationModelRequest,
  ConversationModelResponseSchema,
  PendingRenderableTurn,
  RenderableTurn,
  RoutineStepLookup,
  RoutineStepLookupAskedBy,
} from "@radioso/conversation-contract";

import {
  decodeJsonStringPrefix,
  findJsonStringEnd,
  findTopLevelStringFieldStart,
  parseFieldsBeforeTopLevelField,
} from "./structuredJsonFields.js";
import { trimmedDeltas } from "./trimmedDeltas.js";

/**
 * A step reply that may need a fact no source of the turn gives. The model writes the reply as
 * one object whose head says whether it needs one, before the message: a reply that needs none
 * is shown as it is written, at no extra cost, and one that does is replaced by the host's
 * grounded reply. This module knows the shape of that object and nothing about how a host finds
 * evidence.
 */

/** The longest query passed to a host; a search query is a sentence, not a document. */
const MAX_QUERY_LENGTH = 500;
const MESSAGE_FIELD = "message";

export const ROUTINE_STEP_REPLY_SCHEMA: ConversationModelResponseSchema = {
  name: "routine_step_reply",
  visitorTextField: MESSAGE_FIELD,
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["lookupFor", "lookupQuery", MESSAGE_FIELD],
    properties: {
      lookupFor: { type: "string", enum: ["none", "step", "visitor"] },
      lookupQuery: { type: "string" },
      [MESSAGE_FIELD]: { type: "string" },
    },
  },
};

type LookupHead =
  | { status: "pending" }
  | { status: "invalid" }
  | { status: "reply" }
  | { status: "lookup"; askedBy: RoutineStepLookupAskedBy; query: string };

/** What the object's head says, read from as much of it as has arrived. */
const readLookupHead = (raw: string): LookupHead => {
  const first = /\S/u.exec(raw)?.[0];
  if (first && first !== "{") {
    return { status: "invalid" };
  }
  const head = parseFieldsBeforeTopLevelField(raw, MESSAGE_FIELD);
  if (!head) {
    return { status: findTopLevelStringFieldStart(raw, MESSAGE_FIELD) === null ? "pending" : "invalid" };
  }
  if (head.lookupFor === "none") {
    return { status: "reply" };
  }
  const query = typeof head.lookupQuery === "string" ? head.lookupQuery.trim() : "";
  return (head.lookupFor === "step" || head.lookupFor === "visitor") && query
    ? { status: "lookup", askedBy: head.lookupFor, query: query.slice(0, MAX_QUERY_LENGTH) }
    : { status: "invalid" };
};

/** As much of the object's message as has arrived. */
const messageSoFar = (raw: string): string => {
  const start = findTopLevelStringFieldStart(raw, MESSAGE_FIELD);
  return start === null ? "" : decodeJsonStringPrefix(raw, start);
};

const messageClosed = (raw: string): boolean => {
  const start = findTopLevelStringFieldStart(raw, MESSAGE_FIELD);
  return start !== null && findJsonStringEnd(raw, start - 1) !== -1;
};

/** Letters and digits only, case folded, so spacing and punctuation cannot hide a value. */
const comparable = (value: string): string => value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

const carriesValue = (query: string, values: readonly string[]): boolean => {
  const searched = comparable(query);
  return values.map(comparable).some((value) => value.length > 0 && searched.includes(value));
};

export interface LookupStepReply {
  modelGateway: ConversationModelGateway;
  /** The structured request for the reply. */
  request: () => Promise<ConversationModelRequest>;
  lookUp: (lookup: RoutineStepLookup) => Promise<PendingRenderableTurn | null>;
  sensitiveValues: readonly string[];
  /** The step's own reply, for when the structured one is unusable or nothing was found. */
  plain: PendingRenderableTurn;
  finish: (answer: string) => RenderableTurn;
}

const lookUpFor = async (
  reply: LookupStepReply,
  head: Extract<LookupHead, { status: "lookup" }>,
): Promise<PendingRenderableTurn | null> => {
  const { askedBy, query } = head;
  if (carriesValue(query, reply.sensitiveValues)) {
    await reply.lookUp({ askedBy, withheld: true });
    return null;
  }
  return reply.lookUp({ askedBy, query });
};

const renderLookupStepReply = async (reply: LookupStepReply): Promise<RenderableTurn> => {
  const { text } = await reply.modelGateway.complete(await reply.request());
  const head = readLookupHead(text);
  if (head.status === "reply") {
    const message = messageSoFar(text).trim();
    return message ? reply.finish(message) : reply.plain.render();
  }
  const grounded = head.status === "lookup" ? await lookUpFor(reply, head) : null;
  return (grounded ?? reply.plain).render();
};

/** The message's deltas, from what has already arrived and then from the rest of the generation. */
async function* messageDeltas(arrived: string, rest: AsyncIterator<string>): AsyncGenerator<string> {
  let raw = arrived;
  let shown = 0;
  for (;;) {
    const message = messageSoFar(raw);
    if (message.length > shown) {
      yield message.slice(shown);
      shown = message.length;
    }
    const next = await rest.next();
    if (next.done) {
      return;
    }
    // Text past the message's closing quote is read, for the host's accounting, and not shown.
    if (!messageClosed(raw)) {
      raw += next.value;
    }
  }
}

async function* streamTurn(turn: PendingRenderableTurn): AsyncGenerator<string, RenderableTurn> {
  if (turn.stream) {
    return yield* turn.stream();
  }
  const rendered = await turn.render();
  if (rendered.answer) {
    yield rendered.answer;
  }
  return rendered;
}

async function* streamLookupStepReply(
  reply: LookupStepReply,
  stream: (input: ConversationModelRequest) => AsyncIterable<string>,
): AsyncGenerator<string, RenderableTurn> {
  const source = stream(await reply.request())[Symbol.asyncIterator]();
  let raw = "";
  let head: LookupHead = { status: "pending" };
  try {
    while (head.status === "pending") {
      const next = await source.next();
      if (next.done) {
        break;
      }
      raw += next.value;
      head = readLookupHead(raw);
    }
    if (head.status === "reply") {
      const answer = yield* trimmedDeltas(messageDeltas(raw, source));
      if (answer) {
        return reply.finish(answer);
      }
    }
  } finally {
    // Stops a generation whose text is not going to be shown.
    await source.return?.();
  }
  const grounded = head.status === "lookup" ? await lookUpFor(reply, head) : null;
  return yield* streamTurn(grounded ?? reply.plain);
}

export const lookupStepReply = (reply: LookupStepReply): PendingRenderableTurn => {
  const stream = reply.modelGateway.stream?.bind(reply.modelGateway);
  return {
    render: () => renderLookupStepReply(reply),
    ...(stream ? { stream: () => streamLookupStepReply(reply, stream) } : {}),
  };
};
