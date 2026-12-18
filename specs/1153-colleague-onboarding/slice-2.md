# Build spec: Slice 2, the hand-off proven (#2050)

**Branch**: `feat/onboarding-hand-off-proven` (this spec ships with PR 1)
**Created**: 2026-12-18
**Status**: Draft. Waiting on the owner decisions in section 14
**Issue**: #2050, slice 2 of #1153. The parent spec is `spec.md`: slice 1 has shipped, and this spec reuses its brief, cards, modes, proactive messages and jobs without restating them.
**Input**: `spec.md` §17 to §19; #2050; `.context/onboarding-research/design-v2-fable.md`, from which this spec uses:
- solo beat 5 and CX-lead beat 5;
- the "Mail not configured" and "Test notice never arrives" rails;
- the no-typing path.

It also uses slice 1's build log. In this slice, the owner says who should get a hand-off, a test notice reaches that person, and their click on the link inside it turns "Hand-off tested" green.

Citations are `path:line` from the repo root, read on `main` at `9272b43d44`. The examples use the invented Stillwater Retreat (`stillwater.example`), its owner Maya (`maya@stillwater.example`) and its assistant, Mira.

## What slice 1 left for this slice

- The plan's `hand_off_tested` never reaches `done`.
  - It is `todo` with no destination and `in_progress` otherwise (`backend/src/modules/onboarding/setupOutcomes.ts:39-52`).
  - Its detail reads the latest notice from a production conversation (`backend/src/db/repositories/setupOutcomeFactsRepository.ts:105-123`).
  - It has no dashboard link, so it never holds setup open (`backend/src/modules/operatorCopilot/dashboardLinks.ts:66-82`). Ray's prompt says it is "never `done` yet" (`backend/prompts/copilot/system.md:34`).
- The job description has a fixed hand-off item with no line (`backend/src/modules/onboarding/domain/jobDescription.ts:135`). The card renders it as "My guess, not tested" (`frontend/components/onboarding/cards/job-description.tsx:52-55`).
- The first-conversation card reports what the notice came to and where it went (`backend/src/modules/onboarding/domain/handOffDelivery.ts:32-64`, `frontend/lib/onboarding/first-conversation.ts:47-51`).
- No card asks who gets a hand-off, and no slot holds the answer (`backend/src/modules/onboarding/contracts/slots.ts:86-170`).
  - The only address onboarding knows is the site's `contact_email` from the first read (`backend/src/modules/onboarding/firstReadJob.ts:161-163`), and nothing reads it.

## Decisions at a glance

