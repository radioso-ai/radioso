---
title: "Answer Coverage Signals"
description: "Read semantic answer coverage in turn diagnostics and Audience Pulse, and use it to steer directives and routines."
last_updated: 2026-12-11
---

# Answer Coverage Signals

Answer coverage tells you whether the agent resolved the visitor's contextualized request. It is shown beside retrieval grounding, citation support, execution outcome, and follow-up progress, so a response can cite useful material while still leaving an actual request unanswered.

The request includes the subject the conversation established. A visitor who names a course and then asks for "a full quote for the event" is asking about that course, so prices the agent found for a different course leave the request **Unanswered**. Spelling variants, translations, and aliases of the subject still count as the same subject.

## Author a reaction

In a directive editor, choose the coverage values and optional reasons that should make the rule eligible. For a routine, keep its **Starts when** trigger as the description of the visitor task. Open that line, then choose **Add condition** and **Answer coverage** when the flow also requires a recorded assessment. The available coverage values are **Answered**, **Partly answered**, **Unanswered**, and **Needs clarification**. Reasons include sufficient evidence, insufficient evidence, conflicting evidence, ambiguous request, and intentional scope boundary.

The routine’s semantic trigger and coverage condition both have to match. The agent forms the coverage verdict as it starts writing the answer — after the evidence is in hand, but before any answer text exists — so a routine whose condition matches takes the turn with no answer ever shown to the visitor. Existing routine confirmation, capability, reentry, and interruption rules still apply. When a routine starts from an `unanswered` coverage condition, its first reply says that the request could not be answered and then follows the first step in the same message, so a visitor who asked something the agent has no material for hears both the limit and the offer. `Partly answered` and `Needs clarification` coverage starts the authored step without forcing that refusal, because those assessments do not mean the agent had no answer. An offer remains an offer until the visitor accepts it, and completing a routine does not rewrite the originating assessment. A reaction can link to the actual message it targeted; selecting that link opens the matching Activity turn, where you can inspect its Flow.

A draft test chat and an eval replay assess coverage the same way, so you can try a coverage-gated directive or routine on the agent's draft before you publish. Those turns keep the assessment in the turn's Flow only; they store no assessment record and no reaction trace.

## Inspect a turn

Open a turn's debug view to see its contextualized request, assessment availability, coverage, reason, unresolved request, originating IDs, schema version, and assessment time. The reaction trace records whether coverage criteria were evaluated, whether there was no match, and which directive or routine was applied, offered, activated, skipped, or suppressed.

An assessment with `not_recorded`, `failed`, or `invalid` availability is displayed as **Not assessed**. The debug view does not infer a semantic answer from citations or a successful routine action. The intentional scope boundary reason reads **Out of scope**, so an unanswered decline shows as **Unanswered · Out of scope** in the turn's Flow.

The Activity outcome uses a coverage-specific label when coverage was assessed:
**Request answered**, **Partly answered**, **Request unanswered**, or
**Needs clarification**. These are separate from **Coverage not assessed**, which
marks unavailable or legacy evaluation, and **No context**, which means the
retrieval answer path actually declined the request.

## Read Audience Pulse

Audience Pulse counts the questions visitors asked in the last 30 days. A visitor message counts as a question unless a routine took it as a field's value and the reply answered nothing: the name, email address, date, or yes a running routine asked for, or a field corrected after the routine finished, fills a field and asks nothing, so it stays out of every count, topic, and example. A free-text field's answer, such as a description of the issue, is a field's value too and stays out with them. The message that starts a routine counts, since it asked for what the routine does, and so does a message a running routine answered from your content, such as a pricing question a search step answers.

Audience Pulse reads every rate over **assessed questions**: the questions less those with no answer check. The headline card for the whole window and each expanded topic split the assessed questions into up to four parts and hide a part with no questions:

```text
Answered 10,090 · 74%   No answer in your content 1,279 · 9%   Partly answered or unclear 1,563 · 11%
Outside what the agent covers 853 · 6%
```

