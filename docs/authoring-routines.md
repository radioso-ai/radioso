---
title: "Authoring Routines"
description: "Create and edit dashboard routines in the Document view, read the Map, connect skills, and try a change in a test chat before it ships."
last_updated: 2026-12-30
---

# Authoring Routines

A routine carries an agent through a multi-step task across turns. It can collect
information, call skills, take a branch, finish with a message, or hand the
conversation to a person.

Open an agent's **Routines** settings to manage its routines. Each routine is
one row: its switch, its name, and when it starts. The switch is the routine's
`enabled` flag, the same one the editor's **Draft** and **Live** pill shows, and
like any routine change it reaches visitors at the next **Review & Publish**.
Choose **New routine** to start one, or select a row to open its editor.

The editor presents the routine as a **Document**: it reads as the flow the agent
follows, with the controls for each part alongside the words that describe it.
The engine compiles it into the graph it runs; authors work with the routine
rather than drawing that graph.

For the runtime model behind routines, see
[Conversational routines](./architecture/conversational-routines.md).

## Start a routine

Open **Routines** and choose **New routine**. The routine's name is the page
title — click it and type. A pill beside it reads **Draft** or **Live**,
matching the round publish button at the top right: press it to take the
routine live, press it again to pull it back to a draft. On a blank routine,
**Draft from procedure** is a visible starting option; it is also in the
overflow menu with **Delete routine**. **Test** opens the draft in Test Chat.

Open **When to trigger** in the Document editor, then **Starts when**, to set:

- **Priority** — higher whole numbers win when several routines match a turn.
  Use 0 for the standard priority.
- **Reentry** — how the routine behaves after it finishes in a conversation.
- **Activation trigger** — a plain-language account of when the routine starts.

Write the trigger as an operator would describe the task. Radioso judges its
meaning, so “customer reports coffee that arrived damaged, stale, or wrong”
gives the agent useful context. The empty field shows this kind of example.

### Optional conditions

Most routines need only **Starts when**. Open that line, then choose **Add
condition** and **Answer coverage** when a flow should begin only for a
particular kind of coverage gap. Select the coverage values and, if useful, reasons
that must also match. Both the semantic trigger and this condition must match;
for example, a lodging follow-up can require **Unanswered** with **Insufficient
evidence** without affecting an unrelated unanswered question.

Remove the condition to return the routine to its normal semantic trigger.

### Reentry

A routine can finish more than once in a conversation. Reentry decides what a
later matching message does:

- **Once per conversation** — the default. Use this for one-time tasks such as
  capturing a lead.
- **Every time it matches** — use this for repeatable tasks such as looking up
  an order.
- **Let the assistant decide** — the agent chooses whether to resume the run,
  start a fresh one, or leave the completed run in place.

### Expose a routine as a tool

A routine normally starts when its trigger matches what a customer says. An AI
agent calling your agent on a customer's behalf can start it more directly: as a
named tool, with the routine's collected information filled in up front. Open
**Starts when** and switch on **Expose as a tool**, then give the tool a name and
a one-line description that tells a calling agent when to use it.

The name is what the calling agent invokes, so it follows the grammar tool
catalogs expect: 2–63 characters of lower-case letters, digits, and underscores,
starting with a letter — `start_return`, `request_callback`. The editor accepts
whatever you type and reports a name outside that grammar as a validation note,
the same way it reports an unreachable step; Review & Publish refuses the
revision until the name is fixed. Two routines on the same agent cannot share a
name, and the names the MCP surface keeps for itself — `ask_agent`,
`radioso_docs`, `radioso_doc_page`, and `get_conversation_updates` — are refused
as `exposure_tool_name_reserved`.

Once the agent is published with a tool name, that name stays fixed for the
routine — even while you later switch exposure off — so a calling agent never
finds the same routine under two names. A publish that renames it is refused
with `exposure_tool_name_changed`. To offer the routine under a different name,
switch its exposure off and create a new routine with the new name.

A routine whose activation has a gate cannot be exposed: a tool call would start
it without the gate being checked. Such a routine stays reachable through
conversation as before.

The block is part of the routine's own content, saved through the same update
call:

```json
{
  "exposure": {
    "enabled": true,
    "toolName": "start_return",
    "description": "Start a return for an order the customer already has."
  }
}
```

### What a calling agent sees

Once the agent is published, a calling agent lists the routine as a tool built
from the information the routine collects. Each declared slot becomes one input:
a text slot is a string, number and yes/no slots keep their types, an email slot
is a string that must look like an address, and a date slot is a string that
must be an ISO calendar day (`2026-09-01`). A slot marked required is required
in the tool; the slot's description travels with it, so a clear description
helps the caller fill it correctly. A routine with no slots is still a valid
tool — a "request a callback" routine needs nothing up front.

A call with values filled in skips the steps that would have asked for them and
lands on the first step that still needs something: a slot the caller left out,
an approval, a skill. From there the routine runs exactly as it does in chat,
and the reply names the routine, where it stopped, and every slot it still
needs. A call that does not match the tool's inputs is refused before the
conversation records anything. The operator view shows a tool call as a block
with the tool name and the values it carried, and the same call in text form is
what the agent reads as the customer's message.

