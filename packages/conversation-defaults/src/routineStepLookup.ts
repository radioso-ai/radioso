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
} from "@radioso/conversation-contract";

import {
  decodeJsonStringPrefix,
  findJsonStringEnd,
  findTopLevelStringFieldStart,
  parseFieldsBeforeTopLevelField,
} from "./structuredJsonFields.js";
import { trimmedDeltas } from "./trimmedDeltas.js";

/**
 * A step reply that may need a fact no source of the turn gives. The model writes the reply as one
 * object whose head says whether it needs one, before the message: a reply that needs none is shown
 * as it is written, and one that does is replaced by the host's grounded reply. When the search does
 * not settle what was asked, what it found is about something else, so the step is told only that
 * it was not settled. After the visitor's question the step may still ask for a fact of its own;
 * after its own it writes plain text. So a reply searches at most twice. This module knows the shape
 * of that object and nothing about how a host finds evidence.
 */

/** The longest query passed to a host; a search query is a sentence, not a document. */
const MAX_QUERY_LENGTH = 500;
const MESSAGE_FIELD = "message";

/** Who a reply may still ask for, given what searches did not settle: the visitor's question comes first. */
const askableAfter = (unsettled: readonly RoutineStepLookupAskedBy[]): readonly RoutineStepLookupAskedBy[] =>
  unsettled.length === 0 ? ["step", "visitor"] : ["step"];

/**
 * The reply's object. `userAsks` and `stepTells` are the model's own notes. Asked only whether to
 * search, a small model answered from general knowledge what the step had it tell; naming that
 * first, it searches. One choice of who to search for, rather than a query for each, for the same
 * reason: given two queries, it left out the step's and made the fact up. The choice is not relied
 * on when both need a fact ({@link searchedFor}).
 */
export const routineStepReplySchema = (unsettled: readonly RoutineStepLookupAskedBy[]): ConversationModelResponseSchema => {
  const properties = {
    ...(unsettled.length === 0 ? { userAsks: { type: "string" } } : {}),
    stepTells: { type: "string" },
    lookupFor: { type: "string", enum: ["none", ...askableAfter(unsettled)] },
    lookupQuery: { type: "string" },
    [MESSAGE_FIELD]: { type: "string" },
  };
  return {
    name: "routine_step_reply",
    visitorTextField: MESSAGE_FIELD,
    schema: { type: "object", additionalProperties: false, required: Object.keys(properties), properties },
  };
};

interface WantedLookup {
  askedBy: RoutineStepLookupAskedBy;
  query: string;
}

/** A lookup as the reply asked for it, with the question it noted the visitor's message asks. */
interface AskedLookup extends WantedLookup {
  userAsks: string;
}

type LookupHead =
  | { status: "pending" }
  | { status: "invalid" }
  | { status: "reply" }
  | { status: "lookup"; lookup: AskedLookup };

const trimmedText = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

/** What the object's head says, read from as much of it as has arrived. */
const readLookupHead = (raw: string, askable: readonly RoutineStepLookupAskedBy[]): LookupHead => {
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
  const askedBy = askable.find((asker) => asker === head.lookupFor);
  const query = trimmedText(head.lookupQuery).slice(0, MAX_QUERY_LENGTH);
  return askedBy && query
    ? { status: "lookup", lookup: { askedBy, query, userAsks: trimmedText(head.userAsks) } }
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
  { askedBy, query }: WantedLookup,
  sensitive: RoutineSensitiveContent | undefined,
): boolean =>
  sensitive !== undefined
  && (sensitive.stated === "refused"
    || (sensitive.stated === "kept" && askedBy === "visitor")
    || repeatsValue(query, sensitive.values));

/**
 * The search a reply's lookup runs. When the visitor asks something and the step needs a fact too,
 * a small model notes the question and then mostly asks for the step's fact, and the question went
 * unanswered and uncounted. So a noted question is searched for with that fact, as the visitor's:
 * one grounded reply answers it and does the step. The step's fact is searched for alone when the
 * question has to be withheld.
 */
