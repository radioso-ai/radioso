import {
  addWordsToLexicalAlternatives,
  deriveLexicalQueryPlan,
  lexicalOptionTerms,
  lexicalTermsOf as tokensOf,
} from "./lexicalQueryPlan.js";
import type { LexicalSearchOption, ResponseLanguagePolicy, RetrievalSubquery } from "./retrievalPipelineTypes.js";

const VISITOR_QUESTION_SEARCH_ID = "visitor_question";

/** Whether the search is the visitor's message as written, added beside the model's own searches. */
export const isVisitorQuestionSearch = (subquery: Pick<RetrievalSubquery, "id">): boolean =>
  subquery.id === VISITOR_QUESTION_SEARCH_ID;

/** Whether every token of the subject appears as a whole token of the query. */
const namesSubject = (query: string, subject: string): boolean => {
  const subjectTokens = tokensOf(subject);
  const queryTokens = new Set(tokensOf(query));
  return subjectTokens.length > 0 && subjectTokens.every((token) => queryTokens.has(token));
};

/** Whether a lexical query searches for the subject and nothing else. */
const searchesSubjectAlone = (lexicalQuery: string, subject: string): boolean => {
  const subjectTokens = new Set(tokensOf(subject));
  const queryTokens = new Set(tokensOf(lexicalQuery));
  return namesSubject(lexicalQuery, subject) && [...queryTokens].every((token) => subjectTokens.has(token));
};

const anchorSemanticQuery = (semanticQuery: string, subject: string): string =>
  namesSubject(semanticQuery, subject) ? semanticQuery : `${subject}: ${semanticQuery}`;

/**
 * Makes sure the subject a referential turn resolved to reaches retrieval when the
 * model's queries left it out. Every semantic query names the subject, and a lexical
 * search for the subject alone runs beside the model's own lexical searches. Lexical
 * search ranks chunks holding every term first, and a chunk holding only some of them
 * merely corroborates other evidence, so the subject is added as an alternative rather
 * than appended to, or substituted for, the terms the model chose.
 *
 * Without model subqueries the model's single query becomes the first branch; the
 * subject search shares its semantic query, so it costs no extra embedding.
 *
 * The visitor's message runs last, as written and by meaning only. A question with a topic of
 * its own ("What time is breakfast?" after a room request) can be read as a follow-up to the
 * earlier subject, and then every other search is about that subject. Its hits never rank against
 * the other searches' hits; its closest few keep a place in the answer (`visitorQuestionHits.ts`).
 * Being a second search, it also keeps retrieval sense clarification from scoping the answer to
 * the documents closest to the subject (`retrievalSenseClarification.ts`).
 */
export const anchorRetrievalToSubject = (input: {
  subject: string;
  /** Absent when the message is too long to be a search query. */
  visitorQuestion?: string;
  semanticQuery: string;
  lexicalQuery: string;
  retrievalSubqueries?: RetrievalSubquery[];
  responseLanguagePolicy: ResponseLanguagePolicy;
  labelFor: (text: string, position: number) => string;
}): { semanticQuery: string; retrievalSubqueries?: RetrievalSubquery[]; anchored: boolean } => {
  const semanticQuery = anchorSemanticQuery(input.semanticQuery, input.subject);
  const branches: RetrievalSubquery[] = input.retrievalSubqueries ?? [{
    id: "subquery_1",
    label: input.labelFor(input.lexicalQuery, 1),
    semanticQuery: input.semanticQuery,
    lexicalQuery: input.lexicalQuery,
    responseLanguagePolicy: input.responseLanguagePolicy,
  }];
  const anchoredBranches = branches.map((branch) => ({
    ...branch,
    semanticQuery: anchorSemanticQuery(branch.semanticQuery, input.subject),
  }));
  const semanticAnchored = anchoredBranches.some((branch, index) => branch.semanticQuery !== branches[index].semanticQuery);
  const subjectSearched = anchoredBranches.some((branch) => searchesSubjectAlone(branch.lexicalQuery, input.subject));
  // Model subquery ids can skip numbers, so the added searches are named rather than numbered.
  const subjectSearch: RetrievalSubquery[] = subjectSearched ? [] : [{
    id: "referential_subject",
    label: input.labelFor(input.subject, anchoredBranches.length + 1),
    semanticQuery: anchoredBranches[0].semanticQuery,
    lexicalQuery: input.subject,
    reason: "referential_subject",
    responseLanguagePolicy: input.responseLanguagePolicy,
  }];
  const questionSearch: RetrievalSubquery[] = !input.visitorQuestion
    || anchoredBranches.some((branch) => branch.semanticQuery === input.visitorQuestion)
    ? []
    : [{
        id: VISITOR_QUESTION_SEARCH_ID,
        label: input.labelFor(input.visitorQuestion, anchoredBranches.length + subjectSearch.length + 1),
        semanticQuery: input.visitorQuestion,
        lexicalQuery: "",
        reason: VISITOR_QUESTION_SEARCH_ID,
        responseLanguagePolicy: input.responseLanguagePolicy,
      }];
  const addedSearches = [...subjectSearch, ...questionSearch];

  return {
    semanticQuery,
    retrievalSubqueries: input.retrievalSubqueries || addedSearches.length > 0
      ? [...anchoredBranches, ...addedSearches]
      : undefined,
    anchored: semanticAnchored || !subjectSearched,
  };
};