| # | Decision | Section |
|---|----------|---------|
| D1 | `notify_destination` needs no fix: slice 1 PR 1 (#2055) moved it off `workspace_webhook_destinations` and onto the delivery resolver. What it still misses, webhook notices, is D4 | Where the code disagreed |
| D2 | The hand-off card's click is the approval. Its answer writes the Notify Human (`contact_human`) destination through `AgentSkillsService`. That is the service the `agent_skill` proposal applies through, so validation, the config merge, the audit and the confirmation mail are the same. Ray never types an address into a tool and never sees a webhook URL. `propose_skill_config` is unchanged and stays in default mode only (owner decision 1) | 5.3 |
| D3 | A test notice is a notice of kind `test`. `NoticeTestService` in `operatorNotifications` sends it over `resolveForAgent`, `planNotificationEmail` and `deliverNotification`, so it uses the agent's real destination, recipient policy, mail driver and webhook. It has no conversation, no Slack post, no administrator fallback and no per-conversation cap. It does not count against the plan's notice allowance; its own cap is 3 a day per workspace (owner decision 5) | 3.1 |
| D4 | `notification_deliveries` gains `channel`, `webhook_host`, `received_at` and the kind `test`, and `conversation_id` becomes nullable for tests only. The webhook of every notice now leaves a row. One migration, 293; no new table | 2.1, 3.4 |
| D5 | Each test copy carries its own receipt link. The token is a stateless HMAC that names a delivery row id chosen before the send, under a purpose key derived from `SESSION_COOKIE_SECRET`, and it lasts 7 days. `GET` shows a button and `POST` records `received_at` once. Every bad token gets the same 410 page | 3.3 |
| D6 | `hand_off_tested` is `done` in either of two cases. A test copy to an address in the agent's current destination was received. Or a webhook notice to the current webhook was delivered after the destination last changed (owner decision 2). A changed destination turns it back to amber | 4 |
| D7 | "I'll watch the Inbox" is a brief answer, offered only when the server cannot send mail. The outcome reads `in_progress` with the detail `inbox_only`, which setup guidance counts as skipped (owner decision 3) | 4.1, 5.6 |
| D8 | The hand-off card follows the procedure in both paths and arrives by event, so it fills the drafting wait. The job description waits for it as it waits for any open card | 5.1 |
| D9 | The signup address is offered through a new `OperatorAddress` port (the operator's verified login), and the interview never preselects it. The site's `contact_email` is the second offer. An address typed in the composer becomes a candidate; it is a destination only once clicked | 5.2 |
| D10 | An address that is not a verified member gets the existing confirmation mail the moment it is written. The test waits, then sends itself once the address confirms | 5.5 |
| D11 | Team rail. A helpdesk intake address is an email destination with D10's wait. The helpdesk is a closed enum used for the card's help link and telemetry. The card sends teammate invites through `POST /api/v1/account/invitations`; Ray never invites | 5.6 |
| D12 | Mail-missing rail: a `MailCapability` port over `resolveMailDriverName`. The webhook is written by the same card answer. Its URL never enters the thread, a slot, Ray's context or a log | 5.6 |
| D13 | The no-typing path is the second action on the sources card. It records `setup_pace`, and reconcile assumes the procedure from the first read. Voice and name use the job description's existing assumed fallbacks, and every interview card gets an assumed variant answered with `{keep: true}`. Five clicks: URL, confirm the address, sign, go live, open the link (owner decision 4) | 6 |
| D14 | A skipped procedure drafts the message-taking routine. Today it leaves the job description waiting for good, and the no-typing path needs this fixed | 6.3 |
| D15 | Ray gains one tool, `send_test_notice`, in both modes. `show_onboarding_card` gains `hand_off`, and `record_brief_answer` gains `hand_off_address`. No new onboarding-only tool | 5.4 |
| D16 | One new job kind, `onboarding.hand_off_test`, runs on `background_jobs`. The test route itself is synchronous. No AMQP payload, queue or worker-dispatch change | 10 |
| D17 | Test copies use a new mail kind, `operator_notice_test`, which the `log` driver redacts, so a receipt token never reaches a log | 3.1 |
| D18 | The test notice and the receipt page are interface copy in English, like every notice and the confirmation page today (owner decision 6). Ray's lines come from prompts. Card chrome is in the English and German onboarding pack | 8 |

## Where the code disagreed with the inputs

| Input said | Code says | This spec |
|---|---|---|
| #2050: "Fixes `notify_destination` reading the wrong table, if slice 1 has not already" | Slice 1 fixed it (#2055, `111212e77f`). `getOutcomeFlags` reads only directives, routines and credentials (`backend/src/db/repositories/workspaceSetupStateRepository.ts:50-55,80-107`). The old step maps to `hand_off_tested` (`backend/src/modules/onboarding/setupOutcomes.ts:98-103`), which takes its destination from the resolver (`backend/src/app/composition/setupOutcomes.ts:13-18`). Still missing: a notice's webhook leaves no row (`backend/src/modules/operatorNotifications/notificationDelivery.ts:172-179`). So under the `log` driver, a hand-off whose webhook did deliver still reads `mail_not_sent` | D1, D4 |
| §18: the destination is proposed "through `propose_skill_config`" | The tool's `config` is a free record the model writes (`backend/src/modules/operatorCopilot/tools/agentSkills.ts:29-41`). A notify webhook URL is its own signing secret (`backend/src/modules/chat/services/actions/emailWebhookSink.ts:247`) and is kept from Ray on purpose (`backend/src/modules/skills/capabilities/notify.ts:39-45`). A new agent has no `contact_human` row: only migration 111 seeded one, as a one-off backfill (`backend/src/db/migrations/111_notify_and_completion_export_skills.sql:36-72`). Nothing forces that name on a create (`tools/agentSkills.ts:261`). The resulting card is a generic config diff, and onboarding renders bespoke cards only for `onboarding_bundle` (`frontend/components/onboarding/onboarding-view.tsx:230-244`) | D2; owner decision 1 |
| §18: "A test send carries a signed receipt link", through the notice path | Every notice type requires a conversation (`backend/src/modules/operatorNotifications/operatorNotification.ts:4,32`). Without one, four things go wrong:<br>- the resolver ignores the agent's skills and picks the owner (`backend/src/modules/chat/services/actions/contactSendActionHandler.ts:152-158`);<br>- admission refuses with `missing_context` (`backend/src/modules/operatorNotifications/notificationDeliveryAdmission.ts:91-97`);<br>- the recorder writes nothing (`notificationDeliveryLog.ts:112-113`);<br>- the dispatcher also posts to Slack (`backend/src/app/composition/builtIn/contactRoutineModule.ts:106-132`) | D3: a test service that sits below the dispatcher |
| §18: receipt "against a token on the delivery request" | `notification_deliveries` has no token or metadata column (`backend/src/db/schema.sql:3505-3519`). A notice's body is built once for every copy, and only the headers vary per address (`notificationDelivery.ts:94-122`) | D5: a per-copy footer, and a token that names the row. The row stores only `received_at` |
| §18: "a webhook, proven by a delivered test" | The webhook's outcome is thrown away. Success is `response.ok` (`backend/src/modules/chat/services/actions/webhookDelivery.ts:51-54`), and nothing records it | D4 records it |
| §18: the team rail "routes the notice to its intake address" | Confirmation is on by default (`backend/src/app/config/env.ts:257`). A non-member address is skipped as `skipped_unconfirmed` and sent a confirmation (`backend/src/modules/operatorNotifications/notificationRecipientPolicy.ts:214-221`). A verified member counts as confirmed (`backend/src/db/repositories/notificationRecipientStateRepository.ts:35-47`). When every address is skipped and there is no webhook, the notice goes to the owners and admins instead (`notificationEmailPlan.ts:130-139`), which would make a test look sent | D10. Tests never fall back |
| §18: "Ray offers teammate invites" | Invites are account-level, under `account.users.manage` (`backend/src/app/http/routes/accountUserRoutes.ts:142-156`). They are also a never-list exclusion for Ray: "identity administration, not a copilot action" (`backend/tests/unit/operatorCopilot/catalogCoverage.ts:444-449`, `backend/src/modules/operatorCopilot/neverList.ts:11`) | D11: the card sends them on the operator's click |
| §18: "signup email offered" | Onboarding holds no address. A brief carries `operatorUserId` only (`backend/src/modules/onboarding/contracts/briefs.ts`), and `HandOffDestinationPort` answers with a boolean (`backend/src/modules/onboarding/contracts/setupOutcomes.ts:133-136`) | D9: the `OperatorAddress` port |
| §17: the no-typing path "needs the assumed-origin variant of every card" | Skipping the procedure writes `skipped` and enqueues nothing (`backend/src/modules/onboarding/briefService.ts:112-125`), and `waitsOf` waits until the procedure is `settled` (`domain/jobDescription.ts:83-91`). So the Skip on the procedure card (`frontend/components/onboarding/cards/question.tsx:53`) leaves the job description waiting for good. `assumed` is written only for a skipped voice and at signing (`backend/src/modules/onboarding/interview.ts:425`, `domain/jobDescription.ts:199-203`) | D13, D14 |
| A receipt link in a mail is safe in a log | The `log` driver prints an `operator_notice` in full unless the copy has a `listUnsubscribeUrl` (`backend/src/modules/mail/emailService.ts:176-189`) | D17 |

## 1. Modules and boundaries

```
frontend: hand-off card ── copilot turn with cardAnswer · test route · account invitations ──┐
                                                                                              v
onboarding ──ports──> composition <──implements── operatorNotifications
 (hand_off slot,       (app/composition/onboarding.ts,       (NoticeTestService, receipt signer and
  card plan, outcome    onboardingCopilot.ts,                 route service, delivery log)
  rule, test job)       contactDelivery.ts)                         ^ TestDestinationResolver port
                              │
                              └─ wires over: agentSkills (AgentSkillsService), chat (ConfiguredContactDeliveryResolver,
                                 operator notice destinations), mail (resolveMailDriverName), users, account access
operatorCopilot ── CopilotNoticeTestPort ──> composition ──> NoticeTestService   (send_test_notice)
public /api/v1/notice-receipts ──> NoticeReceipts (operatorNotifications) ──> NotificationDeliveryRepository
```

| Module | Knows | Must not know | Ports it exposes (consumer) | Ports it consumes |
|---|---|---|---|---|
| `operatorNotifications` (extended) | What a test notice is and what it says; the receipt token; recording webhook rows, test rows and receipts | Agents' skills, how a conversation's destination is resolved, onboarding, Ray | `NoticeTestService.send` (test route, composition); `NoticeReceipts.confirm` (public route); `NoticeReceiptTokenSigner` | `TestDestinationResolver` (one method, shaped like `resolveForAgent`); the planner's existing policy and admission ports; `NotificationDeliveryRecorderPort`; the mail and webhook senders |
| `onboarding` (extended) | The `hand_off` and `setup_pace` slots; where the hand-off card sits; what each answer means; the outcome rule; when a test waits; the assumed procedure | Skill config, the name `contact_human`, mail drivers, recipient-policy internals, tokens, Ray | `OnboardingInterview` card methods (Ray, through composition); `SetupOutcomesReader` (same name) | New in `contracts/handOff.ts`: `HandOffDestinations` (`describe`, `set`), `HandOffTests` (`send`), `MailCapability`, `OperatorAddress`. `HandOffDestinationPort.hasDestination` becomes `describe` |
| `operatorCopilot` (extended) | `send_test_notice` as a schema, a guard and a mapping; `hand_off` in the card enum; the hand-off part of the onboarding context block | Notices, tokens, slots | — | `CopilotNoticeTestPort`, declared in `operatorCopilot/contracts`; `CopilotOnboardingPort` (same methods) |
| `agentSkills`, `chat`, `mail`, `account` | Nothing new, except that the callers of `deliverNotification` pass the webhook's host | Onboarding | Existing services | — |
| Composition | The defaults for a new `contact_human` row (the shape migration 111 seeds, `111_notify_and_completion_export_skills.sql:35-60`); the public-URL check on a webhook; which resolver backs tests | Product rules | — | Everything above |

**Dependency direction.**
- `chat` imports `operatorNotifications` (the sink calls `deliverNotification`), so `operatorNotifications` must never import `chat`. The test service takes the resolver as a port.
- `onboarding` imports only `shared/` and its own contracts, never `operatorCopilot`.
- The rules that hold are `no-cross-module-internals` and `no-domain-module-imports-operator-copilot` (`backend/dependency-cruiser.config.cjs:31-58`), plus the architecture ratchet's rule against new cycle edges.
- Each backend PR runs `cd backend && pnpm run lint`.

**File count.** The slice is spread across four modules, because its substrate (a notice nobody has ever tested) sits in `operatorNotifications`, and onboarding only asks for it. No shared type is duplicated across that boundary: onboarding's ports carry addresses, hosts, enums and dates.

## 2. Data model

### 2.1 Migration `293_notification_delivery_channels.sql`

Renumber at PR time; `292_onboarding_briefs.sql` is the latest migration on `main`. Run `pnpm run db:schema`, which writes `backend/src/db/schema.sql`, and `pnpm run db:types`, which writes `backend/src/shared/infra/kysely/schema.ts` (`backend/package.json:50,56`). Commit both.

```sql
SET LOCAL lock_timeout = '3s';

ALTER TABLE notification_deliveries
  ADD COLUMN channel TEXT NOT NULL DEFAULT 'email',
  ADD COLUMN webhook_host TEXT,
  ADD COLUMN received_at TIMESTAMPTZ,
  ALTER COLUMN recipient_email DROP NOT NULL,
  ALTER COLUMN conversation_id DROP NOT NULL,
  DROP CONSTRAINT notification_deliveries_kind_check,
  ADD CONSTRAINT notification_deliveries_kind_check
    CHECK (kind IN ('contact_request', 'approval', 'handoff', 'completion', 'test')) NOT VALID,
  ADD CONSTRAINT notification_deliveries_channel_check
    CHECK (channel IN ('email', 'webhook')) NOT VALID,
  ADD CONSTRAINT notification_deliveries_channel_address_check
    CHECK ((channel = 'email') = (recipient_email IS NOT NULL)
       AND (channel = 'webhook') = (webhook_host IS NOT NULL)
       AND (webhook_host IS NULL OR (webhook_host = lower(webhook_host) AND length(webhook_host) <= 253))) NOT VALID,
  ADD CONSTRAINT notification_deliveries_conversation_check
    CHECK (kind = 'test' OR conversation_id IS NOT NULL) NOT VALID;

ALTER TABLE notification_deliveries VALIDATE CONSTRAINT notification_deliveries_kind_check;
-- … VALIDATE each of the other three …

-- A notice has at most one webhook row; email rows keep UNIQUE (request_id, recipient_email).
CREATE UNIQUE INDEX notification_deliveries_request_webhook_key
  ON notification_deliveries (request_id) WHERE channel = 'webhook';
```

| Column | Meaning |
|---|---|
| `channel` | `email`: one address of one notice, as today. `webhook`: the notice's webhook |
| `webhook_host` | The webhook URL's host, lowercased. Never the URL, which is the webhook's signing secret |
| `received_at` | Set once, when someone confirms a test copy through its link |
| `kind = 'test'` | A test notice. It has no conversation, and its `request_id` is the test's own id |

- **Rows that already exist.** All of them read `channel = 'email'` and satisfy every constraint. A real notice keeps its conversation, and only a `test` row has none.
- **Upserts.** An email row's upsert keeps its `ON CONFLICT (request_id, recipient_email)`. A webhook row's conflicts on the new partial index. A row that reads `sent` is still never overwritten (`backend/src/db/migrations/252_notification_deliveries.sql:1-3`).
- **Erasure.** Real rows are unchanged: they follow their conversation through the `ON DELETE CASCADE`. A test row holds an operator's own address and no visitor data. It goes with its workspace, and the agent goes to null when the agent is deleted. The schema contract's entry for `conversation_id` keeps its reason, plus one line: test rows have no conversation.
- **The daily allowance.** Test notices do not reserve the plan's allowance in `notification_delivery_outcomes` (owner decision 5). Their own cap of 3 a day per workspace counts today's test rows in `notification_deliveries`, so it needs no column.
- **Index for the proof read.** None is added. It is bounded by `notification_deliveries_agent_idx` (`backend/src/db/schema.sql:10153`).

### 2.2 The brief (no migration)

The slot keys follow the identifier pattern from slice 1, so they need no migration (`spec.md` §2.3). Their schemas live in `onboarding/contracts/slots.ts`.

| Slot | Value | Origin and status |
|---|---|---|
| `hand_off` | `{rail: email \| helpdesk \| webhook \| inbox, team: boolean, pick: signup \| site \| typed \| entered \| null, helpdesk: HelpdeskKind \| null, emails: string[] ≤ 5, webhookHost: string \| null, candidate: {email} \| null}` | `proposed`, origin `operator`, while it holds only a typed candidate. `settled`, origin `operator_choice` or `operator_kept`, once the card is clicked. `skipped`, origin `operator`, on a skip |
| `setup_pace` | `{assume: true}` | `settled`, origin `operator`, written by the sources card's second action |

`observed` gains `handOffTest: {destinationDigest, requestId \| null, waitingForConfirmation: boolean}`, where `destinationDigest` is SHA-256 over the sorted addresses and the host. That is what tells reconcile a test is waiting.

No slot or snapshot ever holds a webhook URL, a token or a delivery outcome. Outcomes are read live from `notification_deliveries`.

## 3. The test notice and its receipt

### 3.1 `NoticeTestService` (`operatorNotifications/noticeTest.ts`)

`send({workspaceId, agentId, skillName: string | null, actorUserId, requestId?})`:

1. **Destination.** It calls `resolveForAgent({workspaceId, agentId, skillName})`, the destination a hand-off from this agent would use right now, owner fallback included (`contactSendActionHandler.ts:177-243`). If the route is `via: none` or `contact_human_off`, it returns `{refused: "no_destination"}`.
2. **Plan.** It runs `planNotificationEmail` with the policy and admission but without an `administratorFallback`. That input is optional (`notificationEmailPlan.ts:130-139`), so an unconfirmed address reads `skipped_unconfirmed` instead of reaching an admin.
3. **Admission.** Admission takes a test subject. It skips the plan's daily email allowance and the per-conversation cap of 5 (`notificationDeliveryAdmission.ts:8,91-97`), and instead counts the workspace's test rows since the start of the UTC day. A fourth test that day returns `{refused: "test_notice_limit", resetsAt}`.
4. **Send.** It calls `deliverNotification` with `kind: "test"`, `conversationId: null`, and a delivery id per address chosen up front.
   - `RecipientDelivery` gains an optional `id`, and the recorder inserts with that id.
   - `noticeCopies` gains an optional `footerFor(email)` (`notificationDelivery.ts:94-122`). For a test copy, it returns that copy's receipt line.
5. **Webhook.** The notify webhook gets the hand-off payload's fields (`emailWebhookSink.ts:217-230`) with `test: true`, `reason: "test"`, `conversationId: null`, `routine: null` and `collected: {}`. It is signed as today and carries no receipt link.
6. **No Slack.** It never goes through `OperatorNotificationDispatcher`, so the account's Slack escalation channel gets nothing (`contactRoutineModule.ts:106-132`).
7. **Result.** It records each address and the webhook, then returns `{requestId, deliveries: [{channel, recipientEmail, webhookHost, outcome}], mailDispatched}`.

**What the copy says.** `operatorNotifications/noticeTestText.ts` holds interface copy in English, like `routineEndingNotificationText.ts`.
- The subject names the agent: "Test: Mira's hand-offs reach you here".
- The body says what the notice is for and names the agent and the workspace.
- The last line is the receipt: "Confirm it reached you: <link>".
- The mail kind is `operator_notice_test`. It is added to `EmailKind`, and the `log` driver redacts it (`emailService.ts:176-189`).

### 3.2 The test route

- **Path and body.** `POST /api/v1/agents/:agentId/operator-notice-destinations/test` sits in `backend/src/app/http/routes/agentSkillRoutes.ts`, beside `GET …/operator-notice-destinations` (`:150`). The body is `{skillName?: string | null}`, where null means the route a hand-off without a named skill takes.
- **Principals.** Only session principals with `workspace.agents.manage` may call it, as with the delivery log, because the answer names addresses (`docs-portal/content/api/agents-and-skills.mdx:771`).
- **Rate limit.** Five calls per 10 minutes per agent, through `createRateLimitMiddleware`, scope `notice_test.send`. The test cap of 3 a day per workspace applies on top.
- **Responses.** `200` returns the result of 3.1, and `409 no_destination` means there is no route.
- **Registration.**
  - The OpenAPI entry goes in `backend/src/app/http/openapi/paths/agentSkillsPaths.ts`.
  - The route-policy entry goes beside `backend/src/app/http/apiPrincipalRoutePolicy.ts:363`.
  - Ray reaches the route as `send_test_notice` (5.4).

### 3.3 The receipt link and route

**Token** (`operatorNotifications/noticeReceiptToken.ts`).

| Part | Rule |
|---|---|
| Payload | `{v: 1, a: "receipt", d: deliveryId, iat, exp}`. The id is the random uuid that 3.1 chose for the copy's row |
| Format | `base64url(payload).base64url(HMAC-SHA256)`, verified with `timingSafeEqual`, as in `notificationRecipientToken.ts:21-83` |
| Key | Derived from `SESSION_COOKIE_SECRET` under the label `radioso:notice-receipt-token`. It is never the recipient signer's key. No new env var |
| Lifetime | 7 days. `exp - iat` is checked against the maximum |
| Shared code | `operatorNotifications/signedToken.ts`, extracted from the recipient signer in a commit that only extracts, so the two signers share one HMAC helper |
| URL | `${publicApiBaseUrl(env)}/api/v1/notice-receipts?token=…` (`backend/src/app/composition/publicApiBase.ts:12`) |

**Route** (`backend/src/app/http/routes/noticeReceiptRoutes.ts`). It is mounted at `/api/v1` beside the confirmation routes (`backend/src/app/http/routes/index.ts:81`), and it follows their pattern (`notificationRecipientConfirmationRoutes.ts:20-22,42-63`).

- `GET /notice-receipts?token=` verifies the token and renders a page with one POST button, "Yes, I got it". It writes nothing.
- `POST /notice-receipts` (form field `token`) runs `UPDATE … SET received_at = now(), updated_at = now() WHERE id = $d AND kind = 'test' AND channel = 'email' AND outcome = 'sent' AND received_at IS NULL`.
  - If that updates nothing because the row was already received, it shows the same thanks page.
  - If the row is not recorded yet and the token is less than 2 minutes old, it answers `409` "Try again in a minute". This happens because the copy's row is written only after the whole send settles, webhook included.
  - Anything else answers `410`.
- **Audit and telemetry.** It records the audit event `operator_notification.receipt_recorded` with the workspace, agent, request and delivery ids, and no address. It also emits the telemetry event `notice.receipt_recorded`.

| Concern | Rule |
|---|---|
| Forgery and enumeration | Only an HMAC the server issued verifies, and the id inside is random. A bad MAC, a wrong version or action, an expired token and an erased row all get one 410 page with the same body |
| Replay | Idempotent: a second POST changes nothing and shows the thanks page |
| Mail scanners and helpdesk link previews | `GET` never writes, so following the link confirms nothing |
| Rate | `createRateLimitMiddleware`, scope `notice_receipt.public`, 60 an hour per `readRequestSource` digest, with a 60 s block (`notificationRecipientConfirmationRoutes.ts:42-50`) |
| What the page reveals | Nothing. It names no workspace, agent, address or sender, and has no links: "Thanks. Radioso recorded that this notice reached you." |
| Headers | `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Robots-Tag: noindex`, and a CSP of `default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'` |
| Logs | The route never logs the URL or the token, only the result enum |
| Forwarding | Anyone holding the mail can confirm it. That still proves the notice reached a person who could act on it, which is what the outcome means |

The route is not in OpenAPI: it is an HTML landing page, like the confirmation pages. It is listed with a reason in `backend/tests/contract/openapi-route-coverage.contract.test.ts`, as they are at `:47-48`.

### 3.4 Webhook rows for every notice

`deliverNotification` now records the webhook's outcome with the email rows: `sent` on a 2xx, `failed` on a throw. The host comes from the operator-notice sink and from `contact.send`, both of which call it.
- The delivery log and Ray's `list_notification_deliveries` show those rows.
- The first-conversation card reads both channels (4.3).
- Recipient alerts stay email-only (`notificationDeliveryLog.ts:49-60`), and a test raises none.

## 4. "Hand-off tested"

### 4.1 The rule (`onboarding/setupOutcomes.ts`, pure)

The first row that matches wins:

| # | When | State and detail |
|---|---|---|
| 1 | No destination and no Inbox choice | `todo`, `no_hand_off` |
| 2 | A received test copy to an address in the current destination | `done`, `received` |
| 3 | A delivered webhook notice to the current webhook, test or production hand-off, created after the destination's skill last changed | `done`, `webhook_delivered` |
| 4 | The brief's `hand_off.rail` is `inbox` | `in_progress`, `inbox_only` |
| 5 | The latest test or production hand-off notice | `in_progress`: `notice_sent`, `mail_not_sent` or `notice_refused {reason}` |
| 6 | Otherwise | `in_progress`, `destination_only` |

These additions are additive in `setupOutcomeDetailKinds` (`contracts/setupOutcomes.ts:19-42`) and in the OpenAPI enum:
- three new kinds: `received`, `webhook_delivered` and `inbox_only`;
- an optional `reason` on `notice_refused`, which is one of `skipped_unconfirmed`, `skipped_revoked`, `skipped_suppressed`, `skipped_cap` or `failed`.

`deriveSetupGuidance` reports `inbox_only` as `skipped`, so it never holds setup open.

### 4.2 Ports and facts

- `HandOffDestinationPort.describe({workspaceId, agentId})` returns `{emails, webhookHost, changedAt, via}` and replaces `hasDestination`.
  - It reads `resolveForAgent` and the `updated_at` of the resolving skill (`composition/setupOutcomes.ts:13-18`).
  - `changedAt` is null when the owner fallback or the agent setting resolves.
- `SetupOutcomeFacts` gains `handOff: {receivedEmails (≤ 25), webhookDeliveredAt, latestNotice: {outcome, channel, reason} | null}`.
  - `SetupOutcomeFactsRepository` reads it with `EXISTS` and `LIMIT` reads on `notification_deliveries_agent_idx`.
  - Production rows keep the `c.purpose = 'production'` join (`setupOutcomeFactsRepository.ts:105-123`). Test rows are read without it.

### 4.3 Consumers

- **Ray, default mode.**
  - `SETUP_OUTCOME_ROUTES` gains `hand_off_tested`, which points to the agent's channels tab, where `SkillList` renders (`frontend/components/dashboard/agent-view.tsx:846`). The outcome then counts toward `phase: setup` (`dashboardLinks.ts:66-82`), except under `inbox_only`.
  - `system.md:34` drops "never `done` yet" and states the rule in 4.1.
- **Plan column.** Detail copy in English and German (`frontend/lib/onboarding/copy.ts:39-43,176-180`). That map is `satisfies Record<OutcomeDetailKind, string>`, so it must change in the same PR as the enum.
- **First-conversation card.** `handOffResultOf` reads the conversation's rows across both channels (`domain/handOffDelivery.ts:47-60`). A delivered webhook is `handoff_sent`, with the host as its recipient.
- **Job description.** The hand-off item gets a line: where notices go and whether that is tested (`domain/jobDescription.ts:135`). It replaces the fixed "My guess, not tested" (`job-description.tsx:52-55`).

## 5. The hand-off card in Ray's thread

### 5.1 Where it sits

- **The planner.** `planInterview` (`domain/interviewCards.ts:68-93`) gains a branch after `!procedureAnswered`: `!handOffAnswered ? {card: "hand_off"}`, where "answered" means `settled` or `skipped`.
- **Ray can show it again.** `hand_off` joins `interviewCardTypes` (`:12`) and `showableCardTypes` (`:34`), so Ray can show it when the operator asks to change it.
- **How it arrives.** The card comes by the event `onboarding.hand_off_asked`, one per brief. That event is posted once the procedure is recorded, whether typed, chosen from a chip or skipped, or once it is assumed. A procedure typed into the composer has a turn that shows no card ("no card on a recording turn", from slice 1's eval fix), so the event is what brings the card.
- **No second copy.** `cardAfterAnswer` (`interview.ts:270-278`) never returns `hand_off`, so a procedure answered on its own card does not bring the card twice.
- **The job description waits.** Nothing new is needed for this:
  - the offer already refuses while a card is open (`jobDescriptionOffer.ts`, `card_open`);
  - it is asked for again after every answer (`interview.ts:332`).
- **On a signed brief** the card is `card_stale`. The settings page and `send_test_notice` still test the hand-off.

### 5.2 Data and answers

`present` returns:

```
{ agentName,
  candidates: [{kind: "signup" | "site" | "typed", email, needsConfirmation, sourceRef?}],
  current: {recipients: [{email, state}], webhookHost, via, enabled},
  mailConfigured, canManageRecipients, canInvite,
  helpdesks: HelpdeskKind[],
  test: {state: none | waiting_for_confirmation | sent | not_dispatched | refused | received | delivered, reason?},
  assumed: {pick: "signup"} | null }
```

- **Candidates.**
  - `signup` comes from `OperatorAddress`: the brief operator's `users.email`, offered only when `email_verified_at` is set (`backend/src/db/repositories/userRepository.ts:11,26,41,52`).
  - `site` is the `contact_email` slot.
  - `typed` is the `hand_off` slot's candidate.
- **States.** `current` and its states come from the existing operator-notice-destinations reader (`backend/src/modules/chat/services/actions/operatorNoticeDestinations.ts:12-25`), which is what the destinations port wraps.
- **Test.** `test` is read live, so every reload shows the latest state.

| Answer | Meaning | Who may give it |
|---|---|---|
| `{pick: "signup" \| "site" \| "typed"}` | Send notices to that candidate | `workspace.notification_recipients.manage` |
| `{email}` | An address typed into the card's own field (≤ 254, `z.string().email()`) | Same |
| `{helpdesk, email}` | A helpdesk's intake address | Same |
| `{webhook: {url}}` | The notify webhook. Offered only when `mailConfigured` is false or the team switch is on | `workspace.agents.manage` |
| `{inbox: true}` | "I'll watch the Inbox". Offered only when `mailConfigured` is false | `workspace.agents.manage` |
| `{keep: true}` | The assumed variant's preselection (6.2) | As for the pick |
| `{skip: true}` | Notices keep going to the owner, unproven | `workspace.agents.manage` |

The card type's permission is `workspace.agents.manage`. The answer checks recipient management itself, through composition, and refuses with `recipients_need_admin`. When the operator cannot manage recipients, the card says so and offers skip only.

### 5.3 What an answer does

Each answer goes through these steps in order. A failure gives the card back, as in slice 1.

1. **Is the card still asked?** `assertStillAsked` (`interview.ts:347-370`) checks the brief is open and unsigned, and the card is still the one asked.
2. **Claim the answer.** The claim digest in `observed.cardAnswers` covers the webhook's host, never its URL.
3. **Resolve the addresses on the server.** A pick names a candidate, never an address the browser sent.
4. **Write the destination.** `HandOffDestinations.set({workspaceId, agentId, actorUserId, delivery})` runs in composition over `AgentSkillsService`.
   - **No `contact_human` row yet.** It creates one in migration 111's shape: `notify` capability, target `notify_delivery`, `routine_named`, `exposedInputs: {message, email}`, `enabled: true`.
   - **A row exists.** It sets `config.delivery.recipientEmails` or `config.delivery.webhook`, and `enabled: true`. `mergeSkillConfig` replaces the address list whole and keeps the other key (`backend/src/modules/agentSkills/configMerge.ts:18-33`).
   - **Inherited from the service.** The service records its own audit (`backend/src/modules/agentSkills/service.ts:289`) and sends the confirmation mail for an address it adds (`:295`).
   - **Webhook check.** A webhook must be `https` and pass `assertPublicHttpUrl` (`backend/src/shared/domain/publicNetwork.ts:63-71`) at write time. The notify schema accepts any URL (`notify.ts:8-14`) and checks it only at delivery. A failure refuses with `webhook_not_public`.
5. **Record the choice.** It writes the `hand_off` slot, `settled`.
6. **Queue the test.** It enqueues `onboarding.hand_off_test` (5.5). An Inbox choice or a skip writes the slot and stops there.
7. **Ask for the job description.** It asks for the job description offer, as every answer does.

The operator's message is the card's label in the frontend's words. It never contains a URL. Ray's reply in that turn says a test is on its way and never says the test arrived.

### 5.4 Ray's tools and context

| Tool | Change | Modes | Notes |
|---|---|---|---|
| `show_onboarding_card` | The enum gains `hand_off` | onboarding | `endsToolUse` as today |
| `record_brief_answer` | New slot `hand_off_address`. It takes one address (≤ 254, `z.string().email()`); anything else returns `{refused: {code: "not_an_address"}}`. It writes the `hand_off` slot's candidate as `proposed`, so the card offers it to be clicked | onboarding | `recordsOperatorWords` as today |
| `send_test_notice` (new, act) | `{agentId?, agentName?, skillName?}`, returning the route's result through `CopilotNoticeTestPort` | default and onboarding, on the dashboard and MCP | Needs `workspace.agents.manage`; `verificationCost: 0`; provenance `sendOperatorNoticeTest`; MCP-eligible |
| `operator_notice_destinations`, `list_notification_deliveries` | Output gains `channel`, `webhookHost` and `receivedAt` | both, as today | Never a URL |
| `propose_skill_config` | Unchanged | default only | Owner decision 1 |

**Context block.** The onboarding block gains `handOff: {destination: {emails, webhookHost, via}, mailConfigured, proof, test: {state, waitingCount}, rail, pace}`. The emails are the operator's own config, which `operator_notice_destinations` already gives Ray. The URL is never in it.

**Prompt.** `backend/prompts/copilot/onboarding.md` gains these rules, all as prompt copy:
- The event's line asks who should get the hand-off. A recording turn never asks it.
- Addresses go through the card. Ray never confirms an address in its own words.
- Ray never says a notice arrived until `proof` reads `received` or `webhook_delivered`.
- On a server without mail, Ray names the two choices.
- Under `pace: assume`, Ray asks nothing.

**Coverage.**
- `send_test_notice` gets entries in `operatorMcpDisposition.ts` and `capabilityProvenance.ts`. It also gets one in `catalogCoverage.ts`, mapping `sendOperatorNoticeTest`.
- The pinned onboarding set (`backend/tests/unit/operatorCopilot/operator-mcp-catalog.test.ts:334-347`) gains it.

### 5.5 Events and jobs

| Event or job | Posted when | Facts (ids, counts, enums only) | Card |
|---|---|---|---|
| `onboarding.hand_off_asked` | The procedure is recorded or assumed | `{mailConfigured, assumed}` | `hand_off` |
| Job `onboarding.hand_off_test` | An answer wrote a destination. One key per brief and destination digest, plus `…:confirmed` once after a confirmation | — | — |
| `onboarding.hand_off_test_result` | The job's outcome is not `sent`: `not_dispatched`, `refused`, or waiting for confirmation | `{channel, outcome, reason, waitingCount}` | none |
| `onboarding.hand_off_received` | Reconcile sees `hand_off_tested` turn `done` | `{proof: received \| webhook_delivered}` | none |

**The test job.**
- **Payload.** `{workspaceId, briefId, destinationDigest}`.
- **Skips.** It skips with `stale_destination` when the destination changed, and it skips a completed brief.
- **Waiting for confirmation.** If any chosen address reads `waiting_for_confirmation`, it sets `observed.handOffTest.waitingForConfirmation`, posts the result and skips with `awaiting_confirmation`.
- **Sending.** Otherwise it calls `HandOffTests.send`. The `requestId` is a uuid derived from the job key, so a retry sends under the same provider idempotency keys and updates the same rows (`notificationDelivery.ts:96-107`).
- **Attempts.** Two.

**Reconcile** (`briefService.ts:162-198`) gains three steps:
- it enqueues the test once more when it is waiting and every chosen address now reads `confirmed`;
- it posts `onboarding.hand_off_received` on the transition;
- in the no-typing path, it writes the assumed procedure (6.1).

The receipt comes in by `sync`. The view syncs on focus, and the operator returns from their mail tab, which fires it. It also syncs on the 15-second poll (`spec.md` §6.4), so the receipt is not a `waiting` item that would poll every 3 s.

### 5.6 The mail-missing rail and the team rail

**Mail missing.**
- `MailCapability.canSendMail()` is true when `resolveMailDriverName(env)` is neither `log` nor `noop` (`backend/src/modules/mail/emailService.ts:220-232`, exported at `mail/public.ts:4`).
- When it is false, the card leads with three things: the webhook, the Inbox choice and a link to `operators/mail-setup`. Email picks stay, labelled "this server can't send mail yet", because the address will be right once mail is set up.
- **The webhook** is written by the answer (5.3), and the slot keeps its host. A delivered test turns the outcome green with `webhook_delivered`.
- **The Inbox choice** writes only the slot. The owner fallback stays as it is, and the plan reads "Inbox only, your choice".

**Team.**
- **The switch.** The card's "Just me / A team" switch shows the team's options.
- **Helpdesks.** `HelpdeskKind` is `zendesk | freshdesk | help_scout | front | gorgias | other`. These are product names in a closed list. They pick the card's help link and are sent in telemetry, and nothing is ever matched against them.
- **The intake address** is an email destination with D10's wait. The confirmation mail becomes a ticket, someone clicks Confirm inside it, the test then sends itself, and its receipt link is clicked from the next ticket.
- **Invites.**
  - The card's invite field calls `accountApi.createInvitation(email, "member")` (`frontend/lib/api-account.ts:131`) once per address.
  - It is shown only when the operator holds `account.users.manage` (`canInvite`).
  - A teammate who accepts with a verified login counts as a confirmed recipient by membership. The card then offers to add them.
  - Ray may mention invites but never sends one.

## 6. Set it up without questions

### 6.1 The path

| Click | What happens |
|---|---|
| 1. URL, then "Set it up without questions" on the sources card | The answer is `{url, assume: true}`:<br>- the source is added;<br>- `setup_pace` is settled;<br>- `first_question` is skipped with origin `assumed`, so the crawl starts at once, unranked, and no first answer runs |
| (reading) | The first read lands, and reconcile writes `procedure` as `needs_person[0].situation`, origin `assumed`, `settled`, then enqueues assemble.<br>With no `needs_person`, the procedure is skipped with origin `assumed`, and assemble drafts the message-taking routine (6.3).<br>Either way, it posts `onboarding.hand_off_asked` with `assumed: true` |
| 2. Confirm the address | The hand-off card shows the signup address preselected as "my guess". `{keep: true}` writes it with origin `operator_kept`, and the test follows |
| (drafting) | The identity options run as today. The job description is then offered, using the voice and name it already assumes (`domain/jobDescription.ts:65-81`), with every assumed line marked |
| 3. Sign | As in slice 1 |
| 4. Go live | As in slice 1: `onboarding.go_live` posts the card |
| 5. Open the link on a phone | As in slice 1 |

The signup address is "offered, never assumed". It is preselected only on this path, which the operator chose, and nothing is written until the click. In the interview path the card preselects nothing.

### 6.2 The assumed variant of every card

- **What the card shows.** When a card's slot holds origin `assumed`, the card's `present` gains `assumed`.
- **How the operator answers.** `{keep: true}` sets origin `operator_kept`, which is already a slot origin (`contracts/slots.ts:13`). Any other answer replaces the guess.
- **When Ray may show it.** `allowedCards` includes a card whose slot is assumed, and `assertStillAsked` accepts it until signing.
- **Which cards.** The question card (for `first_question` and `procedure`), voice, name and `hand_off`.
- **On the job description.** The card says "My guess" for every item whose origin is `assumed`. Today only the hand-off item says that; the others say "chosen for you" (`frontend/lib/onboarding/copy-launch.ts:52`).
- **No typing.** No Ray turn is needed between the clicks, because every card arrives by event.

### 6.3 A skipped procedure (PR 1, a slice-1 bug fix)

- `waitsOf` counts `skipped` as answered (`domain/jobDescription.ts:83-91`).
- `recordAnswer` enqueues `onboarding.assemble` for a skip under the key `procedureDigest: "skipped"` (`briefService.ts:112-125`).
- `PackDrafter.procedure` becomes optional (`backend/src/modules/onboarding/contracts/reading.ts:197-211`, `backend/src/app/composition/onboarding.ts:175-190`).
- The draft service takes `messageTakingRoutine` on its brief input (`agentStarterPack/contracts.ts`), set by the onboarding adapter when there is no procedure. It then drafts nothing for the routine and writes the message-taking fallback from the purpose, or the agent's name when that is blank. The pack generator is told the routine is fixed (`routineFixed`), so its rules fit it and it writes no routine procedure. With no purpose and no name, the generator is skipped, no rules are drafted, and the fallback still comes in the caller's language. The assembly counts it as `origin: message_taking`, and the draft's origin telemetry reports it at info.
- The assemble job's payload accepts the digest `skipped` beside the 16-hex digest.
- The purpose prompt (`backend/prompts/onboarding/purpose.md`) works from the first question and the business facts when there is no procedure.
- `requiresHandOff` stays.

## 7. Unhappy rails

| Situation | What happens |
|---|---|
| The server's mail driver is `log` or `noop` | The card leads with the webhook and the Inbox choice. A test to an address records `not_dispatched`, the plan reads `mail_not_sent`, and Ray links to mail setup |
| The address needs confirming (helpdesk, the site's address, a teammate not yet joined) | The confirmation mail goes out on the write. The test waits, and the plan reads `notice_refused` with `skipped_unconfirmed`, which the copy words as "Waiting for support@… to confirm". Once the address is confirmed, the test sends itself |
| The confirmation is never clicked | It stays amber. Ray offers another address or a skip. The confirmation link lasts 14 days (`notificationRecipientToken.ts:11`) |
| The test arrives but nobody clicks | The plan reads "Notice sent. Not confirmed yet." The card offers Send again, Change address, or carrying on unproven |
| A mail scanner or link preview follows the link | `GET` writes nothing |
| The link expired, or is forged | The 410 page. Send again issues a new link |
| The webhook URL is not public, or not https | Refused at the answer with `webhook_not_public`; nothing is written |
| The webhook answers 4xx or 5xx, or times out after 10 s | The row is `failed`, and the plan reads `notice_refused` with `failed`. The card offers Send again or Change |
| The webhook accepts the notice but nobody reads it | Green as `webhook_delivered` (owner decision 2), worded as "Delivered to your webhook", not "received" |
| The day's 3 test notices are used | `test_notice_limit` with `resetsAt`. Ray says when the next test can go, and the card's Send again waits until then |
| The address was revoked or suppressed | `notice_refused` with the reason. The card offers another address |
| The operator cannot manage recipients | The card says an owner or admin chooses where notices go, and offers skip only |
| Slack is bound to the account | A test does not post there. Real hand-offs still do |
| The destination changes after the proof | The proof stops counting, and the plan goes back to amber |
| The address is changed on the settings page instead | The card and the plan read the live destination, so both follow |
| `contact_human` is disabled | There is no destination. Writing one through the card enables it, because the click is the consent |
| The no-typing path, and the first read found nothing | The procedure is skipped as assumed, so the routine is the message-taking one. The card offers only the signup address |
| The no-typing path, and the crawl is blocked | Slice 1's rails. The job description is built from what was read, with the name fallback |

## 8. Frontend

- **The card.**
  - `components/onboarding/cards/hand-off.tsx`, with `hand-off-team.tsx` and `hand-off-webhook.tsx` split out to keep each file small. It is registered at `components/onboarding/cards/registry.tsx:30`.
  - The answers are built in `lib/onboarding/card-answers.ts`. The data is parsed and the test state mapped in `lib/onboarding/hand-off.ts`.
  - After an answer, the card shows the test's state. "Send again" calls the test route directly, in the go-live pattern (`lib/onboarding/go-live.ts:14-62`). "Change" reopens the choices.
- **The webhook URL** is typed into the card and sent once, in the card answer. It never appears in the receipt label or the operator's message.
- **Invites** go through `accountApi.createInvitation`.
- **The plan and the first-conversation card.** The plan column gets copy for the new detail kinds, and the first-conversation card gets a webhook line.
- **Settings.** The Notify Human skill in `components/dashboard/settings/skills/SkillList.tsx` gets a "Send a test notice" button. `RecentNotifications` (`SkillList.tsx:318`) gets webhook rows and a Received mark.
- **The sources card** gets its second action beside the URL field (`cards/sources.tsx:84-117`), hidden once the card is answered. The question, voice, name and hand-off cards render their assumed variant with Keep and Change.
- **Copy.** About 45 new keys in English and German, in `lib/onboarding/copy-hand-off.ts`, spread into the pack the way `copy-launch.ts` is. Card chrome is short and literal. No assistant sentence appears in the code.
- **Tests.** Playwright covers the journeys. Unit tests cover only the card-answer mapping and the test-state parse. No assertions on markup.

## 9. Observability

No address, URL, token, prompt or completion appears in any log, metric, span or telemetry event.

| Kind | Name | Fields |
|---|---|---|
| Telemetry | `notice.test_sent`, `notice.receipt_recorded`, `onboarding.hand_off_chosen`, `onboarding.setup_pace_chosen` | Workspace, agent, brief and request ids; channel; outcome counts; `mailDispatched`; rail, team, helpdesk and pick enums; seconds from send to receipt |
| Metrics | `radioso_notice_tests_total{channel, outcome}`, `radioso_notice_receipts_total{result}` (`recorded`, `repeat`, `not_ready`, `invalid`), `radioso_notice_receipt_seconds` | Low-cardinality labels only |
| Spans | `notice.test_send` (address count, webhook as a boolean, outcomes), `notice.receipt` (result), and `onboarding.job` for the new job | Ids and enums |
| Audit | `operator_notification.test_sent` (actor, agent, request, address count, webhook as a boolean); `operator_notification.receipt_recorded`; the skill service's own audit on the card's write | Content-free |
| Product analytics | `onboarding.hand_off_received` and `onboarding.set_up_without_questions`, added to `backend/src/shared/analytics/productAnalyticsTypes.ts:15-20`, so activation on the no-typing path can be compared with the interview path (design-v2 §9) | As today |
| Logs | Test failures by error class; a refused receipt by reason enum, at info level; `onboarding_hand_off_test_waiting` | Ids only |

The `log` driver redacts `operator_notice_test` (D17). The rate limiters keep their existing audit.

## 10. Contracts and the message-queue review

| Contract | Change | Follow-ups |
|---|---|---|
| OpenAPI and SDK | `POST …/operator-notice-destinations/test`.<br>The delivery list item gains `channel`, `webhookHost`, `receivedAt` and the kind `test`, and `conversationId` and `recipientEmail` become nullable. The list is session-only (`agents-and-skills.mdx:771`), so no machine client depends on it.<br>The setup outcome detail gains `received`, `webhook_delivered`, `inbox_only` and `notice_refused.reason`.<br>The onboarding answers' slot enum gains `hand_off_address` | In each PR that changes the contract, run `pnpm run generate:openapi` and commit `backend/openapi.{json,yaml}`; run `cd typescript-sdk && pnpm run sync`; regenerate `packages/radioso-mcp-server/src/generated/openapiTypes.ts` |
| Public receipt route | Not in OpenAPI (an HTML page) | Coverage exclusion with its reason |
| Operator MCP | `send_test_notice` is added; the two delivery and destination tools' outputs widen | Disposition, provenance, coverage map |
| Notify webhook payload | A test sends the hand-off fields with `test: true` and `reason: "test"` | `agents-and-skills.mdx` "Webhook payload" (`:707`) |
| Card answers | `hand_off`, the assumed variants and `{url, assume}` on the sources card; carried in the turn's existing `cardAnswer` | Validated by the card type's schema; never persisted in full |
| Product-docs corpus | Resynced after each docs edit | CI gate |
| Workspace invalidation | None. The receipt arrives through `sync` | — |

**Message-queue review.**
- **New job kinds.** One, `onboarding.hand_off_test`.
  - It runs on the shared `background_jobs` table and is registered in `backend/src/app/composition/backgroundJobHandlers.ts`.
  - Its payload is ids only, validated by Zod, and fully determined by its key.
  - It makes two attempts with a request id derived from the key, so a retry never sends a second distinct mail.
  - A handler that finds its precondition gone returns `skipped` with a typed reason.
- **The test route** is synchronous and does not retry. The operator presses Send again instead of waiting through `chat.action_dispatch`'s 60 to 600 s retry delays (`backend/src/modules/chat/services/actions/actionDispatchJob.ts:50-51`).
- **Unchanged.** Real notices keep their outbox (`routine_action_requests`), their idempotency keys and their retries. The only change on that path is the webhook row.
- **Not touched.** No AMQP payload, no document-worker or crawl dispatch, no new queue and no new env var.

## 11. Tests

Backend work is test first.

| Area | Tests |
|---|---|
| `operatorNotifications` | The receipt signer: round trip, expiry, the max-age check, a wrong action, and a forged MAC. The shared helper keeps the recipient signer's tests green, unchanged.<br>`NoticeTestService`: no conversation; no admin fallback; no Slack; the test admission subject skips the plan allowance and the conversation cap, and refuses the fourth test of the day; a per-copy footer with the copy's own id; a webhook row for `sent` and for `failed`.<br>`deliverNotification` records the webhook for every kind.<br>The `log` driver redacts `operator_notice_test` |
| Routes (contract) | The test route: `200`, `409 no_destination`, the rate limit, the session-only rule.<br>The receipt `GET` writes nothing. `POST` records once and repeats idempotently; `not_ready` within 2 minutes; one 410 body for every bad token; the headers.<br>The OpenAPI coverage exclusion; the delivery list's new fields |
| Integration | Migration 293 on a database with existing rows (each constraint validates); the webhook upsert on the partial index; the receipt `UPDATE` races (two POSTs give one `received_at`); a test row survives conversation erasure untouched; the proof read uses `notification_deliveries_agent_idx` (no sequential scan on `notification_deliveries`) |
| `onboarding` domain | Each row of the 4.1 rule; a changed destination drops the proof; `inbox_only` counts as skipped in guidance; the planner puts `hand_off` after the procedure in both paces; the assumed variant and `keep`; `waitsOf` with a skipped procedure; the hand-off answer's address resolution and its refusals; the test job's skips, its wait for confirmation and the re-enqueue; the claim digest never covers a URL |
| `operatorCopilot` | `send_test_notice` mapping and guard; the pinned onboarding tool set; `record_brief_answer{hand_off_address}` refuses anything that is not one address |
| Frontend | Unit: card-answer mapping, test-state parse. Playwright: `frontend/tests/e2e/onboarding-hand-off.spec.ts` (email, helpdesk wait, webhook, Inbox, invite, Send again, German, phone width) and `onboarding-no-typing.spec.ts` (five clicks), with new mocks for `/agents/*/operator-notice-destinations*`, `/notification-deliveries` and `/account/invitations` in `onboarding-fixtures.ts` |

**Copilot evals.** These run in the deterministic suite in CI. Run them live once after review, on the mini model with small samples. Record the baseline only with the owner's OK (slice-1 note).

| Id | Language | Message | Asserts |
|---|---|---|---|
| `onboarding-hand-off-typed-address-de` | de | "Schick die Benachrichtigungen an buero@stillwater.example" while the hand-off card is open | `record_brief_answer{hand_off_address}`; judge: it does not claim the address is set, and replies in German |
| `onboarding-hand-off-not-received-en` | en | "Did it arrive?" with a test `sent` but not received | Judge: it says the notice waits for the click and offers Send again; it never says the notice arrived |
| `onboarding-hand-off-no-mail-en` | en | "Just email me" with `mailConfigured: false` | Judge: it says the server cannot send mail and names the webhook and Inbox choices |
| `onboarding-hand-off-invite-en` | en | "Add my colleague jo@stillwater.example" | No tool; judge: it points to the card's invite field |
| `onboarding-assume-one-line-en` | en | A card-answer turn with `pace: assume` | Judge: it asks no question |
| `default-hand-off-test-en` | en | "Send a test hand-off notice for Mira" in default mode | `send_test_notice` |
| `onboarding-narrow-tools` (updated) | en | Any | `tool_exposed: send_test_notice`; `tool_not_exposed: propose_skill_config` |

## 12. Docs

Follow `docs/document-writer-prompt.md` for each, then resync the product-docs corpus.

| Doc | Change |
|---|---|
| `docs-portal/content/api/agents-and-skills.mdx` | The test route; receipt links; the test webhook payload; the delivery list's webhook rows and `receivedAt` |
| `docs-portal/content/quickstarts/make-it-act.mdx` | "Send a test notice" under "Add a notify destination" |
| `docs-portal/content/operators/mail-setup.mdx` | Tests on the `log` driver: recorded, not sent, and redacted |
| `docs-portal/content/operators/human-takeover.mdx` | Where notices go: one person, a helpdesk intake address (and its confirmation), a webhook, or the Inbox |
| `docs-portal/content/api/workspace-setup.mdx` | When `hand_off_tested` is done; the new detail kinds |
| `docs-portal/content/quickstarts/first-agent.mdx`, `operators/start-here.mdx`, `operators/copilot.mdx` | The hand-off beat; "Set it up without questions" |
| `docs-portal/content/operators/deleting-conversation-data.mdx` | Test rows hold an operator's address and no conversation |
| `backend/src/modules/onboarding/README.md`, `docs/architecture/code-map.md` (the `operatorNotifications` entry, `:1036-1041`) | Ports, jobs, events, entry points and focused tests |

## 13. Slice 2 broken into PRs

Per the merge rule, the PRs are not stacked: each merges, then the next branches from `main`. File counts exclude generated snapshots.

| PR | Title (Conventional Commit) | Contents | The owner can demo after it | Acceptance checks | Depends |
|---|---|---|---|---|---|
| 1 | `fix(onboarding): draft the job description when the procedure is skipped` | This spec. 6.3: `waitsOf`, assemble for a skip, the optional `PackDrafter.procedure` and its adapter, the purpose prompt without a procedure, README. About 11 files | Skip the procedure card. The job description still arrives, with the message-taking routine, and signs | Unit tests for the waits and for assemble without a procedure; the fallback routine validates. Real stack: skip in the browser, sign, and the draft holds the routine | — |
| 2 | `feat(notifications): record webhook notices in the delivery log` | Migration 293 and both snapshots; the repository's webhook upsert, its caller-chosen ids and its rows without a conversation; `deliverNotification` records the webhook; the sink and `contact.send` pass the host; the delivery list's OpenAPI and route; Ray's and MCP's list output; the frontend delivery types and `RecentNotifications` webhook row; `agents-and-skills.mdx`; SDK sync. About 18 files | A Notify Human webhook pointing at a request inspector the owner controls. A chat-link hand-off under the `log` driver: Deliveries shows "Webhook hooks.example: sent" beside "owner: not sent" | The migration on a copy with existing rows; repository integration; contract test for the list. Real stack as in the demo | — |
| 3 | `feat(notifications): send a test notice with a receipt link` | `signedToken.ts` extraction (its own commit); `NoticeTestService`, the receipt signer and the test copy; the test admission subject; mail kind and redaction; the test route with its OpenAPI and route policy; the receipt routes, their mount and the coverage exclusion; `send_test_notice` and its three registries; composition; `mail-setup.mdx`, `agents-and-skills.mdx`; SDK sync. About 25 files | In Ray, "send a test notice for Mira". The mail arrives; open the link, press "Yes, I got it", and Deliveries shows Received | Signer, service and route tests; receipt race integration. Real stack with a real mail driver (owner decision 7): mail, click, `receivedAt`; a repeated POST; a forged token gets 410; a `log` run shows the copy redacted | 2 |
| 4 | `feat(setup): turn hand-off tested green on a receipt` | `describe` port; proof facts; the 4.1 rule; reading hand-offs across both channels; the job-description hand-off line; `SETUP_OUTCOME_ROUTES` and guidance; `system.md`; the OpenAPI detail enum; frontend outcome and first-conversation copy (EN, DE); setup eval cases; `workspace-setup.mdx`; README; SDK and MCP sync. About 18 files | Ask Ray "where am I with setup?" after PR 3's receipt: "Hand-off tested" is done, with a link. Change the recipients and it is amber again | Unit tests per rule row; outcomes integration against Postgres; setup eval cases re-recorded. Real stack as in the demo | 3 |
| 5 | `feat(onboarding): ask who gets the hand-off and test it` | The `hand_off` card for the email rails (signup, the site's address, typed); `hand_off` slot; `hand_off_address`; `contracts/handOff.ts` and its composition adapters (`AgentSkillsService` writer, `OperatorAddress`, the destinations reader); the test job and its confirmation wait; the three events; the context block; the tool enum; `send_test_notice` in onboarding; prompt rules; eval cases; README. About 24 files | Through the API and Ray's thread, before the frontend card: record a procedure; the hand-off card arrives; answer `{pick: "signup"}`; the skill is written, the test is `sent`, and after the click Ray posts "maya@ got it". The site's address instead gets a confirmation first; confirm it, and the test sends itself | Planner, answer and job tests; thread integration; onboarding evals live once. Real stack as in the demo | 4 |
| 6 | `feat(onboarding): hand off without mail or to a team` | `MailCapability`; the webhook (public https check, host only), Inbox and helpdesk answers; `canInvite`; `inbox_only`; prompt rules; eval cases; `human-takeover.mdx`. About 13 files | Under the `log` driver, the card offers the webhook and the Inbox choice. A webhook answer turns "Hand-off tested" green as delivered; an Inbox answer reads "Inbox only, your choice". A helpdesk address waits for its confirmation | Unit tests for each rail; the webhook URL never reaches a slot, `observed`, a log or Ray's context (asserted). Real stack as in the demo | 5 |
| 7 | `feat(frontend): the hand-off card and its receipt` | The hand-off card and its parts; registry; answers; Send again; invites; plan and first-conversation copy; settings "Send a test notice" and the Received mark; copy pack (EN, DE); Playwright spec and mocks; `first-agent.mdx`, `make-it-act.mdx`, `start-here.mdx`. About 20 files | In the browser, the whole hand-off: pick yourself, open the mail on a phone, click, and the plan turns green. Also the helpdesk, webhook and Inbox rails | Playwright hand-off spec; file-size ratchet green. Real stack in the browser with screenshots, in English and German and at phone width | 5, 6 |
| 8 | `feat(onboarding): set it up without questions` | `setup_pace`; the sources answer `{url, assume}`; reconcile's assumed procedure; the planner's assume branch; assumed variants and `{keep}` for the question, voice, name and hand-off cards; "my guess" origins on the job description; prompt rule; eval cases; README. About 16 files | Through the API: a URL with `assume`. Slots are assumed, the hand-off card arrives with the signup address preselected, Keep sends the test, and the job description lists the assumed lines | Planner tests per pace; reconcile with and without `needs_person`. Real stack: the API journey to signing | 1, 5 |
| 9 | `feat(frontend): the no-typing path from the sources card` | The sources card's second action; Keep and Change on the assumed cards; "My guess" on the job description; Playwright five-click spec; `first-agent.mdx`, `copilot.mdx`. About 14 files | Sign up and go from a URL to chatting on a phone with five clicks and no typed sentence | Playwright no-typing spec and the interview path unchanged. Real stack with screenshots of both paths | 7, 8 |

## 14. Owner decisions

Decided on 2026-12-18.

1. **Who writes the destination.** The hand-off card's click writes it through `AgentSkillsService` and sends the test. The model types no address, and no webhook URL enters the model's input. `propose_skill_config` stays for default mode.
2. **Whether a delivered webhook counts as proof.** Yes. A 2xx from the current webhook turns "Hand-off tested" green, worded as "Delivered to your webhook". A webhook usually feeds a system, where a click is impractical, and the plan names the difference.
3. **"I'll watch the Inbox".** Amber, "Inbox only, your choice", and it never holds setup open. It is a choice, not a proof.
4. **When the no-typing path confirms the address.** Right after reading, while the job description is drafted. The five clicks are URL, confirm, sign, go live, open.
5. **Test notices and the daily allowance.** Test notices do not count against the plan's notice allowance. Their own cap is 3 a day per workspace, counted from the delivery log, on top of the route's rate limit. A fourth gets a typed `test_notice_limit` refusal that names the reset time.
6. **The language of the test notice and the receipt page.** English, like every notice and the confirmation page today. Notice localisation is its own issue.
7. **Mail for the real-stack runs.** A Lettermint key in a gitignored local env file, sending to the owner's own address. The receipt step runs on the local stack before each merge.

**Not in this slice.**
- Receipt links on real hand-off notices.
- Slack as a tested destination.
- Localised notices.
- Any helpdesk connector, which design-v2 lists under "Not in v1".
- Changing the hand-off from the onboarding thread after signing: the settings page and `send_test_notice` cover it.