const searchedFor = (
  { userAsks, askedBy, query }: AskedLookup,
  sensitive: RoutineSensitiveContent | undefined,
): WantedLookup => {
  const asked = { askedBy, query };
  if (askedBy === "visitor" || !userAsks) {
    return asked;
  }
  const both: WantedLookup = { askedBy: "visitor", query: `${userAsks}; ${query}`.slice(0, MAX_QUERY_LENGTH) };
  return isWithheld(both, sensitive) ? asked : both;
};

/**
 * What the reply is written with. `unsettled` is who asked for what the searches so far did not
 * settle, in the order they ran; empty before any.
 */
export interface LookupStepReply {
  modelGateway: ConversationModelGateway;
  /** The structured request for the reply. */
  request: (unsettled: readonly RoutineStepLookupAskedBy[]) => Promise<ConversationModelRequest>;
  lookUp: (lookup: RoutineStepLookup, unsettled: readonly RoutineStepLookupAskedBy[]) => Promise<RoutineStepLookupResult | null>;
  sensitive?: RoutineSensitiveContent;
  /** The step's own reply, as plain text. */
  plain: (unsettled: readonly RoutineStepLookupAskedBy[]) => PendingRenderableTurn;
  finish: (answer: string) => RenderableTurn;
}

interface LookupEnd {
  /** The host's grounded reply; it resolves null when it does not stand. */
  grounded: RoutineStepLookupResult["reply"];
  /** The step's reply when there is no grounded one that stands. */
  otherwise: PendingRenderableTurn;
}

const lookUpFor = async (
  reply: LookupStepReply,
  asked: AskedLookup,
  unsettled: readonly RoutineStepLookupAskedBy[],
): Promise<LookupEnd> => {
  const lookup = searchedFor(asked, reply.sensitive);
  const { askedBy } = lookup;
  const result = await reply.lookUp(isWithheld(lookup, reply.sensitive) ? { askedBy, withheld: true } : lookup, unsettled);
  if (!result) {
    return { grounded: undefined, otherwise: reply.plain(unsettled) };
  }
  const after = [...unsettled, askedBy];
  return { grounded: result.reply, otherwise: askedBy === "visitor" ? lookupStepReply(reply, after) : reply.plain(after) };
};

const renderLookupStepReply = async (
  reply: LookupStepReply,
  unsettled: readonly RoutineStepLookupAskedBy[],
): Promise<RenderableTurn> => {
  const { text } = await reply.modelGateway.complete(await reply.request(unsettled));
  const head = readLookupHead(text, askableAfter(unsettled));
  if (head.status === "lookup") {
    const { grounded, otherwise } = await lookUpFor(reply, head.lookup, unsettled);
    return (await grounded?.render()) ?? otherwise.render();
  }
  const message = head.status === "reply" ? messageSoFar(text).trim() : "";
  return message ? reply.finish(message) : reply.plain(unsettled).render();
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
  unsettled: readonly RoutineStepLookupAskedBy[],
  stream: (input: ConversationModelRequest) => AsyncIterable<string>,
): AsyncGenerator<string, RenderableTurn> {
  const source = stream(await reply.request(unsettled))[Symbol.asyncIterator]();
  let raw = "";
  let head: LookupHead = { status: "pending" };
  try {
    while (head.status === "pending") {
      const next = await source.next();
      if (next.done) {
        break;
      }
      raw += next.value;
      head = readLookupHead(raw, askableAfter(unsettled));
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
    return yield* streamTurn(reply.plain(unsettled));
  }
  const { grounded, otherwise } = await lookUpFor(reply, head.lookup, unsettled);
  return (grounded ? yield* streamTurn(grounded) : null) ?? (yield* streamTurn(otherwise));
}

export const lookupStepReply = (
  reply: LookupStepReply,
  unsettled: readonly RoutineStepLookupAskedBy[] = [],
): PendingRenderableTurn => {
  const stream = reply.modelGateway.stream?.bind(reply.modelGateway);
  return {
    render: () => renderLookupStepReply(reply, unsettled),
    ...(stream ? { stream: () => streamLookupStepReply(reply, unsettled, stream) } : {}),
  };
};
