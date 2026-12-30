# Retrieval Module

Retrieval owns the grounded search and answer pipeline. Start here when a
feature changes query interpretation, candidate retrieval, metadata scoring,
reranking, context selection, diagnostics, or retrieval answer assembly.

For the broader repository map, see
[`docs/architecture/code-map.md`](../../../../docs/architecture/code-map.md).

## Boundaries

Retrieval knows about search candidates, chunks, query plans, ranking signals,
retrieval settings, and the prompt context needed for grounded answers.

Retrieval should not own assistant persona, chat session lifecycle, HTTP request
shape, document processing, user-facing assistant copy, embedding provider
selection, model catalogs, dimensions, normalization, provider tasks, or
general-purpose embedding generation.

Retrieval consumes `QueryEmbeddingPort`: it supplies workspace/query context and
receives vectors paired with an opaque `EmbeddingSpaceRef`. Embedding Profiles
owns the translation from that context to a model, provider, dimension, and
generation request. Document and clustering callers use their own ports; do not
reuse the query port for those purposes.

Vector indexing is a retrieval-owned adapter boundary. PostgreSQL remains the
canonical vector store, while `VectorCandidateSearchPort` returns ranked chunk
references and `ChunkCandidateHydratorPort` hydrates those references from
canonical storage. pgvector is the default vector adapter; an external backend
such as Pinecone should implement the same capability, writer, candidate-search,
and administration ports rather than returning hydrated document rows directly.
Application composition owns the production adapter instance and binds
`VectorIndexReconciler` to worker lifecycle, bounded task recovery, and the
embedding-transition caught-up callback. Retrieval itself does not know settings
or profile activation rules. Pgvector exact search reads canonical
`chunk_embeddings`, so its caught-up correctness state is `exact_fallback`;
accelerated route qualification remains a separate performance gate.

All Kysely pgvector casts, text reads, and distance expressions use
`shared/infra/kysely/pgVectorSql.ts`. The raw-SQL lint checks pgvector syntax in
Kysely templates and permits it only in that helper and the retrieval pgvector
adapter files, plus the canonical vector storage adapters that write and hydrate
projection records.

Vector filters use the backend-neutral `VectorChunkFilter` shape. Metadata
filters are containment filters over JSON-compatible metadata values; adapters
may push them down for performance, but hydration remains the final enforcement
point for workspace, ready document state, source scope, metadata scope, and
embedding model.

Lexical retrieval remains live when query embedding or active-space vector
search is unavailable. Candidate retrieval returns lexical contexts with a
bounded semantic availability and failure code; diagnostics and telemetry may
report those codes but must not include provider errors, queries, or vectors.

## Public Surfaces

- `public.ts`: general retrieval-owned contracts and helpers for production code
  outside this module.
- `composition.ts`: construction helpers used by application composition.
- `domain/`: retrieval domain types and pure domain services.

Production code outside this module should prefer these entry points over direct
imports from `services/` or `infra/`.

## Read First