/** Whether the query names any word of the subject. */
const mentionsSubject = (query: string, subject: string): boolean => {
  const queryTokens = new Set(tokensOf(query));
  return tokensOf(subject).some((token) => queryTokens.has(token));
};

const joinSubjectToSemanticQuery = (semanticQuery: string, subject: string): string =>
  mentionsSubject(semanticQuery, subject) ? semanticQuery : `${subject}: ${semanticQuery}`;

/** Joins the subject to each alternative that names none of its words; a relaxation keeps its own words. */
const joinSubjectToAlternatives = (options: readonly LexicalSearchOption[], subject: string): LexicalSearchOption[] => {
  const subjectTokens = new Set(tokensOf(subject));
  return addWordsToLexicalAlternatives(
    options,
    subject,
    (option) => !lexicalOptionTerms(option).some((term) => subjectTokens.has(term)),
  );
};

const searchOf = (options: readonly LexicalSearchOption[]): string => options.map((option) => option.lexicalQuery).join(" OR ");

const sameSearches = (left: readonly LexicalSearchOption[], right: readonly LexicalSearchOption[]): boolean =>
  left.every((option, index) => option.lexicalQuery === right[index]?.lexicalQuery);

/**
 * The lexical query with the subject's words beside the model's own, unless it names any of them.
 * A query of `A OR B` alternatives gets the subject per alternative: words after the last one
 * would belong to it alone.
 */
const joinSubjectToLexicalQuery = (lexicalQuery: string, subject: string): string => {
  const { options } = deriveLexicalQueryPlan(lexicalQuery);
  if (options.length <= 1) {
    return mentionsSubject(lexicalQuery, subject) ? lexicalQuery : `${lexicalQuery} ${subject}`;
  }
  const joined = joinSubjectToAlternatives(options, subject);
  return sameSearches(joined, options) ? lexicalQuery : searchOf(joined);
};

/**
 * Joins the subject to each branch. The alternatives of every branch's lexical plan are joined
 * together, so a relaxation split into a branch of its own still follows its sibling's branch.
 */
const joinSubjectToBranches = (branches: readonly RetrievalSubquery[], subject: string): RetrievalSubquery[] => {
  const joined = joinSubjectToAlternatives(branches.flatMap((branch) => branch.lexicalPlan?.options ?? []), subject);
  let offset = 0;
  return branches.map((branch) => {
    const semanticQuery = joinSubjectToSemanticQuery(branch.semanticQuery, subject);
    const plan = branch.lexicalPlan?.options ?? [];
    if (plan.length === 0) {
      return { ...branch, semanticQuery, lexicalQuery: joinSubjectToLexicalQuery(branch.lexicalQuery, subject) };
    }
    const own = joined.slice(offset, offset + plan.length);
    offset += plan.length;
    if (own.every((option, index) => option === plan[index])) {
      return { ...branch, semanticQuery };
    }
    const lexicalQuery = sameSearches(own, plan) ? branch.lexicalQuery : searchOf(own);
    return { ...branch, semanticQuery, lexicalQuery, lexicalPlan: { options: own } };
  });
};

/**
 * The model's own query as one search. Its alternatives share the search, a chunk matching any of
 * them; a relaxation stays out, because beside its phrase in one search its passing mentions would
 * count as full matches.
 */
