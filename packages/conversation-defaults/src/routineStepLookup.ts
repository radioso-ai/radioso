import type {
  ConversationModelGateway,
  ConversationModelRequest,
  ConversationModelResponseSchema,
  PendingRenderableTurn,
  RenderableTurn,
  RoutineSensitiveContent,
  RoutineStepLookup,
  RoutineStepLookupAskedBy,
  RoutineStepLookupResult,
  StagedContext,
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
 * grounded reply, or by the step's own when the search does not settle it. This module knows the shape of that object and nothing about how a host finds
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

/** The shortest word of a sensitive value a query is checked for; a shorter one, a "no" or a "2", is in text that never stated it. */
const MIN_MATCHED_WORD_LENGTH = 4;

const compact = (value: string): string => value.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const words = (value: string): string[] => value.normalize("NFKC").toLowerCase().split(/[^\p{L}\p{N}]+/u);
const isMatchable = (text: string): boolean => [...text].length >= MIN_MATCHED_WORD_LENGTH;

/** Whether the query repeats a value, whatever its spacing and punctuation, or any longer word of one. */
const repeatsValue = (query: string, values: readonly string[]): boolean => {
  const searched = compact(query);
  const searchedWords = new Set(words(query));
  return values.some((value) =>
    (isMatchable(compact(value)) && searched.includes(compact(value)))
    || words(value).some((word) => isMatchable(word) && searchedWords.has(word)));
};

/**
 * Whether a query is kept from the search. A visitor's question asked beside a sensitive value may
 * carry it in other words, and a value refused for want of consent is not there to compare, so
 * either is withheld whole. Otherwise only a query that repeats a held value is.
 */
const isWithheld = (
  { askedBy, query }: { askedBy: RoutineStepLookupAskedBy; query: string },
  sensitive: RoutineSensitiveContent | undefined,
): boolean =>
  sensitive !== undefined
  && (sensitive.stated === "refused"
    || (sensitive.stated === "kept" && askedBy === "visitor")
    || repeatsValue(query, sensitive.values));

/** A search that did not settle what was asked: who asked it, and what it found, if anything. */
export interface UnsettledLookup {
  askedBy: RoutineStepLookupAskedBy;
  excerpts?: StagedContext;
}

export interface LookupStepReply {
  modelGateway: ConversationModelGateway;
  /** The structured request for the reply. */
  request: () => Promise<ConversationModelRequest>;
  lookUp: (lookup: RoutineStepLookup) => Promise<RoutineStepLookupResult | null>;
  sensitive?: RoutineSensitiveContent;
  /** The step's own reply: told of a search that did not settle what was asked, or of none. */
  plain: (unsettled?: UnsettledLookup) => PendingRenderableTurn;
  finish: (answer: string) => RenderableTurn;
}

type LookupRequest = Extract<LookupHead, { status: "lookup" }>;

const lookUpFor = async (reply: LookupStepReply, { askedBy, query }: LookupRequest): Promise<RoutineStepLookupResult | null> =>
  isWithheld({ askedBy, query }, reply.sensitive)
    ? reply.lookUp({ askedBy, withheld: true })
    : reply.lookUp({ askedBy, query });

/** The step's own reply after a lookup whose grounded reply does not stand. */
const plainAfter = (reply: LookupStepReply, { askedBy }: LookupRequest, result: RoutineStepLookupResult | null): PendingRenderableTurn =>
  reply.plain(result ? { askedBy, ...(result.excerpts ? { excerpts: result.excerpts } : {}) } : undefined);

const renderLookupStepReply = async (reply: LookupStepReply): Promise<RenderableTurn> => {
  const { text } = await reply.modelGateway.complete(await reply.request());
  const head = readLookupHead(text);
  if (head.status === "lookup") {
    const result = await lookUpFor(reply, head);
    return (await result?.reply?.render()) ?? plainAfter(reply, head, result).render();
  }
  const message = head.status === "reply" ? messageSoFar(text).trim() : "";
  return message ? reply.finish(message) : reply.plain().render();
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

async function* streamTurn<TTurn extends RenderableTurn | null>(turn: {
  render(): Promise<TTurn>;
  stream?(): AsyncGenerator<string, TTurn>;
}): AsyncGenerator<string, TTurn> {
  if (turn.stream) {
    return yield* turn.stream();
  }
  const rendered = await turn.render();
  if (rendered?.answer) {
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
  if (head.status !== "lookup") {
    return yield* streamTurn(reply.plain());
  }
  const result = await lookUpFor(reply, head);
  const grounded = result?.reply ? yield* streamTurn(result.reply) : null;
  return grounded ?? (yield* streamTurn(plainAfter(reply, head, result)));
}

export const lookupStepReply = (reply: LookupStepReply): PendingRenderableTurn => {
  const stream = reply.modelGateway.stream?.bind(reply.modelGateway);
  return {
    render: () => renderLookupStepReply(reply),
    ...(stream ? { stream: () => streamLookupStepReply(reply, stream) } : {}),
  };
};