- `services/retrievalPipelineService.ts`: high-level pipeline orchestration.
- `services/retrievalPipelineStages.ts`: stage construction and ordering.
- `services/retrievalSearchService.ts`: candidate search coordination.
- `services/retrievalAnswerService.ts`: retrieval answer assembly. A link in the
  answer to an address the model was not sent becomes its text, through the shared
  `shared/text/markdownLinkGuard.ts` and `givenLinkTargets.ts`, counted on
  `retrieval_answer_links_unwrapped_total{reason, surface}` (#1751).
- `domain/vectorAdapter.ts`: backend-neutral capability, writer,
  candidate-search, and administration ports.
- `domain/vectorFilter.ts`: backend-neutral source and metadata filter contract
  shared by vector search, lexical search, and hydration.
- `domain/vectorSearch.ts`: hydrated retrieval candidate types shared by lexical,
  temporal, and candidate-preparation adapters.
- `domain/retrievalSourceFilter.ts`: shared source scoping values used by
  retrieval contracts and filter compilers.
- `domain/evidenceImages.ts` and `services/evidenceImageAttacher.ts` (exported
  through `public.ts`): which stored images each evidence item of an answer
  carries. A document's primary image rides once, on its first item; an inline
  image rides on the first cited item, in evidence order, among its anchor chunk and
  the chunks its figure's reading covers; at most three per item.
  Items are numbered as the answer prompt numbers its Results, and carry the
  document's title and http(s) address. The attacher reads the rows once per turn
  through the documents' `DocumentImageEvidenceReader`, which composition binds.
- `domain/agentRetrievalScope.ts`: the single derivation of how one agent
  retrieves — source scope, answering behavior, and skill settings — plus the
  port composition adapts to load an agent. Every surface that runs retrieval
  on an agent's behalf reads scope from here, and
  `services/scopedRetrievalRun.ts` applies it so a named agent that cannot be
  resolved fails the run instead of silently measuring workspace defaults.
- `infra/pgVectorAdapter.ts`, `infra/chunkCandidateHydrator.ts`, and
  `infra/lexicalSearch.ts`: concrete search and hydration adapters.
  `domain/lexicalSomeTermsMatch.ts` is the pure half of lexical search: the
  terms, adjacent-word joins, term weights, and candidate scores the adapter's
  some-terms pass runs on (see Lexical Matching below).
- `infra/hnswIterativeScan.ts`: shared transaction wrapper that enables
  high-recall strict-order HNSW scanning for a filtered vector query, with a
  probe-once fallback for servers whose pgvector predates the setting.
- `services/vectorIndexReconciler.ts`: backend-neutral durable projection drain,
  checkpoint advancement, and bounded retry loop.

## Common Change Paths

- Query rewrite: `queryRewrite*`, `rewritePolicyService.ts`,
  `domain/lexicalQueryPlan.ts` (splits the top-level `OR` of a lexical query, or
  of a model-written subquery, into alternatives, each its own all-terms search,
  and marks an alternative whose terms are part of a sibling's as its relaxation;
  past the 4-branch cap, relaxations go first, then a subquery's alternatives share
  one multi-option search; the default lexical instructions in
  `prompts/retrieval/lexical-rewrite-instructions.md` use it to search a named
  item's bare name beside its full phrase, `Planet plan OR Planet`, the model
  deciding whether the question names an item and which word is its name),
  `domain/referentialSubjectAnchor.ts` (adds a
  referential turn's resolved subject to the retrieval queries and searches the
  visitor's message as written beside them, by meaning only, so a question of its
  own read as a follow-up still finds its answer, and joins a
  narrowing follow-up's earlier subject to each query, or each `OR`
  alternative, that names none of its words; a relaxation keeps its own words
  and follows its joined sibling's terms). Turn routing is supplied to the conversation
  engine by chat's interpretation adapter; retrieval rewrite should only reshape
  retrieval queries. Trigger analysis is a separate retrieval-only stage so it can
  run alongside candidate retrieval after interpretation.
- Candidate ranking or filtering: `candidate*`, `metadataRuleScoringService.ts`,
  `rerankService.ts`.
- Context and prompt shape: `contextSelectionStage.ts`,
  `promptAssemblyStage.ts`, `promptBuilder.ts`. `promptBuilder.ts` renders the
  answer's layout (`domain/answerLayout.ts`) from
  `prompts/retrieval/answer-layout-<layout>.md` (`_` becomes `-`). The
  question's shape picks a written layout through the `retrieval.answer`
  skill's `prompt_assembly` clause `answerLayout` (`answerLayoutFor` in
  `retrievalShapeResolver.ts`): the `policy_answer` shape takes `procedure`,
  and every other shape takes `written`. The procedure layout opens by setting
  the answer's completeness and length ahead of the sheet's calls to be brief,
  keeps a single fact to a sentence or two, and gives a procedure one numbered
  line per step (every general step too when the asked case's entry points back
  to the general procedure), the asked case's row as one bullet naming every
  column with its value, several asked cases as a compact table, and three or
  more other parallel items as the written layout does. It carries a check the
  model runs before finishing: every step has its line and every column of the
  asked row its value. A request that sets `markdownTables: false`, for a
  channel that shows a table's pipes as text, takes `procedure_without_tables`
  in place of `procedure`, which gives several asked cases one bullet each. A request that sets `spokenReply` takes `spoken`
  whatever its shape. Shape selection runs only on the paths
  `answerShapeApplies` names (`assistant_retrieval`, `retrieval_answer`,
  `mcp_grounded_answer`); elsewhere the answer takes `written`. The
  deterministic and the agentic pipeline read the same gate and pick their
  layout the same way. The prompt-assembly trace stage records the layout as
  `settings.answerLayout` on both pipelines (the agentic trace ends with that
  stage after the agent's steps), and the deterministic span as
  `retrieval.assembly.answer_layout`.
  `domain/answerCandidatePool.ts`
  holds the one answer-candidate pool size formula (raised by `rerankTopK`,
  floored by the answer's passage target, `finalContextTopK` or
  `temporal.dateRangeListingContextTopK` for a range answer, and capped by
  `RETRIEVAL_BEHAVIOR.rerank.candidateLimit`), `semanticBestOf` and
  `keepSemanticBest` (see The closest semantic matches keep their place below), and
  `answerDocumentKey`, the
  document a passage counts against; `promptContextSelectorService.ts`
  then caps the final prompt at `finalContextTopK` passages (a range answer's
  quotas allow up to `temporal.dateRangeListingContextTopK`),
  `promptContextMaxPerDocument` per document, each at most
  `promptContextMaxCharsPerContext` characters. For the plain answer
  (`select`), that per-document cap only hands room to other documents: once
  none of their passages is left, a document's further passages fill the
  remaining room in pool order (`fillPastDocumentCap`), so a question about one
  section of a long page keeps that section when cross-references on the same
  page outrank it. A range answer's staged quotas keep the cap. `vectorTopK` sets fetch depth
  before candidate preparation filters, boosts, and merges; the pool size
  bounds what reaches the answer.
- Date questions: the rewrite returns `temporalQueryMode` and an optional
  `requestedDateRange` (`domain/temporal/requestedDateRange.ts` validates it and
  places dated items against it). Every "today" a run reads (the rewrite,
  rerank and answer prompts, the upcoming lookup, the upcoming boost and order,
  and the `today()` rule token) is `formatIsoDate`/`formatPromptDate` in
  `request.referenceTimeZone`. A chat turn resolves that zone before planning
  (`chat/services/turnReferenceTimeZone.ts`); any other run gets the workspace's
  zone from `domain/workspaceTimeZoneReader.ts` in `RetrievalPipelineService.interpret`,
  else UTC (`shared/domain/referenceTimeZone.ts` holds the one rule). `candidateRetrievalStage.ts` runs the
  structured lookup through `domain/temporal/temporalCandidateRetrieval.ts`:
  any question with a requested range gets the range, ranked by similarity to
  the question's embedding (an exact sort in `infra/temporalCandidateRepository.ts`),
  and a listing question without one gets upcoming events from today.
  `candidatePreparationStage.ts` holds range candidates to the document scope
  and metadata rules and keeps them apart from the ranked list;
  `services/temporal/rangeAnswerComposer.ts` is the one place that composes a
  range answer's pool and the selector's quotas (the reserve outside the range,
  `temporal.dateRangeReservedOutsidePassages`, then the range, then a fill to
  `finalContextTopK`); it places each candidate once by its own chunk dates and
  returns one group per chunk (`range`, `reserved`, `outside`), and
  `PromptContextSelectorService.selectInStages` applies the quotas. `services/temporal/` boosts and orders by the same range. Integration coverage lives in
  `tests/integration/retrieval-temporal-candidates.integration.test.ts`.
- Chunk boundaries and what every chunk carries: `domain/chunking/` holds the
  strategies the documents worker runs. Fixed window splits through
  `domain/chunking/textBoundaryWindows.ts` (sentence, then space, then word
  boundaries from `Intl.Segmenter`, overlap starting on a sentence or word).
  `domain/chunking/tableAwareWindows.ts` then reshapes those windows around
  Markdown pipe tables (`domain/chunking/markdownTables.ts`): a table that fits
  a chunk is never split, a larger one splits only between rows, and each
  continuation chunk opens with the table's header and separator lines. A
  continuation chunk's `content` is therefore not a slice of the document; its
  `startOffset`/`endOffset` are the real span of its rows, which is what
  `anchorChunk` and enrichment ranges read. Both of those files read fenced
  code through `domain/chunking/codeFences.ts`, which follows fences at the top
  level and inside blockquotes: a quoted fence closes on a matching closer
  (same character, at least as long) at its own quote depth, or when its quote
  ends, and pipe lines inside a fence are code, never a table.
  Recursive and semantic go through `infra/chonkieChunkingProvider.ts`.
  `domain/documentAttributes.ts` reads the front matter or leading
  `Label: value` block a document opens with, by structure only, and reports a
  bounded outcome (`extracted`, `none`, `rejected_*`); the worker stamps the
  set on every chunk's metadata as `documentAttributes`. Values render quoted
  and escaped. `services/searchTextRenderer.ts` puts them after the chunk's own
  text in the embedded search text, within 30% of the chunk's length, and
  `renderPromptAttributeLine` builds the answer prompt's bounded `Attributes:`
  line, which `promptContextSelectorService.ts` charges to the passage. The
  sense-label prompt gets metadata without them. Integration coverage lives in
  `tests/integration/document-attributes-retrieval.integration.test.ts`.
- Diagnostics: `retrievalActivityTraceAssembler.ts`,
  `retrievalPipelineActivityTraceBuilder.ts`,
  `retrievalDiagnosticsStage.ts`.

## Candidate Score Model

Semantic and lexical scores keep their source-specific meanings until candidate
preparation:

- `semanticScore` is cosine similarity from vector search.
- `lexicalScore` is `ts_rank_cd / maxRank` within one lexical query call, so the top
  hit for a query is always `1.0`. It supports lexical-local comparisons.
- `lexicalRankScore` is the absolute PostgreSQL `ts_rank_cd` value.
- `fusedScore` is the normalized `[0, 1]` candidate score used for merged ordering
  and rerank fallback. The backward-compatible candidate `similarity` field mirrors
  this value.

Candidate preparation uses reciprocal source ranks and a bounded, explicit
secondary-source boost. Metadata and temporal boosts remain bounded in the same
range. The semantic similarity threshold still applies inside vector search before
semantic and lexical candidates are merged.

### The closest semantic matches keep their place

A `lexicalBias: "preferred"` shape (`definition_lookup`) sorts every all-terms lexical
hit ahead of every candidate without one, by `lexicalScore`. A short subject term that
holds on many chunks of one long document (a manual's contents pages) would then fill
the answer with hits semantic search never found, ahead of the section that answers.
Two steps keep the `RETRIEVAL_BEHAVIOR.hybrid.semanticBestKeptInAnswer` (3) candidates
with the highest `semanticScore` (`semanticBestOf`, `domain/answerCandidatePool.ts`) in
the answer of such a shape:

- **Answer pool.** `candidatePreparationStage.ts` passes the final ranked order, after
  temporal placement and before `mergedCandidateCap`, through `keepSemanticBest`: those
  candidates stay within the first `finalContextTopK` places, which every answer pool
  holds (`answerCandidatePoolSize` never goes below `finalContextTopK`). One ranked past
  them moves up to the end of that span; the candidates it displaces follow right after
  it, and every other candidate keeps its order. A rare name's lexical hit still leads.
- **Prompt.** `contextSelectionStage.ts` selects them first through
  `PromptContextSelectorService.selectInStages`, out of the same token budget and
  per-document counts, then fills the rest of the prompt from the pool. Without that
  room, other documents' first passages, taken before any document's second, or a token
  budget spent on earlier passages could leave them out. The selected passages then
  keep the pool's order in the prompt.

Every other shape keeps its own order, operator boost rules included. The candidate
preparation trace stage reports `semanticBestLiftedCount`, the candidates moved up in
the final order, and its span `retrieval.candidates.semantic_best_lifted.count`.

### The visitor's own words keep two places

A turn read as a follow-up searches for the earlier subject, so the page that answers a
question of its own ranks last or is missing from that order. The visitor's message as
written is searched beside it, by meaning only (`visitorQuestionContexts`), and its
`RETRIEVAL_BEHAVIOR.hybrid.visitorQuestionBestKeptInAnswer` (2) closest hits keep a place
in every answer shape.

`visitorQuestionHits.ts` joins those hits at the end of candidate preparation, within the
turn's document scope and metadata rules, and leaves the message's further hits out. They
take no part in fusion, boosts, rule backoff, or the check for primary evidence. Context
selection ranks them beside the answer pool and selects the prompt's passages without
them; when the prompt is full, the lowest-ranked passages outside the three places above
make room. So a message that says nothing by itself ("tell me more") gives up at most its
two weakest passages. An answer about a requested range fills its places by date and
leaves out a hit only this search found.

### Two lexical gates

`candidateScoring.ts` holds two lexical gates that answer different questions, so
they read different scores and disagree by design.

- **Fusion gate** — `fuseCandidateRanks` compares candidates against each other, so
  it reads the query-relative `lexicalScore` against
  `RETRIEVAL_BEHAVIOR.hybrid.lexicalFusionMinimumRelativeScore` (`0.2`). A candidate
  below the threshold contributes no lexical RRF term.
- **Evidence gate** — `hasUsefulCandidateEvidence` asks whether a turn found real
  lexical signal, which is an absolute question, so it reads `lexicalRankScore`
  against `RETRIEVAL_BEHAVIOR.hybrid.lexicalMinimumUsefulRankScore` (`0.05`). It
  feeds the trigger-backoff count in `candidatePreparationStage.ts` and a trace
  diagnostic in `retrievalActivityTraceAssembler.ts`; it never filters candidates.

A rare-term query scores every match far below the absolute floor. Its top hits
still fuse and rank against their peers, and they still register as thin evidence.

`lexicalScore` is normalized per lexical query call, and
`CandidatePreparationService.addSource` takes `Math.max` across branches, so a
multi-subquery turn lifts each branch's best hit to `1.0`. Each branch contributes
its own best candidate to the pooled set.

## Lexical Matching

`infra/lexicalSearch.ts` first runs the all-terms search: `plainto_tsquery` and
`phraseto_tsquery` per lexical option, every term required. Under `matchMode:
"all_or_some_terms"` (the pipeline's candidate retrieval), when it finds fewer than
`RETRIEVAL_BEHAVIOR.hybrid.lexicalSomeTermsBelowAllTermsMatches` chunks, a some-terms
pass follows and its hits are appended after the all-terms ones. The agentic
`lexical_search` tool asks for `all_terms`, which its prompt promises.

1. `buildSomeTermsLexicalQuery` splits the option into terms (letter and number
   runs, so user text never carries tsquery syntax; at most 32, `truncated` past
   that), adds each pair of adjacent words written as one, and keeps phrases and
   exclusions.
2. One statement counts the chunks in scope (capped at
   `lexicalSomeTermsScopeCountCap + 1`) and lists, for each alternative, the chunks in
   the same scope holding it (up to `lexicalSomeTermsTermMatchCap + 1`; past the cap
   only the count comes back).
3. `planSomeTermsRanking` weighs each term ln(chunks in scope / chunks holding it);
   a term that matches nothing or passes the count cap weighs 0. It keeps the
   `lexicalSomeTermsMaxRankedTerms` rarest weighted terms, picks the alternatives
   that define the ranked set (rarest first, within
   `lexicalSomeTermsRankedChunkBudget`), and sets two floors a chunk must clear: the
   `lexicalSomeTermsMinimumWeightShare` of the ranked weight, and the absolute
   `lexicalSomeTermsMinimumHeldWeight`.
4. `scoreSomeTermsCandidates` scores the chunks those alternatives list from the lists
   alone: the weight of the terms each holds, whether it holds every term by its own
   text, and the alternatives it is ranked against. It keeps the chunks that clear
   both floors.
5. A second statement drops candidates that left the scope or hold an excluded term,
   and ranks the rest by covered weight, then `ts_rank_cd` against the AND of the
   alternatives each chunk holds, the scale of an all-terms rank. When the query
   excludes words, it parses each candidate's text once to check all of them
   together. For the rank, it parses only the chunks heavy enough to make the cut.

The lookup in step 2 goes through the GIN index for every alternative. Each tsquery
reaches it as a value of its row in an `unnest` of the alternatives, so Postgres
plans one lookup for all of them without knowing the word. Planned on a literal
word, a term frequent elsewhere in the partition and rare in the workspace leads
Postgres to the workspace index instead, and it then parses the text of every chunk
in the workspace for that term. `tests/integration/lexical-search.integration.test.ts`
pins the plan on a mid-sized bilingual workspace that shares its partition with
another workspace. Right after a large ingestion, while new chunks sit in the GIN
index's pending list, Postgres can still prefer the workspace index until
autovacuum merges the list.

Both statements run in one transaction under `lexicalSomeTermsTimeoutMs`, applied
as a transaction-local `statement_timeout` sized to what is left of the budget,
which bounds those slow cases. The pass is skipped while the pool has waiting
clients (`connections_busy`). On a timeout or any other error the search keeps its
all-terms hits, logs a count-only warning (plus the SQLSTATE for a failure), and
reports the pass as `timed_out` or `failed`. The port returns
`{ matches, someTermsPass }`: `skipped` with its reason, `ran`, `timed_out`, or
`failed`, with its duration.

The all-terms statement runs in a transaction of its own under
`lexicalAllTermsTimeoutMs`, the same transaction-local `statement_timeout`. It
ranks every chunk holding the terms before `LIMIT`, so a word on most of a large
workspace's chunks costs in proportion to the workspace. On a timeout it logs a
count-only warning and fails the search; `candidateRetrievalStage.ts` then records
`lexical` in `degradedRetrievalChannels` and the turn goes on with its semantic
matches.

Every lexical hit carries `lexicalTermCoverage`: `all_terms` or `some_terms` (a hit
without the field holds every term). A some-terms row is `all_terms` only when the
query was not cut, every term matched something, and the chunk holds each term by
its own text; a chunk found through a join is `some_terms`. A some-terms hit's
`similarity` is the share of term weight it holds. A relaxation's hits (`Planet`
beside `Planet plan`) are `some_terms` of the phrase, scored by the share of its
terms they hold, unless a heading of the chunk names the item: the heading's words
before its first separator (a dash, colon, bar, or opening bracket), numbers aside,
hold every term of the alternative and no word outside the phrase
(`domain/lexicalRelaxation.ts`, applied per branch in `candidateRetrievalStage.ts`
with the chunk's headings as written, from `deriveChunkHeadings`). Each heading is
judged alone: a fixed-window chunk holds only the headings inside its window, and
telling whether a parent heading names another kind of thing takes meaning that
word comparison lacks in every language. A chunk without a heading (most PDF text,
a chunk starting partway through a section) holds part matches only. A relaxation
is no branch of its own for the sense clarification gate in
`retrievalSenseClarification.ts`.
Consumers that read a lexical hit as "the chunk holds what was asked for" check the
coverage:

- `fuseCandidateRanks` lets a some-terms hit contribute only as the secondary
  source, and `compareLexicalEvidence` ranks it after every all-terms hit. It lifts
  a candidate semantic search also found; on its own it ranks below every semantic
  candidate, so it reaches the answer pool only when semantic search returned fewer
  candidates than the pool holds.
- `hasUsefulCandidateEvidence` never counts it as lexical evidence.
- `senseGroupingService.ts` leaves a document that only a some-terms hit reached out
  of its groups (`holdsPrimaryEvidence`). It carries no semantic score to be judged
  on, so it would tie the document the question matches and turn into a "which one
  do you mean?" for a single-reading question.
- `candidatePreparationStage.ts` treats a filtered set holding only some-terms
  hits as empty for trigger backoff, drops them on a turn where nothing else was
  found (`holdsPrimaryEvidence`), and passes them over for a `lexicalBias:
  "preferred"` shape.
- The lexical trace stage reports `someTermsPass`, `someTermsPassSkipReason`,
  `someTermsPassDurationMs`, and `someTermsCandidateCount`; the candidate retrieval
  span reports `retrieval.candidates.lexical.some_terms.count`,
  `retrieval.lexical.some_terms_pass.{ran,timed_out,failed,connections_busy}.count`,
  and `retrieval.lexical.some_terms_pass.max_duration_ms`.

## Stage Timings

`candidateRetrievalStage.ts` issues the lexical searches before it awaits the query
embedding, then joins both channels per branch. Semantic and lexical work therefore
overlap, and each is timed around its own promises:
`semanticRetrievalStartedAtMs`, `semanticRetrievalDurationMs`,
`lexicalRetrievalStartedAtMs`, and `lexicalRetrievalDurationMs` ride the stage result
alongside `activeEmbeddingDurationMs`.

Read the two spans as concurrent. They start at different times, and their durations
can sum to more than the retrieval stage that contains them. A channel that issues no
work reports a duration of `0`.

`retrievalDiagnosticsStage.ts` forwards the durations to
`retrievalExecutionTelemetryService.ts` as telemetry metrics, and
`retrievalPipelineActivityTraceBuilder.ts` reads all four values off the stage result
to time the `semantic_*` and `lexical` activity trace stages.

## Tests

Focused starting points:

- `cd backend && pnpm test -- tests/unit/retrieval-pipeline-stages.test.ts`
- `cd backend && pnpm test -- tests/unit/retrieval-shape-resolver.test.ts`
- `cd backend && pnpm test -- tests/unit/hybrid-retrieval-search.test.ts`
- `cd backend && pnpm exec vitest run tests/unit/retrieval/candidateScoring.test.ts`
  for the fusion gate, the evidence gate, and rank fusion arithmetic.
- `cd backend && pnpm exec vitest run tests/unit/retrieval/retrievalPipelineActivityTraceBuilder.test.ts`
  and `tests/unit/candidate-retrieval-branches.test.ts` for measured stage timings.
- `cd backend && pnpm run test:integration` for end-to-end retrieval behavior.
- `cd backend && pnpm exec vitest run tests/unit/retrieval/evidenceImageAttacher.test.ts`
- `cd backend && pnpm test -- tests/unit/retrieval/vectorIndexReconciler.test.ts`
  for projection drain and checkpoint callback behavior.

Use `pnpm run test:contract` when changing retrieval API response contracts.