const modelQueryPlan = (lexicalQuery: string): Pick<RetrievalSubquery, "lexicalPlan"> => {
  const { options } = deriveLexicalQueryPlan(lexicalQuery);
  return options.length > 1 ? { lexicalPlan: { options: options.filter((option) => !option.relaxationOf) } } : {};
};

/**
 * Keeps the earlier subject in a narrowing follow-up's searches. The turn asks the earlier
 * question again with something added ("I mean in the routine" after a question about
 * sensitive data), so its answer is where the subject meets the addition. A query that names
 * none of the subject's words gets the subject joined: the semantic query names it, and the
 * lexical query holds it beside the model's own terms, where lexical search ranks a chunk
 * holding both first. A query that names any of its words is left as the model wrote it.
 *
 * Joining only when no word is named leaves a subject the model half dropped ("sensitive data"
 * written as "data") as the model wrote it, and a function word the query shares with the subject
 * switches the join off. In return, a follow-up that swaps part of the question and keeps any word
 * of it ("And the Pro plan?" after the Starter plan, read as a narrowing of the Starter plan) is
 * never joined back to the part the user replaced. Joining on any missing word was tried and
 * ranked the narrowed page lower in the live narrowing cases: a query that already names part of
 * the subject gains a joined search and the model's own search beside it, and the two compete.
 *
 * The subject never runs as a search of its own: that search is the earlier question's, and it
 * finds the earlier answer again.
 *
 * A lexical query of `A OR B` alternatives is joined per alternative, each judged by its own words.
 * A relaxation (`Planet` beside `Planet plan`) is never joined: with the subject's words it could not
 * be named by its own section's heading (`### Planet`), and that section often answers the turn
 * without the phrase's other words. Its sibling terms follow its joined sibling, so it stays a
 * strict part of it and its other hits stay part matches.
 *
 * When a join changes a search, the model's own top-level query runs as one more search, so a
 * mislabelled turn (a swap, or a subject of its own such as "What about pricing?") keeps one search
 * for what it asks. When the model's subqueries hold two or more semantic queries, they already
 * fill the per-turn semantic cap, so that search is lexical only.
 */
export const anchorNarrowingToSubject = (input: {
  subject: string;
  semanticQuery: string;
  lexicalQuery: string;
  retrievalSubqueries?: RetrievalSubquery[];
  responseLanguagePolicy: ResponseLanguagePolicy;
  labelFor: (text: string, position: number) => string;
}): { semanticQuery: string; lexicalQuery: string; retrievalSubqueries?: RetrievalSubquery[]; anchored: boolean } => {
  const modelBranches: RetrievalSubquery[] = input.retrievalSubqueries ?? [{
    id: "subquery_1",
    label: input.labelFor(input.lexicalQuery, 1),
    semanticQuery: input.semanticQuery,
    lexicalQuery: input.lexicalQuery,
    responseLanguagePolicy: input.responseLanguagePolicy,
  }];
  const joinedBranches = joinSubjectToBranches(modelBranches, input.subject);
  const semanticQuery = joinSubjectToSemanticQuery(input.semanticQuery, input.subject);
  const lexicalQuery = joinSubjectToLexicalQuery(input.lexicalQuery, input.subject);
  const anchored = semanticQuery !== input.semanticQuery
    || lexicalQuery !== input.lexicalQuery
    || joinedBranches.some((branch, index) =>
      branch.semanticQuery !== modelBranches[index].semanticQuery || branch.lexicalQuery !== modelBranches[index].lexicalQuery);
  if (!anchored) {
    return { semanticQuery, lexicalQuery, retrievalSubqueries: input.retrievalSubqueries, anchored };
  }

  return {
    semanticQuery,
    lexicalQuery,
    retrievalSubqueries: [
      ...joinedBranches,
      {
        // Model subquery ids can skip numbers, so this one is named rather than numbered.
        id: "model_query",
        label: input.labelFor(input.lexicalQuery, joinedBranches.length + 1),
        semanticQuery: input.semanticQuery,
        lexicalQuery: input.lexicalQuery,
        ...modelQueryPlan(input.lexicalQuery),
        reason: "model_query",
        responseLanguagePolicy: input.responseLanguagePolicy,
      },
    ],
    anchored,
  };
};