[MCP Client Setup](./mcp-client-setup.md#routines-as-tools) shows the catalog
and the call from the caller's side.

## Document view

**Document** lays a routine out from top to bottom: a collapsible **When to
trigger** section holding **Starts when**, then **Instructions** — the numbered
steps and their branch rows. **Collected information**, **Endings**, and
**Completion export** sit inside an **Endings & information** disclosure at
the bottom, closed by default since a branch row already names the ending it
reaches inline. A skill step's **uses → sets** line lives in its step editor,
opened from the step's own token, so its input bindings and assigned outputs
stay out of the way until you need them.

Edit the **Starts when** line directly. Add information, steps, branches, and
endings where they belong in the flow. That proximity makes the decision behind
each transition easy to review with the instructions it follows. A blank line
always sits after the last step — click it to write the next one. Delete a step
by pressing Backspace in its empty instruction, from the trash next to its
reorder arrows on hover, or from the step editor panel itself; any branch that
pointed at it retargets to a new, blank ending.

Every change saves into the agent's private draft as you make it, so the document
you are reading is always the one a colleague can open to learn what the agent
does.

Open a step by its number to change what it does — **Ask or tell**, **Call a
skill**, **Dispatch an action**, or **Approval**. The instruction you wrote stays
with the step, and an approval gets its Approve and Decline choices seeded. Press
Enter inside an instruction to break it across lines when a step needs a couple
of sentences on their own lines; the breaks are part of what the agent reads.

### Capture information

Write a step instruction in plain language and type `@` when the agent needs a
value, such as `@order_number` or `@email`. The value appears in
**Information**, where you choose its type: `text`, `number`, `boolean`,
`email`, or `date`, or `item` for a card the visitor picks from a skill's
results (see [Show a skill's results as cards](#show-a-skills-results-as-cards)).

When a step asks for a value, the routine waits for the visitor's reply, stores
it under that name, then continues. A type controls the comparisons available
on a later branch. Open a value's row in **Information** to set its switches:

- **Required**, switched off when the flow may reach an ending while the value
  remains empty.
- **Editable after completion** when a visitor may correct it after the routine
  finishes, such as a date they gave before deciding they were only browsing.
  Ray switches it on or off for a value when you ask. See
  [Changes after a routine ends](#changes-after-a-routine-ends).
- **Sensitive** when the value is something the visitor would not want copied
  around, such as an injury they mention while booking a class. See
  [Sensitive values](#sensitive-values).
- **Save to** an attribute, so the value outlives the routine. See
  [Save a field to an attribute](#save-a-field-to-an-attribute).

An `@` reference uses the same stored value throughout the routine. A skill
output can also supply a value that later steps and branches read.

#### Sensitive values

A routine that books a yoga class might ask "Any injuries we should know
about?" and store the answer in `@injury`. Turn on **Sensitive** for that field
and the answer stays where the conversation runs: in the routine, where later
steps and branches still read `@injury`, and in the transcript, where your team
reads it in the Inbox. Every copy that leaves the conversation shows it masked:

- The operator notice lists the field as `Injury: sensitive, open the
  conversation to read it`, and a `{{slot.injury}}` in its subject or intro reads
  `(sensitive)`. The `Open:` line takes your team straight to the conversation.
  The notice's webhook body, a completion export, and an action step's payload
  carry `[redacted]` in its place.
- A skill step with no **uses** bindings hands the routine's values to its skill
  as they are, with `@injury` as `[redacted]`. A skill receives the value only
  when the step binds one of its inputs to `@injury` — a webhook skill whose
  `notes` input you bind to `@injury`, say. The binding shows on the step, so
  anyone reading the routine sees exactly where the value goes. Switching an
  input to a variable never picks a sensitive field for you, and Ray's
  `validate_routine` reports `sensitive_slot_unbound_skill_input` when a step
  with no bindings runs a skill whose input reads a sensitive field, since that
  input receives `[redacted]`.
- A Test Chat trace shows the value as `[redacted]`. **Continue in Test Chat**
  copies the conversation with its turns withheld and the routine's value as
  `[redacted]`, so the test picks up at the same step. A branch rule or an AI
  condition that reads `@injury` then sees `[redacted]`, so the continued test
  can take a different branch than the conversation did.
- The visitor's reply to a step that asks for `@injury` is marked as soon as it
  arrives, and so is every turn after which the routine holds the value, the
  agent's reply included. Any message sent while that step waits is marked, an
  off-topic question included, so it stays out of Audience Pulse and eval
  snapshots too. Marked turns read as `[redacted]` in the conversation
  summary, Audience Pulse, the AI summary on a notice, and an eval snapshot. The
  summary also waits for the agent's reply before it reads a visitor message,
  so a turn still running never reaches it. An eval snapshot captures the
  routine's own value as `[redacted]` too; to replay the turn with a value, run
  the case with a `routineStartState` override that carries one of your own.

A sensitive email field can't be a notice's **Replies go to** field, because its
address never leaves the conversation. Validation reports
`operator_notice_reply_to_slot_invalid` until you choose another field or
**No reply-to**.

Only you mark a field sensitive. Radioso never decides it from the field's name
or from what the visitor wrote, and Ray sets it only when you ask. A few limits
are worth knowing. The model the agent runs on reads the value, since it is part
of the conversation. A value the visitor gives while no step is asking for it,
before its step or as a correction after the routine has finished, is marked only
when the routine stores it. Once the routine has ended, a later reply that brings
the value up again is not masked.

#### Ask for consent first

Masking keeps a value from travelling. Some values need more: health details,
religious beliefs, and the other special categories of personal data need the
visitor's explicit consent before the routine collects them. That's why every
sensitive field the routine asks the visitor for needs a consent that covers
it, and a routine with such a field no consent covers doesn't publish. A
sensitive field no step asks the visitor for, such as a code a skill looks up,
stays masked and needs no consent, since the visitor never gives it.

As soon as you turn on **Sensitive** for a field a step asks for, the field's
row in **Collected information** reads **Needs a consent before publishing**,
next to an **Add consent** button. That button adds a consent for the field to the **Consents**
section underneath, which is where you write it:

- **Asked before collecting** lists the routine's sensitive fields. Pick the ones
  this consent covers. A field another consent already covers is greyed out,
  since one consent covers each field, and so is one no step asks the visitor
  for, since nothing would ask its consent.
- **If the visitor declines** decides what a no does. **Continue without** runs
  the routine without the covered fields, and **Hand off** ends it and hands the
  conversation to a person.
- The wording comes in one box per language, starting with the agent's default
  language, which every consent needs. Write the text and the two labels, one
  to agree and one to decline, exactly as you want visitors to read them. The
  fields the consent covers sit beside the text, so you can name each one in
  it. **Add a language** adds another box.

You don't place a consent in the flow. Radioso asks it immediately before the
step that collects the first field it covers, and that step reads **Asks consent
first** in the document. Here it comes right before the step that asks about
`@injury`. A routine exposed as a tool leaves covered fields out of its input
schema, because a calling agent can't consent for a person.

Turning **Sensitive** off takes the field out of every consent that covered it,
and removing a field does the same. A note under **Collected information** names
the consent each time. A consent left covering no field doesn't save until you
pick one for it or remove it.

Ray writes consents with you, in your words. Ask it to add a consent for
`@injury` and give it the text and both labels for each language, and it
proposes them exactly as you wrote them, for you to apply. It never writes or
translates consent wording itself: ask without the wording and it asks you for
it.

Through the routine API (`POST /api/v1/agents/{agentId}/routines` and
`PATCH /api/v1/agents/{agentId}/routines/{routineId}`), the routine carries
its consents in a `consents` list. A `PATCH` that leaves `consents` out keeps
them, and an empty list removes them all. For the yoga booking above:

```json
"consents": [
  {
    "key": "health",
    "slotKeys": ["injury"],
    "variants": [
      {
        "locale": "en",
        "body": "To place you in the right class we ask about injuries. Your answer stays with this booking and our instructors.",
        "agreeLabel": "I agree",
        "declineLabel": "No thanks"
      },
      {
        "locale": "de",
        "body": "Damit wir Sie im passenden Kurs einplanen, fragen wir nach Verletzungen. Ihre Antwort bleibt bei dieser Buchung und unseren Lehrkräften.",
        "agreeLabel": "Einverstanden",
        "declineLabel": "Nein danke"
      }
    ],
    "onDecline": "continue"
  }
]
```

- `key` names the consent within the routine: letters, digits, and
  underscores, starting with a letter or underscore. The editor names a new
  consent after the field it starts with.
- `slotKeys` lists the sensitive fields the consent covers, at least one, each
  of them asked of the visitor by a step.
- `variants` holds the wording, one per language. The `body` and the two labels
  are shown exactly as you write them. One variant must be in the agent's
  default language, or in English when the agent has none set.
- `onDecline` is `continue` or `handoff`, the two choices above.

Validation names the consent, field, or step to fix. The editor shows each
note beside the part it's about, and a publish refused for one of them names
it too:

| Code | What it means |
|---|---|
| `sensitive_slot_without_consent` | A field marked **Sensitive** that a step asks the visitor for has no consent covering it. |
| `consent_slot_unknown` | The consent covers a field the routine doesn't declare. |
| `consent_slot_not_sensitive` | The consent covers a field that isn't marked **Sensitive**. |
| `consent_slot_not_collected` | The consent covers a field no step asks the visitor for, so it would never be asked. Remove the field from the consent, or ask for it in a step. |
| `consent_slot_covered_twice` | Two consents cover the same field. Keep it in one. |
| `consent_key_duplicate` | Two consents share a `key`. |
| `consent_missing_default_variant` | No variant is in the agent's default language. |
| `consent_text_invalid` | A `body` or label is blank or too long (8,000 characters for a body, 80 for a label), a `locale` isn't a valid language tag or repeats another variant's, the text holds a `{{…}}` reference, or both labels read the same. |
| `consent_step_mixes_fields` | The consent continues on decline, but the step that collects one of its fields also asks for a field it doesn't cover, so a decline can't skip that step. Ask that field in a step of its own, or hand off on decline. |
| `consent_step_needs_default_exit` | The consent continues on decline, but the step that collects one of its fields has no default exit, so a decline can't skip that step. Give the step a default exit, or hand off on decline. |

A `consent_text_invalid` location points at the field, such as
`consent:health.variants[1].agreeLabel`, and the two step codes name the step,
such as `consent:health.steps.ask_injury`. The checks use the agent's default
language as it is when you save, validate, or publish, so after you change that
language, a consent with no wording in it holds the routine's next publish until
you add some. Visitors keep getting the routine as it was last published until
then, and the same goes for a routine published before it had a consent: these
checks hold its next publish, never the one already serving. An agent bundle
import keeps an imported routine whose sensitive field has no consent in
service, and the new agent's first publish asks for the consent.

#### What the visitor sees

When a visitor reaches the step that asks about `@injury`, the agent sends the
consent first, as its own reply: the `body` exactly as you wrote it, with nothing
added around it. The language is the one the agent is answering in, or the one
the visitor's page or browser reports, matched by its exact tag and then by its
base language (`de` serves `de-AT`); otherwise it's the agent's default language.
A regional sibling never stands in, so a visitor writing in `pt-BR` gets the
default language rather than a `pt-PT` variant.

How the two choices appear depends on the channel:

| Channel | What the visitor gets |
|---|---|
| Web chat, the website embed, the REST assistant API | The wording, with your two labels as buttons. |
| Email, WhatsApp, Slack, Test Chat, Ray's test turns | The wording, then each label as a paragraph of its own. |
| Voice, and calling agents (MCP, the agent API, A2A) | Nothing: the routine takes its `onDecline` path straight away and keeps no record. |

Voice asks no consent because a transcript is weak proof and Radioso keeps no
audio of the call, and a calling agent can't consent on a person's behalf.

A click on a button is the visitor's decision, bound to the wording that reply
showed; the label text plays no part. A click on the buttons of an earlier ask,
or a message on a channel that shows the choices as text, counts as a written
answer. The visitor can also answer in their own words, in
any language. The agent reads that as agreement only when it clearly and fully
agrees to the wording shown. A clear refusal takes the decline path.
Anything else, such as "ok", a question about the wording, or a yes with a
condition attached, gets a short answer drawn only from your wording, followed by
the wording and its choices again. If the next reply is still unclear, it counts
as a decline.

The message that agrees never fills a covered field on its own turn, even "Yes,
and I have a sore knee": the step asks about `@injury` next. From there the step
can use what the visitor already said, in that message or before the consent, so
a reply of "no, that's all" keeps the sore knee. Because a reply like that states
the value, it's masked like any message that carries a sensitive field.

A decision holds for the rest of the conversation. The routine doesn't ask again
before another step that collects a covered field, or when it runs again, and a
visitor who switches language isn't asked again either.

Test Chat works the same way across the turns of one test, so you can agree and
then give the covered field. Its decisions stay with the test and never become
consent records: the person answering is you, not a visitor.

On a decline, `continue` runs the routine without the covered fields: a step that
collects nothing else moves on by its default exit, and branch conditions read the
fields as empty. `handoff` ends the routine and hands the conversation to a person
with the reason `routine_consent_declined`. The operator notice says the visitor
declined consent and carries none of the values the consent covers.

#### The consent record

Each decision is kept as proof: the decision (`granted` or `declined`), whether
it was a decline after two unclear replies, how it was given (`button` for a
click, `reply` for an answer read from the visitor's message), the language and
the exact wording shown, the channel, the conversation, visitor, agent and
routine, the fields it covers, the message that carried it, and when. It holds
no reply text and no field values. Every
wording shown is kept unchanged, so a record always shows what its visitor saw:
when you edit the wording, later conversations get the new text and earlier
records keep the old.

A record is kept while its conversation exists, then follows your workspace's
conversation retention window, counted from the decision; with no window set, it
lasts as long as the workspace. Erasing a
conversation or a visitor keeps their records and drops only the link to the
message that carried the decision, so you can still show the consent was given.
A data subject's export lists their records under `consent_records`, with the
wording each one was given on. Deleting the workspace removes them.

#### Withdrawing a consent

A visitor can take back a consent they gave, and you act on their request
(Article 7(3) of the GDPR). Open the conversation in the dashboard; from the
Inbox, that's **Open in debug view**. The **Consents** panel under the visitor
lists each decision in the conversation with its language, channel and time,
and **Wording** shows the exact text the visitor saw. Owners and admins see
**Withdraw** on a granted consent. Once you confirm:

- The values of the fields the consent covered are erased from the
  conversation's routine state, a routine that already finished included.
- Every value the routine [saved to an attribute](#save-a-field-to-an-attribute)
  while it ran in this conversation is deleted, whether it went to the
  conversation or to its verified person. A value the routine saved to the same
  person from another conversation stays, since that conversation's own consent
  covers it.
- Each message that carried one of them keeps `[redacted]` as its text and
  reads **Withheld after consent was withdrawn** in the conversation, for you
  and for the visitor. Radioso's copies of that message are withheld with it:
  the body and raw copy of the email it came in as, the turn's debug record, the
  coverage assessment's restatement of the question, the picture cards a reply
  showed, the [skill results](#a-result-the-visitor-can-ask-for-again) kept with
  it, and any photo the visitor attached. The conversation's summary and
  title are cleared and written again from what the transcript now reads.
- The record keeps its proof and gains the withdrawal time and the teammate who
  withdrew it. It shows as withdrawn in the panel and in the data subject's
  export.
- A routine still running in the conversation carries on without those fields,
  as it would after a decline, and doesn't ask the consent again.

A message carried a value in two ways. Radioso marks the turns of a routine
that held one, and it also finds every message, the visitor's or the agent's,
whose text contains a value the routine held, ignoring case and spacing. Say a
visitor asked "Do you run classes for a sore knee?" before booking, and the
agent answered "You told me about your sore knee" after the routine ended: both
are withheld with the turns the routine marked. A value shorter than four
characters, a number, or a yes or no would match text that never stated it, so
only the routine's own marks find those. When the step that asks for a covered
field takes the answer from something the visitor said before the consent,
Radioso marks that earlier message right then, so the summary and every other
copy read it as withheld from that turn on.

A declined consent has nothing to withdraw, and a withdrawn one stays
withdrawn. Over the API, withdraw with
`POST /api/v1/history/chat/{conversationId}/consents/{recordId}/withdraw`, after
reading the records from `GET /api/v1/history/chat/{conversationId}/consents`.
Conversation lists in the dashboard refresh on their own; a visitor with the
chat open sees the withheld text once they reload it.

Some copies sit outside what a withdrawal reaches. Text already delivered to
Slack or WhatsApp stays with those providers, and the WhatsApp channel's own log
of what it sent and received keeps its copy until deleting the conversation
removes it.
A value a routine already passed to a skill stays with the service that skill
called, and an email reply still being sent keeps its body until the send
settles. If the agent was answering the visitor at the moment you withdrew, that
turn saves no covered value either, and its two messages are withheld when its
routine marked them or they state a value its routine held; a reply written
outside any routine at that moment keeps its text. Fields are matched by key, so
a field with the same key in another routine of the conversation is erased and
withheld too. Deleting the conversation removes everything Radioso keeps of it.

#### Changes after a routine ends

Say a visitor gives an arrival date of 5 January, then tells the booking routine
they're only browsing, and it ends without telling anyone. If `@arrival` is
**Editable after completion**, "actually I'd arrive on 9 January" updates the
date the routine holds, and the agent confirms it noted the change. The agent
reads "9 January" against today's date, so it lands in the right year.

The agent offers a change only when the change is real:

- **The routine holds the value.** A routine that ended before the visitor gave
  a date holds no `@arrival`, so "I'd like to book from 8 to 10 January" is a new
  request, not a change.
- **Nothing the routine collected has left the conversation.** Once its ending
  notified your team, handed off, or sent the completion export, or a skill,
  action, or approval step ran, a changed value would reach none of them. The
  agent then takes no change and answers the message like any other. Every
  skill step counts, even one that only looks something up.
- **The visitor is changing what they gave.** A message that asks for something
  new, such as another booking with different dates, is not a change either.

A message that isn't a change goes on as any message does, and the routine's
[reentry](#reentry) setting decides what happens to it. Under **Once per
conversation**, the default, the finished routine doesn't start again, so "I'd
like to book from 8 to 10 January" gets a normal answer. Under **Every time it
matches** it starts a new booking. Changes last as long as the agent remembers
the finished routine, 30 minutes after its last update.

When a routine can't end without sending what it collected, **Editable after
completion** does nothing on its fields. The field's row says so beside the
switch, and Ray's `validate_routine` reports each such field as
`mutable_slot_not_correctable`. Neither stops the routine from saving or
publishing.

#### Save a field to an attribute

A routine holds what it collects for its own run. To keep a value where the
rest of Radioso reads it, pick **Save to** on the field's row. When the routine
ends with a finish or a hand-off, the value the visitor gave is saved to that
[attribute](../docs-portal/content/operators/context-variables.mdx), and
directive conditions, `{{context.<name>}}` in any routine's steps, skills, the
Inbox and your API read it from then on.

Say a booking routine collects `@guests`, a number field. Save it to
`party_size` for **This conversation**, and a visitor who books for four leaves
the conversation's `party_size` at `4`. **The verified person** keeps the value
for the person the conversation is with instead, so their next conversation
reads it too: the visitor's verified customer id on the website, and the
sender's number on WhatsApp, read on that number's WhatsApp conversations only.
A conversation with no verified person saves nothing for that field, and the
routine ends as it would anyway.

Over the API, the field carries the choice as `saveTo`:

```json
{
  "stableSlotId": "slot_guests",
  "key": "guests",
  "type": "number",
  "required": true,
  "ordinal": 0,
  "saveTo": { "contextVariable": "party_size", "scope": "conversation" }
}
```

`scope` is `conversation` or `person`. Leave `saveTo` out to save nothing.
Saving and publishing check the target against the agent's attributes:

| Code | What it means |
|---|---|
| `save_to_unknown_attribute` | The agent has no enabled attribute of that name. |
| `save_to_attribute_not_stored` | The agent doesn't keep the attribute's value: turn it on for the agent with **Set by** your website or API (`pushed`). |
| `save_to_type_mismatch` | The attribute's type doesn't take the field's value. A text or email field saves to Text (`string`); a number, Yes/no or date field saves to its own type. An `item` field saves to none. |
| `save_to_attribute_signed` | The attribute is treated as proof. A visitor typed the value, so it never is. |
| `save_to_sensitive_slot_not_private` | The field is **Sensitive** and the attribute isn't Private. |
| `save_to_duplicate_target` | Another field of the routine saves to the same attribute and scope. |

The value is saved with the reply that ends the routine, in the same
transaction, so the two commit together or not at all. A routine that gets
stuck or ends on a declined consent saves nothing. Test Chat and Ray's test
turns run a routine without saving: their trace lists each save with the
outcome `not_saved_in_test`, and the value stays out of it.

When the visitor changes a field marked **Editable after completion**, only the
fields they changed are saved again. A newer value your team or your API wrote
to another field's attribute stays.

Each save checks the attribute as it is at that moment, since its definition can
change after the routine was published, and checks that the agent release the
conversation runs on keeps the attribute's value. The last writer wins among the
routine, your team and your API, with one exception: when the attribute already
holds the same value from your team or your API, the value stays theirs, so a
consent withdrawn later leaves it in place. The saved value's `writtenBy` is
`{ "kind": "routine", "ref": "<routineId>:<executionId>@<conversationId>" }`.
Each change is a `context_value.changed` event of the conversation the routine
ran in, whose `routineId` names the routine. A value saved for the verified
person carries `scope` `customer` or `whatsapp_contact`, and never the customer
id or number.

The ending turn's trace lists each save on the routine's stage as `saves`: the
field, the attribute, the scope, and an outcome, never the value. The turn
inspector shows them on that stage, including an ending reached after an
approval step and a change made after completion.

| Outcome | What happened |
|---|---|
| `written` | The attribute holds the visitor's value. |
| `unchanged` | The attribute already held the value: from this run, or from your team or your API, who keep it. |
| `no_person_key` | The field saves to the verified person, and the conversation has none. |
| `gone` | No attribute has that name any more: it was deleted or renamed. |
| `not_enabled` | The agent release the conversation runs on doesn't keep the attribute's value. |
| `withdrawn` | A consent of the routine was withdrawn in this conversation, so the routine saves nothing here. |
| `not_saved_in_test` | Test Chat or a Ray test turn ran the routine, and nothing was saved. |
| `refused_type`, `refused_trust`, `refused_sensitive` | The attribute's type, proof setting or Private setting no longer fits the field. |

The `radioso_context_value_writes_total{writer="routine", outcome}` counter
counts every outcome except `withdrawn` and `not_saved_in_test`.

#### Read the visitor's context

The same `@` menu lists what the agent already knows about the visitor under
**Visitor context**. Choose **Current page** to place it in a step, and the
step reads the page's URL, title, and language when it runs — enough to write
"If the visitor is on a program page, confirm that is the program they want to
book; otherwise ask which program @program". A host-defined context variable
the agent has enabled, such as `cart`, appears in the same list.

This is a value the step reads, not one it stores: nothing is added to
**Information**, and later steps see nothing unless they place the same chip.
To keep a value, ask for it with an `@` slot. The visible page text stays out
of the step; the step sees the page's identity, and the page still counts as
untrusted data the agent reasons about rather than instructions it follows.

A chat step's reply takes its facts from its instruction, including any
**Visitor context** chip placed in it, and from the sources it has on that
turn: the page text, when the step places **Current page** and the embed sends
page content, and the documents a `retrieve` step fetched earlier in the same
turn.

When a reply needs a fact none of those give, the step searches your agent's
documents for it before answering. That covers a fact the instruction asks for,
such as "tell them the edition dates", and a question the visitor asks on the
way, such as "is there parking?" in the same message as their name. The search
uses the agent's own sources and retrieval settings, and the reply cites what it
found. A step that only collects a name or an email searches nothing.

If the documents don't answer it, the reply says it doesn't have the fact and
asks for what the step needs. A visitor's own dates, such as "I'm free between the
17th and 27th", reach it as the visitor's words, not as a source, so they are
never repeated back as the course's. Documents say what you wrote in them: they
give the dates of an edition, not whether a place is still free.

A chat step doesn't search when the agent has retrieval turned off, when the
step shows a skill's results as cards, or when a `retrieve` step already fetched
documents that turn. Add a `retrieve` step when you want the search to happen on
every run of the routine.

### Add steps and connect skills

Use the **+ Step** menu to add a **chat**, **skill**, **approval**, or **action**
step. Chat steps guide the conversation. Skill steps call a capability available
to the agent, such as `retrieve`, `email`, `webhook_call`, or `mcp_tool`. Action
steps emit an outbox action, such as `contact.send`, then continue through the
flow. To tell your team, set the notice on the routine's ending instead (see
[Operator notices](#operator-notices)), which names the routine and lists the
values it collected. Radioso queues ending and approval notices itself, so
validation flags an action step naming one, such as `handoff.notify`, and the
agent can't be published until that step is removed.

Select a skill step to configure its **uses → sets** bindings. Each required
input receives either a fixed value or an `@` value already held by the routine.
Assign a skill output to an `@` value when another step or branch needs it.
For example, a refund step can use `@order_id`, set `channel` to `support`, and
store the result as `@refund_id` for its final message.

An `api_request` skill (see [API Request Skills](api-request-skills.md)) declares
typed outputs, and the skill catalog lists them with their types and list
fields. Assign a scalar output, such as `status`, to an `@` value, and use it in
a **Rule** row or a field guard. An empty list counts as absent, so "is set" on
a list output means the API found something. A list output whose fields carry
roles (`key`, `title`, `subtitle`, `image`, `link`) shows as cards in a later
chat step. A step branches on the outcome: `completed`, `not_found`,
`rejected`, `missing_input`, `invalid_input`, `unverified` or `failed`.

Every step the routine reaches on the turn the request runs, a chat step or an
ending, reads what it returned as typed lines, so a finish that says "Tell the
visitor the customer's first name and city that the lookup returned" gives
them. That reply says nothing was found, or that the request did not go
through, only when the outcome says so, such as `not_found` or `failed`; a
booking answered with `201 {}` or `204` reads as booked, with no value to
quote. A routine keeps no skill result from one turn to the next: a step on a
later turn reads only the `@` values the skill step set. Set each output a later
step needs and write the value into that step, for example "Tell them order
@order_number is @status." A skill without typed outputs, such as an MCP tool,
reaches later steps through the `@` values it sets, and an ending hears only
its outcome.

Validation reports an `@` value a skill step sets written into a step or ending
that some way through the routine reaches before that skill step runs
(`referenced_variable_not_guaranteed`), since the text would show nothing there.
A list output reads as nothing a visitor can follow in step text, so `@` in step
text leaves list values out, and validation reports one written there
(`referenced_list_variable`): show the list as cards, or check it in a **Rule**
row.

A skill name with no matching capability on the agent appears as **unknown
skill**. Choose the intended skill, then validate the routine.

#### Show a skill's results as cards

A chat step after a skill step can show what the skill found as cards and let
the visitor pick one. For a letting agency: a step asks for `@area` and
`@budget`, a skill step `search` looks up homes, and the next chat step says
"Show the homes within their budget and ask which one they would like to view."
Click that step's **Chat** badge, set **Show results as cards** to
`from @search`, and set **Pick fills** to **New item field**, which adds
`@chosen_search` of type `item`. The row reads "Shows cards from @search →
@chosen_search", and a later step can say "Confirm they chose @chosen_search".

On the turn the search runs, the host writes the step's reply from the records
the skill returned, the way a skill-result reply is written
([Cards from a skill's records](../docs-portal/content/api/agents-and-skills.mdx)):
the model picks up to ten records and the fields for each card's title,
subtitle, picture and link, and the step's binding decides that the cards carry
**Select** and that the block is stored with the step, and the routine's run, as
its origin. A tap fills the `item` value with the card's key, title, link and up
to twelve of the record's own plain fields, and the routine leaves the step by
its structure, with no model reading the message. Only the step's latest cards
in the current run count; a tap on any other routine card changes no value.
Wherever a value is shown as text, an `item` reads as its title; an operator
notice adds its link. A skill step without input bindings receives the title.

A typed answer, "the second one" or a card's title, fills the value with the
same stored card: the selector sees the cards the step showed, numbered, and
returns a number, which the runner maps back to the stored card. With **Show
cards in replies** off, or on a channel that draws no cards, the step lists the
results as a numbered list in text and the message keeps the list, unpresented,
so a typed answer resolves the same way. Cards appear only on the turn the search
ran.

The binding is the step's `metadata.present`, `{ from, selection, slot? }`.
Validation reports `present_step_not_chat`, `present_source_not_earlier_tool`,
`present_source_unreachable` (a step that waits for the visitor sits between the
skill step and the step), `present_slot_not_item`, `present_selection_mismatch`
and `item_slot_without_presenting_step`. A branch on an `item` value tests
`is_present` or `is_absent`, a skill input binding cannot name it, and an exposed
routine's tool leaves it out.

#### A result the visitor can ask for again

When a skill step returns `VLM-4821` and the routine's reply says "Your reference
is VLM-4821", the agent can still answer "what was my reference number again?"
later in the conversation, though no document holds the number. Radioso keeps the
value with the reply that gave it, and a grounded answer reads it as evidence
beside the documents it found.

The reply decides what is kept, so write the step or ending to say the value. A
value counts when the reply states it word for word, it is a text or number of 4
to 200 characters, and it is more than a single status word such as `sent`. A
value the reply leaves out or rewrites, the rows of a list, a value the visitor or
the routine gave the skill, and a result that repeats a
[sensitive field](#sensitive-values) are not kept. A reply keeps up to
five values, and a later answer sees the ten newest in the conversation. A skill
the agent runs outside a routine to answer a message counts the same way.

### Shape branches with condition rows

Add a condition row beneath a step — the round **+** under its branches, or
**+ Condition** in the step's own editor — to decide where the routine goes
next. Each row names its target: another step, a **Finish** ending, or a
**Hand off** ending. Rows run in order, so place the general path after the
more specific paths.

Choose the decision mode on the row:

- **Rule** makes an exact, typed check, such as `amount is greater than 100`,
  `email is present`, a skill outcome of `failed`, or a bounded retry count.
- **AI decides** gives the agent a condition to judge in context, such as
  “the customer seems unsure.” Write the condition in plain language; type `@`
  to reference a collected value by name.

Use **Rule** for stable facts like amounts, dates, present values, skill
outcomes, and retry limits. Use **AI decides** when the choice depends on the
meaning of the conversation. A backward target includes **Max N** so the loop
has a bounded number of passes.

A skill step can also branch on an outcome status, such as `succeeded` or
`failed`. The outcome row belongs under the skill that produces that status.
For a collection checkpoint, add a slot-filled rule that waits for the selected
`@` values before taking its target. A rule with no values picked waits for every
required value its step asks for, and the editor shows those values as picked.
On a step that asks for no required value it
would wait forever, so it gets a validation note and the routine doesn't publish
until you pick the values.

### Add approval decisions

Use an approval step before a consequential action, such as issuing a refund or
sending a webhook. The step pauses the routine and presents a workspace member
with a set of choices in the **Inbox**. Their selection sends the routine
along that choice's decision edge.

Add an approval step from **+ Step**, give the decision a clear name, and add two
to eight choices. Every choice has a label and a target: another step, **Finish**,
or **Hand off**. The initial **Approve** and **Decline** choices suit many flows;
you can add choices such as **Ask for receipt** to collect information before the
decision returns to the gate.

The agent replies with the approval-step message while the decision awaits a
workspace member. When someone chooses an option, the routine resumes at the
choice target and keeps its collected information.

### Finish or hand off

An ending row completes the routine with **Finish** or sends it to a person with
**Hand off**. Set the message the agent delivers for each ending. Use named
endings when different paths require distinct completion messages, such as an
eligible refund and an ineligible refund.

The routine's **Completion message** controls its default finish. Its **Handoff
message** controls the standard escalation reply. A named ending carries its own
message and appears as a target in the branch rows that reach it.

An ending's message is written for the path you expect, and the agent delivers it
the way the run went. Its reply is told the outcome of each skill step that ran
on the way to the ending in that turn, such as `empty` from a search that found
nothing or `failed`, and whether anyone outside the chat gets the request: a
hand-off, a team notice, the completion export, an action or approval step, or a
skill step that can act outside the conversation, such as a webhook. On the
ending's own turn such a step counts only when it didn't fail, cancel, or expire;
one an earlier turn ran counts whatever it returned then, since the run keeps no
earlier outcome. A search passes nothing on. An ending written from a search's
results hears the same facts. When the ending's turn ran a search that found
nothing and nothing passes the request on, the reply is recorded as the turn's
retrieval miss, so **Hand off on retrieval miss** applies to it as to any
unanswered question; an ending that notifies, exports, or follows a skill that
passed the request on is left alone. A letting agency's **Hand off**
ending that says "A scout will check the shortlisted properties" comes out as
"nothing matched, a scout will follow up" when the listing search reports
`empty`; on a **Finish** with no notice and nothing else passing the request on,
the reply promises no follow-up at all. To word the empty search yourself, add a
**Rule** row under the search for the outcome `empty` (a retrieval skill reports
`found` or `empty`) that leads to a named ending of its own.

An ending can also tell your team what the routine collected. A hand-off always
does: the conversation goes to a person, and that person needs the details. A
finish does when you turn on **Notify the team** in the ending's editor. The
agent keeps the conversation, so a booking routine can end with "Is there
anything else I can help you with?" while reception gets the booking by email.
The row of a finish that notifies reads *notifies the team*.

**Subject** and **Intro** are optional. Type `@` in either to insert a collected
value, such as `New booking: {{slot.guest_name}}`; the notice fills it in when it
sends. `@` offers only the values the routine collects; to put a new one in a
notice, have a step ask for it first.
A subject holds up to 200 characters and an intro up to 2,000; the field stops
taking text at the limit. Leave them blank for the default subject, `Book accommodation: completed`
for a finish or `Book accommodation: needs a human` for a hand-off. Whatever you
write, the notice lists every collected value below the intro, so a short
subject never hides what the guest said. See [Operator notices](#operator-notices)

**Include AI summary** adds a labelled, background-generated note beneath those
values. It covers relevant details the routine did not collect and uses the
agent's response language where configured, otherwise the conversation's
language. If the model call fails, the notice still sends without the note.
for what the team receives.

**Send with** chooses which notify skill delivers the notice — stored as
`operatorNotice.skillName` on the ending. Leave it on **Default** and the
notice follows the agent's usual contact chain; name a skill instead and the
notice goes to that skill's own recipients and webhook. Valmora's booking
routine names its `notify_bookings` skill on the **Booked** ending, so the
line under the select reads `Sends to marta@valmora.example` — the recipient
configured on that skill, read live each time the notice sends rather than
copied onto the routine. A **Hand off** ending offers the same select, since
it always notifies.

**Replies go to** chooses where reception's reply to the notice email lands —
stored as `operatorNotice.replyToSlot` on the ending. It lists the routine's
email fields, plus **No reply-to**. Pick `guest_email` on Valmora's **Booked**
ending, and when Marta hits Reply, her answer goes to the address the guest
gave in the chat. Radioso only ever uses the field you pick: a gift booking can
collect the buyer's address and the recipient's, and only you know which one
reception should answer. A notice you turn on, or a new **Hand off** ending,
starts on the routine's email field when it has exactly one; with several, it
starts on **No reply-to** until you choose. When the guest never gave that
field, the email goes out with no reply-to. Rename the field and the ending
follows; the editor will not remove a field an ending replies to.

When the routine has an email field and a notifying ending's **Replies go to**
is **No reply-to**, a note under the select reads "Replies won't reach the visitor. Choose
their email field." The ending still saves and the routine still publishes, so
a routine with nobody worth replying to stays as it is.

A step the visitor keeps answering without giving what it needs is asked again
up to three times, then asks differently once. When some branch row leads to a
**Hand off** ending, a visitor who still gives the step nothing goes to a
person: the routine ends on that step, tells the visitor someone will continue,
and notifies your team without running the **Hand off** ending's own message or
completion export — the visitor never confirmed whatever that ending would
submit. A routine with no **Hand off** ending keeps asking differently instead.

### Read validation notes

The editor validates while you work. A note appears next to the row or field that
needs attention, keeping the issue beside the part of the flow you edit. Common
notes identify a missing branch target, a step that has no path to an ending, an
unset required skill input, a value whose type conflicts with a comparison, a
missing webhook destination for completion export, or an ending's **Send with**
skill that is no longer an enabled, routine-named notify skill on the agent
(`operator_notice_skill_unavailable`). The select shows that skill's name as
**(unavailable)** next to the note. An ending whose **Replies go to** names a
field that is no longer an email field gets `operator_notice_reply_to_slot_invalid`,
and its select shows that field as **(not an email field)**.

The **Replies go to** reminder (`operator_notice_reply_to_unset`) sits outside
these validation notes and never stops the routine from saving or publishing, and
so does `mutable_slot_not_correctable`, Ray's note on a field marked **Editable
after completion** that no visitor can change (see
[Changes after a routine ends](#changes-after-a-routine-ends)). So does
`ending_tells_no_one`: a **Finish** a run can reach with **Notify the team** off
and no tool, action, or approval step on the way but a search, so nobody outside
the chat hears of it and its reply promises no follow-up. The ending's editor says
so under **Notify the team**, and Ray reports it with the other advisories. Both
read from the agent's skill catalog which skills are searches.

## Map

Choose **Map** from the header's overflow menu to read the routine as a graph — the trigger, every step, every
ending, and the branches between them — over the full width of the window. Close it
to return to the document.

Two line styles carry the reading. A solid line is a **Rule** — the branch resolves
in code from a captured value, a skill outcome, a field comparison, or a repeat
count, and takes the same edge every time its condition holds. A dashed amber line
labelled **AI decides** is an `llm` branch, where the model judges the condition in
whatever words the visitor used. A branch that states no condition is the plain
onward path, drawn as a bare arrow.

Under the graph, a count says how much of the routine is settled: *3 of 4 branch
decisions are rules*. A routine that reads mostly amber varies more from
conversation to conversation than one that reads mostly solid, which is the number
to check before publishing a flow that has to behave the same way twice.

Select a step to read what it does and where it can go next, in the order its
branches are evaluated. **Show conditions** prints every condition onto the graph at
once, so a whole routine can be read without clicking through it.

The map also names any declared variable that no step captures. A variable in that
state can never be filled, and seeing it here beats discovering it in a live
conversation.

## Try a routine before it ships

Choose **Test** to open the agent's **Test Chat** with the draft selected.
The routine can activate and run turn by turn in that conversation, then returns
to normal answering when it finishes.

- The draft holds the edit you just made alongside the rest of the agent's
  unpublished work, so the test exercises the routine exactly as a publish would
  ship it.
- The routine has to be **Live**: one that still reads **Draft** sits outside
  the agent draft's activation set, so **Test** is disabled until you switch
  it over with the round button beside the pill.
- Each test conversation is private to you and keeps the revision it started on.
- A step that answers from your documents shows the **Sources** its reply
  cites, as the Inbox shows them, and each source opens its document, so you
  can check what the step's answer rests on. They show even when the agent
  hides citations from visitors.

Use the test to check the trigger, information collection, skill bindings,
branches, endings, and handoffs before you publish the agent.

Cards a step shows work in the test as they do for a visitor: **Select** fills
the step's `item` value, and a typed answer such as "the second one" or a
card's title resolves to the same card. A comparison sends a tap to both
versions; a version whose own reply never showed that card reads it as the
card's title, typed.

A private test keeps skills with outward effects off by default. A tool step
that calls an external MCP tool, a webhook, or a customer email or Slack skill
reports `failed` with the reason *skills are off in this test*, and the
routine takes its failed branch — so you can watch that branch without
sending anything real. Choose **Run skills for real** in the Test chat actions
menu to start a fresh private test where every skill runs exactly as it would
for a customer, emails and all. Retrieval skills run in both modes, and test
values still stand in for context variables either way. Action steps, handoffs,
and completion export stay off in every private test.

A notify skill delivers through the saved conversation, so it stays off in
every private test, with or without **Run skills for real**. **Retry** on a
failed attempt re-runs the turn, so a skill the first attempt already fired
fires again. **Run evals** from Test Chat always replays with skills off, and
an eval case captures only from a test that kept skills off.

## Completion export

Open the document's **Endings & information** disclosure to find the
**Completion export** panel, which lets a routine send its collected values to a
workspace webhook destination when it reaches selected terminal kinds. Enable
the export, choose the destination, then select `complete`, `handoff`, or both.

The routine uses a `webhook_call` skill, commonly named `completion_export`, to
reach the destination. The stored configuration identifies the destination by
its stable id, so a destination name can change while routines continue to point
at the same destination.

```json
{
  "completionExport": {
    "enabled": true,
    "triggerKinds": ["complete"],
    "destinationRef": "9ce5f2c1-8e47-47d3-b75d-8608e1a4be52"
  }
}
```

When the terminal matches `triggerKinds`, the runtime emits a `webhook.send`
action. The action worker resolves the destination, signs the JSON body with its
secret, and delivers it through the action outbox.

### Operator notices

A routine's ending decides two separate things. Its kind decides who has the
conversation next: a hand-off moves it to a person, a finish leaves it with the
agent. Its notice decides whether your team hears about it: every hand-off sends
one, and a finish sends one when **Notify the team** is on. **Send with** decides
where the email and webhook go — the agent's usual contact chain, or the recipients
and webhook on a notify skill the ending names (see [Finish or hand off](#finish-or-hand-off)).

When a routine reaches a hand-off, or a routine with one ends stuck on a step
its visitor did not answer (see [Finish or hand off](#finish-or-hand-off)), the
chat turn sends the reply, requests human ownership of the conversation, and
queues a `handoff.notify` action. The reason is `routine_handoff` for the
terminal, `routine_stuck` for a stuck routine, and `routine_consent_declined` for
a consent the visitor declined (see [Ask for consent first](#ask-for-consent-first)). When the turn reaches a finish
that notifies, it sends the reply and queues a `completion.notify` action; the
agent goes on answering the visitor, and nothing appears in the Inbox. An ending
with no **Send with** skill sends its email to the agent's contact recipients and
its webhook to the contact webhook, when one is configured; an ending that names
a skill sends both to that skill's own recipients and webhook instead. Either way,
the notice also posts to the Slack escalation channel when the workspace has one
— **Send with** has no effect on the Slack post.

The email reads as plain prose for whoever picks it up, not a log: it carries

- the subject: the ending's **Subject** with collected values filled in, or the
  default for its kind;
- the headline, then the ending's **Intro** when it has one;
- every value the routine collected — its declared slots, keyed by slot key, in
  the order the routine declares them;
- the page the conversation started on, when the conversation has one.

When the ending names a **Replies go to** field and the visitor gave that
address, the email's reply-to header is set to it, so reception answers the
guest by hitting Reply.

The Slack post carries the same subject, headline, intro, collected values, and
entry page as one block of text, led by the subject line. Before posting, the
text escapes `&`, `<`, and `>`, so a collected value or an authored intro can't
open a channel mention like `<!channel>` or a labelled link
(`<https://example.com|label>`). `*bold*`, `_italic_`, and `` `code` `` still
format, and Slack auto-links any bare URL the text contains. The webhook body
carries the ids, the reason, the routine, the collected values in that same
order, the authored subject and intro, and the reply-to address as JSON fields;
the entry page appears only in the email and Slack text, and the Slack post has
no reply-to. If the routine is deleted before the
notice goes out, the collected values still arrive, in storage order rather
than declaration order.

A booking desk that receives a "Book accommodation" notice reads the program,
dates, and guest name in the notice itself instead of opening the transcript
first. Slot values that are text, numbers, or yes/no appear in the notice; a slot
holding a structured value is left out of it, and a
[sensitive](#sensitive-values) one is listed without its value. Dates appear as the routine stored
them (`2026-10-12`), which reads the same in every language on your team. A
`{{slot.<key>}}` in the subject or intro whose value the routine never collected
shows a dash (`—`), and the notice still goes out. The email is plain text and
ends with an `Open:` line that opens the conversation in the dashboard; the
webhook body is documented under
[Operator notifications](../docs-portal/content/api/agents-and-skills.mdx).

Test Chat never sends a notice. A test turn that reaches an ending that notifies
shows what the notice would say — its kind, subject, and body, and the address
replies would go to — in the turn's trace instead.

## See how a routine does

Once a routine is live, **Audience Pulse** shows how its runs went over the
report's 30 days. The report counts every run started in the period on a
visitor channel; test chats and eval replays are left out. A run lands in one
bucket by how it ended:

| Bucket | The run |
|---|---|
| Completed | reached an ending you wrote; **handed off** counts the hand-offs among them |
| Dropped | ended before an ending: the visitor left or moved on |
| Stuck | could not go on |
| Declined consent | ended when the visitor declined a consent check |
| In progress | had not ended when the report was saved |

The **Routines completed** tile gives completed runs as a share of runs started,
with the change against the 30 days before once at least 20 runs started in both
periods and run history covers all of them. Run history starts when the
installation applies the migration that records it, so the change first appears
60 days after that. The **Routines** section lists the 20 busiest routines by
runs started; its totals count every routine that ran in the period. A routine
none of whose versions can be read any more, one deleted with its agent, say,
shows as **Unnamed routine** when it ran in the period and is left out when it
did not.

Opening a routine shows each step in authored order, named from the published
release, with how many runs reached it and how many dropped or stuck runs stopped
there. Every run reached the step its version starts on, the step with the lowest
ordinal, and a dropped or stuck run that never moved on stopped there. A consent
check counts under the step it guards. Steps the published release no longer
has, which runs in the period still walked, follow the current ones, marked "no
longer in the routine". A routine lists up to 40 steps, and the section up to 100
across routines: each routine's most-stopped step, then its other stopped steps,
then the rest, the busiest routine first at each pass. Runs that stopped at a
step left out count under "stopped at steps not listed".

A workspace whose visitors ran routines but asked no questions in the 30 days
still gets a report when it refreshes: the routines section, empty question
figures, and no summary. That report makes no model call and takes nothing from
the Audience Pulse quota.

The dropped and stuck runs list a page at a time, the latest to end first. The
list holds the runs the report counted: a run that ends after the report was
saved waits for the next refresh.

```http
GET /api/v1/quality/audience-pulse/routines/{routineId}/stopped-runs?reportGeneratedAt=2026-11-19T06:00:00.000Z&stepId=ask_order_number
```

`reportGeneratedAt` is the `generatedAt` of the report on screen, and the runs are
read from its period. `stepId` is optional. The route takes a dashboard session
with `workspace.quality.read` and `workspace.history.read`; it answers 409
`AUDIENCE_PULSE_REPORT_CHANGED` once a newer report is saved, and 404
`AUDIENCE_PULSE_ROUTINE_NOT_IN_REPORT` for a routine the report does not list.

The same figures are on `GET /api/v1/quality/audience-pulse` under `routines`, in
a shared Audience Pulse link (without the runs), and in Ray's `audience_topics`
tool.

## How a routine goes live

A routine is one of the agent's scoped editable areas, alongside directives,
skills, and context variables. All four share one publication boundary: the agent
revision. **Review & Publish** on the agent snapshots directives, skills, context
variables, and routines together, and that snapshot serves conversations. Editing
a routine changes what the agent will serve after the next Review & Publish, and
nothing before it.

A conversation pins one agent revision for its whole life. A visitor part-way
through a routine finishes on the version they started with, while you work on
the next one.

Each routine carries an `enabled` flag — the switch on its row in the routine
list, and the **Draft** and **Live** pill in the editor header, flipped by the
round button beside it — set through the same update call as the rest of its
content:

```http
PATCH /api/v1/agents/{agentId}/routines/{routineId}
```

Switch a routine to **Draft** to take it out of play while keeping everything
you built. That is what you want when you are comparing agent behavior with
and without it, or parking a flow you are still working out; switching it back
to **Live** restores the routine exactly as you left it. Either way, the
change only reaches customers after the next Review & Publish.

The rest of the authoring API is create, read, update, and delete under
`/api/v1/agents/{agentId}/routines`, plus
`POST /api/v1/agents/{agentId}/routines/{routineId}/validate` for the full
validation report.