**No answer in your content** is the part you can fix by writing: the agent fell short because your documents had nothing, or too little, to answer from. **Partly answered or unclear** is the rest of the partly answered, unanswered, and needs-clarification questions. **Outside what the agent covers** is a question the agent declined on purpose: its assessment is partly answered or unanswered with the intentional scope boundary reason, so the agent did what you authored. A question with no assessment record reads from its answer instead: a grounded answer counts as answered, and a retrieval answer that found partial or no support in your documents counts as partly answered or unanswered. When a saved report carries no answer coverage at all, its counts come from retrieval grounding.

Under the bar, a line such as **83 of 264 questions not assessed** counts the questions the rates leave out, and its info button explains them: greetings, thanks and small talk; replies given without searching your content, for example from the agent's instructions; questions handed off to a person; and checks still pending. An assessment that was unavailable, failed, or still pending counts as not assessed too.

The **Questions answered** card names its base, such as **132 of 181 assessed questions**, and the daily line, the channel rows, each topic's answered figure, and the shares in the legend use the same base. The card shows the no-answer share's change in points beside its legend line. A topic, a channel, or **Other** with no assessed question shows a dash, and when nothing in the window was assessed the card shows a dash for the rate and keeps only the not-assessed line. Below 50 assessed questions the headline is a count, and the legend prints counts without percentages. The **No answer in your content** line stays while it carries a change, so a drop to zero reads as, for example, **−5 pts**.

The tiles compare the window with the 30 days before it: question and conversation counts in percent, the answered rate in points. A count comparison needs at least 50 questions in each window, and a rate comparison at least 50 assessed questions in each. The topics table shows each topic's answered figure as **19 of 21 · 2 no answer**, with the no-answer part left out when it is zero. Its **Change** column shows how many questions the topic gained or lost since the report it was last seen in, such as **+4** or **−2**, and marks a topic that appeared since as **New**; a topic under 50 questions, or one that did not move, shows nothing there. **Rising** lists topics that gained at least a tenth of their earlier question count, the same number the column shows, and the shared report's **Change** column shows the same figure. The topics header counts the topics that stopped appearing, and selecting that count lists their names. A line above the tiles says when the topics cover only part of the window, because the report read a sample or is still processing questions.

Expand a topic for up to five example questions, each labelled in the words of the legend line it is counted in: **Answered**, **No answer** (counted under **No answer in your content**), **Partly answered or unclear**, **Outside what the agent covers**, or **Not assessed**. A question asked more than once shows its count, such as **asked 3×**. When the topic holds more than its examples show, **All 312 questions** lists every one of them, the newest first with the day it was asked and the same label, 25 at a time behind **Show more**; **Back to examples** returns to the five. The list is the topic exactly as the saved report counted it, less any question you can no longer open, such as one from a conversation since deleted. A report saved before these lists existed asks you to refresh it first, and when the report has been refreshed since you opened the page, the list asks you to reload the page so it never mixes two reports.

Selecting a question, from the examples or the full list, opens its conversation over the report with that question highlighted. In a long conversation where the question has scrolled out of the recent messages, you see the question and the agent's reply to it. A visitor's previous conversation, listed beside it, opens in the same panel in full. Close the conversation and you are back where you were: the same topic expanded, the same list, the same scroll position.

**Content to write** lists the topics with questions that had no answer in your content, the most first. **Draft** opens the document composer seeded with the questions to cover; once the document is saved, the row says when it was added. **Not for us** takes a topic off the list without changing any count, and **Restore** brings it back. Unresolved request text and routine reaction details stay in authorized turn diagnostics.

## Shadow assessor

Set `ANSWER_COVERAGE_SHADOW_ASSESSOR_ENABLED=true` in the backend environment when you want a second opinion on each coverage verdict. Every retrieval turn with admitted evidence then runs a second, off-path coverage call whose only job is comparing its verdict against the recorded one. It costs one extra model call per such turn, so it is off by default. The comparison never changes an answer, a directive, a routine, or the reaction trace, and it never runs against a draft test chat or an eval replay. Its result goes to the `answer_coverage_shadow_agreement_total` counter and the turn's trace attributes, so read it where metrics or traces are exported.
