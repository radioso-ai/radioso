# Frontend Library

`frontend/lib/` owns client-side adapters, state providers, routing helpers,
storage helpers, validation, and small pure utilities used by frontend
components.

For the broader repository map, see
[`docs/architecture/code-map.md`](../../docs/architecture/code-map.md).

## Boundaries

Library code knows about backend API payloads, client-side session and workspace
state, browser storage, routing helpers, and typed transforms.

Library code should not own visual layout, dashboard component composition, or
backend domain behavior. Components should call these helpers instead of
constructing ad hoc fetches.

## Read First

- `api-client.ts`: shared request behavior.
- `api-*.ts`: endpoint-specific adapters.
- `api-storage.ts`: keeps the active workspace ID and public route key together
  in each tab's session storage. Local storage remembers the default for a fresh
  tab as one serialized value; request adapters use the tab's selection through
  the shared getters. It also keeps a visitor's public chat session in session
  storage. Where the browser blocks storage, as it can in the embed's
  third-party frame, that session lives in memory for the life of the frame.
- `api-types.ts`: shared frontend API types.
- `auth-context.tsx`, `workspace-context.tsx`: React providers for major client
  state; `anonymous-chat-context.tsx` is the public embed's chat session, and
  `public-chat-messages.ts` turns a stored conversation into its messages.
- `dashboard-routes.ts`: dashboard route helpers.
- `teammate-label.ts`: how operator surfaces name a teammate — display name,
  else email. Visitor-facing surfaces never fall back to an email.
- `operator-actions.ts`: who holds a conversation — keyed by the owning user,
  compared to the signed-in user for "mine" — and what the response view offers:
  reply, and Assign or Reassign (Me first, never the current owner).
- `reply-attribution.ts`: who a human reply's badge names — the replying
  teammate (`operatorLabel`) on operator surfaces, only the signature
  (`operatorDisplayName`) on visitor surfaces.
- `agent-draft-save-port.ts`: the agent-scoped async bridge that lets Test Chat
  await the mounted editor's real private draft save before execution, and
  `AGENT_DRAFT_SAVED_EVENT`, the window event a draft save, a publication, a skill
  write, or Ray applying a greeting or skill proposal sends (`announceAgentDraftSaved`).
- `agent-revision-test-chat-session.ts`: the in-memory Test Chat session store,
  keyed by workspace and agent, that keeps selected revisions, sample values,
  composer text, transcripts, and in-flight updates available while dashboard
  routes remount. Workspace lifecycle owns disposal when the active workspace
  changes.
- `embed-widget.ts` and `radioso-embed-launcher.js`: website embed behavior.
  `embed-locale-packs.ts` owns the built-in translations; the launcher cannot
  import it, so `embed-launcher-script.ts` writes the packs and copy keys into
  the script as `/radioso-embed.js` serves it.
- `reply-blocks.ts`: the reply blocks the chat declares under
  `clientContextCapabilities["reply.blocks"]` (`item_list` as `carousel` or
  `grid`), which block kinds it draws (stored blocks of other kinds are left
  out), how it draws any other layout (as a list), the frame a block's
  pictures share, and which item links it follows. `anonymous-chat-context.tsx`
  adds the declaration to the host page's capabilities on every request. It also
  holds card picks: which items can be picked, what a pick sends
  (`item_select` with the card's title as the message), and what each reply's
  pick was, read from the visitor messages so a reload shows it. Test Chat sends
  the same pick through `test-chat-item-pick.ts`: the card's title as `message`
  with its `selection`, alone, while the composer keeps its draft.
- `routine-consent-editor.ts`: a routine's consents in the Document view — the
  sensitive fields each covers, the decline choice, and the wording per language,
  edited through the exact-greeting variant transitions — plus where each is asked
  and where a validation finding belongs. `routine-document-edits.ts` keeps them in
  step when a field is renamed, removed, or set back to normal.
- `privacy-notice.ts`: the agent's privacy notice on the visitor surfaces — which
  language's notice a visitor sees (the backend's rule: their language, else
  English, else the first), and the Privacy notice card's form, which saves only
  complete rows. `anonymous-chat-context.tsx` reports the shown notice's version
  with the message that starts a conversation.

## Common Change Paths

- API behavior: add or update the relevant `api-*.ts` adapter and keep types
  aligned with backend contracts.
- Auth/session/workspace state: update context providers and corresponding unit
  tests.
- Dashboard navigation: `dashboard-routes.ts`,
  `dashboard-workspace-sync.ts`, and dashboard components.
- Audience Pulse: `api-audience-pulse.ts` reads saved reports, starts explicit
  refreshes, pages a topic's questions, opens evidence, and saves a topic's "not
  for us" and draft link;
  `audience-pulse-figures.ts` (the answer split, tile deltas, the 50-question
  sample floor, topic and channel rows) and `audience-pulse-queue.ts` (Content to
  write) are the page's pure math; `audience-pulse-draft-seed.ts` keeps transient
  draft text out of the URL. `stat-tile.ts` holds the sparkline point and delta shapes the shared
  stat tile reads.
- Embedded/public chat: `api-public-chat.ts`, `public-chat-session-handoff.ts`,
  `public-chat-suggestion.ts` (what a clicked suggestion chip sends, and which chips a restored thread keeps), `embed-widget.ts`,
  `public-chat-event-stream.ts` (reopens the visitor's event stream after the server ends it, while the tab is showing and the embed's panel is open).

## Tests

Focused starting points:

- `cd frontend && pnpm test -- tests/unit/api-types.test.ts`
- `cd frontend && pnpm test -- tests/unit/auth-api.test.ts`
- `cd frontend && pnpm test -- tests/unit/workspace-context.test.ts`
- `cd frontend && pnpm test -- tests/unit/embed-widget.test.ts`
- `cd frontend && pnpm test -- tests/unit/api-audience-pulse.test.ts tests/unit/audience-pulse-figures.test.ts tests/unit/audience-pulse-queue.test.ts tests/unit/audience-pulse-draft-seed.test.ts`

Use Playwright when behavior is only meaningful through a visible user journey.
