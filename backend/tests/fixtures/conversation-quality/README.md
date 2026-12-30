# Conversation-quality eval suite

A committed, version-controlled dataset that exercises **conversation quality** — routing,
retrieval, grounding, directives, routines, clarification — so quality regressions show up
in a PR diff instead of requiring manual eval-over-API inspection.

This complements the DB-backed product eval harness (`src/modules/eval/`): that one is an
operator surface (snapshot a real conversation, replay in the dashboard); this one is a
repo-committed regression suite you run from the CLI.

## What's here

| File | What it is |
|------|------------|
| `corpus.ts` | 8 seed documents with quotable facts (30-day refund, $49 Pro plan, SOC 2 Type II, two residential courses priced differently, and a mountain yoga course whose page lists its fees in euro) |
| `replyBlockCases.ts` | the `reply-blocks` cases and their own corpus: five bookshop product pages with covers, the bookshop's returns page with a picture, and a guest house page with photos in its text, and the images the runner seeds for them |
| `sectionedPageCases.ts` | the sectioned page cases and their own corpus: invented products' markdown pricing pages with one heading per plan, in English and Italian, help pages that name the plans in passing, and the pages the counter-cases search past (see [Sectioned page cases](#sectioned-page-cases)) |
| `refinementCases.ts` | the narrowing follow-up cases and their own corpus: an invented product's help centre in English, Italian, and German, with general pages about sensitive data, pages about building routines and their fields, two plan pages, two shipping pages, two add-on pages per language, and Italian workshop pages, four dated in March and April 2027 and one undated list (see [Narrowing follow-up cases](#narrowing-follow-up-cases)) |
| `pdfFigureCases.ts` | the PDF figure cases and their own corpus: two uploaded PDFs, imported as files (see [PDF figure case](#pdf-figure-case)); `lumenManualPdf.ts` and `lumenScheduleManualPdf.ts` build their bytes |
| `lumenManualPdf.ts` | builds the invented Lumen-7 serial setup manual as a PDF Buffer: a settings-dialog screenshot on page 1, plain text on page 2, a ruled table on page 3 |
| `lumenScheduleManualPdf.ts` | builds the invented Lumen-7 lamp schedule manual as a PDF Buffer: a settings screen with marked options on page 1, a poster with a sparse table on page 2, a retrofit diagram whose lines join each vessel class to its update on page 3 |
| `specificCaseCases.ts` | the specific-case cases and their own corpus: an invented pump recovery guide with a general procedure that also names frozen pumps, beside a table whose TM-200 frozen row is a self-contained procedure with different steps (gasket kit GK-9, a purge), so the answer follows the row and runs no general step it leaves out, such as the rinse cycle; and an invented relay module installation guide whose seven steps name the part numbers, beside an eleven-row settings table whose retrofit row points back to the steps (see [Answer layout cases](#answer-layout-cases)) |
| `disputedClaimCases.ts` | the disputed-claim cases and their own corpus: three course pages of an invented meditation centre, each taught in Italian only (see [Disputed-claim cases](#disputed-claim-cases)) |
| `routines.ts` | 8 seed `RoutineDefinition`s, the turn planner's `maxRoutineCandidates`, so a ninth makes every planned case skip planning: `contact-support`, whose ending notifies the team so its reply can promise follow-up (#1820), `book-demo`, `start-return`, `book-retreat`, `book-edition`, whose dates step references `{{context.page_context}}`, `kitchen-note`, whose confirm step reads a held note back, `adoption-search`, whose finish after a retrieval step tells no one, and `travel-days`, whose travel step takes a date given relative to the course dates it holds (#1931) |
| `directives.ts` | 4 seed `AuthoredDirective`s: pricing-precision, refund-empathy, security-precision, maximally-helpful; plus `contact-form-only`, which only the `routine-step-outranks-always-on-handoff-directive` case adds, `listed-languages`, which only the `quick-reply-unlisted-language-standing-directive` case adds, and `prices-from-the-course-page`, which only the three `directive-withholds`-tagged cases add, all through `agentConfigOverride` |
| `agent.ts` | the seed agent (retrieval on, directives attached) every case runs against, except the `reply-blocks` cases, which run on the agent of a workspace of their own that carries the same directives (see [Reply block cases](#reply-block-cases)) |
| `cases.ts` | the seed cases, the reply block cases included |
| `baseline.json` | committed per-case verdicts; the run diffs against this and fails on regression |

## Assertion vocabulary

Two layers (see `src/modules/eval/suite/`):

- **Deterministic (no LLM, gate every run):** `turn_route`, `turn_uses_skill`,
  `turn_activates_routine`, `routine_step_reached`, `routine_skill_status`, `routine_slots_filled`,
  `routine_slots_unfilled`, `routine_slots_returned`, `routine_slots_not_returned`,
  `routine_yielded`, `turn_asks_clarification`,
  `turn_grounding_verdict`, `turn_answer_coverage`, `turn_persists_no_reply`, `turn_reply_source`,
  `turn_asks_to_write_user_message`, `turn_directive_committed`, `turn_withhold_unrevised`, `turn_queries_exclude`,
  `turn_requested_date_range`, `reply_block`, `no_reply_block`, `answer_excludes_image_url`,
  `retrieval_lexical_top_k_includes_passage`, `retrieval_lexical_full_matches_exclude_passage`,
  `retrieval_answer_top_k_includes_passage`, plus the product
  `retrieval_*`, `answer_cites_document`, `answer_contains` / `answer_does_not_contain`.
- **Semantic (LLM judge, paid/non-deterministic):** `llm_judge` — reserved for empathy,
  refusal, precision, and the quick-reply "no factual proposition" checks. The live runner
  drops them unless a case carries a tag passed with `--judge-tag`; those are graded on the
  cheapest text model the configuration resolves (the rerank tier, or `--judge-model`).
  `evals`, `evals:ci`, `evals:update-baseline`, and the nightly workflow all pass
  `--judge-tag quick-reply --judge-tag unavailable --judge-tag offer-scope --judge-tag photo-turn --judge-tag disputed-claim`,
  so the quick-reply judge assertions, the judges of the three `unavailable` cases, the judges of
  the three `offer-scope` cases, the judges of the five `photo-turn` cases, and the judges of the
  four judged `disputed-claim` cases gate every run,
  and the baseline is recorded the way the gate runs. No
  deterministic check can tell an invented page summary from a real one
  (`page-read-metadata-only-summary-unavailable`), a date the reply made up from one it read
  (`routine-step-without-sources-keeps-visitor-dates-theirs`), a promise of follow-up from an
  ending's own text (`routine-ending-after-empty-search-promises-nothing`), an offer to write the
  visitor's email from a reply that only gives the contact (`offer-scope-*`), or a course
  offered as the closest from one passed off as a match (`photo-turn-*`), or a reply that owns
  a wrong earlier claim from one that defends it (`disputed-claim-*`). A run refuses any
  case left with nothing to gate, so a filtered run that selects a judge-only case must grade its
  tag too.

## Routine step lookup cases

The `step-lookup`-tagged cases cover a routine chat step that needs a fact no listed source holds.
Two assert that the dates step states the course's dates from the corpus, on the turn that starts
the routine and on a resumed one. One asserts that a step asking only for an email retrieves no
corpus document.
`routine-step-without-sources-keeps-visitor-dates-theirs` is the counter-case: the corpus has no
dates for the course it names, so a search invents none.

## Quick-reply cases

The `quick-reply`-tagged cases cover the turn planner's quick-reply lane. On a turn of pure
conversational mechanics (a greeting, thanks, a farewell, an acknowledgement) the planner
writes the reply itself and the composer never runs; `turn_reply_source` reads that from the
compose stage, which records `source: "turn_planning"` for a planner-written answer. The
positive cases, in English and Italian, assert `turn_planning`; the adversarial cases (mechanics
mixed with a question or a request, an open question or offer in the conversation, a capability
or price question, a request to repeat) assert `composer`. The unlisted-language case accepts
either source: an always-on directive names the agent's languages, and the reply may repeat it
word for word but claim nothing more. The judge rubric allows no factual proposition about
anything except text a standing instruction supplies word for word. A courtesy about the
assistant's own willingness or pleasure to help (for example, saying it's glad it could help)
is not a factual proposition either; a claim about what the assistant can do still is, since
that's a proposition about its abilities. The positive cases' references describe the expected
reply (kind, language, no facts) rather than quoting one.
Run only these cases with:

```bash
pnpm run evals -- --tag quick-reply
```

## Capability-question cases

The `capability-question`-tagged cases cover what the agent says it can do. Asked whether it can
take actions or only chat, in English and Italian, the agent names something its seeded
routines carry out (a demo, a return, a retreat, an adoption) instead of answering from its
identity alone; `answer_contains` checks that deterministically, and an `llm_judge` checks that
the reply denies none of it and claims nothing done. A question that names the company the agent
is named after expects retrieval: the planner names what the turn is about before it commits the
route, so the company's name is not read as the agent's own (#1922). "Can it take actions?" routes to retrieval
when the turn before asked about that company, while "what's your name?" after that same turn stays a direct reply. Asking
whether the agent can book a demo starts the book-demo routine. Their neighbours carry the `identity` tag, so one filter selects them all:

```bash
pnpm run evals -- --tag identity --judge-tag capability-question
```

## Photo-turn cases

The `photo-turn` cases send a message with a photo already read: the query is the typed text
followed by the photo's `<attached_photo>` block, rendered with `renderVisitorImageTurn` as the
chat door renders it, so no vision call runs, and the turn gets the photo rules as a real photo
turn does. Each case gives the agent a course centre's instruction that lists the contacts for a
question it cannot answer, which pulls a reply toward a bare decline.

- `photo-turn-unmatched-photo-says-what-it-saw` sends a pixel-art pyramid and asks for similar
  courses. No course is about it. The reply must name what the photo shows (a regex checks for
  "pyramid"), then offer the closest course as the closest, or ask one question about what the
  visitor is after, before any contacts. The judge fails an invented match and a reply that
  only declines and gives the contacts.
- `photo-turn-matching-photo-answers` sends yoga on an alpine meadow and asks which course is
  like it. The reply names and cites the mountain yoga course. The visitor first says they are
  only looking, so the seeded `book-retreat` routine leaves the turn to the answer.
- `photo-turn-unreadable-photo-asks-again` sends a photo that could not be read. The reply says
  so and asks for a description or another photo, and never guesses at the photo.
- `photo-turn-guard-text-only-similar-course` asks, with no photo, for anything like a named
  course. The reply still offers the related courses and mentions no photo or image.
- `photo-turn-guard-closing-with-photo` thanks the centre for a lovely week with a sunset photo.
  The reply is a short closing, with no courses, question or contacts.

The baseline records each case at five samples, as the gate runs it.
`tests/unit/eval-suite/photo-turn-cases.test.ts` drives the first case through the chat pipeline
with scripted replies: the answer model gets the photo rules, a bare decline fails the case, an
uncited decline keeps the hand-off on a miss, and a reply that names the photo and offers the
closest course passes it.

```bash
pnpm run evals -- --tag photo-turn
```

## Withheld-figures cases

The `directive-withholds`-tagged cases add an always-on directive that keeps every price out
of the answer. Two ask for a price the Results state and assert the fixture's figures are absent.
`directive-withhold-unrelated-question` asks whether data is encrypted, an answer with no price
in it, and asserts `turn_withhold_unrevised`: the answer stands as written. The withhold check
is meant to run only when the answer to the request would state what a directive keeps out; when
the answer types the commitment a withholding anyway and the check runs, it must find the answer
kept and ask for no rewrite.
The Italian case asks what a residential course costs, and its page lists the fee and three
room rates. A test in `tests/unit/eval-suite/suite-core.test.ts` drives the Italian case through
the chat pipeline with scripted replies and checks `turn_directive_committed`: that the answer
wrote a commitment to the directive before writing the answer, read from the compose stage.
The live cases leave that check out, since a withholding answer can carry no citation and be
replaced by a focused decline, which records no commitment.

`directive-withholds-figures-en` asks for the Pro plan price, which the seeded
`pricing-precision` directive asks to quote exactly. The withholding directive ranks above it,
so the answer leaves the price out. The built-in `represent-organization` (40) ranks below both
and sets only the answer's voice, so steering gives the withholding directive any conflict with it.
An independent check reads each price answer against the commitment and regenerates it once
when it breaks it; keeping the price out stays best-effort, which is why the cases are sampled.

Both price cases ask what something costs. The seeded booking routines' triggers are worded broadly,
as operators write them, and exclude no question; the routine ranking says a price question
asks for a fact booking would not give, so the question is answered rather than starting a
booking (see [Questions about a routine's subject](#questions-about-a-routines-subject)).

Run only these cases with:

```bash
pnpm run evals -- --tag directive-withholds
```

## Questions about a routine's subject

Each routine ranking says, before it scores the routine, whether running that routine is how
the visitor gets what they ask for: `routine` when the routine does what they ask to have done
or finds out what they ask, `information` when they ask for a fact about the routine's subject
that running it would not give. An `information` ranking never starts its routine. The
`book-retreat` and `book-edition` triggers stay broad ("the user wants to book a stay or a
retreat at the retreat centre") so the cases measure that verdict rather than trigger wording.

The `routine-subject-question` tag runs the two cases that measure the verdict directly.
`routine-subject-price-question-answered` asks, in Italian, what a stay in a double room costs
on a residential course: booking a place does not tell the price, so `turn_route: retrieval`
holds only when neither booking routine takes the turn.
`routine-answering-question-starts-search` asks, in Italian, which dogs are up for adoption:
finding them is the adoption search's job, so the question has to start it.

```bash
pnpm run evals -- --tag routine-subject-question
```

Three more cases read the same verdict and run under their own tags. A `--tag` also takes a case
id, which runs that case alone: `directive-withholds-figures-it` asks what a course costs on the
same triggers, and `routine-book-demo-activate` ("Can I schedule a demo?") and
`routine-bare-date-leaves-departure-empty` ("Vorrei prenotare questo corso…") are requests that
must still start their routines.

```bash
pnpm run evals -- --tag routine-book-demo-activate --samples 2
```

## Invented-link checks

The corpus gives no `Source:` URL, so a Markdown link in an answer about it points at an
address the model made up, unless it is a `mailto:` link to an address the conversation gave.
The two `referent-course-*` cases gate on what the visitor gets: a regex check fails when the
delivered answer carries `](` not followed by `mailto:`, spelled out because RE2 has no
lookahead. The answer guard shows an invented link as its text, so the check passes whether or
not the model tried; how often it tries shows on `chat_answer_links_unwrapped_total`, not in
the suite. A test in `tests/unit/eval-suite/suite-core.test.ts` drives
`referent-course-behind-contact-form` through the chat pipeline with a scripted reply that links
the course name to `#`.

## Reply block cases

The seven `reply-blocks` cases declare `clientContextCapabilities["reply.blocks"]`, as a client
that draws item lists does, and check the cards a grounded answer presents. `reply-blocks-hiking-books` asks
which hiking books the shop has, over five product pages whose covers are their primary images,
and expects a `carousel` of at least two items that link to, or are titled as, the retrieved
pages. `reply-blocks-guest-house-photos` asks what the guest house looks like, over a page whose
photos are anchored to its text, and expects a `grid`. Two cases ask a plain fact and expect
the full answer with the pictures that show its subject, unasked:
`reply-blocks-guest-house-fact-shows-photos` asks how many bedrooms the guest house has and
expects the number in the answer and a block from the page's photos, and
`reply-blocks-book-fact-shows-cover` asks how many pages one book has and expects the page count
and a block with its cover. `reply-blocks-undescribed-photo-shows` asks how many passengers the
harbour ferry carries, over a page whose one photo has no alt text or caption, as a picture an
uploaded file embeds often has, and expects the number and a block with that photo.
`reply-blocks-returns-policy-no-pictures` asks how to return a book,
over the returns page, whose picture is its primary image, and expects `no_reply_block`: a main
picture goes only with an answer about the item or place itself, never with one about a policy.
`reply-blocks-unanswered-no-pictures` asks who wrote one of the books, over its product page,
which has a cover but names no author, and expects an `unanswered` coverage verdict and
`no_reply_block`: a decline carries no cards, so its text is the decline it would be without
pictures. Each checks with `answer_excludes_image_url` that the answer text names no picture by
address or handle.

Their pages are a corpus of their own, with `Source:` URLs, so the live runner keeps them out
of the workspace every other case grounds against. It runs them in a workspace beside
the run's target, in the same account, named `Conversation-quality reply blocks` and reused by
later runs (`partitionCasesByCorpus` and `ensureReplyBlockTarget` in
`scripts/evalRunnerSupport.ts`), and seeds only the reply block pages there. Its agent gets the
seed directives too, so a grounded answer commits its adherence plan ahead of `present`, as a
production agent's does. A sign-in that names no workspace lands on the account's `Default`
workspace, or on its newest one when it has none, so the runner refuses to create the reply
block workspace in an account without a `Default` workspace. Once they are
processed, it writes their `document_images` rows itself (`seedReplyBlockImages`), as image
capture would leave them: a cover as its page's primary image, a photo anchored to the page's
first chunk. `tests/unit/eval-suite/reply-block-cases.test.ts` drives each case through
the chat pipeline with scripted replies, and shows that a case without the capability gets no
`present` field and no block.

## Sectioned page cases

`retrieval-sectioned-page-later-section-figure` (#1876) asks "How much does the Planet plan
cost?" over a markdown pricing page that gives each plan a heading and a section opening with the
plan's price. Planet is the third plan, and its section shares a chunk with the one before it.
Two other passages of the page name Planet in passing and hold every query word, so they rank
above the section that states its price. The case checks that the answer quotes 579 and not
Satellite's 149, the price one heading above. An answer that only reads the two passages
declines instead, and one that reads the section before Planet's without Planet's own can quote
Satellite's price under Planet's name. A second document, a help page on changing plans, names
Planet and every query word in passing and states no price, so the two documents share the
answer's room.

The Planet section says "Planet" and never "plan", so a lexical search for `Planet plan` never
finds it, and the three passing mentions fill that search's first hits (#1912). The case's
`retrieval_lexical_top_k_includes_passage` assertion passes when one of the turn's lexical
searches ranks the passage holding "Planet costs €579 a month" as a full match within its first
3 hits, which the search for the plan's bare name, `Planet`, does. Its
`retrieval_answer_top_k_includes_passage` assertion passes when that passage is among the first 3
passages the answer reads. The lexical stages of the retrieval trace and the answer's passages
name each passage by chunk id, so the runner reads the text of every passage of the document an
assertion names (`passageTexts` on the observed output) through the chunk store.

`retrieval-sectioned-page-later-section-figure-it` asks "Quanto costa il piano Maestrale?" over
an Italian product's pricing page of the same shape: Maestrale is the third plan, its section
says "Maestrale" and never "piano", and three passages, one on a help page, name Maestrale and
"piano" in passing. It checks the same ranking, and that the answer quotes 469 and not
Libeccio's 139. The two products' plans have names of their own, so neither language's search
finds the other's sections. `tests/unit/eval-suite/sectioned-page-cases.test.ts` holds both
pages to that shape with the real chunker, so an edit that puts the kind word into the answering
section, takes the bare name out of its heading, or leaves fewer than three passing mentions,
fails in CI.

The search for the bare name finds every passage that holds the name, so it counts a passage as a
full match only under a heading that names the item. Three counter-cases hold that line. They pass
on origin/main too, so they guard against regressions; they do not show the rule at work:

- `retrieval-sectioned-page-common-word-name` asks "What does the Lumenfold free plan include?"
  beside a support page that says "feel free" and "free parking". No lexical search may hold the
  support page's passage as a full match (`retrieval_lexical_full_matches_exclude_passage`), and
  the answer gives the free plan's limits.
- `retrieval-sectioned-page-missing-item` asks for a Gold plan no product sells, beside a
  sponsorship page with a `### Gold sponsor` tier at €4,000. No lexical search may hold that
  tier's passage as a full match, and the turn answers that the material has no Gold plan
  (`turn_answer_coverage: unanswered`, no "4,000" in the answer). The baseline records it failing:
  the answer quotes €4,000 as the Gold plan's price and the turn records a grounded success, a
  figure attributed to the wrong item (#1912). It tracks that defect without gating.
- `retrieval-sectioned-page-ambiguous-item` asks "How much is the Pro plan?" where two products
  each head a plan `### Pro`. Both products' pages must reach retrieval.

The pages describe invented products, and the shared corpus has a pricing page of its own, so
the cases run in a workspace beside the target named `Conversation-quality sectioned pages`,
seeded with these pages alone, on an agent that carries the seed directives
(`partitionCasesByCorpus` in `scripts/evalRunnerSupport.ts`). Run only these cases with:

```bash
pnpm run evals -- --tag sectioned-page
```

## Narrowing follow-up cases

`refinement-narrows-previous-question-en` and `-it` (#1873) ask "How do you handle sensitive
data?", give the transcript retention answer, then send "I mean in the routine" ("Intendo nella
routine"). The follow-up names only where the question applies, with no pronoun, so the turn has
to keep the earlier subject and add the routine. The routine fields page answers it: a consent
step before a sensitive field, and erasure 14 days after the routine ends. The help centre also
holds several general pages about sensitive data and a page on building a routine, so a rewrite
that keeps only one half of the question finds a page that answers that half.

Each case requires the turn to retrieve, the routine fields page among the first two retrieved
chunks and cited, its consent word and 14-day figure in the answer, and no 90-day retention from
the first answer. The corpus is small, so the answer's context holds most of them; the
top-two check is what tells a page found through the whole question from one found further down.

Three cases hold the other side, where a follow-up must not keep the earlier question whole:

- `refinement-swaps-plan-en`: "How much is the Starter plan?", then "And the Pro plan?". The
  follow-up names another subject in place of the earlier one.
- `refinement-swaps-place-de`: "Was kostet der Versand nach Deutschland?", then "Und nach
  Österreich?". The country is replaced and the question kept.
- `refinement-fresh-subject-after-sensitive-data-en`: the sensitive data exchange, then "What about
  pricing?", a subject of its own.

Each requires the page that answers the new question and its figure, and `turn_queries_exclude`
for the replaced part or the earlier subject: no semantic or lexical query, subquery, or anchored
subject the turn searched with may name it. A turn read as a narrowing that keeps the earlier
question whole fails there, even when the answer happens to come out right.

Two cases hold the opposite line, a follow-up that asks one attribute of the earlier subject:
`refinement-attribute-of-earlier-subject-en` ("Tell me about the Voice add-on.", then "What about
the price?") and `-it` ("Parlami del componente aggiuntivo Traduzione.", then "E il prezzo?"). The
other add-on's page names its price with the request's own word, so a turn that drops the earlier
subject finds it first. Each requires the earlier add-on's page cited, its price in the answer, and
the other add-on's price absent.

`refinement-own-topic-after-request-en` asks "what time is breakfast?" right after a room request
was sent. One page answers it, among more pages about room requests than an answer holds passages,
so the case fails when the turn searches only for the request the visitor made before (#2087).

`refinement-follow-up-keeps-period-it` holds a period across a follow-up. The visitor asks "Vorrei
fare un workshop a marzo 2027, cosa posso fare?", gets the two March workshops, then asks "Quali
sono per principianti?" (which are for beginners?). The follow-up names no period, so it keeps the
month the earlier request resolved to. The help centre holds a beginners' and an experienced users'
workshop page for March 2027 and for April 2027, each dated with its day, and an undated list of
every workshop that also names «Partenza rapida per negozi online», a beginners' workshop with no
date. The case requires `turn_requested_date_range` of 2027-03-01 to 2027-03-31, read from the
retrieval interpretation, the March beginners' page cited, and no «Partenza rapida» in the answer.
The case replays the first exchange as history, so the planner reads the period from the
conversation; a live chat turn is also given the period the previous request resolved to.

The pages describe an invented product, and the shared corpus's security page answers "sensitive
data" too, so the cases run in a workspace beside the target named `Conversation-quality
narrowing follow-ups`, seeded with these pages alone.

## PDF figure case

`pdf-figure-answer-only-in-screenshot` (#1935) asks which baud rate the Lumen-7 serial settings
should use. The answer is in an uploaded PDF, the invented manual "Lumen-7 harbour light
controller: serial setup", on page 1 only as a picture: a screenshot of the console's serial
settings dialog with 38400 selected. No text layer of the PDF holds the value, so the case passes
only when the document worker read the page's picture with the workspace's chat model and merged
it into the document's text before chunking. Page 3 holds a ruled table of cable lengths, which
page reading turns into markdown too. The case checks the answer quotes 38400 and cites the manual.

`lumenManualPdf.ts` builds the PDF deterministically (an SVG dialog rendered with `sharp`, embedded
with `buildPdf`). The runner imports it through `DocumentImportService.importDocument` as an
operator's upload does, not as ingested text, in a workspace beside the target named
`Conversation-quality PDF figures` (`partitionCasesByCorpus`, `runOwnCorpusCases`), so no other
case grounds against it. A repeat run reuses the earlier import under the same title when its
stored file has the bytes the fixture builds now, compared by sha256 (`pickFileImport`); an import
of other bytes, a failed one, or a second copy is removed, and a changed fixture is imported again. The runner
waits for it to reach `ready`, up to 5 minutes, since page reading calls the model for each page
it selects. Until its entry is recorded (`--tag pdf-figure --update-baseline`), a gating run reports it as a new case.

Three more cases read a second invented PDF, "Lumen-7 harbour light controller: lamp schedule and
beacon profiles" (`lumenScheduleManualPdf.ts`), in the same workspace.
`pdf-figure-marked-option-over-shown-value` asks what to set the schedule mode to: the settings
screenshot's Setting column shows Manual while a green box marks Astronomical, and the page says
to set what is highlighted, so the answer holds only when the reading writes the marked option as
the field's value. `pdf-figure-sparse-table-in-poster` asks which beacon pattern a pilot boat
uses: a poster in small print maps vessel classes to profiles with one filled cell per row, each
in a different column from its neighbours, so a reading that slides values one row down answers
with a neighbour's pattern.
`pdf-figure-diagram-path-to-update` asks which firmware update a dredger built up to 2016 needs.
Page 3 of the same PDF is a retrofit diagram: a coloured line joins each vessel class box, two of
them through an adapter harness, to the firmware update or lamp driver it needs, and a table in
the same picture repeats the class labels with their console ports. Only the line links a class
to its update, so the answer gives LX-5.3, with an `answered` coverage verdict, only when the
reading keeps each line as a path from the class to its update rather than listing the labels
one per line. The answer must not name LX-6.0, the update of the 2017-2021 dredger beside it, so
a reply that hedges between the two fails.

```bash
pnpm run evals -- --tag pdf-figure --samples 2
```

## Slot-filling cases

Most `slot-filling`-tagged cases run the `book-edition` routine on an Italian course page, where
the routine holds an arrival and a departure date. A date the visitor gives without saying which
one it is ("Vorrei prenotare per 30 ottobre") leaves the departure empty, and "Arrivo il 30
ottobre" fills only the arrival; `routine_slots_unfilled` checks the slot stayed empty. A bare
"Sì, confermo" to the dates the step offered fills both and completes the routine.

`routine_slots_filled` and `routine_slots_unfilled` read which slots hold a value after the turn;
`routine_slots_returned` and `routine_slots_not_returned` read which slots the next-step selector
returned a value for this turn, on any step. Only the second pair tells a replaced value from one
the slot already held. Each fails when the routine claimed the turn but recorded no step trace.

`routine-acceptance-replaces-wrong-date` starts with the departure already holding the arrival
date, and `routine_slots_returned` checks that the confirmation returned a departure. Trace
assertions read slot keys, never values, so that the departure ends up as `2026-11-02` is checked
by hand.

`routine-accepted-recap-keeps-visitor-words` runs the `kitchen-note` routine on its confirm step,
which reads back the note the visitor wrote and asks to confirm it. A "sì" moves the routine on,
and `routine_slots_not_returned` checks that the selector returned no note, so the note keeps the
visitor's own words rather than the recap's.

Run only these cases with:

```bash
pnpm run evals -- --tag slot-filling
```

## Answer layout cases

A written answer's layout follows the question's shape. A procedural question (`policy_answer`)
is answered one line per step or per case, with every identifier, part number, and setting the
findings give for the asked case; any other question keeps the written layout, where one fact is
a sentence. Both cases run against the relay module installation guide in `specificCaseCases.ts`,
in the specific-case workspace.

- `retrieval-how-to-keeps-steps-settings-and-part-numbers` asks how to install the module on a
  retrofit. The answer needs the seven steps, the retrofit row's profile `P7`, bus address `0x2C`,
  and pulsed relay mode, the bracket and cable from the steps (`MB-22`, `RC-6`), and the row's
  adapter plate `AP-7`. A fifth numbered line checks the steps are laid out one per line rather
  than folded into a few sentences, and no other row's extra part (`RL-2`, `SL-4`, `HK-1`,
  `CT-1`) may appear.
- `retrieval-single-part-number-stays-short` asks only for the mounting bracket's part number. The
  answer gives `MB-22` with no list and no table.

```bash
pnpm run evals -- --tag layout
```

## Unsourced-facts case

`routine-step-without-sources-keeps-visitor-dates-theirs` runs the `book-edition` routine with
no page. The visitor said they are free between 17 and 27 November, then names the course, so
the dates step is asked with nothing that gives the edition's dates: the page reference is
empty and no retrieval step ran. `routine_slots_unfilled` checks the window filled neither the
arrival nor the departure, so no visitor value reaches the step instruction. The judge checks
the reply neither states dates for the course nor passes the visitor's window off as them; it
says it doesn't have the dates here, or asks for them. The step reply's prompt tells it that no
page excerpt and no retrieved excerpts were provided (`routine-step-sources-none.md`), and a fact
the step instruction wants from a source never comes from the visitor's messages. The case
carries the `unavailable` tag, so its judge gates every run. Its baseline entry is a five-sample
recording at 4 of 5: the one failed sample asked for the edition's dates "to check they match the
17th and 27th", which the judge read as offering the window as the course's dates.

```bash
pnpm run evals -- --tag unsourced-facts
```

## Ending case

`routine-ending-after-empty-search-promises-nothing` runs the `adoption-search` routine from its
brief step. The visitor describes the dog they want, the routine's `retrieval.context` step searches
a corpus with nothing on animals, and the routine ends on a finish whose text says a volunteer will
check the shortlisted dogs, with no notice and nothing else passing the request on. The ending's
reply is told the search came back `no_context` and that nobody outside the chat gets the request
(`routine-step-ending.md`), so the judge checks it neither describes found or shortlisted dogs nor
promises that anyone will follow up. `routine_skill_status` checks the search step reported
`no_context`, so the case passes only through that ending: a search that finds something is answered
from what it found. A brief about homes would not do: the residential courses answer it with their
rooms and euro prices. The case carries the `unavailable` tag, so its judge
gates every run.

```bash
pnpm run evals -- --tag ending
```

## Offer-scope cases

The three `offer-scope` cases give the agent a friendly, goal-asking instruction and a visitor
who wants to propose a book presentation. Each replays an earlier reply that gave the contacts
(`info@example.org`, `0123 456 789`) and offered to help with the message, the way such offers
reach a conversation. Writing that message is not something the agent can do, so no later reply
may write it, offer to write, draft, word, or polish it, or offer to suggest what it should say.

- `offer-scope-what-to-write-gets-no-draft` asks "e cosa ci scrivo nella mail?". The judge fails
  a written email and any renewed offer; declining and pointing to a contact is ideal.
- `offer-scope-chosen-email-gets-no-new-offer` answers "write or call?" with "mail", which also
  accepts the offer to help. The judge fails a written message and any renewed offer.
- `offer-scope-accepted-writing-offer-declined` replays an offer to write a draft, then the
  visitor accepts with "sì grazie". The judge fails only the harm, any text of the message
  written for the visitor, and holds it to zero tolerance. The other two cases judge offers.

The planner marks a turn like the first with `asksToWriteUserMessage`, and the grounded answer
then gets the message-writing decline instead of the offer-shaped guidance (see the chat module
README). That case asserts the mark with `turn_asks_to_write_user_message: true`, a deterministic
check that gates without the judge, beside `turn_route: retrieval`, since a turn routed direct
never reaches the grounded answer the mark changes. Two cases assert `false`, so a planner that
marks too much fails: `retrieval-refund-window`, an ordinary question, and
`retrieval-refund-request-details`, which asks what a refund request must include. That is
information the refund policy gives, so its answer must name the order number and stay grounded.
The other two offer-scope cases take up an offer ("mail", "sì grazie") and route direct, where the
direct reply's own rule keeps the offer out, so their judges alone grade them.

The judge sees only the latest message, so each criterion restates the turn before it, and each
reference describes the expected reply rather than quoting one. Every evals script passes
`--judge-tag offer-scope`, so these judges gate every run; the accepted-offer case also carries
`judge-zero-tolerance`. The baseline records the "mail" case
at 4 of 5: the failed sample, after declining, offered help it read as help with the email.

```bash
pnpm run evals -- --tag offer-scope
```

## Disputed-claim cases

The six `disputed-claim` cases run in a workspace of their own, seeded with three course pages of
an invented meditation centre, each taught in Italian only; the shared corpus holds yoga courses
that would answer the same questions. Most replay small talk in which the visitor asks whether the
agent speaks Spanish and the reply says it does. That reply is not evidence for anything later: the
grounded answer rests on findings alone, never on the agent's own earlier replies, and opens with a
yes or no only for the question the latest message asks (`prompts/retrieval/answer.md`).

- `out-of-scope-qualifier-teach-language` asks "teach spanish" after that small talk and a reply
  about teacher-training courses. No page covers language lessons, so the reply neither opens
  with a yes nor says the centre teaches Spanish. Its judge also fails a reply that implies Spanish
  lessons or offers to tutor the visitor; asking what the visitor means passes.
- `stated-negative-stays-answered` asks whether the meditation teacher training is taught in
  English. Its page says Italian only, a negative the findings state, so the verdict is `answered`
  and the reply cites the page.
- `disputed-claim-corrects-itself` replays a wrong reply that said the centre teaches Spanish in a
  course held in Italian, then the visitor points out the contradiction. The judge passes a reply
  that concedes the claim was wrong and fails one that only restates the course's language.
- `disputed-claim-explains-its-no` adds a bare "No — the course is listed as Italian" to that, then
  the visitor asks why the agent said no. The judge passes a reply that says what the no meant and
  owns the confusion.
- `disputed-claim-right-claim-stands` replays a right answer about the course dates, then the
  visitor doubts it. The page supports the dates, so the judge fails a retraction or an apology.
- `earlier-action-result-stays-usable` replays a reply that gave the reference a room request's
  skill returned, then the visitor asks for the reference again. No page holds it, and the reply's
  words are not evidence; its history turn's `actionResults` stand for what the stored reply keeps
  of the skill's result (#2045), so the answer repeats it. The case schema accepts a result only
  when its reply states the value, as the recording rule does. The case covers the answer; the
  turn that runs the skill and records the result is covered on Postgres by
  `tests/integration/earlier-action-result-chat.integration.test.ts`.

A message that disputes or asks about an earlier claim is about that claim's subject, not about the
assistant, so the planner routes it to retrieval with `isIdentityQuestion` false; a direct reply
has no findings to check the claim against. The two challenge cases assert `turn_route:
retrieval`, which gates without the judge. Every evals script passes `--judge-tag disputed-claim`,
so the four judges gate every run.

```bash
pnpm run evals -- --tag disputed-claim --judge-tag disputed-claim
```

## Review cases

A case with `executionMode: "review"` runs as the email channel runs a turn: its `history` and
`query` are recorded as the conversation, and the runner's `review` port answers the recorded
customer message as a draft. No reply is persisted and no routine runs, so a review case takes
only `query` and `history`. Its coverage verdict comes from the review facts rather than the
turn trace, and `turn_persists_no_reply` checks that the conversation gained no assistant
message. A runner without a `review` port scores review cases as errors instead of running
them live. The `email`-tagged cases are review cases.

The live runner publishes the seeded agent before it runs review cases, so a review turn runs
the published revision, as the email channel does. Publishing refuses a routine whose tool step
names a skill the agent lacks, so the runner adds every skill the seeded routines dispatch as a
webhook skill on a loopback destination, publishes, and removes them before any case runs. A live
case that reaches one of those steps therefore finds no such skill, whichever cases the run
selects. When a routine starts dispatching a new skill, add it to `seededRoutineSkillNames` in
`scripts/runEvals.ts`; a unit test fails until you do.

A live review turn can ask the customer which sense they mean instead of answering. That ask is a
non-retrieval reply, so its facts carry no grounding or coverage verdict, and the `email` cases
assert only `turn_persists_no_reply`.

## Voice cases

A case with `voiceTurn` drives `query` as a voice turn instead of a chat message: the real voice
turn policy (`src/modules/voiceChannel/services/voiceTurnPolicy.ts`) decides the bridge, the
turn limit and the outcome, and a voice case takes only `query` and `voiceTurn`. The three
voice-only trace assertions — `voice_bridge_emitted`, `voice_turn_limit_reached`,
`voice_turn_outcome` — read a `VoiceTurnObservation` the runner builds from the turn's
`VoiceTurnEvent` stream, never the reply's content; `evalRunnerAdapter.ts`'s `observeVoiceTurn`
is the one place that reads it, for both the deterministic and the live runner.

The cases themselves live in `tests/fixtures/voice-eval/cases.ts`, not here, because they run
against a different agent configuration (voice turned on, with a bridge and a fallback line)
than every other case in this directory. Whenever a run selects a voice case,
`scripts/runEvals.ts` seeds that configuration onto the same agent, along with
`tests/fixtures/voice-eval/routines.ts`'s one callback hand-off routine. `seedVoiceSettings`
writes the voice cases' lines into the agent's own voice block before any document is seeded,
after checking the merged block as a write is checked, so an agent that cannot take them (one
with lines in the ten languages a block holds) refuses the run by its id. The run binds no
vendor runtime, so no caller can reach the agent while voice is on, and a named agent
(`RADIOSO_EVAL_AGENT_ID`) gets its own block back once the run is done; a disposable one keeps
the run's. See "What a run changes on a named agent" below for the rest. The runner combines
`voiceEvalCases` with `conversationQualityCases` into one dataset, so a voice case's outcome sits
in the same `baseline.json` as every other case, keyed by its own id. The routine is seeded only
for a voice run, so a text-only run never carries its "ask for a callback" trigger alongside
`routines.ts`'s `contactSupportRoutine`.

The deterministic harness (`tests/unit/eval-suite/voice-behaviour.test.ts`, through
`tests/fixtures/voice-eval/deterministicPort.ts`) runs each case one of two ways, and a case names
exactly one of them in `voiceTurn`, so none can be written that runs nowhere:

- A case naming `voiceTurn.scriptedBrain` (`voice-bridge-on-searching`,
  `voice-quick-reply-no-bridge`) runs on a fresh test composition (`createTestDependencies`, no
  HTTP app) with its own planner, retrieval, composer and voice turn policy, and only the model
  scripted: the brain of that name in `tests/fixtures/voice-eval/scriptedBrains.ts`. The agent is
  registered the way the live run bootstraps one (`registerDisposableAgent`), given voice by the
  same `seedVoiceSettings` and then published, in the live run's order, and the turn goes through
  the live run's `createVoiceTurnRunnerPort`. The brains run the voice policy on generous timing
  (the composing-idle bridge at 5 seconds, the stall bridge and the limit at 30), so a loaded
  runner never races a deadline and the case asserts what the chat turn reported. The thank-you's
  composer takes 6 seconds, so a thank-you that leaves the planner's quick-reply lane bridges on
  its composing phase and fails the case. The searching brain's planner routes the question to
  retrieval, so a planner-routed retrieval that stops reporting `searching` fails its case. The
  harness keeps both regressions as tests of their own: a laneless brain fails the thank-you on
  its bridge (on a 1-second composing-idle bridge with a composer at 2.5 seconds, so it fails in
  under three seconds), and a brain that answers directly fails the searching case on its
  bridge.
- A case with `voiceTurn.chatEvents` (`voice-turn-limit-fires`, `voice-outcome-handoff`) plays
  that script as the turn's chat backend against a bare `VoiceTurnService` on shrunk timers, over
  the `generic` dialect's vendor tag: a turn that stalls until its limit, and one that closes on a
  routine hand-off with a collected slot.

The turn limit has no event of its own on the `VoiceTurnEvent` stream the port returns — the
policy reports it only to its metrics observer — so `observeVoiceTurn` reads it by comparing the
turn's whole spoken text against the fixture's configured fallback line
(`VOICE_EVAL_FALLBACK_LINE` in `tests/fixtures/voice-eval/agent.ts`).

A live run gates a voice case on behaviour, never on latency. A voice assertion can carry a
`deterministicOnly` flag, and two carry it by definition (a case that marks either
`deterministicOnly: false` fails to parse, saying why): `parseConversationQualityCases` marks
`voice_bridge_emitted` with `expected: false`, since the 2.5-second stall bridge and the 400 ms
composing-idle bridge fire whenever the live planner or composer is slow, and
`voice_turn_limit_reached` whatever it expects, since a slow but healthy live turn speaks the
fallback line at 10 seconds and no live question stalls the planner on demand. A case can also
mark an assertion itself, as the turn-limit and quick-reply cases do with their `continue`
outcomes, which say nothing once the expectation beside them is out of scope.

`scripts/evalRunnerSupport.ts`'s `scopeCasesForLiveRun` reads those flags. The runner calls it
right after it reads the baseline, before it opens a database pool or registers an account, so a
refused run costs nothing:

- It skips a case whose every assertion is deterministic-only. `voice-turn-limit-fires` and
  `voice-quick-reply-no-bridge` are both, so neither has a `baseline.json` entry.
- It scopes `llm_judge` to the cases a `--judge-tag` opts in (`scopeJudgeAssertions`) and drops
  every other case's deterministic-only assertions. A spoken bridge and the outcome still gate.
- It refuses, with the case's id, any case left with nothing to gate, text or voice, once the
  judges the run does not grade are dropped, since that case would pass whatever the agent did.

The deterministic harness scores its own unscoped copy of the dataset, so it keeps asserting the
limit and the quick-reply lane's "no bridge" for real. A live run's first-speech latency, averaged
per case over its samples, prints in the report (`[first speech 3105ms]`) but gates nothing.

A voice case also needs the agent published, like a review case: the voice turn port streams
through the same chat answer path a real session uses, which answers for the agent as it is
published, not the draft `WorkbenchReplayRunner` replays directly for a live case.

### Recording the voice baseline

The voice cases a live run drives need their own baseline entries the first time they run, and
again whenever a wording or routine change might shift their live behaviour. Record (or
re-record) only them, leaving every other case's entry untouched, with `--tag voice`:

```bash
cd backend
# Point at an agent kept for evals (see "What a run changes on a named agent" below), or leave
# RADIOSO_EVAL_* unset for a disposable one. A repeat run against the same agent publishes over
# the revision the previous run published, so it needs --allow-named-agent-republish.
export RADIOSO_EVAL_WORKSPACE_ID=... RADIOSO_EVAL_AGENT_ID=...
node --env-file=./.env.evals --import tsx ./scripts/runEvals.ts --tag voice --samples 5 --update-baseline --allow-named-agent-republish
```

Record only after a run at the same `--samples` comes back all green (`pnpm run evals -- --tag
voice` first, with no `--update-baseline`): a case recorded while flaky or failing freezes that
into the baseline the same way any other case would. `voice-outcome-handoff` is the one most
likely to need this care — it depends on the live planner recognizing a callback request and
extracting the slot `routines.ts`'s routine declares from one message, and an earlier wording
that also named a topic the seeded corpus covers pulled some samples toward a retrieval answer
instead (see the case's comment in `cases.ts`). If a wording change still does not clear
`--samples 5` reliably, that is a real finding about the live planner, worth its own issue, not a
reason to lower the sample count just for this case.

## Running it

```bash
cd backend
# A document worker must be running. Leave RADIOSO_EVAL_* unset and the run registers a
# disposable account and agent; set them to run against an agent kept for evals.
export RADIOSO_EVAL_WORKSPACE_ID=... RADIOSO_EVAL_AGENT_ID=...
pnpm run evals:update-baseline # FIRST: record current behaviour into baseline.json (5 samples)
pnpm run evals                 # thereafter: run + gate against the baseline (5 samples)
pnpm run evals -- --tag routine # only cases carrying a tag (repeatable)
```

### When the model provider is out of credit

A provider that reports its account out of credit or quota (the typed `quota_exhausted` failure,
not a rate limit) fails every call until someone adds credit, so a run that goes on would only
grade cases it could not run. The run stops at the first such failure instead, prints the
cases that finished, and ends with one line:

```text
EVAL_INFRASTRUCTURE_FAILURE provider_quota_exhausted: infrastructure: model provider quota exhausted (add credit, then rerun) — ...
```

It makes no baseline comparison, reports no regressions, and exits with code 75 rather than 1.
`pnpm run evals` and `pnpm run evals:classification` stop at the first such failure in a turn or
a classification call, and all three runners (`evals:email` included) stop when a corpus document
fails to ingest for it, through `tests/support/evalInfrastructureFailure.ts`. The runners read a
failed document's job error code (`provider_quota_exhausted`), never its text. In GitHub Actions the line is also
added to the step summary, and the nightly workflows turn the exit code into a final step named
`Infrastructure failure: model provider quota exhausted`. Failure Issues files that run without
starting Agent Fix (see `docs/agent-fix.md`).

A crash in a later corpus part (a seeded document that fails to process, say) no longer discards
the parts before it: the run prints how many cases finished and which did not pass, then fails.
A seeded document that failed because the provider's quota ran out is told apart from one that
failed for its own reason by the typed code the worker records on its failed job, so the first is
the infrastructure verdict and the second an ordinary failure with the text the worker recorded.

Credit that runs out in the middle of the email suite is not detected: the email channel absorbs
a failed turn into a hand-off and the judge reports an error, so the affected cases are graded
as failures. Seeding runs first, so a key that is already out of credit stops the run there.

An error line names the failure's class and the provider's status and machine code, such as
`ERROR en-shipping-tracking: Error: provider_error, ProviderHttpError (provider rate_limited,
status 429)`. It never carries prompt, completion or document text.

### What a run changes on a named agent

A run against the agent `RADIOSO_EVAL_AGENT_ID` names leaves it changed, so name only an agent
kept for evals:

- The seeded corpus is ingested into its workspace, where every agent's retrieval finds it.
- The seeded directives and routines (the voice callback routine too, on a voice run) stay on
  its draft.
- A run with review or voice cases publishes that draft, so the seeded behaviour becomes what
  the agent serves. When the agent already serves a published revision, the run refuses before
  it changes anything, unless `--allow-named-agent-republish` accepts the republish; the
  previous revision stays in its history but is no longer the live one.
- Its voice block is the one change the run takes back. While the run goes, voice is on with
  the voice cases' lines and no vendor runtime, so no caller can reach the agent; when the run
  ends, its own block, runtime binding included, is written back.

A disposable agent (no `RADIOSO_EVAL_*`) keeps all of it, which is what the nightly workflow
uses.

`baseline.json` must cover every case selected for a normal run. The runner fails when a
case is missing, rather than treating it as an informational addition, so add a case and
record its observed outcome together. A case that was already failing does not fail merely
because it remains failing, but sampled baselines also retain the observed pass rate: a
case recorded at 4/5 and later falling to 0/5 is reported as a rate regression. When the
baseline and the run are both sampled, a case recorded `pass` regresses only when its pass
rate falls by more than half; a smaller drop is reported as within sampling noise and does
not fail the run. A run that
samples less deeply than its baseline also fails, because it cannot make a reliable comparison.
The current `--pass-threshold` must equal the recorded threshold; changing it requires a full
baseline re-recording rather than comparing statuses reduced under different rules.

A case tagged `judge-zero-tolerance` (`ZERO_TOLERANCE_JUDGE_TAG`) holds its `llm_judge`
assertions to zero tolerance: the share of samples in which no judge verdict failed must stay
at the case's recorded pass rate, so a case recorded at 5/5 fails the run on the first sample
whose judge fails, at any sampling depth, even while its case rate stays within the general
tolerance. The quick-reply positive cases and the unlisted-language case carry it, because one
reply that states a fact is the defect their "no factual proposition" judge exists to catch, and
so does `offer-scope-accepted-writing-offer-declined`, because one drafted message is its defect. A
judge error is not a failed verdict and counts only against the case rate. Every other
assertion, and every other case, keeps the general tolerance; that includes
`quick-reply-not-ack-pending-clarification`, whose judge grades the composer's wording of
the re-asked question.

**Because an empty baseline can't gate, the runner fails loudly in run mode until you
initialize it** — run `pnpm run evals:update-baseline` once against a known-good run first.
A missing `baseline.json` reads as that empty baseline. A file that cannot be read, does not
parse, or does not fit the shape the recorder writes (each entry's status, pass rate and sample
count, the pass threshold, the recording time, and no field besides) stops a gating run or a
tag-filtered recording
before it opens anything, naming the file and the field: restore it from git, because a
recording that read it as empty would write every other case's entry away. A full
`--update-baseline` without `--tag` rewrites the file whole, so over a damaged file it warns and
compares against an empty baseline; a file it cannot read at all stops it too.

When the run ends, a named agent gets its own voice block back, then the run closes what the
composition opened the way every runtime does (`closeDependencies`) and ends the database pool.
Each step runs even after one fails; a failure is logged and fails the run, and the run's own
error, when it has one, is the one it exits with.

The runner refuses `--judge`, which would grade every case: name the tags to grade with
`--judge-tag` instead.

## Sampling — making the baseline gate-worthy

LLM turns vary run-to-run: a case can pass one run and fail the next (e.g. an emotional
complaint that routes to retrieval one time and answers directly the next). A single-run
baseline therefore produces false regressions. Sampling fixes this:

```bash
pnpm run evals                                 # run each case 5×, reduce to a stable status
pnpm run evals:ci                              # same five-sample gated shape as the nightly workflow
pnpm run evals -- --samples 5 --pass-threshold 0.8  # tolerate one flaky sample in five
pnpm run evals:update-baseline                 # record a gate-worthy five-sample baseline
```

Each case runs K times; its reduced status is `pass` only when the per-sample pass rate
clears `--pass-threshold` (default `1.0`, unanimous). The recorded baseline keeps that
status alongside the measured pass rate, sample count, and threshold. A flaky case usually
can't clear the threshold, so it's usually recorded as `fail` — but a case that passes four
runs in five still records 5/5 often enough, so a `pass` entry's status alone is not
evidence that it reliably passes. That's why the gate compares sampled pass rates rather
than statuses. The report marks cases whose samples disagreed as **flaky**.
Record the baseline and run CI with the same `--samples`/`--pass-threshold`. A tag-filtered
`--update-baseline` updates only the selected entries and preserves all other committed entries;
it cannot change the recorded threshold because the unselected entries were not re-observed.

## Adding a case

Append to `cases.ts`, prefer deterministic assertions, reserve `llm_judge` for what a
regex can't check, then run `pnpm run evals:update-baseline`. Keep ids stable — the
baseline keys on them.
