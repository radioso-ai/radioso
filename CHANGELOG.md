# Changelog

Every release cut from `main`, newest first. Entries are generated from Conventional Commit
subjects by `scripts/release/cut-release.mjs`, so a subject that reaches main is the one an
operator reads here. The TypeScript SDK versions independently under its own
`typescript-sdk-v*` tags and is not listed below.

Cut a release with the **Cut Release** workflow. It reads the commits since the previous `v*`
tag, writes the entry above this line, tags the commit, and publishes a GitHub Release. A
deploy then ships a release that already exists; it never mints one.

## [1.44.1] - 2026-12-12

### Fixed

- **retrieval:** end chunks between words and on source offsets ([#2040](https://github.com/radioso-ai/radioso/pull/2040))

[1.44.1]: https://github.com/radioso-ai/radioso/compare/v1.44.0...v1.44.1

## [1.44.0] - 2026-12-12

### Added

- **routines:** keep a durable history of routine runs ([#2039](https://github.com/radioso-ai/radioso/pull/2039))

### Fixed

- **chat:** keep the earlier request's period on a follow-up ([#2038](https://github.com/radioso-ai/radioso/pull/2038))
- **retrieval:** keep links whole across chunk boundaries ([#2037](https://github.com/radioso-ai/radioso/pull/2037))
- **routines:** keep a routine waiting for an approval when the coverage pass would start another ([#2036](https://github.com/radioso-ai/radioso/pull/2036))

### Database migrations

This release adds 1 migration. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `291_routine_runs.sql`

[1.44.0]: https://github.com/radioso-ai/radioso/compare/v1.43.0...v1.44.0

## [1.43.0] - 2026-12-11

### Added

- **audience-pulse:** rate every share on assessed questions and explain not assessed ([#2033](https://github.com/radioso-ai/radioso/pull/2033))

[1.43.0]: https://github.com/radioso-ai/radioso/compare/v1.42.0...v1.43.0

## [1.42.0] - 2026-12-11

### Added

- **billing:** prepaid voice minutes for calls on Radioso's voice account ([#2002](https://github.com/radioso-ai/radioso/pull/2002))

### Fixed

- **billing:** grant prepaid packs only on settled payment and reverse refunded ones ([#2024](https://github.com/radioso-ai/radioso/pull/2024))
- **audience-pulse:** leave routine-step replies out of questions and rate answers over assessed questions ([#2030](https://github.com/radioso-ai/radioso/pull/2030))
- **evals:** report provider quota exhaustion as an infrastructure failure, not case regressions ([#2028](https://github.com/radioso-ai/radioso/pull/2028))
- **deps:** patch the advisories Dependabot could not move ([#2027](https://github.com/radioso-ai/radioso/pull/2027))
- **inbox:** stop polling a conversation's tail once the session has expired ([#2023](https://github.com/radioso-ai/radioso/pull/2023))

### Database migrations

This release adds 1 migration. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `290_voice_vendor_accounts.sql`

[1.42.0]: https://github.com/radioso-ai/radioso/compare/v1.41.0...v1.42.0

## [1.41.0] - 2026-12-10

### Added

- **auth:** let visitors pick their data region on the sign-in and signup pages ([#2019](https://github.com/radioso-ai/radioso/pull/2019))
- **ee:** sign operator console staff in with Google Workspace ([#1699](https://github.com/radioso-ai/radioso/pull/1699))
- **voice:** meter call minutes and give calls their own turn budget ([#1991](https://github.com/radioso-ai/radioso/pull/1991))
- **documents:** show a document's original and what the agent reads ([#1971](https://github.com/radioso-ai/radioso/pull/1971))

### Fixed

- **voice:** close an ended call's vendor socket before its open event can be delivered ([#2014](https://github.com/radioso-ai/radioso/pull/2014))
- **routines:** keep the first step when the message that started the routine does not answer it ([#2012](https://github.com/radioso-ai/radioso/pull/2012))
- **notifications:** confirm Notify Human recipients on the development stack ([#2010](https://github.com/radioso-ai/radioso/pull/2010))
- **directives:** check a withholding answer before it ships and regenerate it once when broken ([#2008](https://github.com/radioso-ai/radioso/pull/2008))
- **bootstrap:** keep a skipped provider key unset and point to Settings → Providers ([#2009](https://github.com/radioso-ai/radioso/pull/2009))
- **chat:** decline writing the visitor's own message without offering to help with it ([#2007](https://github.com/radioso-ai/radioso/pull/2007))
- **routines:** fill a date given relative to a date the routine holds ([#2006](https://github.com/radioso-ai/radioso/pull/2006))
- **email-channel:** judge completeness per ask so business steps hold and own returns send ([#2005](https://github.com/radioso-ai/radioso/pull/2005))
- **frontend:** open dialogs from menu items after the menu has closed ([#2001](https://github.com/radioso-ai/radioso/pull/2001))
- **chat:** keep the cause of a failed turn in logs, audit events and the eval report ([#1997](https://github.com/radioso-ai/radioso/pull/1997))
- **eval:** fail turn_grounding_verdict when a completed turn recorded no grounding ([#1996](https://github.com/radioso-ai/radioso/pull/1996))
- **wordpress:** name the cause when a poll tick fails ([#1995](https://github.com/radioso-ai/radioso/pull/1995))
- **ee:** tighten operator console sign-in and move owner bootstrap to a command ([#1698](https://github.com/radioso-ai/radioso/pull/1698))
- **whatsapp:** isolate recovery sweep failures per message and log a diagnosable cause ([#1986](https://github.com/radioso-ai/radioso/pull/1986))
- **usage:** rename ee_ ledger constraints so the stale-link fallback matches on every database ([#1982](https://github.com/radioso-ai/radioso/pull/1982))
- **chat:** end the visitor event stream before the platform deadline ([#1988](https://github.com/radioso-ai/radioso/pull/1988))
- **skills:** check workspace capabilities before a context variable runs a skill ([#1980](https://github.com/radioso-ai/radioso/pull/1980))
- **directives:** rank the built-in organization voice below an operator's directives ([#1966](https://github.com/radioso-ai/radioso/pull/1966))
- **infra:** give the EU document worker 1 GiB of memory ([#1972](https://github.com/radioso-ai/radioso/pull/1972))

### Internal

- **agent-fix:** build workspace packages and lint only the changed files ([#2016](https://github.com/radioso-ai/radioso/pull/2016))
- file failures on main as issues and hand them to a Claude Code agent ([#2011](https://github.com/radioso-ai/radioso/pull/2011))
- **copilot:** read fixture pages for the product-docs inline/outline tests ([#1999](https://github.com/radioso-ai/radioso/pull/1999))
- **deps:** bump cross-spawn ([#1934](https://github.com/radioso-ai/radioso/pull/1934))
- **frontend:** match the web page's content heading exactly in document-views ([#1989](https://github.com/radioso-ai/radioso/pull/1989))
- **frontend:** wait for the @ menu to open before dismissing it with Escape ([#1984](https://github.com/radioso-ai/radioso/pull/1984))
- wait for the logs a WhatsApp turn writes and bind the acceptance entry to a free port ([#1979](https://github.com/radioso-ai/radioso/pull/1979))
- **backend:** gate module cycles through src/db and move contracts out of the db adapter ([#1977](https://github.com/radioso-ai/radioso/pull/1977))
- **skills:** move agent skill turn policy out of composition ([#1976](https://github.com/radioso-ai/radioso/pull/1976))
- run workspace package test suites ([#1974](https://github.com/radioso-ai/radioso/pull/1974))
- **email:** guard that replies needing the business to act are held ([#1975](https://github.com/radioso-ai/radioso/pull/1975))

### Database migrations

This release adds 3 migrations. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `287_document_image_page_number.sql`
- `288_usage_ledger_constraint_names.sql`
- `289_voice_call_meters.sql`

[1.41.0]: https://github.com/radioso-ai/radioso/compare/v1.40.0...v1.41.0

## [1.40.0] - 2026-12-04

### Added

- **chat:** open a reply's picture full size ([#1969](https://github.com/radioso-ai/radioso/pull/1969))

### Fixed

- **documents:** keep PDF page reading within the worker's memory ([#1970](https://github.com/radioso-ai/radioso/pull/1970))
- **retrieval:** never scope an answer away from the question's clear closest match ([#1964](https://github.com/radioso-ai/radioso/pull/1964))

[1.40.0]: https://github.com/radioso-ai/radioso/compare/v1.39.0...v1.40.0

## [1.39.0] - 2026-12-03

### Added

- **documents:** record every page read's duration with its outcome ([#1949](https://github.com/radioso-ai/radioso/pull/1949))

### Fixed

- **documents:** keep a table drawn inside a picture in its figure's block ([#1958](https://github.com/radioso-ai/radioso/pull/1958))
- **chat:** pick the answer layout from the question's shape ([#1956](https://github.com/radioso-ai/radioso/pull/1956))
- **retrieval:** keep the best semantic matches in the answer pool ([#1953](https://github.com/radioso-ai/radioso/pull/1953))
- **documents:** keep a diagram's connections when reading PDF pages ([#1954](https://github.com/radioso-ai/radioso/pull/1954))
- **chat:** answer from the entry for the case the question names ([#1952](https://github.com/radioso-ai/radioso/pull/1952))
- **documents:** settle an upload's pictures when their capture job fails ([#1951](https://github.com/radioso-ai/radioso/pull/1951))
- **retrieval:** see code blocks inside quotes when chunking ([#1950](https://github.com/radioso-ai/radioso/pull/1950))
- **documents:** keep up to 50 pictures per document ([#1948](https://github.com/radioso-ai/radioso/pull/1948))
- **documents:** keep up to 500 pictures per document ([#1947](https://github.com/radioso-ai/radioso/pull/1947))
- **chat:** show a figure's picture with every chunk of its reading ([#1946](https://github.com/radioso-ai/radioso/pull/1946))
- **documents:** keep a Markdown table's header with every chunk of it ([#1943](https://github.com/radioso-ai/radioso/pull/1943))
- **documents:** read marked options and poster tables in PDF pages correctly ([#1945](https://github.com/radioso-ai/radioso/pull/1945))
- **documents:** never leave a document picture pending forever ([#1944](https://github.com/radioso-ai/radioso/pull/1944))

[1.39.0]: https://github.com/radioso-ai/radioso/compare/v1.38.0...v1.39.0

## [1.38.0] - 2026-12-02

### Added

- **chat:** show a picture whenever it shows what the answer is about ([#1940](https://github.com/radioso-ai/radioso/pull/1940))
- **documents:** read tables and figures in PDF pages ([#1941](https://github.com/radioso-ai/radioso/pull/1941))
- **audience-pulse:** share a report snapshot by link ([#1938](https://github.com/radioso-ai/radioso/pull/1938))
- **documents:** capture pictures embedded in uploaded documents ([#1794](https://github.com/radioso-ai/radioso/pull/1794))

### Fixed

- **audience-pulse:** open conversations in place and list every question in a topic ([#1937](https://github.com/radioso-ai/radioso/pull/1937))

### Internal

- **ee:** create the second staff user after the owner, whatever today is ([#1939](https://github.com/radioso-ai/radioso/pull/1939))

### Database migrations

This release adds 3 migrations. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `284_document_images_shared_sha256.sql`
- `285_audience_pulse_shares.sql`
- `286_document_page_reading.sql`

[1.38.0]: https://github.com/radioso-ai/radioso/compare/v1.37.1...v1.38.0

## [1.37.1] - 2026-12-01

### Fixed

- **chat:** budget what the turn brings to the planner, not the planner's own rules ([#1933](https://github.com/radioso-ai/radioso/pull/1933))
- **mail:** mirror Lettermint suppressions on live-eu recipients ([#1930](https://github.com/radioso-ai/radioso/pull/1930))
- **chat:** route a question about the product an agent is named after to retrieval ([#1929](https://github.com/radioso-ai/radioso/pull/1929))
- **routines:** answer a question about a routine's subject instead of starting the routine ([#1928](https://github.com/radioso-ai/radioso/pull/1928))
- **directives:** stop the built-in organization voice from outranking a withholding directive ([#1923](https://github.com/radioso-ai/radioso/pull/1923))
- **chat:** keep the earlier subject when a follow-up narrows the previous question ([#1916](https://github.com/radioso-ai/radioso/pull/1916))
- **whatsapp:** keep message ids, which encode a phone number, out of connector logs ([#1921](https://github.com/radioso-ai/radioso/pull/1921))
- **chat:** answer what the agent can do from its routines and skills, and route product questions to retrieval ([#1917](https://github.com/radioso-ai/radioso/pull/1917))
- **facets:** name facet extraction failure classes so dead-letter reports are diagnosable ([#1920](https://github.com/radioso-ai/radioso/pull/1920))
- **retrieval:** search a named item's bare name beside its full phrase ([#1915](https://github.com/radioso-ai/radioso/pull/1915))
- **evals:** keep the routine-skill destination the published release still uses ([#1919](https://github.com/radioso-ai/radioso/pull/1919))
- **chat:** guard bare addresses and every visitor answer path against invented links ([#1914](https://github.com/radioso-ai/radioso/pull/1914))
- **whatsapp:** a retried first message continues its conversation and is stored once ([#1913](https://github.com/radioso-ai/radioso/pull/1913))

### Internal

- **evals:** give the nightly conversation-quality suite 90 minutes ([#1926](https://github.com/radioso-ai/radioso/pull/1926))

[1.37.1]: https://github.com/radioso-ai/radioso/compare/v1.37.0...v1.37.1

## [1.37.0] - 2026-11-28

### Added

- **attributes:** a WhatsApp number as an attribute's person, with data-subject requests by number ([#1910](https://github.com/radioso-ai/radioso/pull/1910))
- **attributes:** yes/no, number and date attributes, and routine fields that save to an attribute ([#1904](https://github.com/radioso-ai/radioso/pull/1904))
- **agents:** draft and apply an agent starter pack from a stated purpose ([#1881](https://github.com/radioso-ai/radioso/pull/1881))
- **attributes:** teammates set and reset a conversation's attribute, and value changes become workspace events ([#1901](https://github.com/radioso-ai/radioso/pull/1901))

### Fixed

- **operator-mcp:** show the approval review as a readable proposal ([#1908](https://github.com/radioso-ai/radioso/pull/1908))
- **retrieval:** fill the answer past the per-document cap and label chunks with every heading ([#1911](https://github.com/radioso-ai/radioso/pull/1911))
- **operator-mcp:** accept loopback client ids in development and fix the acceptance entry ([#1905](https://github.com/radioso-ai/radioso/pull/1905))
- **usage:** record Test Chat model calls on the usage ledger ([#1906](https://github.com/radioso-ai/radioso/pull/1906))
- **webhooks:** refuse deleting a destination a published routine export still uses ([#1907](https://github.com/radioso-ai/radioso/pull/1907))
- **ci:** publish the n8n tarball by path, not as a GitHub spec ([#1903](https://github.com/radioso-ai/radioso/pull/1903))
- **ci:** build the n8n node before packing it ([#1902](https://github.com/radioso-ai/radioso/pull/1902))

### Documentation

- add the n8n node page ([#1870](https://github.com/radioso-ai/radioso/pull/1870))

### Database migrations

This release adds 7 migrations. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `277_agent_starter_pack_applies.sql`
- `278_typed_attribute_values_and_slot_save_targets.sql`
- `279_typed_attribute_values_and_slot_save_targets_validate.sql`
- `280_webhook_destination_delete_checks_published_routine_exports.sql`
- `281_whatsapp_contact_attribute_scope.sql`
- `282_whatsapp_contact_attribute_scope_validate.sql`
- `283_whatsapp_conversation_numbers.sql`

[1.37.0]: https://github.com/radioso-ai/radioso/compare/v1.36.0...v1.37.0

## [1.36.0] - 2026-11-22

### Added

- **attributes:** see and filter by a conversation's attributes in the Inbox and over MCP ([#1900](https://github.com/radioso-ai/radioso/pull/1900))
- **crawler:** add a monthly recrawl cadence and make it the free plan's only one ([#1896](https://github.com/radioso-ai/radioso/pull/1896))
- **attributes:** the AI fills a Choice attribute from the conversation, set up through MCP ([#1892](https://github.com/radioso-ai/radioso/pull/1892))
- **crawler:** keep website sources up to date with scheduled recrawl ([#1891](https://github.com/radioso-ai/radioso/pull/1891))
- **attributes:** plain-language attribute settings with a collapsed Advanced section ([#1890](https://github.com/radioso-ai/radioso/pull/1890))
- **attributes:** typed context variables with choice options, a conversation scope and value provenance ([#1888](https://github.com/radioso-ai/radioso/pull/1888))
- **skills:** API request skills that return typed response data to routines ([#1885](https://github.com/radioso-ai/radioso/pull/1885))

### Fixed

- **skills:** refuse deleting a connection that an agent's published release still uses ([#1898](https://github.com/radioso-ai/radioso/pull/1898))
- **tool-images:** copy every picture a carousel asks for, and show a plain frame when one is missing ([#1897](https://github.com/radioso-ai/radioso/pull/1897))
- **routines:** fixes from end-to-end testing of API request skills ([#1889](https://github.com/radioso-ai/radioso/pull/1889))
- **skills:** skill edits are draft changes, and conversations run their release's skills ([#1843](https://github.com/radioso-ai/radioso/pull/1843))
- **chat:** make answer links readable and citation markers quieter ([#1880](https://github.com/radioso-ai/radioso/pull/1880))

### Documentation

- **faq:** drop the topic list from the description and name availability in the booking question ([#1882](https://github.com/radioso-ai/radioso/pull/1882))

### Database migrations

This release adds 9 migrations. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `268_drop_incomplete_agent_skill_snapshots.sql`
- `269_api_connections.sql`
- `270_typed_context_variables.sql`
- `271_typed_context_variables_validate_and_index.sql`
- `272_scheduled_website_recrawl.sql`
- `273_classified_context_variables.sql`
- `274_monthly_recrawl_cadence.sql`
- `275_monthly_recrawl_cadence_validate.sql`
- `276_skill_target_delete_checks_published_release.sql`

[1.36.0]: https://github.com/radioso-ai/radioso/compare/v1.35.0...v1.36.0

## [1.35.0] - 2026-11-20

### Added

- **events:** record document processed and failed events ([#1875](https://github.com/radioso-ai/radioso/pull/1875))
- **docs-importer:** import the radioso.ai pricing page and keep it current ([#1862](https://github.com/radioso-ai/radioso/pull/1862))
- **zapier:** add REST hook triggers for Radioso events ([#1869](https://github.com/radioso-ai/radioso/pull/1869))
- **n8n:** add webhook and polling triggers for Radioso events ([#1868](https://github.com/radioso-ai/radioso/pull/1868))
- **events:** deliver workspace events to subscribed URLs ([#1866](https://github.com/radioso-ai/radioso/pull/1866))

### Fixed

- **docs-importer:** stop importing the MCP server README ([#1878](https://github.com/radioso-ai/radioso/pull/1878))
- **documents:** parse DOCX uploads again by keeping mammoth on xmldom 0.8 ([#1877](https://github.com/radioso-ai/radioso/pull/1877))
- **ee:** meter untiered accounts so the operator console shows their usage ([#1864](https://github.com/radioso-ai/radioso/pull/1864))
- **docs-importer:** keep the website page under the common source so pruning keeps it ([#1874](https://github.com/radioso-ai/radioso/pull/1874))
- **docs-importer:** import only product-facing READMEs ([#1859](https://github.com/radioso-ai/radioso/pull/1859))
- **approvals:** resolve a decision without holding back the event log ([#1865](https://github.com/radioso-ai/radioso/pull/1865))

### Documentation

- answer the questions visitors actually ask, in their words ([#1879](https://github.com/radioso-ai/radioso/pull/1879))
- make widget customization, site-builder installs, and booking findable; drop stale Enterprise labels ([#1860](https://github.com/radioso-ai/radioso/pull/1860))

### Internal

- **lint:** run the file-size and dead-code gates on git push ([#1867](https://github.com/radioso-ai/radioso/pull/1867))

### Database migrations

This release adds 1 migration. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `265_workspace_event_subscriptions.sql`

[1.35.0]: https://github.com/radioso-ai/radioso/compare/v1.34.0...v1.35.0

## [1.34.0] - 2026-11-19

### Added

- **events:** record workspace business events and list them by cursor ([#1863](https://github.com/radioso-ai/radioso/pull/1863))
- **n8n:** add a Radioso community node with agent, knowledge and document actions ([#1857](https://github.com/radioso-ai/radioso/pull/1857))
- **zapier:** add a Zapier app with agent, knowledge, document and conversation steps ([#1856](https://github.com/radioso-ai/radioso/pull/1856))
- **audience-pulse:** put the stats first and turn suggestions into a ranked content queue ([#1848](https://github.com/radioso-ai/radioso/pull/1848))

### Fixed

- **infra:** keep the live-eu database on db-custom-1-3840 ([#1861](https://github.com/radioso-ai/radioso/pull/1861))
- **docs-portal:** rebrand the docs link preview card and its copy ([#1858](https://github.com/radioso-ai/radioso/pull/1858))
- docs and API reference carry version 1 instead of the 0.1 preview label ([#1847](https://github.com/radioso-ai/radioso/pull/1847))

### Documentation

- connect n8n, Zapier and Make to Radioso ([#1855](https://github.com/radioso-ai/radioso/pull/1855))

### Database migrations

This release adds 2 migrations. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `263_audience_pulse_topic_state.sql`
- `264_workspace_events.sql`

[1.34.0]: https://github.com/radioso-ai/radioso/compare/v1.33.0...v1.34.0

## [1.33.0] - 2026-11-19

### Added

- **frontend:** group the sidebar into Build and Insights sections ([#1846](https://github.com/radioso-ai/radioso/pull/1846))
- **audience-pulse:** topic count scales with question volume ([#1845](https://github.com/radioso-ai/radioso/pull/1845))
- **infra:** turn on audited engineer database access on live and live-eu ([#1833](https://github.com/radioso-ai/radioso/pull/1833))
- **infra:** audited engineer access to each stack's database ([#1831](https://github.com/radioso-ai/radioso/pull/1831))

### Fixed

- **workbench:** test chat turn debug counts model calls, shows slot values, and keeps the visitor's message ([#1842](https://github.com/radioso-ai/radioso/pull/1842))
- **workbench:** test chat replies carry the sources live chat attaches ([#1844](https://github.com/radioso-ai/radioso/pull/1844))
- **agents:** answer a malformed revision route parameter with 400 ([#1841](https://github.com/radioso-ai/radioso/pull/1841))
- **infra:** dev frontend watchdog stops restarting Next on escaped chunk names ([#1840](https://github.com/radioso-ai/radioso/pull/1840))
- **routines:** an ending's reply says what the run did, not what its text assumed ([#1839](https://github.com/radioso-ai/radioso/pull/1839))
- **routines:** opening a routine no longer saves it or dirties the agent draft ([#1838](https://github.com/radioso-ai/radioso/pull/1838))
- **dashboard:** readable review dialog, wrapping inbox filters, named public link switch, one-time actions probe ([#1834](https://github.com/radioso-ai/radioso/pull/1834))
- **routines:** stop offering undeclared slot keys at activation and label unstored slots by reason ([#1835](https://github.com/radioso-ai/radioso/pull/1835))
- **chat:** treat a committed decline that cites a result as the decline, so the miss hand-off runs ([#1837](https://github.com/radioso-ai/radioso/pull/1837))
- **infra:** start db-support runs through the Cloud Run API ([#1832](https://github.com/radioso-ai/radioso/pull/1832))
- **retrieval:** end chunks at word boundaries and carry a document's attributes to every chunk ([#1830](https://github.com/radioso-ai/radioso/pull/1830))
- **chat:** resolve "the event" to the course the visitor named, not the category they gave first ([#1829](https://github.com/radioso-ai/radioso/pull/1829))

[1.33.0]: https://github.com/radioso-ai/radioso/compare/v1.32.0...v1.33.0

## [1.32.0] - 2026-11-17

### Added

- **voice:** set up calls from one switch, asking for the ElevenLabs key in place ([#1811](https://github.com/radioso-ai/radioso/pull/1811))
- **usage-limits:** let a usage tier set its workspaces' public chat messages per minute ([#1807](https://github.com/radioso-ai/radioso/pull/1807))
- **agents:** agent switcher with Build, Test and Channels rows ([#1808](https://github.com/radioso-ai/radioso/pull/1808))
- **settings:** show connections as quiet lists and confirm deletes ([#1804](https://github.com/radioso-ai/radioso/pull/1804))
- **skills:** show skills as a quiet list with a detail sheet ([#1801](https://github.com/radioso-ai/radioso/pull/1801))
- **routines:** show routines as a quiet list like directives ([#1792](https://github.com/radioso-ai/radioso/pull/1792))

### Fixed

- **email:** hold an automatic reply that tells the customer to ask elsewhere for what they asked to have done ([#1828](https://github.com/radioso-ai/radioso/pull/1828))
- **chat:** show operators the visitor's words and photos, not the photo readings' markup ([#1826](https://github.com/radioso-ai/radioso/pull/1826))
- **retrieval:** do not ask which one is meant when a keyword straggler ties the match ([#1827](https://github.com/radioso-ai/radioso/pull/1827))
- **deps:** patch transitive advisories so Dependabot security updates stop failing ([#1825](https://github.com/radioso-ai/radioso/pull/1825))
- **chat:** deliver visitor conversation events across backend instances ([#1810](https://github.com/radioso-ai/radioso/pull/1810))
- **chat:** say what a photo shows and ask before handing off when nothing matches ([#1812](https://github.com/radioso-ai/radioso/pull/1812))
- **chat:** coordinate turn supersession across instances through Postgres leases ([#1511](https://github.com/radioso-ai/radioso/pull/1511))
- **chat:** degrade instead of amplifying load when the model provider is saturated ([#1809](https://github.com/radioso-ai/radioso/pull/1809))
- **public-chat:** bound visitors that discard the rate-limit cookie by request source ([#1805](https://github.com/radioso-ai/radioso/pull/1805))
- **chat:** put the photo attach button beside Send as a paperclip ([#1806](https://github.com/radioso-ai/radioso/pull/1806))
- **embed:** report each browser error once per page and cap the rest ([#1802](https://github.com/radioso-ai/radioso/pull/1802))
- **embed:** reload once when a deploy removes the chunk an open page needs ([#1800](https://github.com/radioso-ai/radioso/pull/1800))
- **llm:** classify provider credit exhaustion as quota_exhausted, not rate_limited ([#1789](https://github.com/radioso-ai/radioso/pull/1789))
- **evals:** turn reply cards on for the reply-block cases ([#1791](https://github.com/radioso-ai/radioso/pull/1791))

### Performance

- **embed:** load the chat frame on intent and hold embed config per site ([#1803](https://github.com/radioso-ai/radioso/pull/1803))

### Internal

- **deps:** bump the npm_and_yarn group across 5 directories with 1 update ([#1824](https://github.com/radioso-ai/radioso/pull/1824))
- **chat:** wait for file-chooser interception before pressing Enter on the attach control ([#1813](https://github.com/radioso-ai/radioso/pull/1813))
- **lint:** lint each area in its own process so the heap peak stops growing with the repo ([#1814](https://github.com/radioso-ai/radioso/pull/1814))

### Database migrations

This release adds 1 migration. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `262_conversation_turn_leases.sql`

[1.32.0]: https://github.com/radioso-ai/radioso/compare/v1.31.0...v1.32.0

## [1.31.0] - 2026-11-16

### Added

- **whatsapp:** send reply cards as carousels and read taps as picks ([#1787](https://github.com/radioso-ai/radioso/pull/1787))
- **routines:** author a step's cards in the Document tab and document picking in a routine ([#1785](https://github.com/radioso-ai/radioso/pull/1785))
- **routines:** show a tool step's results as cards and fill an item slot with the pick ([#1784](https://github.com/radioso-ai/radioso/pull/1784))
- **chat:** let a visitor pick a card ([#1783](https://github.com/radioso-ai/radioso/pull/1783))
- **chat:** show cards from a skill's results ([#1780](https://github.com/radioso-ai/radioso/pull/1780))
- **agents:** turn reply cards on from the dashboard and list a document's pictures ([#1782](https://github.com/radioso-ai/radioso/pull/1782))
- **documents:** capture images from crawled pages and WordPress ([#1781](https://github.com/radioso-ai/radioso/pull/1781))
- **privacy:** withdraw a visitor's consent and erase what it covered ([#1779](https://github.com/radioso-ai/radioso/pull/1779))
- **chat:** attach photos in Test Chat ([#1777](https://github.com/radioso-ai/radioso/pull/1777))
- **chat:** show reply blocks as image cards in the chat ([#1775](https://github.com/radioso-ai/radioso/pull/1775))
- **routines:** author consents in the routine editor and Ray, and require one for every sensitive field ([#1774](https://github.com/radioso-ai/radioso/pull/1774))
- **chat:** present images from an answer's evidence as reply blocks ([#1772](https://github.com/radioso-ai/radioso/pull/1772))
- **chat:** send a consent button click as a structured decision ([#1759](https://github.com/radioso-ai/radioso/pull/1759))
- **routines:** ask for consent in conversations and record each decision ([#1758](https://github.com/radioso-ai/radioso/pull/1758))
- **routines:** ask for explicit consent before a sensitive slot in the routine engine ([#1740](https://github.com/radioso-ai/radioso/pull/1740))
- **chat:** attach images from the chat composer ([#1771](https://github.com/radioso-ai/radioso/pull/1771))
- **whatsapp:** read the images visitors send ([#1769](https://github.com/radioso-ai/radioso/pull/1769))
- **chat:** let visitors and API callers attach images the agent reads ([#1762](https://github.com/radioso-ai/radioso/pull/1762))
- **llm:** pass images to the chat models that can read them ([#1754](https://github.com/radioso-ai/radioso/pull/1754))
- **copilot:** open Ray's empty state on the workspace's next setup steps ([#1756](https://github.com/radioso-ai/radioso/pull/1756))
- **test-chat:** talk to the draft agent by voice from Test Chat ([#1757](https://github.com/radioso-ai/radioso/pull/1757))
- **copilot:** let an application module contribute a Ray proposal target type ([#1755](https://github.com/radioso-ai/radioso/pull/1755))

### Fixed

- **chat:** forward the privacy notice version and signed identity through the public chat relay ([#1786](https://github.com/radioso-ai/radioso/pull/1786))
- **embed:** keep operator session code off the visitor chat, and chat on where storage is blocked ([#1773](https://github.com/radioso-ai/radioso/pull/1773))

### Internal

- **images:** share the image codec and bound public fetches ([#1778](https://github.com/radioso-ai/radioso/pull/1778))
- **routines:** carry routine host effects in one envelope and split files at their size limit (#1544) ([#1739](https://github.com/radioso-ai/radioso/pull/1739))
- **chat:** split large chat files ahead of reply blocks ([#1764](https://github.com/radioso-ai/radioso/pull/1764))

### Database migrations

This release adds 9 migrations. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `254_copilot_proposal_target_type_identifier.sql`
- `255_voice_sessions_test_chat.sql`
- `256_visitor_images.sql`
- `257_document_images.sql`
- `257_routine_consents.sql`
- `258_visitor_images_test_chat.sql`
- `259_document_image_capture.sql`
- `260_conversation_tool_images.sql`
- `261_routine_slot_item_type.sql`

[1.31.0]: https://github.com/radioso-ai/radioso/compare/v1.30.0...v1.31.0

## [1.30.0] - 2026-11-11

### Added

- **inbox:** dismiss feedback rows in bulk and show who holds each Needs-you row ([#1752](https://github.com/radioso-ai/radioso/pull/1752))
- **directives:** show directives as a quiet list with a detail sheet ([#1748](https://github.com/radioso-ai/radioso/pull/1748))
- **a2a:** answer A2A v1.0 JSON-RPC for published agents ([#1732](https://github.com/radioso-ai/radioso/pull/1732))

### Fixed

- **chat:** show a link the model was never given as plain text ([#1760](https://github.com/radioso-ai/radioso/pull/1760))
- **retrieval:** judge a sense's relevance by its match to the question, not its fused rank ([#1747](https://github.com/radioso-ai/radioso/pull/1747))
- **retrieval:** resolve relative dates in the local zone in Test Chat, approval resumes and document enrichment ([#1753](https://github.com/radioso-ai/radioso/pull/1753))
- **chat:** translate the citation labels and show the source count beside them ([#1746](https://github.com/radioso-ai/radioso/pull/1746))
- **chat:** never offer to write the visitor's message, or write it after an earlier offer ([#1741](https://github.com/radioso-ai/radioso/pull/1741))
- **infra:** refuse unencrypted database connections on live-eu ([#1737](https://github.com/radioso-ai/radioso/pull/1737))
- **routines:** show a variable's type read-only where its field row owns it ([#1736](https://github.com/radioso-ai/radioso/pull/1736))
- **chat:** lay out three or more items as a crisp list, and name a few on a call ([#1733](https://github.com/radioso-ai/radioso/pull/1733))

### Internal

- replace the last copied example and a production eval id in tests ([#1738](https://github.com/radioso-ai/radioso/pull/1738))
- typecheck every package's tests and fix the errors that had built up ([#1734](https://github.com/radioso-ai/radioso/pull/1734))

### Database migrations

This release adds 1 migration. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `253_a2a_tasks.sql`

[1.30.0]: https://github.com/radioso-ai/radioso/compare/v1.29.1...v1.30.0

## [1.29.1] - 2026-11-09

### Fixed

- **routines:** tell a step reply which sources it has, so it never states the visitor's dates as the course's ([#1725](https://github.com/radioso-ai/radioso/pull/1725))
- **security:** keep the store failure as the cause of the abuse-control 503 ([#1701](https://github.com/radioso-ai/radioso/pull/1701))
- **retrieval:** fence vector index work on its claim so a lost lease does not stop maintenance ([#1713](https://github.com/radioso-ai/radioso/pull/1713))
- **routines:** keep a slot answer the step selector cannot read, and say so when it re-asks ([#1729](https://github.com/radioso-ai/radioso/pull/1729))
- **auth:** end the server session on sign out ([#1727](https://github.com/radioso-ai/radioso/pull/1727))

### Internal

- **deps:** bump sanitize-html from 2.18.0 to 2.18.1 ([#1658](https://github.com/radioso-ai/radioso/pull/1658))

[1.29.1]: https://github.com/radioso-ai/radioso/compare/v1.29.0...v1.29.1

## [1.29.0] - 2026-11-09

### Added

- **infra:** schedule Cloud SQL maintenance for Sunday night ([#1724](https://github.com/radioso-ai/radioso/pull/1724))

### Fixed

- **routines:** take a change after a routine ends only for a value it holds and never sent ([#1728](https://github.com/radioso-ai/radioso/pull/1728))
- **operator-mcp:** let routine edits switch a field's "Editable after completion" on or off ([#1726](https://github.com/radioso-ai/radioso/pull/1726))
- **observability:** answer a request the database cannot serve with a 503 and report it as an outage ([#1722](https://github.com/radioso-ai/radioso/pull/1722))
- **crawler:** take the page's own title instead of concatenating every <title> ([#1719](https://github.com/radioso-ai/radioso/pull/1719))
- **privacy:** send error sinks the redacted shape, never raw error text ([#1721](https://github.com/radioso-ai/radioso/pull/1721))
- **frontend:** keep unsaved Profile draft when an agent is renamed ([#1723](https://github.com/radioso-ai/radioso/pull/1723))
- **connectors:** keep operator-set source config when a connector re-syncs ([#1720](https://github.com/radioso-ai/radioso/pull/1720))

[1.29.0]: https://github.com/radioso-ai/radioso/compare/v1.28.0...v1.29.0

## [1.28.0] - 2026-11-08

### Added

- **notifications:** record each notice's outcome per address and alert when one is skipped ([#1708](https://github.com/radioso-ai/radioso/pull/1708))
- **skills:** make MCP connections belong to the workspace ([#1697](https://github.com/radioso-ai/radioso/pull/1697))
- **wordpress:** keep a resync going from the settings page when WP-Cron cannot fire ([#1691](https://github.com/radioso-ai/radioso/pull/1691))

### Fixed

- **notifications:** send a notice no configured address can receive to the workspace's administrators ([#1712](https://github.com/radioso-ai/radioso/pull/1712))
- **db:** never return a connection to the pool inside a transaction ([#1706](https://github.com/radioso-ai/radioso/pull/1706))
- **agents:** save greeting wording with the agent draft and let it publish on its own ([#1695](https://github.com/radioso-ai/radioso/pull/1695))
- **wordpress:** accept companion pushes from every site the workspace has connected ([#1693](https://github.com/radioso-ai/radioso/pull/1693))
- **security:** prune batch rate-limit counters on the batch's own clock ([#1692](https://github.com/radioso-ai/radioso/pull/1692))

### Internal

- use invented examples in tests, fixtures, prompts and docs ([#1709](https://github.com/radioso-ai/radioso/pull/1709))

### Database migrations

This release adds 2 migrations. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `251_mcp_connections_workspace_owned.sql`
- `252_notification_deliveries.sql`

[1.28.0]: https://github.com/radioso-ai/radioso/compare/v1.27.0...v1.28.0

## [1.27.0] - 2026-11-03

### Added

- **infra:** let a stack raise the public voice call start limits ([#1687](https://github.com/radioso-ai/radioso/pull/1687))
- **retrieval:** resolve relative dates in the visitor's or the workspace's time zone ([#1684](https://github.com/radioso-ai/radioso/pull/1684))
- **billing:** flag accounts whose average conversation costs more than the plan can carry ([#1682](https://github.com/radioso-ai/radioso/pull/1682))
- **voice:** start a Radioso-managed ElevenLabs call in the session's language ([#1676](https://github.com/radioso-ai/radioso/pull/1676))

### Fixed

- **voice:** say an agent needs publishing before it can take calls or chats ([#1690](https://github.com/radioso-ai/radioso/pull/1690))
- **security:** weigh the previous rate-limit window by its real overlap ([#1688](https://github.com/radioso-ai/radioso/pull/1688))
- **routines:** close the routine engine review follow-ups on approval-wait replies, page-read records, replaced slots, and step prompts ([#1683](https://github.com/radioso-ai/radioso/pull/1683))
- **wordpress:** date only posts by their publish day, not evergreen pages ([#1681](https://github.com/radioso-ai/radioso/pull/1681))
- **background-jobs:** split dead-letter error reports by job kind and class ([#1680](https://github.com/radioso-ai/radioso/pull/1680))
- **chat:** write a directive-bound skill's reply from its result instead of showing it verbatim ([#1679](https://github.com/radioso-ai/radioso/pull/1679))
- **retrieval:** keep passages dated in another period out of a range answer's reserved slots ([#1671](https://github.com/radioso-ai/radioso/pull/1671))
- **email-channel:** settle sends after a provider 5xx by their own Message-ID ([#1675](https://github.com/radioso-ai/radioso/pull/1675))
- **routines:** give a routine step the page in metadata mode and on the grounded path ([#1674](https://github.com/radioso-ai/radioso/pull/1674))
- **routines:** stop the next-step selector answering the visitor on the opening turn ([#1673](https://github.com/radioso-ai/radioso/pull/1673))

### Database migrations

This release adds 1 migration. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `250_workspace_time_zone.sql`

[1.27.0]: https://github.com/radioso-ai/radioso/compare/v1.26.1...v1.27.0

## [1.26.1] - 2026-10-28

### Fixed

- **routines:** keep the visitor's words when they accept a read-back, and other review follow-ups ([#1672](https://github.com/radioso-ai/radioso/pull/1672))

[1.26.1]: https://github.com/radioso-ai/radioso/compare/v1.26.0...v1.26.1

## [1.26.0] - 2026-10-28

### Added

- **voice:** connect ElevenLabs from the Voice card and open calls with the agent's greeting ([#1655](https://github.com/radioso-ai/radioso/pull/1655))

### Fixed

- **crawler:** send crawl slice continuations to the crawler worker ([#1668](https://github.com/radioso-ai/radioso/pull/1668))
- **routines:** fill a slot only from what the reply gives it, and from an accepted offer ([#1667](https://github.com/radioso-ai/radioso/pull/1667))
- **routines:** ask a re-asked step's question without announcing the gap ([#1663](https://github.com/radioso-ai/radioso/pull/1663))
- **routines:** let a routine step read the page the visitor is on ([#1661](https://github.com/radioso-ai/radioso/pull/1661))
- **chat:** report failed turns to error tracking with a provider failure kind ([#1654](https://github.com/radioso-ai/radioso/pull/1654))
- **llm:** run only models the platform endpoint serves ([#1651](https://github.com/radioso-ai/radioso/pull/1651))

### Database migrations

This release adds 1 migration. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `249_agent_voice_runtime_connections.sql`

[1.26.0]: https://github.com/radioso-ai/radioso/compare/v1.25.0...v1.26.0

## [1.25.0] - 2026-10-27

### Added

- **embed:** modernize the chat widget header, composer, and launcher ([#1649](https://github.com/radioso-ai/radioso/pull/1649))

### Fixed

- **chat:** answer from the default skill when a directive-bound skill fails, and show why in the trace ([#1657](https://github.com/radioso-ai/radioso/pull/1657))
- **api:** register undocumented routes in the OpenAPI contract ([#1653](https://github.com/radioso-ai/radioso/pull/1653))

### Documentation

- refresh the package layout and architecture code map ([#1652](https://github.com/radioso-ai/radioso/pull/1652))

### Internal

- ratchet module cycles, dependency direction, file size, and OpenAPI route coverage ([#1650](https://github.com/radioso-ai/radioso/pull/1650))

[1.25.0]: https://github.com/radioso-ai/radioso/compare/v1.24.1...v1.25.0

## [1.24.1] - 2026-10-26

### Fixed

- **deps:** migrate to Zod 4 to close GHSA-mrhx-c7xc-m3w5 ([#1645](https://github.com/radioso-ai/radioso/pull/1645))
- **deps:** patch critical and high dependency advisories ([#1644](https://github.com/radioso-ai/radioso/pull/1644))

[1.24.1]: https://github.com/radioso-ai/radioso/compare/v1.24.0...v1.24.1

## [1.24.0] - 2026-10-26

### Added

- **mcp:** show the resolved date range in retrieval_probe and accept a period in document_search ([#1640](https://github.com/radioso-ai/radioso/pull/1640))
- **routines:** sensitive slots, masked wherever the value leaves the conversation ([#1629](https://github.com/radioso-ai/radioso/pull/1629))
- **privacy:** durable backlog for voice recordings a deletion leaves at the vendor ([#1628](https://github.com/radioso-ai/radioso/pull/1628))
- **security:** rotate the credential encryption key without re-entering credentials ([#1630](https://github.com/radioso-ai/radioso/pull/1630))

### Fixed

- **chat:** reply in the visitor's language, not their browser's ([#1641](https://github.com/radioso-ai/radioso/pull/1641))
- **privacy:** keep phone numbers and error messages out of app log lines ([#1631](https://github.com/radioso-ai/radioso/pull/1631))

### Performance

- **retrieval:** keep the lexical some-terms pass inside its budget on mid-sized workspaces ([#1639](https://github.com/radioso-ai/radioso/pull/1639))
- **documents:** reuse a document's enrichment reply while its content is unchanged ([#1627](https://github.com/radioso-ai/radioso/pull/1627))

### Documentation

- **legal:** list PostHog error tracking as a subprocessor in the DPA ([#1643](https://github.com/radioso-ai/radioso/pull/1643))
- **legal:** name Resend as the US email subprocessor and fix the transfers paragraph ([#1635](https://github.com/radioso-ai/radioso/pull/1635))

### Internal

- **retrieval:** stop the date-range telemetry test failing on 2026-10-26 ([#1636](https://github.com/radioso-ai/radioso/pull/1636))

### Database migrations

This release adds 4 migrations. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `245_voice_recording_erasures.sql`
- `246_unwritten_encryption_key_id_columns.sql`
- `247_document_enrichment_reply.sql`
- `248_routine_slot_sensitivity.sql`

[1.24.0]: https://github.com/radioso-ai/radioso/compare/v1.23.0...v1.24.0

## [1.23.0] - 2026-10-25

### Added

- **mcp:** make channel credential expiry optional and keep the connect config inside its dialog ([#1624](https://github.com/radioso-ai/radioso/pull/1624))
- **security:** connect to Postgres over TLS on every hosted stack ([#1605](https://github.com/radioso-ai/radioso/pull/1605))

### Fixed

- **retrieval:** let lexical search match on shared terms, not only every term ([#1625](https://github.com/radioso-ai/radioso/pull/1625))
- **copilot:** record Ray's usage with its conversation and turn, and cached input tokens ([#1622](https://github.com/radioso-ai/radioso/pull/1622))
- **privacy:** delete audit events older than twelve months ([#1621](https://github.com/radioso-ai/radioso/pull/1621))
- **auth:** stop in-flight logins from creating a session after a password reset ([#1623](https://github.com/radioso-ai/radioso/pull/1623))
- **privacy:** delete a workspace's stored files when the workspace is deleted ([#1626](https://github.com/radioso-ai/radioso/pull/1626))
- **skills:** report a rejected MCP token instead of a 500, and let operators replace it ([#1620](https://github.com/radioso-ai/radioso/pull/1620))
- **privacy:** keep search text and error messages out of request and error log lines ([#1617](https://github.com/radioso-ai/radioso/pull/1617))
- **infra:** keep live-eu logs in an EU log bucket ([#1615](https://github.com/radioso-ai/radioso/pull/1615))

### Documentation

- **legal:** add a DPA draft and correct the privacy policy's subprocessors ([#1603](https://github.com/radioso-ai/radioso/pull/1603))

### Database migrations

This release adds 4 migrations. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `241_user_credential_generation.sql`
- `242_audit_events_created_at_idx.sql`
- `243_agent_channel_credentials_optional_expiry.sql`
- `244_usage_event_cached_input_tokens_and_copilot_link.sql`

[1.23.0]: https://github.com/radioso-ai/radioso/compare/v1.22.0...v1.23.0

## [1.22.0] - 2026-10-24

### Added

- **mail:** add Lettermint as an EU email provider ([#1618](https://github.com/radioso-ai/radioso/pull/1618))
- **quality:** voice call numbers on the Quality page and cloud alert policies ([#1613](https://github.com/radioso-ai/radioso/pull/1613))

### Fixed

- **privacy:** keep visitor search text out of the audit_event log line ([#1614](https://github.com/radioso-ai/radioso/pull/1614))

### Database migrations

This release adds 1 migration. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `239_email_domains_lettermint_provider.sql`

[1.22.0]: https://github.com/radioso-ai/radioso/compare/v1.21.0...v1.22.0

## [1.21.0] - 2026-10-24

### Added

- **llm:** send the platform OpenAI key to an Azure OpenAI EU deployment ([#1611](https://github.com/radioso-ai/radioso/pull/1611))

### Fixed

- **infra:** grant image push on the repository instead of a conditioned project binding ([#1598](https://github.com/radioso-ai/radioso/pull/1598))

### Internal

- **infra:** scope the CI deploy identities to what each workflow uses ([#1597](https://github.com/radioso-ai/radioso/pull/1597))

[1.21.0]: https://github.com/radioso-ai/radioso/compare/v1.20.0...v1.21.0

## [1.20.0] - 2026-10-21

### Added

- **retrieval:** answer date questions from the requested date range ([#1594](https://github.com/radioso-ai/radioso/pull/1594))
- **privacy:** show an operator privacy notice before the first message ([#1587](https://github.com/radioso-ai/radioso/pull/1587))
- **llm:** a data-residency choice for a workspace's own OpenAI key ([#1582](https://github.com/radioso-ai/radioso/pull/1582))
- **privacy:** workspace conversation retention with one sweep ([#1585](https://github.com/radioso-ai/radioso/pull/1585))
- **privacy:** look up and export one person's data across channels ([#1584](https://github.com/radioso-ai/radioso/pull/1584))

### Fixed

- **documents:** make metadata extraction tolerate miscounted ranges and unreadable replies ([#1593](https://github.com/radioso-ai/radioso/pull/1593))
- **documents:** keep operator-written event dates through re-indexing and failed extraction ([#1592](https://github.com/radioso-ai/radioso/pull/1592))
- **chat:** keep text around an under-closed citation anchor ([#1580](https://github.com/radioso-ai/radioso/pull/1580))
- **chat:** stop the history tail re-delivering its newest message ([#1581](https://github.com/radioso-ai/radioso/pull/1581))
- **directives:** commit to each directive before writing the answer ([#1588](https://github.com/radioso-ai/radioso/pull/1588))
- **worker:** don't send error reports for expected permanent job failures ([#1559](https://github.com/radioso-ai/radioso/pull/1559))

### Internal

- **voice:** harden the voice evals' live gate and deterministic coverage ([#1589](https://github.com/radioso-ai/radioso/pull/1589))
- **voice:** eval cases for bridge timing, interruption and outcomes ([#1583](https://github.com/radioso-ai/radioso/pull/1583))

### Database migrations

This release adds 4 migrations. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `236_copilot_proposal_privacy_setting_target.sql`
- `236_workspace_conversation_retention.sql`
- `237_workspace_provider_credential_residency.sql`
- `238_conversation_privacy_notice_version.sql`

[1.20.0]: https://github.com/radioso-ai/radioso/compare/v1.19.0...v1.20.0

## [1.19.0] - 2026-10-19

### Added

- **billing:** tighten document, indexing and notification email limits ([#1570](https://github.com/radioso-ai/radioso/pull/1570))
- **voice:** switch the call's language when the caller changes language ([#1562](https://github.com/radioso-ai/radioso/pull/1562))
- **llm:** choose the OpenAI data-residency endpoint for platform keys ([#1555](https://github.com/radioso-ai/radioso/pull/1555))
- **voice:** follow the caller's language when it changes mid-call ([#1561](https://github.com/radioso-ai/radioso/pull/1561))
- **billing:** price Planet at €579 and route plan changes through the subscription portal ([#1493](https://github.com/radioso-ai/radioso/pull/1493))
- add AI summaries to routine notices ([#1488](https://github.com/radioso-ai/radioso/pull/1488))
- **voice:** speak an operator's Inbox reply on a human-owned call ([#1558](https://github.com/radioso-ai/radioso/pull/1558))
- **auth:** complete email verification funnel ([#1496](https://github.com/radioso-ai/radioso/pull/1496))
- **workspace:** add server-owned setup state ([#1490](https://github.com/radioso-ai/radioso/pull/1490))
- **security:** add Redis abuse-control counter ([#1492](https://github.com/radioso-ai/radioso/pull/1492))
- **mcp:** add public agent connect snippets ([#1491](https://github.com/radioso-ai/radioso/pull/1491))
- **inbox:** listen to a voice call's recording from the conversation ([#1553](https://github.com/radioso-ai/radioso/pull/1553))
- **routines:** flag a notifying ending with no reply-to as a non-blocking advisory ([#1552](https://github.com/radioso-ai/radioso/pull/1552))

### Fixed

- **retrieval:** resolve referential subjects and bind coverage to them ([#1577](https://github.com/radioso-ai/radioso/pull/1577))
- **routines:** retry an unreadable next-step decision once and log why ([#1574](https://github.com/radioso-ai/radioso/pull/1574))
- **routines:** keep the open step through a new routine's first save ([#1568](https://github.com/radioso-ai/radioso/pull/1568))
- **routines:** fill no slot from a tool call's rendered text ([#1571](https://github.com/radioso-ai/radioso/pull/1571))
- **voice:** store the spoken part of a reply cut off mid-stream ([#1560](https://github.com/radioso-ai/radioso/pull/1560))
- make Needs-you volume visible ([#1489](https://github.com/radioso-ai/radioso/pull/1489))
- **deps:** repair the lockfile entry #1451 left pointing at a missing jose version ([#1557](https://github.com/radioso-ai/radioso/pull/1557))
- **documents:** fail an expired claim once attempts are exhausted instead of reclaiming it ([#1551](https://github.com/radioso-ai/radioso/pull/1551))

### Documentation

- add onboarding docs chain ([#1486](https://github.com/radioso-ai/radioso/pull/1486))

### Internal

- **evals:** let a quick reply say it was glad to help ([#1567](https://github.com/radioso-ai/radioso/pull/1567))
- type-check backend tests ([#1572](https://github.com/radioso-ai/radioso/pull/1572))
- **retrieval:** drop retired chunk vector columns ([#1487](https://github.com/radioso-ai/radioso/pull/1487))
- **deps:** bump the npm_and_yarn group across 1 directory with 2 updates ([#1451](https://github.com/radioso-ai/radioso/pull/1451))

### Database migrations

This release adds 6 migrations. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `230_voice_session_recordings.sql`
- `231_workspace_setup_state.sql`
- `232_auth_pending_registration_tickets.sql`
- `233_routine_state_started_message.sql`
- `234_drop_legacy_chunk_vectors.sql`
- `235_document_provider_credential_failure_code.sql`

[1.19.0]: https://github.com/radioso-ai/radioso/compare/v1.18.0...v1.19.0

## [1.18.0] - 2026-10-17

### Added

- **privacy:** erase a conversation or a visitor and everything derived from them ([#1550](https://github.com/radioso-ai/radioso/pull/1550))
- **embed:** a talk button in the website embed ([#1537](https://github.com/radioso-ai/radioso/pull/1537))
- **background-jobs:** add retry schedules, a per-attempt hook, a skipped outcome, and a same-drain reclaim guard ([#1535](https://github.com/radioso-ai/radioso/pull/1535))
- **voice:** workspace-held vendor credentials and a Radioso-minted voice session start ([#1534](https://github.com/radioso-ai/radioso/pull/1534))
- **voice:** voice settings in the dashboard and Ray descriptors for the voice and mechanics blocks ([#1531](https://github.com/radioso-ai/radioso/pull/1531))
- **worker:** add a generic durable job port and run conversation summary refresh on it ([#1512](https://github.com/radioso-ai/radioso/pull/1512))
- **voice:** mark a reply the caller cut short on the stored message and show it in history ([#1513](https://github.com/radioso-ai/radioso/pull/1513))
- **chat:** let the turn planner answer conversational mechanics in one call ([#1498](https://github.com/radioso-ai/radioso/pull/1498))
- **voice:** derive web hand-off outcomes and expose them to the runtime ([#1501](https://github.com/radioso-ai/radioso/pull/1501))
- **voice:** let the newest utterance win and replay a reply the caller lost ([#1500](https://github.com/radioso-ai/radioso/pull/1500))
- **voice:** add bridge lines and a turn limit as a vendor-neutral turn policy ([#1495](https://github.com/radioso-ai/radioso/pull/1495))
- **voice:** add vendor-neutral voice channel with an OpenAI-compatible completions adapter ([#1485](https://github.com/radioso-ai/radioso/pull/1485))

### Fixed

- **slack:** run Slack inbound turns as durable worker jobs instead of detached promises ([#1516](https://github.com/radioso-ai/radioso/pull/1516))
- **worker:** run periodic tasks on the worker and load application modules in push workers ([#1510](https://github.com/radioso-ai/radioso/pull/1510))
- **chat:** read a single-bracket [?] marker as [[?]] wherever model text enters ([#1514](https://github.com/radioso-ai/radioso/pull/1514))
- **chat:** answer with the decline a grounded envelope commits instead of failing on its empty text ([#1499](https://github.com/radioso-ai/radioso/pull/1499))

### Internal

- **chat:** move the action outbox onto the background-job runtime ([#1532](https://github.com/radioso-ai/radioso/pull/1532))
- **worker:** move facet extraction onto the background-job port ([#1533](https://github.com/radioso-ai/radioso/pull/1533))

### Database migrations

This release adds 16 migrations. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `214_voice_sessions.sql`
- `225_background_jobs.sql`
- `226_workspace_provider_credentials_voice_vendors.sql`
- `227_voice_session_starts.sql`
- `228_conversation_erasure_clarification_states.sql`
- `228_conversation_erasure_context_variables.sql`
- `228_conversation_erasure_directive_states.sql`
- `228_conversation_erasure_email_inbound_deliveries.sql`
- `228_conversation_erasure_email_skill_activity.sql`
- `228_conversation_erasure_notification_delivery_outcomes.sql`
- `228_conversation_erasure_pending_decisions.sql`
- `228_conversation_erasure_routine_action_requests.sql`
- `228_conversation_erasure_routine_states.sql`
- `228_conversation_erasure_topic_memberships.sql`
- `228_conversation_erasure_usage_events.sql`
- `229_conversation_erasure_links_validate.sql`

[1.18.0]: https://github.com/radioso-ai/radioso/compare/v1.17.2...v1.18.0

## [1.17.2] - 2026-10-14

### Fixed

- require confirmation for notification recipients ([#1494](https://github.com/radioso-ai/radioso/pull/1494))
- **llm:** let OpenAI reuse cached prompt prefixes for turn planning and answers ([#1484](https://github.com/radioso-ai/radioso/pull/1484))
- **db:** keep the process alive when Postgres ends an idle pooled connection ([#1482](https://github.com/radioso-ai/radioso/pull/1482))
- **evals:** gate sampled cases on pass-rate drops, not unanimous-status flips ([#1481](https://github.com/radioso-ai/radioso/pull/1481))

### Internal

- **e2e:** select the routine chip itself before Backspace removes it ([#1483](https://github.com/radioso-ai/radioso/pull/1483))

### Database migrations

This release adds 1 migration. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `214_notification_recipient_confirmation.sql`

[1.17.2]: https://github.com/radioso-ai/radioso/compare/v1.17.1...v1.17.2

## [1.17.1] - 2026-10-11

### Fixed

- **email-channel:** start with the channel off when its settings are incomplete ([`32f35a6`](https://github.com/radioso-ai/radioso/commit/32f35a66953993da7f4991078120a88bcfc4b6da))

[1.17.1]: https://github.com/radioso-ai/radioso/compare/v1.17.0...v1.17.1

## [1.17.0] - 2026-10-11

### Added

- **email-channel:** add email as a conversation channel ([`3253231`](https://github.com/radioso-ai/radioso/commit/3253231221b049253db8bcafb80d44f53cc52563))

### Fixed

- **approvals:** journal resumed skill effects ([#1474](https://github.com/radioso-ai/radioso/pull/1474))
- **settings:** polish agent configuration ([#1476](https://github.com/radioso-ai/radioso/pull/1476))
- **notifications:** cap outbound email delivery ([#1479](https://github.com/radioso-ai/radioso/pull/1479))
- **ci:** run validation after main merges ([#1468](https://github.com/radioso-ai/radioso/pull/1468))
- **mcp:** key source digests with deployment secrets ([#1470](https://github.com/radioso-ai/radioso/pull/1470))
- **notifications:** persist skipped mail delivery ([#1473](https://github.com/radioso-ai/radioso/pull/1473))
- **billing:** enforce top-up credit expiry ([#1475](https://github.com/radioso-ai/radioso/pull/1475))
- **billing:** prevent overlapping auto top-up charges ([#1478](https://github.com/radioso-ai/radioso/pull/1478))
- **retrieval:** guard pgvector SQL templates ([#1472](https://github.com/radioso-ai/radioso/pull/1472))
- **migrations:** tolerate malformed skill settings ([#1471](https://github.com/radioso-ai/radioso/pull/1471))
- **navigation:** surface members from settings ([#1469](https://github.com/radioso-ai/radioso/pull/1469))

### Database migrations

This release adds 6 migrations. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `210_email_channel.sql`
- `211_conversation_activity_kind_v2_add.sql`
- `212_conversation_activity_kind_v2_validate.sql`
- `212_notification_delivery_outcomes.sql`
- `213_approval_resume_effect_journal.sql`
- `213_conversation_activity_kind_v2_finish.sql`

[1.17.0]: https://github.com/radioso-ai/radioso/compare/v1.16.1...v1.17.0

## [1.16.1] - 2026-10-11

### Fixed

- **operator-mcp:** keep propose_routine_edit within the catalog's description cap ([#1467](https://github.com/radioso-ai/radioso/pull/1467))

[1.16.1]: https://github.com/radioso-ai/radioso/compare/v1.16.0...v1.16.1

## [1.16.0] - 2026-10-10

### Added

- **routines:** choose where replies to a routine ending notice go ([#1466](https://github.com/radioso-ai/radioso/pull/1466))
- **routines:** choose the notify skill that sends a routine ending's notice ([#1465](https://github.com/radioso-ai/radioso/pull/1465))
- **operator-mcp:** set up the website embed from Operator MCP ([#1461](https://github.com/radioso-ai/radioso/pull/1461))
- **billing:** add opt-in auto top-up and branded billing emails ([#1453](https://github.com/radioso-ai/radioso/pull/1453))
- **dashboard:** name the plan in the account menu and show the month's usage ([#1447](https://github.com/radioso-ai/radioso/pull/1447))
- **usage:** alert account admins and show a dashboard banner as conversations run out ([#1445](https://github.com/radioso-ai/radioso/pull/1445))
- **dashboard:** point operators to their plan when a usage limit stops them ([#1448](https://github.com/radioso-ai/radioso/pull/1448))
- **chat:** tell visitors when the agent is out of conversations ([#1442](https://github.com/radioso-ai/radioso/pull/1442))
- **usage:** let customer conversations borrow a grace allowance past the limit ([#1441](https://github.com/radioso-ai/radioso/pull/1441))

### Fixed

- **routine:** handle an approval resume that reaches another gate or would yield ([#1462](https://github.com/radioso-ai/radioso/pull/1462))
- **routine:** keep a routine that ends after an approval as a completed run ([#1459](https://github.com/radioso-ai/radioso/pull/1459))
- **inbox:** stop a Needs-you click from remounting the response pane ([#1446](https://github.com/radioso-ai/radioso/pull/1446))
- **routine:** trace a routine's first step on its first turn as asked, not re-asked ([#1455](https://github.com/radioso-ai/radioso/pull/1455))
- **routine:** stop a re-ask from repeating the earlier ask word for word ([#1456](https://github.com/radioso-ai/radioso/pull/1456))
- **routine:** keep the ending turn's values on a completed routine's record ([#1454](https://github.com/radioso-ai/radioso/pull/1454))

### Internal

- typecheck conversation-engine and conversation-defaults tests in CI ([#1458](https://github.com/radioso-ai/radioso/pull/1458))

### Database migrations

This release adds 2 migrations. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `210_routine_terminal_operator_notice_skill.sql`
- `211_routine_terminal_operator_notice_reply_to.sql`

[1.16.0]: https://github.com/radioso-ai/radioso/compare/v1.15.0...v1.16.0

## [1.15.0] - 2026-10-08

### Added

- **test-chat:** stream routine replies by the live-chat delivery rule ([#1444](https://github.com/radioso-ai/radioso/pull/1444))
- **chat:** stream routine replies that report no completed action ([#1443](https://github.com/radioso-ai/radioso/pull/1443))
- **activity:** show and filter conversations started by AI agents ([#1426](https://github.com/radioso-ai/radioso/pull/1426))
- **billing:** count Ray turns at half a conversation and sell top-ups on paid plans only ([#1422](https://github.com/radioso-ai/radioso/pull/1422))
- **audience-pulse:** show each topic's answer shortfalls in plain words ([#1418](https://github.com/radioso-ai/radioso/pull/1418))
- **routines:** hand a visitor stuck past the re-ask limit to a person ([#1414](https://github.com/radioso-ai/radioso/pull/1414))
- **billing:** sync the plan catalog to Stripe and wire Stripe secrets through Terraform ([#1406](https://github.com/radioso-ai/radioso/pull/1406))
- **test-chat:** keep the open test's id in the URL as route state ([#1405](https://github.com/radioso-ai/radioso/pull/1405))

### Fixed

- **chat:** show a takeover routine's confirmation only after its action is committed ([#1439](https://github.com/radioso-ai/radioso/pull/1439))
- **test-chat:** stream the agent's answer while it is generated ([#1438](https://github.com/radioso-ai/radioso/pull/1438))
- **chat:** stream grounded answers that use captured page content ([#1437](https://github.com/radioso-ai/radioso/pull/1437))
- **billing:** stop creating a Stripe price for the managed service ([#1435](https://github.com/radioso-ai/radioso/pull/1435))
- **retrieval:** show operators the answer candidate pool behind top K settings ([#1434](https://github.com/radioso-ai/radioso/pull/1434))
- **chat:** release a streaming turn that never settles after the visitor disconnects ([#1433](https://github.com/radioso-ai/radioso/pull/1433))
- **activity:** measure response time from when the visitor sends the message ([#1428](https://github.com/radioso-ai/radioso/pull/1428))
- **inbox:** keep Needs-you selections in the URL ([#1427](https://github.com/radioso-ai/radioso/pull/1427))
- **onboarding:** complete the first-run funnel ([#1430](https://github.com/radioso-ai/radioso/pull/1430))
- show built-in answer skills ([#1429](https://github.com/radioso-ai/radioso/pull/1429))
- **routines:** require confirmation before actions ([#1431](https://github.com/radioso-ai/radioso/pull/1431))
- **privacy:** stop logging raw client addresses and relay rate-limit headers to the embed ([#1425](https://github.com/radioso-ai/radioso/pull/1425))
- **test-chat:** list a test in history only once a message is sent ([#1417](https://github.com/radioso-ai/radioso/pull/1417))
- **frontend:** close the last translation-crash gap left after #1298's Button loading migration ([#1294](https://github.com/radioso-ai/radioso/pull/1294))
- **inbox:** clear a deleted conversation's permalink from the URL ([#1412](https://github.com/radioso-ai/radioso/pull/1412))
- **test-chat:** stop a stale effect flush from reverting a freshly reopened test ([#1415](https://github.com/radioso-ai/radioso/pull/1415))
- **routines:** drop undeclared variable names on activation, matching the selector ([#1411](https://github.com/radioso-ai/radioso/pull/1411))
- **operator-mcp:** fence reviewed execution receipts to the attempt that holds them ([#1413](https://github.com/radioso-ai/radioso/pull/1413))
- **routines:** check a step's only rule exit and skip satisfied steps after tool steps ([#1410](https://github.com/radioso-ai/radioso/pull/1410))
- **skills:** escape visitor-supplied values in email skill HTML bodies ([#1409](https://github.com/radioso-ai/radioso/pull/1409))
- **routines:** take the tool step's default exit on an off-topic yield ([#1407](https://github.com/radioso-ai/radioso/pull/1407))
- **ee:** stop reporting the dormant answer cap as unlimited on catalog plans ([#1408](https://github.com/radioso-ai/radioso/pull/1408))
- **notifications:** take operator-notice ids from the queued row and keep Slack notice content on take over ([#1404](https://github.com/radioso-ai/radioso/pull/1404))
- **routines:** keep host-queued notices out of routine authoring ([#1402](https://github.com/radioso-ai/radioso/pull/1402))
- **routines:** apply hand-off and notice endings reached after an approval ([#1401](https://github.com/radioso-ai/radioso/pull/1401))

### Internal

- **routines:** separate claiming a routine turn from rendering its reply ([#1440](https://github.com/radioso-ai/radioso/pull/1440))
- **deps:** bump multer ([#1395](https://github.com/radioso-ai/radioso/pull/1395))
- **retrieval:** remove dead query-constraint plumbing and the empty constraintSummary field ([#1432](https://github.com/radioso-ai/radioso/pull/1432))
- run the WordPress companion plugin tests ([#1423](https://github.com/radioso-ai/radioso/pull/1423))
- **prompts:** move the page-context fragment wording into backend/prompts ([#1424](https://github.com/radioso-ai/radioso/pull/1424))

### Database migrations

This release adds 1 migration. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `209_operator_mcp_invocation_attempt.sql`

[1.15.0]: https://github.com/radioso-ai/radioso/compare/v1.14.0...v1.15.0

## [1.14.0] - 2026-10-02

### Added

- **test-chat:** add message counts and shareable links to test history ([#1399](https://github.com/radioso-ai/radioso/pull/1399))

### Database migrations

This release adds 2 migrations. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `207_test_execution_seed_summary.sql`
- `208_test_execution_seed_summary_backfill.sql`

[1.14.0]: https://github.com/radioso-ai/radioso/compare/v1.13.0...v1.14.0

## [1.13.0] - 2026-10-02

### Added

- **routines:** let a routine ending notify the team without handing off the conversation ([#1398](https://github.com/radioso-ai/radioso/pull/1398))

### Fixed

- **deps:** patch critical and high-severity Dependabot alerts ([#1394](https://github.com/radioso-ai/radioso/pull/1394))

### Database migrations

This release adds 1 migration. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `206_routine_terminal_operator_notice.sql`

[1.13.0]: https://github.com/radioso-ai/radioso/compare/v1.12.1...v1.13.0

## [1.12.1] - 2026-10-01

### Fixed

- **routines:** read the opening message for the step the routine lands on ([#1389](https://github.com/radioso-ai/radioso/pull/1389))

[1.12.1]: https://github.com/radioso-ai/radioso/compare/v1.12.0...v1.12.1

## [1.12.0] - 2026-10-01

### Added

- record who handled and closed each conversation ([#1381](https://github.com/radioso-ai/radioso/pull/1381))

### Database migrations

This release adds 1 migration. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `205_conversation_activity.sql`

[1.12.0]: https://github.com/radioso-ai/radioso/compare/v1.11.1...v1.12.0

## [1.11.1] - 2026-10-01

### Fixed

- **routines:** lead back to the pending question after a digression ([#1387](https://github.com/radioso-ai/radioso/pull/1387))
- **routines:** hold a step on text that poses as a system notice ([#1386](https://github.com/radioso-ai/radioso/pull/1386))
- **routines:** check slot values against their declared type and bound re-asks ([#1385](https://github.com/radioso-ai/radioso/pull/1385))
- **routines:** skip steps the visitor already answered ([#1380](https://github.com/radioso-ai/radioso/pull/1380))
- **routines:** keep stated slot values and never confirm on a re-asked step ([#1379](https://github.com/radioso-ai/radioso/pull/1379))

### Database migrations

This release adds 1 migration. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `204_routine_state_reask_count.sql`

[1.11.1]: https://github.com/radioso-ai/radioso/compare/v1.11.0...v1.11.1

## [1.11.0] - 2026-09-30

### Added

- record the teammate who owns a conversation and hand it to another ([#1346](https://github.com/radioso-ai/radioso/pull/1346))
- add user profile with display name ([#1344](https://github.com/radioso-ai/radioso/pull/1344))
- **auth:** redesign the signed-out screens around the broadcasting sun ([#1368](https://github.com/radioso-ai/radioso/pull/1368))

### Fixed

- **settings:** land on sign-in after deleting an organization ([#1367](https://github.com/radioso-ai/radioso/pull/1367))

### Database migrations

This release adds 2 migrations. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `202_user_display_name.sql`
- `203_conversation_ownership_owner_user.sql`

[1.11.0]: https://github.com/radioso-ai/radioso/compare/v1.10.0...v1.11.0

## [1.10.0] - 2026-09-30

### Added

- **activity:** make the debug turn flow read as a progression ([#1363](https://github.com/radioso-ai/radioso/pull/1363))

### Fixed

- **operator-mcp:** resolve Test Chat's agent without dashboard page context ([#1364](https://github.com/radioso-ai/radioso/pull/1364))
- resume built-in routines on revision-bound turns and unlock failed Test Chat turns ([#1365](https://github.com/radioso-ai/radioso/pull/1365))
- **auth:** keep the signup's own error when cleanup fails too ([#1366](https://github.com/radioso-ai/radioso/pull/1366))

[1.10.0]: https://github.com/radioso-ai/radioso/compare/v1.9.0...v1.10.0

## [1.9.0] - 2026-09-30

### Added

- show routine slot values and the hand-off preview in Test Chat traces ([#1359](https://github.com/radioso-ai/radioso/pull/1359))

### Fixed

- **routines:** let the step instruction control routine replies over always-on directives ([#1360](https://github.com/radioso-ai/radioso/pull/1360))
- **operator-mcp:** give Test Chat its own budget and tell clients when to retry ([#1358](https://github.com/radioso-ai/radioso/pull/1358))
- **chat:** keep routine handoff endings in the visitor's language ([#1357](https://github.com/radioso-ai/radioso/pull/1357))
- **operator-mcp:** exempt write-bounded authored fields from string compaction ([#1356](https://github.com/radioso-ai/radioso/pull/1356))
- **operator-mcp:** let a reviewed execution retry after a post-claim permission denial ([#1350](https://github.com/radioso-ai/radioso/pull/1350))

### Internal

- **machine-access:** pin the in-memory repository to the harness clock ([#1349](https://github.com/radioso-ai/radioso/pull/1349))

### Database migrations

This release adds 1 migration. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `201_operator_mcp_invocation_budget_kind.sql`

[1.9.0]: https://github.com/radioso-ai/radioso/compare/v1.8.2...v1.9.0

## [1.8.2] - 2026-09-29

### Fixed

- key pre-auth source limits on the published request source ([#1343](https://github.com/radioso-ai/radioso/pull/1343))

[1.8.2]: https://github.com/radioso-ai/radioso/compare/v1.8.1...v1.8.2

## [1.8.1] - 2026-09-28

### Fixed

- key every source rate limit on the resolved client address ([#1340](https://github.com/radioso-ai/radioso/pull/1340))
- **operator-mcp:** answer every replay with a schema-valid result or an actionable error ([#1338](https://github.com/radioso-ai/radioso/pull/1338))

[1.8.1]: https://github.com/radioso-ai/radioso/compare/v1.8.0...v1.8.1

## [1.8.0] - 2026-09-27

### Added

- **operator-mcp:** open the approval page through URL elicitation ([#1337](https://github.com/radioso-ai/radioso/pull/1337))
- **operator-mcp:** require signed-in approval for live and irreversible reviewed changes ([#1336](https://github.com/radioso-ai/radioso/pull/1336))
- **operator-mcp:** prepare and execute reviewed directive changes ([#1335](https://github.com/radioso-ai/radioso/pull/1335))
- **operator-mcp:** prepare and execute reviewed ingestion and agent settings changes ([#1334](https://github.com/radioso-ai/radioso/pull/1334))

### Database migrations

This release adds 1 migration. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `200_copilot_reviewed_approval.sql`

[1.8.0]: https://github.com/radioso-ai/radioso/compare/v1.7.0...v1.8.0

## [1.7.0] - 2026-09-26

### Added

- **operator-mcp:** import, remove, and reprocess documents through reviewed operations ([#1333](https://github.com/radioso-ai/radioso/pull/1333))
- **operator-mcp:** list documents and read plan usage ([#1330](https://github.com/radioso-ai/radioso/pull/1330))
- **operator-mcp:** accept structured directive fields in propose_directive ([#1329](https://github.com/radioso-ai/radioso/pull/1329))

### Fixed

- **operator-mcp:** refuse invalid revisions with diagnostics and read back proposals ([#1331](https://github.com/radioso-ai/radioso/pull/1331))
- **operator-copilot:** mark a proposal stale only when the fields it changes moved ([#1332](https://github.com/radioso-ai/radioso/pull/1332))

### Database migrations

This release adds 2 migrations. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `198_operator_mcp_rejection_details.sql`
- `199_copilot_document_operation_target.sql`

[1.7.0]: https://github.com/radioso-ai/radioso/compare/v1.6.0...v1.7.0

## [1.6.0] - 2026-09-25

### Added

- **operator-mcp:** read and drive Test Chat over operator MCP ([#1327](https://github.com/radioso-ai/radioso/pull/1327))

### Fixed

- **operator-mcp:** settle owner refusals on reviewed executions as failed ([#1326](https://github.com/radioso-ai/radioso/pull/1326))
- **operator-mcp:** refuse an unknown reviewed operation instead of reporting an outage ([#1325](https://github.com/radioso-ai/radioso/pull/1325))

### Internal

- **operator-copilot:** use owner rules for notify reachability, retrieval expiry, and directive defaults ([#1328](https://github.com/radioso-ai/radioso/pull/1328))

[1.6.0]: https://github.com/radioso-ai/radioso/compare/v1.5.0...v1.6.0

## [1.5.0] - 2026-09-24

### Added

- **agents:** record and act on whether a caller is a person or another agent ([#1316](https://github.com/radioso-ai/radioso/pull/1316))

### Fixed

- **operator-mcp:** accept write tool calls without an operation id ([#1321](https://github.com/radioso-ai/radioso/pull/1321))
- **access:** list only live credentials in every access inventory ([#1318](https://github.com/radioso-ai/radioso/pull/1318))
- **mcp:** name the field a rejected operator MCP request got wrong ([#1320](https://github.com/radioso-ai/radioso/pull/1320))

### Database migrations

This release adds 1 migration. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `197_conversation_caller_kind.sql`

[1.5.0]: https://github.com/radioso-ai/radioso/compare/v1.4.1...v1.5.0

## [1.4.1] - 2026-09-24

### Fixed

- **mcp:** advertise operator tool schemas in the dialect clients read ([#1317](https://github.com/radioso-ai/radioso/pull/1317))

[1.4.1]: https://github.com/radioso-ai/radioso/compare/v1.4.0...v1.4.1

## [1.4.0] - 2026-09-24

### Added

- **agents:** let a visiting AI agent discover an agent, walk in without a credential, and come back after a handoff ([#1306](https://github.com/radioso-ai/radioso/pull/1306))
- **agents:** expose routines as typed tools and return an agent reply envelope for calling agents ([#1292](https://github.com/radioso-ai/radioso/pull/1292))

### Fixed

- **mcp:** name the cause when an operator MCP route fails ([#1314](https://github.com/radioso-ai/radioso/pull/1314))
- **mcp:** make prepare_routine_structure callable and say what a rejected call got wrong ([#1313](https://github.com/radioso-ai/radioso/pull/1313))
- **mcp:** advertise every operator tool with an object schema ([#1310](https://github.com/radioso-ai/radioso/pull/1310))
- **auth:** wire Enterprise Google login into the Cloud Run deploy ([#1295](https://github.com/radioso-ai/radioso/pull/1295))
- isolate workspace selection and improve MCP connections ([#1304](https://github.com/radioso-ai/radioso/pull/1304))
- **security:** admit rate-limited requests on a sliding window and tell callers when to retry ([#1305](https://github.com/radioso-ai/radioso/pull/1305))
- **frontend:** stop an unconfigured channel from reading as a live one ([#1303](https://github.com/radioso-ai/radioso/pull/1303))
- **operator-console:** read the conversation meter for catalog-plan organizations ([#1300](https://github.com/radioso-ai/radioso/pull/1300))
- **test-chat:** keep the draft-candidate refusal visible after the proactive greeting starts ([#1297](https://github.com/radioso-ai/radioso/pull/1297))
- **frontend:** give Button a loading/icon slot so translated labels cannot crash submits ([#1298](https://github.com/radioso-ai/radioso/pull/1298))

### Internal

- **evals:** record baselines for routine tool invocation and exposure cases ([#1299](https://github.com/radioso-ai/radioso/pull/1299))

### Database migrations

This release adds 3 migrations. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `194_routine_definition_exposure.sql`
- `195_abuse_control_sliding_window.sql`
- `196_agent_public_identity.sql`

[1.4.0]: https://github.com/radioso-ai/radioso/compare/v1.3.0...v1.4.0

## [1.3.0] - 2026-09-22

### Added

- **routines:** handoff notices carry collected values; chat steps read the current page ([#1291](https://github.com/radioso-ai/radioso/pull/1291))
- **slack:** thread follow-ups, bound-channel respond mode, markdown replies, and the Slack agent pane ([#1289](https://github.com/radioso-ai/radioso/pull/1289))
- **routines:** restyle the routine editor as a notebook-style procedure document ([#1284](https://github.com/radioso-ai/radioso/pull/1284))
- **llm:** add provider-neutral input token caching ([#1282](https://github.com/radioso-ai/radioso/pull/1282))
- **visitors:** show operators who they are talking to — visitor profiles, location, and previous conversations ([#1280](https://github.com/radioso-ai/radioso/pull/1280))

### Fixed

- **notifications:** send operator webhooks a dashboard link that routes ([#1285](https://github.com/radioso-ai/radioso/pull/1285))
- **security:** replace backtracking anchored regexes with linear trims (CodeQL polynomial-redos) ([#1288](https://github.com/radioso-ai/radioso/pull/1288))
- **deps:** run firebase-tools via pnpm dlx instead of a docs-portal devDependency ([#1287](https://github.com/radioso-ai/radioso/pull/1287))
- **deps:** patch adm-zip and faker Dependabot alerts via pnpm overrides ([#1286](https://github.com/radioso-ai/radioso/pull/1286))
- **db:** serialise migration ownership across instances with a session advisory lock ([#1283](https://github.com/radioso-ai/radioso/pull/1283))

### Other

- **terraform:** auto-generate the edge proof secret and stamp client geo headers at the load balancer ([#1281](https://github.com/radioso-ai/radioso/pull/1281))

### Database migrations

This release adds 2 migrations. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `192_visitors.sql`
- `193_slack_binding_respond_mode.sql`

[1.3.0]: https://github.com/radioso-ai/radioso/compare/v1.2.1...v1.3.0

## [1.2.1] - 2026-09-18

### Fixed

- **infra:** install stripe for enterprise backend image ([#1279](https://github.com/radioso-ai/radioso/pull/1279))

[1.2.1]: https://github.com/radioso-ai/radioso/compare/v1.2.0...v1.2.1

## [1.2.0] - 2026-09-18

### Added

- **billing:** add Stripe self-serve checkout, portal and webhooks with the dashboard plan card ([#1275](https://github.com/radioso-ai/radioso/pull/1275))
- **workbench:** make Test Chat the only operator test surface and seed it from conversations ([#1278](https://github.com/radioso-ai/radioso/pull/1278))
- **workbench:** let private tests run skills for real and make skill failures legible ([#1276](https://github.com/radioso-ai/radioso/pull/1276))
- **operator-mcp:** expose document proposals and gate REST-to-tool field parity ([#1274](https://github.com/radioso-ai/radioso/pull/1274))
- **chat:** reorder planner rewrite schema derivation-first and drop hidden reasoning ([#1271](https://github.com/radioso-ai/radioso/pull/1271))

### Fixed

- **documents:** honour enrichment override on PUT and stop reconcile dispatch fan-out ([#1273](https://github.com/radioso-ai/radioso/pull/1273))
- **security:** close CodeQL findings across ReDoS, rate limiting, and sanitization gaps ([#1272](https://github.com/radioso-ai/radioso/pull/1272))

### Internal

- stop tracking .context scratch directory ([#1270](https://github.com/radioso-ai/radioso/pull/1270))

### Database migrations

This release adds 1 migration. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `191_agent_test_execution_skill_effects.sql`

[1.2.0]: https://github.com/radioso-ai/radioso/compare/v1.1.1...v1.2.0

## [1.1.1] - 2026-09-16

### Fixed

- **infra:** build the plan catalog into the enterprise backend image ([#1269](https://github.com/radioso-ai/radioso/pull/1269))

[1.1.1]: https://github.com/radioso-ai/radioso/compare/v1.1.0...v1.1.1

## [1.1.0] - 2026-09-16

### Added

- **chat:** emit the coverage verdict in the answer envelope head ([#1267](https://github.com/radioso-ai/radioso/pull/1267))
- exact words greeting with language variants and authored chips ([#1252](https://github.com/radioso-ai/radioso/pull/1252))
- **embed:** let the host page mint signed visitor identity per message ([#1262](https://github.com/radioso-ai/radioso/pull/1262))
- **billing:** lock managed plans to the catalog model set ([#1257](https://github.com/radioso-ai/radioso/pull/1257))
- **usage-limits:** meter conversations, with one unit for everything ([#1246](https://github.com/radioso-ai/radioso/pull/1246))

### Fixed

- **agents:** repair Test Chat debugging, routine testing, and draft states ([#1268](https://github.com/radioso-ai/radioso/pull/1268))
- **onboarding:** absorb a rejected workspace summary in the onboarding refresh ([#1266](https://github.com/radioso-ai/radioso/pull/1266))
- **chat:** run the turn planner on the agent's chat model override ([#1258](https://github.com/radioso-ai/radioso/pull/1258))
- **skills:** accept required on MCP/email skill inputs; routine step text is values only ([#1256](https://github.com/radioso-ai/radioso/pull/1256))
- **crawler:** stop skipping short pages with clean extraction ([#1255](https://github.com/radioso-ai/radioso/pull/1255))
- make a coverage-started routine acknowledge the unanswered request before its first step ([#1251](https://github.com/radioso-ai/radioso/pull/1251))

### Database migrations

This release adds 3 migrations. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `188_bootstrap_greeting_suggestions.sql`
- `189_copilot_proposal_agent_greeting_target.sql`
- `190_answer_coverage_assessment_producer.sql`

[1.1.0]: https://github.com/radioso-ai/radioso/compare/v1.0.2...v1.1.0

## [1.0.2] - 2026-09-14

### Fixed

- run coverage gates in workbench replays ([#1250](https://github.com/radioso-ai/radioso/pull/1250))
- clean up skill picker badge and MCP discovery error handling ([#1249](https://github.com/radioso-ai/radioso/pull/1249))

### Internal

- **apps:** park the hosted app runtime program and remove the unused app-contract package ([#1248](https://github.com/radioso-ai/radioso/pull/1248))

[1.0.2]: https://github.com/radioso-ai/radioso/compare/v1.0.1...v1.0.2

## [1.0.1] - 2026-09-14

### Fixed

- make the skill picker's Connections link actually navigate ([#1247](https://github.com/radioso-ai/radioso/pull/1247))

[1.0.1]: https://github.com/radioso-ai/radioso/compare/v1.0.0...v1.0.1

## [1.0.0] - 2026-09-14

### Breaking changes

- publish routine changes through agent revisions ([#1243](https://github.com/radioso-ai/radioso/pull/1243))

### Added

- add confirmed operator MCP authoring ([#1244](https://github.com/radioso-ai/radioso/pull/1244))

### Fixed

- restore agent test chat history ([#1245](https://github.com/radioso-ai/radioso/pull/1245))

### Database migrations

This release adds 9 migrations. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `181_routine_definition_enabled.sql`
- `182_webhook_destination_delete_gate_enabled.sql`
- `183_routine_definition_promote_stranded_published_content.sql`
- `184_routine_completion_export_trigger_enabled_gate.sql`
- `185_reproject_agent_draft_routines_after_lifecycle_collapse.sql`
- `186_eval_snapshot_optional_source.sql`
- `186_operator_mcp_write_scope.sql`
- `187_eval_snapshot_test_execution_replay.sql`
- `187_operator_mcp_reviewed_proposals.sql`

[1.0.0]: https://github.com/radioso-ai/radioso/compare/v0.4.0...v1.0.0

## [0.4.0] - 2026-09-11

### Added

- collapse website embed launcher label on scroll ([#1241](https://github.com/radioso-ai/radioso/pull/1241))

### Fixed

- stop rejecting operator-MCP clients over unrelated grant/response types ([#1242](https://github.com/radioso-ai/radioso/pull/1242))
- accept Claude Code's operator-MCP client metadata document ([#1240](https://github.com/radioso-ai/radioso/pull/1240))

[0.4.0]: https://github.com/radioso-ai/radioso/compare/v0.3.0...v0.4.0

## [0.3.0] - 2026-09-09

### Added

- add agent draft revision publishing ([#1233](https://github.com/radioso-ai/radioso/pull/1233))
- add answer coverage signals ([#1228](https://github.com/radioso-ai/radioso/pull/1228))
- **mcp:** expand operator MCP catalog to reads, proposals, and one act ([#1234](https://github.com/radioso-ai/radioso/pull/1234))
- **mail:** brand transactional email and link escalations to the conversation ([#1227](https://github.com/radioso-ai/radioso/pull/1227))

### Fixed

- send a valid publish body and gate publication on draft changes ([#1239](https://github.com/radioso-ai/radioso/pull/1239))
- remediate ReDoS, missing nosniff, and regex-based changelog matching ([#1238](https://github.com/radioso-ai/radioso/pull/1238))
- remediate Dependabot vulnerabilities ([#1236](https://github.com/radioso-ai/radioso/pull/1236))
- correct Test Chat request and navigation states ([#1237](https://github.com/radioso-ai/radioso/pull/1237))
- **observability:** drop browser-extension crashes from frontend error reports ([#1232](https://github.com/radioso-ai/radioso/pull/1232))
- **audience-pulse:** requeue stale facets and stop truncating evidence conversations ([#1231](https://github.com/radioso-ai/radioso/pull/1231))

### Documentation

- lead the readme with the cloud, sharpen the license carve-out ([#1222](https://github.com/radioso-ai/radioso/pull/1222))

### Internal

- **deps:** bump multer from 2.2.0 to 2.3.0 ([#1229](https://github.com/radioso-ai/radioso/pull/1229))
- **deps:** bump next from 16.3.1 to 16.3.3 ([#1235](https://github.com/radioso-ai/radioso/pull/1235))
- upgrade Speckit to v1.0.4 ([#1223](https://github.com/radioso-ai/radioso/pull/1223))

### Other

- Update readme.md ([`60aef29`](https://github.com/radioso-ai/radioso/commit/60aef29b25774a41c8bc00ee50c1e422bd16c6d5))
- Update readme.md ([`6a95d4b`](https://github.com/radioso-ai/radioso/commit/6a95d4b752661f8aa09860209e2612d64ba79384))
- Update readme.md ([`c337118`](https://github.com/radioso-ai/radioso/commit/c33711807dbebe2039b6ad9212a626b598e808e7))

### Database migrations

This release adds 12 migrations. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `171_agent_draft_revisions.sql`
- `171_answer_coverage_assessments.sql`
- `172_agent_private_test_conversations.sql`
- `172_answer_coverage_authoring_criteria.sql`
- `173_agent_test_executions.sql`
- `173_answer_coverage_reaction_assessment_conversation.sql`
- `174_answer_coverage_reaction_routine_id_text.sql`
- `175_answer_coverage_assessment_assistant_message.sql`
- `175_revision_eval_runs.sql`
- `178_agent_revision_published_versions.sql`
- `179_test_and_revision_eval_start_idempotency.sql`
- `180_test_execution_side_retained_marker.sql`

[0.3.0]: https://github.com/radioso-ai/radioso/compare/v0.2.0...v0.3.0

## [0.2.0] - 2026-09-08

### Added

- add product docs tools for Ray and MCP ([#1221](https://github.com/radioso-ai/radioso/pull/1221))
- enable Operator MCP for all workspaces by default ([#1216](https://github.com/radioso-ai/radioso/pull/1216))
- **apps:** add the app contract package and the hosted app runtime spec ([`2fe2ce1`](https://github.com/radioso-ai/radioso/commit/2fe2ce11ee1bd8da00db00b4a54359712ee4baba))

### Fixed

- keep assistant logo preview current after upload ([#1220](https://github.com/radioso-ai/radioso/pull/1220))
- **mcp:** drop unnecessary non-null assertions in the operator config ([`24dc5c7`](https://github.com/radioso-ai/radioso/commit/24dc5c7d3c71fed56600b3da5da71c55396f3f8a))

### Internal

- simplify Operator MCP deployment ([#1218](https://github.com/radioso-ai/radioso/pull/1218))

[0.2.0]: https://github.com/radioso-ai/radioso/compare/v0.1.0...v0.2.0

## [0.1.0] - 2026-09-07

### Breaking changes

- make the Document view the only routine editor ([#1064](https://github.com/radioso-ai/radioso/pull/1064))
- routine Document tab — an editable SOP view beside Prose and Form ([#1059](https://github.com/radioso-ai/radioso/pull/1059))
- **chat:** lift turn routing above retrieval; collapse social/identity into direct ([#671](https://github.com/radioso-ai/radioso/pull/671))
- drop server-side MCP approval flow ([#389](https://github.com/radioso-ai/radioso/pull/389))

### Added

- **routines:** read a routine as a map ([#1213](https://github.com/radioso-ai/radioso/pull/1213))
- **release:** deploy named releases by tag ([#1209](https://github.com/radioso-ai/radioso/pull/1209))
- let the Terraform workflow turn alerting on ([#1205](https://github.com/radioso-ai/radioso/pull/1205))
- **audience-pulse:** show topic change over time and stop rewriting an unchanged narrative ([#1191](https://github.com/radioso-ai/radioso/pull/1191))
- add delegated OAuth for Operator MCP ([#1180](https://github.com/radioso-ai/radioso/pull/1180))
- give handoffOnRetrievalMiss an operator writer and surface ([#1197](https://github.com/radioso-ai/radioso/pull/1197))
- add durable agent bundle import jobs ([#1199](https://github.com/radioso-ai/radioso/pull/1199))
- **backend:** detect unbound method references ([#1198](https://github.com/radioso-ai/radioso/pull/1198))
- **agents:** export and import an agent as a portable bundle ([#1181](https://github.com/radioso-ai/radioso/pull/1181))
- **observability:** surface reasoning and cached input tokens on model call traces ([#1188](https://github.com/radioso-ai/radioso/pull/1188))
- **copilot:** propose_workspace_setting, with reach separated from wording (#1053) ([#1175](https://github.com/radioso-ai/radioso/pull/1175))
- report what is happening in production (alerting + ops event feed) ([#1173](https://github.com/radioso-ai/radioso/pull/1173))
- **chat:** name the assistant and mark it as AI on its first message ([#1172](https://github.com/radioso-ai/radioso/pull/1172))
- **account:** send invitation emails and report real delivery ([#1168](https://github.com/radioso-ai/radioso/pull/1168))
- redesign API access UI (settings IA, quiet rows, MCP connect-a-client) ([#1169](https://github.com/radioso-ai/radioso/pull/1169))
- **copilot:** Ray serving tools — the operator queue, a triage decision, and a reply it cannot send (#1052) ([#1150](https://github.com/radioso-ai/radioso/pull/1150))
- add role-bound API access credentials ([#1142](https://github.com/radioso-ai/radioso/pull/1142))
- **copilot:** analyze a website and propose an agent (#1047) ([#1145](https://github.com/radioso-ai/radioso/pull/1145))
- **copilot:** meter, attribute, and expire Ray's operational footprint (#1055) ([#1140](https://github.com/radioso-ai/radioso/pull/1140))
- **copilot:** Ray document, ingestion, and crawl proposals (#1050) ([#1136](https://github.com/radioso-ai/radioso/pull/1136))
- **copilot:** let application modules contribute Ray tools (#1048) ([#1139](https://github.com/radioso-ai/radioso/pull/1139))
- measure retrieval with the agent's own settings ([#1133](https://github.com/radioso-ai/radioso/pull/1133))
- **audience-pulse:** visual topic rows, honest counts, code-decided content opportunities ([#1129](https://github.com/radioso-ai/radioso/pull/1129))
- **copilot:** add document diagnosis and remediation tools ([#1131](https://github.com/radioso-ai/radioso/pull/1131))
- **copilot:** let Ray propose disabling a directive instead of only deleting it ([#1126](https://github.com/radioso-ai/radioso/pull/1126))
- give directives a reversible off switch ([#1122](https://github.com/radioso-ai/radioso/pull/1122))
- let Ray configure skills, remove directives, and author context variables ([#1114](https://github.com/radioso-ai/radioso/pull/1114))
- scope directives to the generator they govern ([#1117](https://github.com/radioso-ai/radioso/pull/1117))
- enforce Ray capability boundary ([#1112](https://github.com/radioso-ai/radioso/pull/1112))
- **frontend:** calm dashboard surfaces and move Ray entry to an edge tag ([#1109](https://github.com/radioso-ai/radioso/pull/1109))
- let Ray edit and publish routines, not only draft new ones ([#1106](https://github.com/radioso-ai/radioso/pull/1106))
- publish the price a WooCommerce shop actually charges ([#1098](https://github.com/radioso-ai/radioso/pull/1098))
- let Ray answer what needs attention in one read ([#1097](https://github.com/radioso-ai/radioso/pull/1097))
- let Ray test a change before proposing it, and carry the results ([#1094](https://github.com/radioso-ai/radioso/pull/1094))
- filter and boost retrieval on WooCommerce shop values ([#1089](https://github.com/radioso-ai/radioso/pull/1089))
- feed visitor context variables into directive matching ([#1090](https://github.com/radioso-ai/radioso/pull/1090))
- let Ray capture bad turns as eval cases and re-run them ([#1087](https://github.com/radioso-ai/radioso/pull/1087))
- sync WooCommerce catalogues from the WordPress companion plugin ([#1080](https://github.com/radioso-ai/radioso/pull/1080))
- operator-defined metadata extraction and document tagging ([#1077](https://github.com/radioso-ai/radioso/pull/1077))
- let Ray test unpublished routine drafts ([#1076](https://github.com/radioso-ai/radioso/pull/1076))
- index and partition chunk_embeddings so canonical vector search is usable ([#1062](https://github.com/radioso-ai/radioso/pull/1062))
- complete Ray agent and routine readers ([#1034](https://github.com/radioso-ai/radioso/pull/1034))
- dock Ray panel and lead the sidebar with an Ask Ray input ([#1023](https://github.com/radioso-ai/radioso/pull/1023))
- backfill WordPress content via Cloudflare-safe resync button ([#1022](https://github.com/radioso-ai/radioso/pull/1022))
- give Ray document status, agent skills, and routine proposals ([#1016](https://github.com/radioso-ai/radioso/pull/1016))
- unify web chat settings ([#1012](https://github.com/radioso-ai/radioso/pull/1012))
- add directive skill authoring ([#1006](https://github.com/radioso-ai/radioso/pull/1006))
- add audience pulse topic census ([#994](https://github.com/radioso-ai/radioso/pull/994))
- **sdk:** default the client base url to the hosted API ([#987](https://github.com/radioso-ai/radioso/pull/987))
- publish the TypeScript SDK to npm ([#986](https://github.com/radioso-ai/radioso/pull/986))
- **activity:** show internal agent labels and the visitor's entry page ([#984](https://github.com/radioso-ai/radioso/pull/984))
- add audience pulse dashboard ([#980](https://github.com/radioso-ai/radioso/pull/980))
- add detailed AI usage reporting ([#981](https://github.com/radioso-ai/radioso/pull/981))
- migrate production deployment to EU ([#978](https://github.com/radioso-ai/radioso/pull/978))
- fill declared skill inputs from the conversation (spec 103) ([#970](https://github.com/radioso-ai/radioso/pull/970))
- fire authored directive→skill bindings in the conversation kit ([#966](https://github.com/radioso-ai/radioso/pull/966))
- close the Quality-to-Eval learning loop ([#957](https://github.com/radioso-ai/radioso/pull/957))
- add latest chat models ([#958](https://github.com/radioso-ai/radioso/pull/958))
- separate out-of-scope declines from grounding gaps (#946) ([#950](https://github.com/radioso-ai/radioso/pull/950))
- **quality:** persist grounding diagnostics ([#951](https://github.com/radioso-ai/radioso/pull/951))
- escalate negative feedback into operator inbox ([#947](https://github.com/radioso-ai/radioso/pull/947))
- server-side quality stats rollup and operator-honest Quality view ([#944](https://github.com/radioso-ai/radioso/pull/944))
- honest needs-attention counts and FIFO handoff waiting times ([#943](https://github.com/radioso-ai/radioso/pull/943))
- configure metadata rules on retrieval skills ([#930](https://github.com/radioso-ai/radioso/pull/930))
- scale routine context selection ([#926](https://github.com/radioso-ai/radioso/pull/926))
- trace directive adherence ([#925](https://github.com/radioso-ai/radioso/pull/925))
- **routines:** test-run draft routines live in the workbench ([#909](https://github.com/radioso-ai/radioso/pull/909))
- brand-templated page titles across the app ([#921](https://github.com/radioso-ai/radioso/pull/921))
- gate source page context by turn relevance ([#917](https://github.com/radioso-ai/radioso/pull/917))
- unify Documents and Sources add-source controls ([#920](https://github.com/radioso-ai/radioso/pull/920))
- attribute eval cases to their responsible agent ([#908](https://github.com/radioso-ai/radioso/pull/908))
- add chat stream ttft budget metric ([#906](https://github.com/radioso-ai/radioso/pull/906))
- fuse assistant turn planning ([#903](https://github.com/radioso-ai/radioso/pull/903))
- rolling conversation summary for multi-turn context (#866) ([#895](https://github.com/radioso-ai/radioso/pull/895))
- add cross-turn directive firing lifecycle (#865) ([#893](https://github.com/radioso-ai/radioso/pull/893))
- gate additional organizations to enterprise ([#892](https://github.com/radioso-ai/radioso/pull/892))
- bound rendered directive steering ([#890](https://github.com/radioso-ai/radioso/pull/890))
- add SDK agent authoring resources ([#888](https://github.com/radioso-ai/radioso/pull/888))
- add conversation quality eval suite ([#887](https://github.com/radioso-ai/radioso/pull/887))
- **chat:** stream every reply type, status events, size-bounded grounding gate (#859) ([#886](https://github.com/radioso-ai/radioso/pull/886))
- **observability:** per-stage latency and cost tracing for the full assistant turn (#871) ([#881](https://github.com/radioso-ai/radioso/pull/881))
- **chat:** answer envelope v2 — computed grounding, single-call miss (#860) ([#880](https://github.com/radioso-ai/radioso/pull/880))
- **chat:** interruption handling — cancel-and-restart with an emission latch (#868) ([#882](https://github.com/radioso-ai/radioso/pull/882))
- **engine:** engine-owned turn schedule with merged interpretation call ([#857](https://github.com/radioso-ai/radioso/pull/857))
- per-document retrieval exclusion, expiry, and source column ([#854](https://github.com/radioso-ai/radioso/pull/854))
- portable routine markdown authoring (spec 100, US1) ([#847](https://github.com/radioso-ai/radioso/pull/847))
- default chat to gpt-5.4-mini at 'none' reasoning ([#851](https://github.com/radioso-ai/radioso/pull/851))
- date-aware event retrieval via shape-aware ingestion enrichment (spec 099) ([#830](https://github.com/radioso-ai/radioso/pull/830))
- explain context variable fields with inline hints and pop-ups ([#843](https://github.com/radioso-ai/radioso/pull/843))
- directive skill bindings (spec 099) ([#835](https://github.com/radioso-ai/radioso/pull/835))
- stream embed widget greeting into a typing bubble ([#832](https://github.com/radioso-ai/radioso/pull/832))
- auto-save routine drafts with header action buttons ([#833](https://github.com/radioso-ai/radioso/pull/833))
- show inherited defaults and explain retrieval skill settings ([#831](https://github.com/radioso-ai/radioso/pull/831))
- add latest gemini flash models ([#829](https://github.com/radioso-ai/radioso/pull/829))
- dashboard chat workbench (inspector, test history, conversation fork) ([#825](https://github.com/radioso-ai/radioso/pull/825))
- **routines:** keep decided-by-AI guard phrases editable after validate/publish ([#819](https://github.com/radioso-ai/radioso/pull/819))
- **slack:** organization-scoped installs + per-channel agent routing ([#816](https://github.com/radioso-ai/radioso/pull/816))
- cite routine retrieval answers + answer_cites_document eval assertion ([#813](https://github.com/radioso-ai/radioso/pull/813))
- **agents:** add operator-only internal name to disambiguate agents ([#815](https://github.com/radioso-ai/radioso/pull/815))
- **account:** revoke pending invitations ([#811](https://github.com/radioso-ai/radioso/pull/811))
- **ee:** operator console for customer & usage-tier administration ([#802](https://github.com/radioso-ai/radioso/pull/802))
- make public widget citations scroll to and highlight their source ([#803](https://github.com/radioso-ai/radioso/pull/803))
- add MCP agent converse surface ([#799](https://github.com/radioso-ai/radioso/pull/799))
- add directive priority controls ([#801](https://github.com/radioso-ai/radioso/pull/801))
- add routine replay fidelity ([#800](https://github.com/radioso-ai/radioso/pull/800))
- **eval:** suite-level run-all with headline pass rate (#793 pt.1) ([#796](https://github.com/radioso-ai/radioso/pull/796))
- **directives:** let any directive override built-in behaviors ([#797](https://github.com/radioso-ai/radioso/pull/797))
- consolidate eval replay workflow ([#792](https://github.com/radioso-ai/radioso/pull/792))
- **097:** visitor context variables ([#783](https://github.com/radioso-ai/radioso/pull/783))
- prose↔form composer parity — author every routine element in prose ([#782](https://github.com/radioso-ai/radioso/pull/782))
- **dashboard:** single labeled sidebar replacing the two-column nav ([#786](https://github.com/radioso-ai/radioso/pull/786))
- **slack:** eyes reaction while answering + gap-escalation opt-in ([#781](https://github.com/radioso-ai/radioso/pull/781))
- export backend logs with opentelemetry ([#780](https://github.com/radioso-ai/radioso/pull/780))
- allow local webhook destinations in dev ([#777](https://github.com/radioso-ai/radioso/pull/777))
- **slack-095:** Slack operator experience — act on escalations from Slack + Slack metadata in Activity ([#776](https://github.com/radioso-ai/radioso/pull/776))
- **agents:** order agent config as a capability ladder and unify skill copy ([#774](https://github.com/radioso-ai/radioso/pull/774))
- **connectors:** make WordPress post author searchable ([#773](https://github.com/radioso-ai/radioso/pull/773))
- **skills:** unified skill model — every capability is a named skill (094) ([#766](https://github.com/radioso-ai/radioso/pull/766))
- **routines:** author approval gates in both editors (#755) ([#767](https://github.com/radioso-ai/radioso/pull/767))
- **auth:** Google sign-in as an Enterprise Edition capability ([#760](https://github.com/radioso-ai/radioso/pull/760))
- **chat:** curb over-helpful assistant replies and tighten suggestions ([#759](https://github.com/radioso-ai/radioso/pull/759))
- human-in-the-loop operator console (approvals, takeover, inbox) ([#754](https://github.com/radioso-ai/radioso/pull/754))
- **routines:** copy prose to text round-trip and branch decision badges ([#758](https://github.com/radioso-ai/radioso/pull/758))
- add human handoff ownership ([#748](https://github.com/radioso-ai/radioso/pull/748))
- add human-in-the-loop approval gates ([#745](https://github.com/radioso-ai/radioso/pull/745))
- **routines:** add typed skill IO binding ([#743](https://github.com/radioso-ai/radioso/pull/743))
- add usage period chart ([#742](https://github.com/radioso-ai/radioso/pull/742))
- add webhook skills for routines ([#739](https://github.com/radioso-ai/radioso/pull/739))
- **routines:** step-by-step debug trace + slot-filling & editor fixes ([#738](https://github.com/radioso-ai/radioso/pull/738))
- **customer-email:** workspace email connections & skills (spec 089) + shared agent_skills spine ([#736](https://github.com/radioso-ai/radioso/pull/736))
- **routines:** show directive co-composition on routine turns + cover activation clarify ([#735](https://github.com/radioso-ai/radioso/pull/735))
- **external-skills:** OAuth-authenticated MCP connections (spec 087 US2) ([#730](https://github.com/radioso-ai/radioso/pull/730))
- **routines:** non-linear flow — step jumps (spec 088 US4) ([#731](https://github.com/radioso-ai/radioso/pull/731))
- **external-skills:** AgentConfig export/import parity (spec 087 FR-015) ([#729](https://github.com/radioso-ai/radioso/pull/729))
- **routines:** capability gate + observability on routine skill dispatch ([#727](https://github.com/radioso-ai/radioso/pull/727))
- **external-skills:** External Skills via MCP — P1 end-to-end (spec 087) ([#720](https://github.com/radioso-ai/radioso/pull/720))
- **routines:** prose authoring editor + skill-port dispatch ([#717](https://github.com/radioso-ai/radioso/pull/717))
- **frontend:** surface routines and sharpen turn outcomes in chat diagnostics ([#716](https://github.com/radioso-ai/radioso/pull/716))
- **frontend:** render offered clarification + answer-first docs (085 slice 6) ([#705](https://github.com/radioso-ai/radioso/pull/705))
- **retrieval:** intent-phrased sense labels + label-failure auto-pick (085 slice 5) ([#704](https://github.com/radioso-ai/radioso/pull/704))
- **chat:** answer-with-offer for retrieval-sense soft-pick (085 slice 4) ([#703](https://github.com/radioso-ai/radioso/pull/703))
- **clarification:** add soft_pick band mechanism ([#702](https://github.com/radioso-ai/radioso/pull/702))
- **routines:** versioning & lifecycle — revise, supersede, archive/restore (082 amendment) ([#684](https://github.com/radioso-ai/radioso/pull/684))
- **routines:** document-model authoring surface — outline editor + drafting assist (082 amendment) ([#682](https://github.com/radioso-ai/radioso/pull/682))
- **chat:** shared per-turn response-language detector across reply paths ([#681](https://github.com/radioso-ai/radioso/pull/681))
- clarification capability — ask instead of guessing on comparable candidates (085) ([#678](https://github.com/radioso-ai/radioso/pull/678))
- **chat:** decline wholly out-of-scope turns on the retrieval path ([#679](https://github.com/radioso-ai/radioso/pull/679))
- add whatsapp connector ([#673](https://github.com/radioso-ai/radioso/pull/673))
- **routines:** author, compile, and run data-driven routines (spec 082) ([#670](https://github.com/radioso-ai/radioso/pull/670))
- usage trends reporting (084) ([#669](https://github.com/radioso-ai/radioso/pull/669))
- EE per-user organization-creation rate limit (083) ([#668](https://github.com/radioso-ai/radioso/pull/668))
- Coach/Training — coach a turn into a scoped directive ([#664](https://github.com/radioso-ai/radioso/pull/664))
- guard workbench replay runs ([#659](https://github.com/radioso-ai/radioso/pull/659))
- add workbench handoffs ([#658](https://github.com/radioso-ai/radioso/pull/658))
- add workbench replay UI ([#657](https://github.com/radioso-ai/radioso/pull/657))
- expose workbench replay eval run API ([#656](https://github.com/radioso-ai/radioso/pull/656))
- add workbench replay runner ([#655](https://github.com/radioso-ai/radioso/pull/655))
- freeze full agent config in eval snapshots and materialize for replay ([#653](https://github.com/radioso-ai/radioso/pull/653))
- project retrieval under skill envelope ([#650](https://github.com/radioso-ai/radioso/pull/650))
- unify channel access into per-agent access grants (081) ([#643](https://github.com/radioso-ai/radioso/pull/643))
- materialize agents from internal config ([#647](https://github.com/radioso-ai/radioso/pull/647))
- improve turn flow outcome visibility ([#644](https://github.com/radioso-ai/radioso/pull/644))
- derive agent settings from the website crawl in the new-agent wizard ([#640](https://github.com/radioso-ai/radioso/pull/640))
- guided directive conflict disambiguation (#630) ([#639](https://github.com/radioso-ai/radioso/pull/639))
- **observability:** report process crashes and worker-loop failures to error sinks ([#636](https://github.com/radioso-ai/radioso/pull/636))
- agent settings as exportable data — author directives on agents (079) ([#628](https://github.com/radioso-ai/radioso/pull/628))
- **contact:** drop webhook signing; keep SSRF guard + timeout ([#626](https://github.com/radioso-ai/radioso/pull/626))
- configurable per-agent contact-request delivery (emails + signed webhook) ([#621](https://github.com/radioso-ai/radioso/pull/621))
- enable posthog product analytics sink for live ([#624](https://github.com/radioso-ai/radioso/pull/624))
- per-agent retrieval skill settings (spec 071 US1–US3) ([#608](https://github.com/radioso-ai/radioso/pull/608))
- public chat browser access (CORS fix + limited public role) (#600) ([#609](https://github.com/radioso-ai/radioso/pull/609))
- **conversation-kit:** make authored routines runnable (#592) ([#602](https://github.com/radioso-ai/radioso/pull/602))
- **infra:** Cloud CDN for website embed assets + cache invalidation ([#591](https://github.com/radioso-ai/radioso/pull/591))
- add docs portal deploy and importer ([#579](https://github.com/radioso-ai/radioso/pull/579))
- add directive coherence gate ([#582](https://github.com/radioso-ai/radioso/pull/582))
- add conversation kit authoring persistence ([#580](https://github.com/radioso-ai/radioso/pull/580))
- add conversation kit package ([#577](https://github.com/radioso-ai/radioso/pull/577))
- **embed:** make website embed-config CDN-cacheable ([`07c582c`](https://github.com/radioso-ai/radioso/commit/07c582cbfce7c71bc922ed12017786cf36e478eb))
- **conversation-tools:** generic tool-to-skill protocol (Phase D) ([#573](https://github.com/radioso-ai/radioso/pull/573))
- **conversation-nlp:** OpenAI ConversationModelGateway adapter (Phase B) ([#572](https://github.com/radioso-ai/radioso/pull/572))
- **conversation-defaults:** extract default conversation ports (Phase A) ([#570](https://github.com/radioso-ai/radioso/pull/570))
- conversation actions (async outbox dispatch) — #520 ([#526](https://github.com/radioso-ai/radioso/pull/526))
- **retrieval:** cap distinct semantic searches per turn and dedup trace ([#568](https://github.com/radioso-ai/radioso/pull/568))
- **chat:** turn-trace envelope — spine as root trace, retrieval as typed leaf ([#528](https://github.com/radioso-ai/radioso/pull/528))
- **retrieval:** date-aware rerank and answer prompts for event recency ([#530](https://github.com/radioso-ai/radioso/pull/530))
- **chat:** #520 routine registration surface + registry activator ([#525](https://github.com/radioso-ai/radioso/pull/525))
- generic conversation Routine capability (OSS) — runtime, store, parity proof ([#524](https://github.com/radioso-ai/radioso/pull/524))
- conversation routines (069) — stateful journey runtime ([#522](https://github.com/radioso-ai/radioso/pull/522))
- **chat:** #507 engine-native streaming via processTurnStream ([#512](https://github.com/radioso-ai/radioso/pull/512))
- **dev:** run the local stack on Conductor-derived ports ([#498](https://github.com/radioso-ai/radioso/pull/498))
- add draggable embed launcher comet trail ([#503](https://github.com/radioso-ai/radioso/pull/503))
- **quality:** operator triage signals and per-turn triage state ([#496](https://github.com/radioso-ai/radioso/pull/496))
- engine-native non-streaming chat — selection, dispatch, trace persistence (#482) ([#487](https://github.com/radioso-ai/radioso/pull/487))
- extract conversation engine contracts ([#483](https://github.com/radioso-ai/radioso/pull/483))
- capability-neutral turn spine (068, SC-001) ([#477](https://github.com/radioso-ai/radioso/pull/477))
- conversational directives — authored steering matched per turn (067) ([#474](https://github.com/radioso-ai/radioso/pull/474))
- track assistant link analytics ([#475](https://github.com/radioso-ai/radioso/pull/475))
- assistant turn loop as skill-dispatching spine (066) ([#472](https://github.com/radioso-ai/radioso/pull/472))
- replace answer validator with model-emitted grounded_degraded outcome ([#469](https://github.com/radioso-ai/radioso/pull/469))
- OSS usage cost accounting — provider usage metadata + OSS ledger ([#468](https://github.com/radioso-ai/radioso/pull/468))
- redefine skill-invocation port as dispatch + emit + control envelope ([#467](https://github.com/radioso-ai/radioso/pull/467))
- model retrieval as a skill with selectable execution strategies ([#466](https://github.com/radioso-ai/radioso/pull/466))
- reflow chat citations as superscript markers with sources rail ([#461](https://github.com/radioso-ai/radioso/pull/461))
- **frontend:** use Fraunces for titles and headings ([#448](https://github.com/radioso-ai/radioso/pull/448))
- expose embed analytics events ([#444](https://github.com/radioso-ai/radioso/pull/444))
- support multiple contact emails ([#432](https://github.com/radioso-ai/radioso/pull/432))
- conversation eval harness with assertion-based grading ([#426](https://github.com/radioso-ai/radioso/pull/426))
- quality dashboard for low-quality assistant turns ([#420](https://github.com/radioso-ai/radioso/pull/420))
- improve assistant settings preview UI ([#425](https://github.com/radioso-ai/radioso/pull/425))
- move agent wizard to oss ([#410](https://github.com/radioso-ai/radioso/pull/410))
- emit grounded answer and follow-ups in a single streamed call ([#411](https://github.com/radioso-ai/radioso/pull/411))
- improve connector sync management ([#404](https://github.com/radioso-ai/radioso/pull/404))
- **connectors:** route HTML payloads through shared crawler extractor ([#403](https://github.com/radioso-ai/radioso/pull/403))
- **wordpress:** backfill existing posts on enable ([#400](https://github.com/radioso-ai/radioso/pull/400))
- move embedding model to Providers tab and polish UI ([#394](https://github.com/radioso-ai/radioso/pull/394))
- runtime per-workspace LLM provider configuration ([#374](https://github.com/radioso-ai/radioso/pull/374))
- **retrieval:** self-correction handling, sticky language, less turnKind branching ([#383](https://github.com/radioso-ai/radioso/pull/383))
- **usage-limits:** indexed-byte quotas, recrawl accounting, and EE usage metering ([#380](https://github.com/radioso-ai/radioso/pull/380))
- split assistant settings into identity and behavior ([#378](https://github.com/radioso-ai/radioso/pull/378))
- move auth email flows to OSS ([#373](https://github.com/radioso-ai/radioso/pull/373))
- move website embed widget from EE to OSS ([#369](https://github.com/radioso-ai/radioso/pull/369))
- add human handoff suggestion chips ([#366](https://github.com/radioso-ai/radioso/pull/366))
- **chat:** branding and disclaimer footer for public chat surfaces ([#361](https://github.com/radioso-ai/radioso/pull/361))
- **frontend:** show development build metadata badge ([#357](https://github.com/radioso-ai/radioso/pull/357))
- add conversation context to contact-request email + design discipline ([#356](https://github.com/radioso-ai/radioso/pull/356))
- hide citation artifacts in public chat ([#351](https://github.com/radioso-ai/radioso/pull/351))
- persist contact handoffs as skill submissions ([#346](https://github.com/radioso-ai/radioso/pull/346))
- add chonkie chunking provider ([#344](https://github.com/radioso-ai/radioso/pull/344))
- polish docs portal and extract shared UI primitives ([#343](https://github.com/radioso-ai/radioso/pull/343))
- chunk inspector for documents and activity traces ([#341](https://github.com/radioso-ai/radioso/pull/341))
- **knowledge:** clickable source documents and editable crawl settings ([#339](https://github.com/radioso-ai/radioso/pull/339))
- clarify agent activity diagnostics ([#340](https://github.com/radioso-ai/radioso/pull/340))
- always emit citations; move display toggle into chat UI ([#338](https://github.com/radioso-ai/radioso/pull/338))
- add public chat and parser request hardening ([#334](https://github.com/radioso-ai/radioso/pull/334))
- add enterprise feature boundaries ([#222](https://github.com/radioso-ai/radioso/pull/222))
- add EE usage limit profiles ([#204](https://github.com/radioso-ai/radioso/pull/204))
- migrate public chat sessions to unified token flow ([#198](https://github.com/radioso-ai/radioso/pull/198))
- customize embedded chat shell ([#140](https://github.com/radioso-ai/radioso/pull/140))
- add OSS-safe observability ([#136](https://github.com/radioso-ai/radioso/pull/136))
- add password reset and email verification ([#137](https://github.com/radioso-ai/radioso/pull/137))
- define assistant execution classes ([#134](https://github.com/radioso-ai/radioso/pull/134))
- add assistant bootstrap greetings ([#119](https://github.com/radioso-ai/radioso/pull/119))
- replace document modal with detail page ([#109](https://github.com/radioso-ai/radioso/pull/109))
- harden workspace pagination flows ([#100](https://github.com/radioso-ai/radioso/pull/100))
- restore explicit workspace token access ([#84](https://github.com/radioso-ai/radioso/pull/84))
- enforce strict retrieval threshold ([`8827185`](https://github.com/radioso-ai/radioso/commit/8827185429467ad4b647e46df5b11ab45fc79979))

### Fixed

- **release:** support first release notes ([#1215](https://github.com/radioso-ai/radioso/pull/1215))
- **audience-pulse:** survive a report from an API older than the bundle ([#1212](https://github.com/radioso-ai/radioso/pull/1212))
- keep document searches out of inbox ([#1204](https://github.com/radioso-ai/radioso/pull/1204))
- **evals:** gate unbaselined page-read cases ([#1200](https://github.com/radioso-ai/radioso/pull/1200))
- make nullable OpenAPI refs constructible ([#1196](https://github.com/radioso-ai/radioso/pull/1196))
- **crawler:** report internal crawl faults ([#1195](https://github.com/radioso-ai/radioso/pull/1195))
- **auth:** stop asking returning invitees to invent a password they already have ([#1192](https://github.com/radioso-ai/radioso/pull/1192))
- **retrieval:** rank lexical hits on their query-relative score, and stop fabricating branch timings ([#1187](https://github.com/radioso-ai/radioso/pull/1187))
- **copilot:** let Ray finish a diagnostic turn instead of exhausting its budget ([#1184](https://github.com/radioso-ai/radioso/pull/1184))
- **crawler:** restore the ingestion receiver lost when the resolver was detached ([#1179](https://github.com/radioso-ai/radioso/pull/1179))
- **realtime:** stop the shutdown drain at a standstill instead of retrying to the deadline ([#1176](https://github.com/radioso-ai/radioso/pull/1176))
- make clean Docker startup cross-platform ([#1174](https://github.com/radioso-ai/radioso/pull/1174))
- **copilot:** make the Ray eval gate measure what it claims (#1151, #1152) ([#1171](https://github.com/radioso-ai/radioso/pull/1171))
- **frontend:** satisfy react-hooks purity rules in API access UI ([#1170](https://github.com/radioso-ai/radioso/pull/1170))
- **ci:** repair automated gate checks ([#1166](https://github.com/radioso-ai/radioso/pull/1166))
- require confirmation for live eval effects ([#1165](https://github.com/radioso-ai/radioso/pull/1165))
- **copilot:** make applying a Ray proposal atomic and fenced against retries ([#1141](https://github.com/radioso-ai/radioso/pull/1141))
- keep the line breaks authors write in directive and routine instructions ([#1134](https://github.com/radioso-ai/radioso/pull/1134))
- satisfy history response fixture contract ([#1132](https://github.com/radioso-ai/radioso/pull/1132))
- enforce context variable ownership boundary ([#1127](https://github.com/radioso-ai/radioso/pull/1127))
- preserve settings during partial configuration updates ([#1124](https://github.com/radioso-ai/radioso/pull/1124))
- **retrieval:** retire legacy chunk vector fallback ([#1120](https://github.com/radioso-ai/radioso/pull/1120))
- harden outbound security boundaries ([#1113](https://github.com/radioso-ai/radioso/pull/1113))
- keep Audience Pulse refresh operator initiated ([#1107](https://github.com/radioso-ai/radioso/pull/1107))
- include realtime contract in deploy images ([#1100](https://github.com/radioso-ai/radioso/pull/1100))
- finish audience pulse reports automatically ([#1093](https://github.com/radioso-ai/radioso/pull/1093))
- drain audience pulse facet jobs in production ([#1092](https://github.com/radioso-ai/radioso/pull/1092))
- theme the usage chart so it reads on both surfaces ([#1091](https://github.com/radioso-ai/radioso/pull/1091))
- link Ray never-list refusals ([#1088](https://github.com/radioso-ai/radioso/pull/1088))
- give live-eu its own foundation instead of releasing its identities ([#1085](https://github.com/radioso-ai/radioso/pull/1085))
- enforce boundary rules against type-only imports ([#1084](https://github.com/radioso-ai/radioso/pull/1084))
- make the foundation split deployable in live and live-eu ([#1083](https://github.com/radioso-ai/radioso/pull/1083))
- adopt staging identity resources into the foundation module ([#1082](https://github.com/radioso-ai/radioso/pull/1082))
- drop slow responses from the quality signal set ([#1079](https://github.com/radioso-ai/radioso/pull/1079))
- add canonical embedding coverage parity ([#1074](https://github.com/radioso-ai/radioso/pull/1074))
- restore staging backend image builds ([#1072](https://github.com/radioso-ai/radioso/pull/1072))
- preserve executable retrieval subquery branches ([#1071](https://github.com/radioso-ai/radioso/pull/1071))
- preserve mandatory directive steering ([#1070](https://github.com/radioso-ai/radioso/pull/1070))
- **crawler:** resume crawls across task slices ([#1067](https://github.com/radioso-ai/radioso/pull/1067))
- align frontend e2e with production ([#1065](https://github.com/radioso-ai/radioso/pull/1065))
- resolve dependabot vulnerabilities ([#1061](https://github.com/radioso-ai/radioso/pull/1061))
- add WordPress resync diagnostics ([#1035](https://github.com/radioso-ai/radioso/pull/1035))
- complete OSS launch readiness ([#1031](https://github.com/radioso-ai/radioso/pull/1031))
- avoid rewriting omitted agent source scope ([#1033](https://github.com/radioso-ai/radioso/pull/1033))
- **crawler:** recover certificate-proven www hosts ([#1032](https://github.com/radioso-ai/radioso/pull/1032))
- degrade retrieval instead of killing the turn ([#1030](https://github.com/radioso-ai/radioso/pull/1030))
- prevent stale feedback inbox rows ([#1021](https://github.com/radioso-ai/radioso/pull/1021))
- expose structural kit coherence errors ([#1020](https://github.com/radioso-ai/radioso/pull/1020))
- keep retrieval branches out of clarification ([#1019](https://github.com/radioso-ai/radioso/pull/1019))
- share routine authoring dialects ([`ca1daab`](https://github.com/radioso-ai/radioso/commit/ca1daaba9066e597f3db2b889578ac89c3d19e52))
- save changed agent behavior only ([#1014](https://github.com/radioso-ai/radioso/pull/1014))
- restore shared embed theme ([#1013](https://github.com/radioso-ai/radioso/pull/1013))
- bootstrap EU Terraform foundation IAM ([#1001](https://github.com/radioso-ai/radioso/pull/1001))
- keep directive matching resilient ([#1002](https://github.com/radioso-ai/radioso/pull/1002))
- deliver conversation actions (notify routine dispatch + production outbox drain) ([#999](https://github.com/radioso-ai/radioso/pull/999))
- answer over duplicate sources, and stop losing failed turns and numbered replies ([#998](https://github.com/radioso-ai/radioso/pull/998))
- include census package in backend image ([#996](https://github.com/radioso-ai/radioso/pull/996))
- align postcss override with lockfile ([#995](https://github.com/radioso-ai/radioso/pull/995))
- expose abuse control as a security module contract ([#985](https://github.com/radioso-ai/radioso/pull/985))
- **chat:** keep citation markers inline, multilingual and markdown-safe ([#977](https://github.com/radioso-ai/radioso/pull/977))
- **routines:** show every validation diagnostic, and stop rejecting Slack skills ([#976](https://github.com/radioso-ai/radioso/pull/976))
- discover MCP tool schemas in unified skill form ([#973](https://github.com/radioso-ai/radioso/pull/973))
- preserve webhook payload config in skill form ([#972](https://github.com/radioso-ai/radioso/pull/972))
- restore typed frontend image builds ([#965](https://github.com/radioso-ai/radioso/pull/965))
- capture eval linkage with triage transition ([#961](https://github.com/radioso-ai/radioso/pull/961))
- enforce frontend type checking ([#962](https://github.com/radioso-ai/radioso/pull/962))
- preserve long page-read stream answers ([#960](https://github.com/radioso-ai/radioso/pull/960))
- keep the contact routine reachable after it completes ([#963](https://github.com/radioso-ai/radioso/pull/963))
- block unsupported retrieval answers ([#959](https://github.com/radioso-ai/radioso/pull/959))
- classify non-grounding declines accurately ([#956](https://github.com/radioso-ai/radioso/pull/956))
- align refund eval with explicit contact intent ([#954](https://github.com/radioso-ai/radioso/pull/954))
- preserve active negative feedback remediation ([#948](https://github.com/radioso-ai/radioso/pull/948))
- make sidebar account menu a floating popup ([#927](https://github.com/radioso-ai/radioso/pull/927))
- preserve WordPress author and publish date ([#924](https://github.com/radioso-ai/radioso/pull/924))
- isolate WordPress sources and expose author metadata ([#923](https://github.com/radioso-ai/radioso/pull/923))
- expose WordPress sync failure details ([#919](https://github.com/radioso-ai/radioso/pull/919))
- bind concurrent first MCP asks atomically ([#918](https://github.com/radioso-ai/radioso/pull/918))
- keep routine activation turns from yielding on off-topic step selection (#915) ([#916](https://github.com/radioso-ai/radioso/pull/916))
- preserve spacing around citation markers in grounded answers ([#911](https://github.com/radioso-ai/radioso/pull/911))
- demote past events below upcoming context in temporal ordering ([#910](https://github.com/radioso-ai/radioso/pull/910))
- recover fused turn-planner adherence with schema + low effort ([#907](https://github.com/radioso-ai/radioso/pull/907))
- phrase suggested questions as the user's own request ([#904](https://github.com/radioso-ai/radioso/pull/904))
- enforce backend module public boundaries ([#902](https://github.com/radioso-ai/radioso/pull/902))
- include agent skills in routine catalog ([#891](https://github.com/radioso-ai/radioso/pull/891))
- **retrieval:** unify hybrid candidate scoring on one bounded scale ([#875](https://github.com/radioso-ai/radioso/pull/875))
- guard appended clarification option lists ([#884](https://github.com/radioso-ai/radioso/pull/884))
- **clarification:** answer compound compatible facets, harden bare-label guards, add ask telemetry (#864) ([#883](https://github.com/radioso-ai/radioso/pull/883))
- **backend:** route agentic snippet helpers through retrieval public surface ([#877](https://github.com/radioso-ai/radioso/pull/877))
- **chat:** preserve detected language for engine retrieval ([#878](https://github.com/radioso-ai/radioso/pull/878))
- **chat:** stage retrieval directive bindings ([`f8c6b52`](https://github.com/radioso-ai/radioso/commit/f8c6b5295ac5752e12c104c896209b4bf0054b02))
- constrain chat reasoning and routine activation ([#872](https://github.com/radioso-ai/radioso/pull/872))
- **prompts:** assert grounded claims in team voice, drop attribution hedges ([#855](https://github.com/radioso-ai/radioso/pull/855))
- **frontend:** keep chat links with " - " in the label from shattering ([#853](https://github.com/radioso-ai/radioso/pull/853))
- include routine packages in deploy images ([#852](https://github.com/radioso-ai/radioso/pull/852))
- **directives:** show conditional replacers don't retire built-ins ([#850](https://github.com/radioso-ai/radioso/pull/850))
- **skills:** let notify (contact human) skill be re-added after deletion ([#849](https://github.com/radioso-ai/radioso/pull/849))
- avoid blocking temporal chunk migration ([#846](https://github.com/radioso-ai/radioso/pull/846))
- recover WordPress post date and author lost during ingest ([#844](https://github.com/radioso-ai/radioso/pull/844))
- polish routine editor actions ([#834](https://github.com/radioso-ai/radioso/pull/834))
- preserve test chat continuation route ([#828](https://github.com/radioso-ai/radioso/pull/828))
- archive routine revision drafts ([#827](https://github.com/radioso-ai/radioso/pull/827))
- show conversation id before chat/history selector ([#826](https://github.com/radioso-ai/radioso/pull/826))
- isolate routine handoff terminal replies ([#821](https://github.com/radioso-ai/radioso/pull/821))
- **embed:** complete built-in localizations for widget and public link ([#820](https://github.com/radioso-ai/radioso/pull/820))
- **ee:** default operator console staff cookie ([#805](https://github.com/radioso-ai/radioso/pull/805))
- preserve routine retrieval citations ([#818](https://github.com/radioso-ai/radioso/pull/818))
- **arch:** keep the MCP converse route out of module internals ([#817](https://github.com/radioso-ai/radioso/pull/817))
- replay evals from captured conversation turn ([#812](https://github.com/radioso-ai/radioso/pull/812))
- enforce crawl usage limits ([#810](https://github.com/radioso-ai/radioso/pull/810))
- log transactional auth mail failures ([#809](https://github.com/radioso-ai/radioso/pull/809))
- stop invite teammate dialog content from clipping on the right ([#808](https://github.com/radioso-ai/radioso/pull/808))
- bust assistant logo cache ([#807](https://github.com/radioso-ai/radioso/pull/807))
- **terraform:** pass EE usage admin token to environments ([#806](https://github.com/radioso-ai/radioso/pull/806))
- keep assistant identity silent in answers ([#804](https://github.com/radioso-ai/radioso/pull/804))
- **chat:** answer-first retrieval-sense clarification, never collapse to bare label ([#794](https://github.com/radioso-ai/radioso/pull/794))
- **prompts:** link the sources a grounded answer draws from, not just navigable resources ([#795](https://github.com/radioso-ai/radioso/pull/795))
- **chat:** default retrieval rewrite+rerank on, stop per-turn self-introduction ([#788](https://github.com/radioso-ai/radioso/pull/788))
- scope customer email OAuth list to email providers ([#790](https://github.com/radioso-ai/radioso/pull/790))
- stop live-tail polling from stripping debug and citations ([#787](https://github.com/radioso-ai/radioso/pull/787))
- always show the Debug button in the conversation drawer ([#785](https://github.com/radioso-ai/radioso/pull/785))
- restore debug panel and citations for suspended turns in history ([#784](https://github.com/radioso-ai/radioso/pull/784))
- align posthog capture payloads ([#779](https://github.com/radioso-ai/radioso/pull/779))
- restore debug panel for non-retrieval turns in activity drawer ([#778](https://github.com/radioso-ai/radioso/pull/778))
- load enterprise observability by edition ([#775](https://github.com/radioso-ai/radioso/pull/775))
- **oauth:** use API origin for provider callback, dashboard origin for redirect ([#764](https://github.com/radioso-ai/radioso/pull/764))
- **routines:** persist deterministic field guards ([#750](https://github.com/radioso-ai/radioso/pull/750))
- **routines:** support grounded prospect qualification ([#747](https://github.com/radioso-ai/radioso/pull/747))
- **routines:** auto-gate slot-collection steps to capture input ([#737](https://github.com/radioso-ai/radioso/pull/737))
- **routines:** avoid filled-slot fast-forward loops ([#734](https://github.com/radioso-ai/radioso/pull/734))
- include conversation tools in backend images ([#728](https://github.com/radioso-ai/radioso/pull/728))
- link webhook export setup from skill toggle ([#722](https://github.com/radioso-ai/radioso/pull/722))
- forward bootstrap greeting through chat proxies ([#721](https://github.com/radioso-ai/radioso/pull/721))
- **security:** gate Agent Wizard write routes with workspace.agents.manage (#706) ([#714](https://github.com/radioso-ai/radioso/pull/714))
- **security:** harden citation link rendering and logo serve response (#706) ([#715](https://github.com/radioso-ai/radioso/pull/715))
- stop default workspace/agent names leaking to public chat (#691) ([#707](https://github.com/radioso-ai/radioso/pull/707))
- ingestion UX — crawl outcome banner, sources add-source, markdown import (#688) ([#711](https://github.com/radioso-ai/radioso/pull/711))
- **security:** bound crawler response size + gzip, cap PDF extracted text (#706) ([#713](https://github.com/radioso-ai/radioso/pull/713))
- **observability:** redact credential headers from HTTP request logs ([#710](https://github.com/radioso-ai/radioso/pull/710))
- **deps:** patch grpc-js, esbuild, react-router advisories (#706) ([#712](https://github.com/radioso-ai/radioso/pull/712))
- **security:** enforce SSRF public-IP guard on every crawler fetch hop (#706) ([#709](https://github.com/radioso-ai/radioso/pull/709))
- **security:** honor trusted proxy hops for client IP rate limiting (#706) ([#708](https://github.com/radioso-ai/radioso/pull/708))
- persist bootstrap greeting on first reply ([#701](https://github.com/radioso-ai/radioso/pull/701))
- address frontend hygiene issues ([`2860a44`](https://github.com/radioso-ai/radioso/commit/2860a44ce075c5c44738d39816f2eecb0da82523))
- relax workspace token read limit ([#696](https://github.com/radioso-ai/radioso/pull/696))
- **routines:** widen status constraint before superseded backfill in 090 ([#695](https://github.com/radioso-ai/radioso/pull/695))
- surface connector verify tokens near webhook url ([#685](https://github.com/radioso-ai/radioso/pull/685))
- **routines:** substitute slot values in replies + match the user's language ([#677](https://github.com/radioso-ai/radioso/pull/677))
- show whatsapp connector in channels menu ([#676](https://github.com/radioso-ai/radioso/pull/676))
- org-switch 500 on legacy embed settings + suggestion language drift ([#675](https://github.com/radioso-ai/radioso/pull/675))
- **chat:** enforce agent scope in routine reply generation ([#672](https://github.com/radioso-ai/radioso/pull/672))
- send embed widget message on first mobile tap ([#662](https://github.com/radioso-ai/radioso/pull/662))
- include conversation defaults in dev backend deps ([#661](https://github.com/radioso-ai/radioso/pull/661))
- let Cloud Run workers scale down ([#654](https://github.com/radioso-ai/radioso/pull/654))
- **ui:** merge embed allow-all toggle and origin list into one control ([#652](https://github.com/radioso-ai/radioso/pull/652))
- make wizard favicon discovery resilient ([#642](https://github.com/radioso-ai/radioso/pull/642))
- serialize backend dev dependency installs ([#641](https://github.com/radioso-ai/radioso/pull/641))
- retire directive criticality ([#638](https://github.com/radioso-ai/radioso/pull/638))
- wire contextual directive matcher ([#637](https://github.com/radioso-ai/radioso/pull/637))
- extract content from later primary containers ([#635](https://github.com/radioso-ai/radioso/pull/635))
- preserve organization labels in picker ([#634](https://github.com/radioso-ai/radioso/pull/634))
- keep saved embed translations visible after refresh ([#629](https://github.com/radioso-ai/radioso/pull/629))
- correct public chat footer layout and shorten greeting ([#627](https://github.com/radioso-ai/radioso/pull/627))
- use host header for public chat stream origin ([#623](https://github.com/radioso-ai/radioso/pull/623))
- forward public chat stream origin headers ([#622](https://github.com/radioso-ai/radioso/pull/622))
- accept embed widget same-origin POSTs in public-chat auth ([#620](https://github.com/radioso-ai/radioso/pull/620))
- prune docs importer rows before quota-sensitive upserts ([#619](https://github.com/radioso-ai/radioso/pull/619))
- **docs-importer:** one common source + repo README ingestion ([#617](https://github.com/radioso-ai/radioso/pull/617))
- harden startup migrations against metadata locks ([#618](https://github.com/radioso-ai/radioso/pull/618))
- answer public-chat message when startConversation is also set ([#615](https://github.com/radioso-ai/radioso/pull/615))
- bootstrap greeting with no content returns 204, not 503 ([#614](https://github.com/radioso-ai/radioso/pull/614))
- restore embedded widget by trusting bound session origin ([#612](https://github.com/radioso-ai/radioso/pull/612))
- **ci:** drop obsolete docs-portal Dockerfile test assertion (#610) ([#611](https://github.com/radioso-ai/radioso/pull/611))
- **boundaries:** import embed-config cache invalidator via agents public surface ([#603](https://github.com/radioso-ai/radioso/pull/603))
- **ci:** resolve merge base in change detection so jobs run ([#601](https://github.com/radioso-ai/radioso/pull/601))
- render allOf, auth, and map schemas in docs importer OpenAPI converter ([#596](https://github.com/radioso-ai/radioso/pull/596))
- resolve dependabot npm vulnerabilities ([#597](https://github.com/radioso-ai/radioso/pull/597))
- update Radioso logo assets ([#595](https://github.com/radioso-ai/radioso/pull/595))
- sync EE agent surface extension contract ([`737a490`](https://github.com/radioso-ai/radioso/commit/737a49024e3f77d7d6ef57359ddfcb934ed8c1e7))
- keep embed config cacheable ([`3e2c8df`](https://github.com/radioso-ai/radioso/commit/3e2c8df9a0bae2ac645d7d0fcfd6f384a3c6fc5c))
- **ci:** include conversation-defaults in backend image build ([#576](https://github.com/radioso-ai/radioso/pull/576))
- move directive matching into chat engine loop ([#575](https://github.com/radioso-ai/radioso/pull/575))
- **embed:** stack and center public chat footer on narrow widgets ([#574](https://github.com/radioso-ai/radioso/pull/574))
- remove enterprise contact duplicate ([#571](https://github.com/radioso-ai/radioso/pull/571))
- **chat:** link resource names inline, not generic pointers ([#532](https://github.com/radioso-ai/radioso/pull/532))
- allow terraform without posthog token ([#531](https://github.com/radioso-ai/radioso/pull/531))
- preserve public chat citations ([#519](https://github.com/radioso-ai/radioso/pull/519))
- **chat:** reflow citation anchors so stripping leaves no stray newlines ([#515](https://github.com/radioso-ai/radioso/pull/515))
- restore citation display toggle ([#511](https://github.com/radioso-ai/radioso/pull/511))
- standardize paginated refresh state ([#501](https://github.com/radioso-ai/radioso/pull/501))
- restore embed suggestion hover highlight ([#500](https://github.com/radioso-ai/radioso/pull/500))
- restore question suggestion highlight ([#499](https://github.com/radioso-ai/radioso/pull/499))
- keep embed widget links clickable across re-renders ([#495](https://github.com/radioso-ai/radioso/pull/495))
- improve chat citation source rendering ([#491](https://github.com/radioso-ai/radioso/pull/491))
- restore token-by-token grounded answer streaming ([#489](https://github.com/radioso-ai/radioso/pull/489))
- restore grounded answer streaming ([#485](https://github.com/radioso-ai/radioso/pull/485))
- harden webhook and connector security ([#484](https://github.com/radioso-ai/radioso/pull/484))
- stabilize CI dependency updates ([#476](https://github.com/radioso-ai/radioso/pull/476))
- include usage contract in backend image ([#471](https://github.com/radioso-ai/radioso/pull/471))
- align eval citation rendering ([#464](https://github.com/radioso-ai/radioso/pull/464))
- allow website embed frame and logo loading ([#459](https://github.com/radioso-ai/radioso/pull/459))
- resolve agent setup logo URL ([#457](https://github.com/radioso-ai/radioso/pull/457))
- harden public chat resume sessions ([#456](https://github.com/radioso-ai/radioso/pull/456))
- use resolved subject for definition lexical queries ([#455](https://github.com/radioso-ai/radioso/pull/455))
- unify wordpress source URL metadata ([#454](https://github.com/radioso-ai/radioso/pull/454))
- include skill contract in backend image ([#447](https://github.com/radioso-ai/radioso/pull/447))
- hide citation anchors in public streams ([#446](https://github.com/radioso-ai/radioso/pull/446))
- grant scheduler deploy permissions ([#442](https://github.com/radioso-ai/radioso/pull/442))
- reduce cloud run worker spend ([#440](https://github.com/radioso-ai/radioso/pull/440))
- expose skill display metadata ([#437](https://github.com/radioso-ai/radioso/pull/437))
- restore grounded citation anchors ([#436](https://github.com/radioso-ai/radioso/pull/436))
- refine contact and link prompt guidance ([#431](https://github.com/radioso-ai/radioso/pull/431))
- reuse contact email per conversation ([#428](https://github.com/radioso-ai/radioso/pull/428))
- harden workspace tokens and amqp reconnects ([#421](https://github.com/radioso-ai/radioso/pull/421))
- import staging PostHog secret ([`d2f58cd`](https://github.com/radioso-ai/radioso/commit/d2f58cd0f60bbd9d2e8f4ae913591ef49b77fe32))
- mark secret name set nonsensitive ([`2106dc0`](https://github.com/radioso-ai/radioso/commit/2106dc0285d78834696392b6ddbe690efe173546))
- keep optional secret names nonsensitive ([`abab92b`](https://github.com/radioso-ai/radioso/commit/abab92b553b7ee27d148a0d75c0aa17fa9f7dde3))
- go fullscreen on phones in landscape so embed chat is usable ([#414](https://github.com/radioso-ai/radioso/pull/414))
- resolve dependabot security update failures ([#413](https://github.com/radioso-ai/radioso/pull/413))
- stop remounting markdown DOM on every render so link clicks land ([#408](https://github.com/radioso-ai/radioso/pull/408))
- let embedded widget links open natively in a new tab ([#407](https://github.com/radioso-ai/radioso/pull/407))
- open links from embedded widget ([#406](https://github.com/radioso-ai/radioso/pull/406))
- open links from embedded widget ([#398](https://github.com/radioso-ai/radioso/pull/398))
- **wordpress:** map post type to its REST base when calling WP ([#401](https://github.com/radioso-ai/radioso/pull/401))
- scope website crawl job lookups to workspace at repo layer (S6) ([#397](https://github.com/radioso-ai/radioso/pull/397))
- harden public chat session binding ([#396](https://github.com/radioso-ai/radioso/pull/396))
- harden security startup warnings ([#395](https://github.com/radioso-ai/radioso/pull/395))
- stabilize agent wizard edition adapter ([#393](https://github.com/radioso-ai/radioso/pull/393))
- render xlsx rows as markdown tables ([#392](https://github.com/radioso-ai/radioso/pull/392))
- remove answer support validation ([#387](https://github.com/radioso-ai/radioso/pull/387))
- make API diagnostics opt-in ([#388](https://github.com/radioso-ai/radioso/pull/388))
- address audit findings S10, S16, S18 from #349 ([#386](https://github.com/radioso-ai/radioso/pull/386))
- delimit custom assistant instructions ([#385](https://github.com/radioso-ai/radioso/pull/385))
- validate crawler favicon probes ([#382](https://github.com/radioso-ai/radioso/pull/382))
- preserve empty embed launcher labels ([#381](https://github.com/radioso-ai/radioso/pull/381))
- include ee manifest in frontend deploy image ([#379](https://github.com/radioso-ai/radioso/pull/379))
- persist manual document source scope ([#377](https://github.com/radioso-ai/radioso/pull/377))
- honor embed launcher data attributes ([#375](https://github.com/radioso-ai/radioso/pull/375))
- preserve contact intake reply language ([#372](https://github.com/radioso-ai/radioso/pull/372))
- include embed routes in frontend image ([#371](https://github.com/radioso-ai/radioso/pull/371))
- avoid startup rewrite for variable embeddings ([#368](https://github.com/radioso-ai/radioso/pull/368))
- store embeddings at native model dimensions ([#367](https://github.com/radioso-ai/radioso/pull/367))
- allow website embed framing ([#362](https://github.com/radioso-ai/radioso/pull/362))
- enlarge embed launcher icon ([#359](https://github.com/radioso-ai/radioso/pull/359))
- load rewrite defaults from prompt files ([#358](https://github.com/radioso-ai/radioso/pull/358))
- enforce workspace token permissions ([#354](https://github.com/radioso-ai/radioso/pull/354))
- timeout embedding provider requests ([#353](https://github.com/radioso-ai/radioso/pull/353))
- harden markdown code block rendering ([#350](https://github.com/radioso-ai/radioso/pull/350))
- harden embed CORS, postMessage, and AMQP poison handling ([#348](https://github.com/radioso-ai/radioso/pull/348))
- keep chat assistant grounded and in team voice on weak retrievals ([#347](https://github.com/radioso-ai/radioso/pull/347))
- include shared ui package in docker builds ([#345](https://github.com/radioso-ai/radioso/pull/345))
- avoid landing screen route flashes ([#342](https://github.com/radioso-ai/radioso/pull/342))
- stabilize landing page redirect ([#332](https://github.com/radioso-ai/radioso/pull/332))
- repair crawler pause resume flow ([#330](https://github.com/radioso-ai/radioso/pull/330))
- make crawler identity transparent ([#248](https://github.com/radioso-ai/radioso/pull/248))
- keep dashboard headers sticky ([#182](https://github.com/radioso-ai/radioso/pull/182))
- use current retrieval behavior key ([#148](https://github.com/radioso-ai/radioso/pull/148))
- complete security remediation ([#81](https://github.com/radioso-ai/radioso/pull/81))
- restore chat markdown and collapse duplicate citations ([#77](https://github.com/radioso-ai/radioso/pull/77))

### Performance

- minimal/low reasoning effort for chat LLM calls (with safe fallback) ([#488](https://github.com/radioso-ai/radioso/pull/488))

### Reverted

- **chat:** restore typing dots, drop frontend status-step labels ([#889](https://github.com/radioso-ai/radioso/pull/889))

### Documentation

- rewrite readme and Why Radioso; relocate ops reference ([#1143](https://github.com/radioso-ai/radioso/pull/1143))
- refresh docs portal link preview positioning ([#1075](https://github.com/radioso-ai/radioso/pull/1075))
- explain directive steering limits ([#1073](https://github.com/radioso-ai/radioso/pull/1073))
- add directive authoring guide ([#1066](https://github.com/radioso-ai/radioso/pull/1066))
- add in-product operator copilot spec (104) ([#1007](https://github.com/radioso-ai/radioso/pull/1007))
- reposition Radioso around guided autonomy ([#1011](https://github.com/radioso-ai/radioso/pull/1011))
- remove competitor references ([`72920e9`](https://github.com/radioso-ai/radioso/commit/72920e9013141d0c30e66db677f30840fa5eb6f0))
- record the SDK contract snapshot obligation for backend changes ([#988](https://github.com/radioso-ai/radioso/pull/988))
- codify context and model-tier discipline in AGENTS.md ([#982](https://github.com/radioso-ai/radioso/pull/982))
- voiced style guide, accuracy fixes, screenshots, and full rewrite ([#929](https://github.com/radioso-ai/radioso/pull/929))
- **legal:** add privacy policy and terms of service ([#769](https://github.com/radioso-ai/radioso/pull/769))
- add YAML frontmatter to docs and document the convention ([#757](https://github.com/radioso-ai/radioso/pull/757))
- rebrand from knowledge agents to conversational agents ([#740](https://github.com/radioso-ai/radioso/pull/740))
- clarify dual-license in root LICENSE header ([#719](https://github.com/radioso-ai/radioso/pull/719))
- dual-license Radioso (Apache 2.0 OSS, commercial EE) ([#718](https://github.com/radioso-ai/radioso/pull/718))
- **specs:** answer-first clarification — 085 amendment for #686 ([#697](https://github.com/radioso-ai/radioso/pull/697))
- add standalone conversation kit extraction roadmap (specs/070) ([#569](https://github.com/radioso-ai/radioso/pull/569))
- rewrite README around the conversation engine; optional provider key at startup ([#529](https://github.com/radioso-ai/radioso/pull/529))
- add context navigation guides ([#429](https://github.com/radioso-ai/radioso/pull/429))
- add conventional commits guidance ([#325](https://github.com/radioso-ai/radioso/pull/325))
- refresh Radioso docs portal ([#317](https://github.com/radioso-ai/radioso/pull/317))
- document public chat deployment secret ([#199](https://github.com/radioso-ai/radioso/pull/199))

### Internal

- **lint:** add workspace ESLint and a dead-code ratchet ([#1194](https://github.com/radioso-ai/radioso/pull/1194))
- **copilot:** reason the Wave 5 catalog exclusions one ground at a time (#1053) ([#1167](https://github.com/radioso-ai/radioso/pull/1167))
- add automated pull request gate ([#1148](https://github.com/radioso-ai/radioso/pull/1148))
- operator inbox — one surface for reacting to handoffs (#1116) ([#1123](https://github.com/radioso-ai/radioso/pull/1123))
- store chunk vectors only in the canonical table ([#1102](https://github.com/radioso-ai/radioso/pull/1102))
- measure what Ray does with a turn, not just its tools ([#1099](https://github.com/radioso-ai/radioso/pull/1099))
- remove dev build badge ([#1086](https://github.com/radioso-ai/radioso/pull/1086))
- narrow HTTP dependency ports ([#1068](https://github.com/radioso-ai/radioso/pull/1068))
- **sdk:** bump TypeScript SDK to 0.2.1 ([#1008](https://github.com/radioso-ai/radioso/pull/1008))
- scrub facet fixture prose ([#997](https://github.com/radioso-ai/radioso/pull/997))
- split conversation engine stages ([#991](https://github.com/radioso-ai/radioso/pull/991))
- **deps-dev:** bump postcss from 8.5.14 to 8.5.18 ([#932](https://github.com/radioso-ai/radioso/pull/932))
- split application dependency composition ([#990](https://github.com/radioso-ai/radioso/pull/990))
- split crawler transport layers ([#992](https://github.com/radioso-ai/radioso/pull/992))
- extract shared document contracts ([#993](https://github.com/radioso-ai/radioso/pull/993))
- split chat service orchestration ([#989](https://github.com/radioso-ai/radioso/pull/989))
- **deps:** bump next from 16.2.6 to 16.2.11 ([#931](https://github.com/radioso-ai/radioso/pull/931))
- remove ambiguous account email lookup ([#949](https://github.com/radioso-ai/radioso/pull/949))
- make actuality-sort fixture dates relative to the wall clock ([#914](https://github.com/radioso-ai/radioso/pull/914))
- split grounded answer decline rules by turn type (#863) ([#912](https://github.com/radioso-ai/radioso/pull/912))
- dedup grounded answer envelope prose against #903 schema (#863) ([#905](https://github.com/radioso-ai/radioso/pull/905))
- **deps:** bump multer from 2.1.1 to 2.2.0 ([#756](https://github.com/radioso-ai/radioso/pull/756))
- define vector filter contract ([#837](https://github.com/radioso-ai/radioso/pull/837))
- isolate agentic vector search ([#824](https://github.com/radioso-ai/radioso/pull/824))
- prepare conductor backend typecheck setup ([#814](https://github.com/radioso-ai/radioso/pull/814))
- **db:** migrate backend + EE data access from raw SQL to Kysely + enforce boundary (spec 093) ([#765](https://github.com/radioso-ai/radioso/pull/765))
- **infra:** plumb Slack channel secrets into live Cloud Run ([#763](https://github.com/radioso-ai/radioso/pull/763))
- migrate domain references from radioso.dev to radioso.ai ([#762](https://github.com/radioso-ai/radioso/pull/762))
- **db:** add schema snapshot drift check ([#741](https://github.com/radioso-ai/radioso/pull/741))
- **routines:** remove retired Outline editor + spec 088 ([#726](https://github.com/radioso-ai/radioso/pull/726))
- extract agentic capability runner ([#660](https://github.com/radioso-ai/radioso/pull/660))
- **infra:** make live/staging env scripts override-driven templates ([#625](https://github.com/radioso-ai/radioso/pull/625))
- **chat:** honest attemptRoutine input + document persistence boundary (#592) ([#606](https://github.com/radioso-ai/radioso/pull/606))
- **chat:** retire the dormant pre-engine intake path (#520, #592) ([#604](https://github.com/radioso-ai/radioso/pull/604))
- **embed:** cache embed-config per origin, keep allowlist gate ([`c1fe7f9`](https://github.com/radioso-ai/radioso/commit/c1fe7f98d42728ccd4150c3793117604b28c2d99))
- **embed:** mount iframe eagerly in built-in locale launcher test ([`2255731`](https://github.com/radioso-ai/radioso/commit/22557318ffd2ea9107d6d8de4a16c939fd106e38))
- **boundaries:** add a generic cross-module-internals rule ([#479](https://github.com/radioso-ai/radioso/pull/479))
- **dev:** set Compose project name via COMPOSE_PROJECT_NAME ([#521](https://github.com/radioso-ai/radioso/pull/521))
- **chat:** retire the engine-less fallback turn path ([#518](https://github.com/radioso-ai/radioso/pull/518))
- **chat:** make the conversation engine the default turn spine ([#516](https://github.com/radioso-ai/radioso/pull/516))
- **chat:** engine registration surface + neutral turn spine (#482) ([#510](https://github.com/radioso-ai/radioso/pull/510))
- **chat:** #507 streaming alignment — reconcile ownership + unified selection seam ([#509](https://github.com/radioso-ai/radioso/pull/509))
- **chat:** answer capabilities as skills, reconciled with catalog ([#508](https://github.com/radioso-ai/radioso/pull/508))
- **chat:** decouple turn machinery from specific skills ([#492](https://github.com/radioso-ai/radioso/pull/492))
- **boundaries:** enforce the directives module public adapter ([#478](https://github.com/radioso-ai/radioso/pull/478))
- move chunk repository into documents ([#452](https://github.com/radioso-ai/radioso/pull/452))
- isolate pgvector chunk storage ([#450](https://github.com/radioso-ai/radioso/pull/450))
- **chat:** drop implicit skill catalog fallback in ChatService ([#443](https://github.com/radioso-ai/radioso/pull/443))
- **skills:** share SkillDefinition contract between OSS and EE ([#445](https://github.com/radioso-ai/radioso/pull/445))
- **skills:** add module-owned composition entry point ([#441](https://github.com/radioso-ai/radioso/pull/441))
- **skills:** enforce execution dispatch via SkillExecutorRegistry ([#435](https://github.com/radioso-ai/radioso/pull/435))
- **deps:** apply dependabot updates ([#433](https://github.com/radioso-ai/radioso/pull/433))
- move hosted observability adapters to enterprise ([#412](https://github.com/radioso-ai/radioso/pull/412))
- extract route helpers and shared domain ports ([#405](https://github.com/radioso-ai/radioso/pull/405))
- sync generated EE agent-wizard frontend stubs ([#391](https://github.com/radioso-ai/radioso/pull/391))
- **retrieval:** drop dormant follow_up_grounding policy in shape resolver ([#384](https://github.com/radioso-ai/radioso/pull/384))
- disable dependabot ([#370](https://github.com/radioso-ai/radioso/pull/370))
- unify mail service and redesign contact-request email ([#355](https://github.com/radioso-ai/radioso/pull/355))
- split chat turn lifecycle services ([#333](https://github.com/radioso-ai/radioso/pull/333))
- make Claude instructions a symlink ([#331](https://github.com/radioso-ai/radioso/pull/331))
- make CI manual with local checks ([#285](https://github.com/radioso-ai/radioso/pull/285))
- split hotspot modules ([#267](https://github.com/radioso-ai/radioso/pull/267))
- split test jobs and optimize runner paths ([#268](https://github.com/radioso-ai/radioso/pull/268))
- split chat orchestration and api facades ([#214](https://github.com/radioso-ai/radioso/pull/214))

### Other

- Stop asking the planner for dead fields, and make session preparation measurable ([#1189](https://github.com/radioso-ai/radioso/pull/1189))
- Add inbox conversation titles and filters ([#1128](https://github.com/radioso-ai/radioso/pull/1128))
- Add live dashboard workspace push updates ([#1095](https://github.com/radioso-ai/radioso/pull/1095))
- Refactor operator copilot catalog for MCP readiness ([#1060](https://github.com/radioso-ai/radioso/pull/1060))
- OSS launch readiness (2/2): community-health files, docs verb-order, first-run timeout ([#1026](https://github.com/radioso-ai/radioso/pull/1026))
- Fix stale skill loads and completion export targets ([#1015](https://github.com/radioso-ai/radioso/pull/1015))
- Refresh docs portal site ([#1003](https://github.com/radioso-ai/radioso/pull/1003))
- Make the conversation kit provider-neutral by construction (#971) ([#975](https://github.com/radioso-ai/radioso/pull/975))
- Show active embedding re-indexing ([#933](https://github.com/radioso-ai/radioso/pull/933))
- Support embedding model profiles ([#928](https://github.com/radioso-ai/radioso/pull/928))
- Share chat turn assembly with Workbench eval replay ([#897](https://github.com/radioso-ai/radioso/pull/897))
- Close routine prose↔form authoring parity gaps + remove dead outline module ([#845](https://github.com/radioso-ai/radioso/pull/845))
- Split vector index hydration ([#822](https://github.com/radioso-ai/radioso/pull/822))
- Revert "feat(directives): let any directive override built-in behaviors (#797)" ([#798](https://github.com/radioso-ai/radioso/pull/798))
- Spec 092 + Phase R: generalize email connection into integration_connections spine ([#751](https://github.com/radioso-ai/radioso/pull/751))
- Add routine reentry and mutable slot corrections ([#749](https://github.com/radioso-ai/radioso/pull/749))
- Add routine webhook completion exports ([#680](https://github.com/radioso-ai/radioso/pull/680))
- Polish embed widget launcher; favicon fallback; dev entrypoint readiness ([#666](https://github.com/radioso-ai/radioso/pull/666))
- Remove workspace-level retrieval settings (retrieval is now per-agent) — 071 US4 ([#663](https://github.com/radioso-ai/radioso/pull/663))
- Add OpenTelemetry backend tracing ([#633](https://github.com/radioso-ai/radioso/pull/633))
- Fix docs deployment workflows ([#598](https://github.com/radioso-ai/radioso/pull/598))
- Add LLM abuse guards ([#594](https://github.com/radioso-ai/radioso/pull/594))
- Add default answer directives ([#506](https://github.com/radioso-ai/radioso/pull/506))
- Restructure agent navigation ([#505](https://github.com/radioso-ai/radioso/pull/505))
- Fix quality filters and eval override typing ([#502](https://github.com/radioso-ai/radioso/pull/502))
- Hide eval capture on public chat surfaces ([#490](https://github.com/radioso-ai/radioso/pull/490))
- Centralize model usage accounting ([#473](https://github.com/radioso-ai/radioso/pull/473))
- Add agentic retrieval runtime ([#463](https://github.com/radioso-ai/radioso/pull/463))
- Separate vector search contracts from pgvector ([#458](https://github.com/radioso-ai/radioso/pull/458))
- Add frontend error reporting and gate chat diagnostics ([#430](https://github.com/radioso-ai/radioso/pull/430))
- Fix staging PostHog analytics ([#427](https://github.com/radioso-ai/radioso/pull/427))
- Move turn outcomes into skill state ([#423](https://github.com/radioso-ai/radioso/pull/423))
- Preserve embed sessions in public chat ([#419](https://github.com/radioso-ai/radioso/pull/419))
- Report staging errors to PostHog ([#415](https://github.com/radioso-ai/radioso/pull/415))
- Move answer feedback to OSS ([#409](https://github.com/radioso-ai/radioso/pull/409))
- Add WordPress connector ([#399](https://github.com/radioso-ai/radioso/pull/399))
- Add workspace embedding model selection ([#360](https://github.com/radioso-ai/radioso/pull/360))
- Bump next from 16.2.4 to 16.2.6 ([#307](https://github.com/radioso-ai/radioso/pull/307))
- Bump hashicorp/random in /infra/terraform/environments/staging ([#305](https://github.com/radioso-ai/radioso/pull/305))
- Bump hashicorp/random in /infra/terraform/environments/live ([#301](https://github.com/radioso-ai/radioso/pull/301))
- Bump hashicorp/random from 3.8.1 to 3.9.0 in /infra/terraform ([#292](https://github.com/radioso-ai/radioso/pull/292))
- Deploy crawler worker in Cloud Run workflow ([#327](https://github.com/radioso-ai/radioso/pull/327))
- Add organization and agent deletion flows ([#321](https://github.com/radioso-ai/radioso/pull/321))
- Add crawler quality controls and pause resume ([#323](https://github.com/radioso-ai/radioso/pull/323))
- Fix staging deploy lockfile mismatch ([#324](https://github.com/radioso-ai/radioso/pull/324))
- Add in-chat skill subflow UX with localized chip and receipt ([#322](https://github.com/radioso-ai/radioso/pull/322))
- Add Enterprise agent creation wizard with website analysis ([#287](https://github.com/radioso-ai/radioso/pull/287))
- Bump lodash from 4.17.21 to 4.18.1 ([#318](https://github.com/radioso-ai/radioso/pull/318))
- Refactor human contact into skill intake ([#289](https://github.com/radioso-ai/radioso/pull/289))
- Add Dependabot configuration ([#288](https://github.com/radioso-ai/radioso/pull/288))
- Record MCP and retrieval-API activity in audit_events ([#286](https://github.com/radioso-ai/radioso/pull/286))
- Fix backend deploy image MCP packaging ([#284](https://github.com/radioso-ai/radioso/pull/284))
- Fix Terraform sensitive secret for_each ([#283](https://github.com/radioso-ai/radioso/pull/283))
- Implement MCP deployment modes ([#282](https://github.com/radioso-ai/radioso/pull/282))
- Add API and MCP channel cards and lift muted-foreground contrast ([#281](https://github.com/radioso-ai/radioso/pull/281))
- Improve crawler page chrome filtering and fallback ([#280](https://github.com/radioso-ai/radioso/pull/280))
- Improve chat auto-scroll, copy actions, and layout behavior ([#279](https://github.com/radioso-ai/radioso/pull/279))
- Remove support impersonation feature ([#278](https://github.com/radioso-ai/radioso/pull/278))
- Fix stuck crawling spinner for zombie processing jobs ([#277](https://github.com/radioso-ai/radioso/pull/277))
- Redesign activity trace into generic debug panel ([#276](https://github.com/radioso-ai/radioso/pull/276))
- Improve website crawl administration and source management ([#275](https://github.com/radioso-ai/radioso/pull/275))
- Polish website embed widget and start EE extraction ([#273](https://github.com/radioso-ai/radioso/pull/273))
- Split Knowledge Base tabs into data and configuration ([#274](https://github.com/radioso-ai/radioso/pull/274))
- Fix frontend backend proxy body forwarding ([#272](https://github.com/radioso-ai/radioso/pull/272))
- Add dark theme Radioso lockups ([#271](https://github.com/radioso-ai/radioso/pull/271))
- Harden self-hosting architecture maintenance ([#270](https://github.com/radioso-ai/radioso/pull/270))
- Adjust retrieval intent routing and prompt intent guidance ([#269](https://github.com/radioso-ai/radioso/pull/269))
- Add source-scoped retrieval and manual docs ([#265](https://github.com/radioso-ai/radioso/pull/265))
- Polish dashboard sidebar with brand-accented active state and cleaner hierarchy ([#266](https://github.com/radioso-ai/radioso/pull/266))
- Reorganize assistant channels UX ([#264](https://github.com/radioso-ai/radioso/pull/264))
- Use SVG brand assets ([#263](https://github.com/radioso-ai/radioso/pull/263))
- Migrate workspace to pnpm ([#262](https://github.com/radioso-ai/radioso/pull/262))
- Fix crawler site content extraction ([#261](https://github.com/radioso-ai/radioso/pull/261))
- Center the anonymous chat empty state, drop colored header pre-first-message ([#259](https://github.com/radioso-ai/radioso/pull/259))
- Pass assistant scope into intent routing ([#260](https://github.com/radioso-ai/radioso/pull/260))
- Dedupe PR CI runs ([#258](https://github.com/radioso-ai/radioso/pull/258))
- Redesign assistant settings, theme the public chat surface ([#257](https://github.com/radioso-ai/radioso/pull/257))
- Reduce manual API contract drift ([#256](https://github.com/radioso-ai/radioso/pull/256))
- Simplify assistant settings and embed customization ([#255](https://github.com/radioso-ai/radioso/pull/255))
- Limit expanded CI to pull requests ([#254](https://github.com/radioso-ai/radioso/pull/254))
- Fix Enterprise auth link base URL ([#253](https://github.com/radioso-ai/radioso/pull/253))
- Broaden CI coverage and require Node 24 ([#249](https://github.com/radioso-ai/radioso/pull/249))
- Improve staging deploy build throughput ([#251](https://github.com/radioso-ai/radioso/pull/251))
- Share generated API types with frontend ([#252](https://github.com/radioso-ai/radioso/pull/252))
- Reduce backend build friction ([#250](https://github.com/radioso-ai/radioso/pull/250))
- Add JSON-backed retrieval skill manifest ([#247](https://github.com/radioso-ai/radioso/pull/247))
- Render full markdown with Shiki code blocks in chat and documents ([#243](https://github.com/radioso-ai/radioso/pull/243))
- Fix crawler sitemap discovery ([#246](https://github.com/radioso-ai/radioso/pull/246))
- Allow Cloud Run workers to scale to zero ([#245](https://github.com/radioso-ai/radioso/pull/245))
- Fix backend test suite regressions ([#244](https://github.com/radioso-ai/radioso/pull/244))
- Integrate website crawler into Documents UI and split worker process ([#242](https://github.com/radioso-ai/radioso/pull/242))
- Fix crawler queue fallback for backend deployment ([#241](https://github.com/radioso-ai/radioso/pull/241))
- Fix backend image crawler package link ([#240](https://github.com/radioso-ai/radioso/pull/240))
- Integrate Radioso crawler worker ([#239](https://github.com/radioso-ai/radioso/pull/239))
- Add workspace-bounded document sources ([#238](https://github.com/radioso-ai/radioso/pull/238))
- Reposition Radioso docs around grounded agents ([#237](https://github.com/radioso-ai/radioso/pull/237))
- Move website crawler port to OSS ([#236](https://github.com/radioso-ai/radioso/pull/236))
- Support multiple agents per workspace ([#235](https://github.com/radioso-ai/radioso/pull/235))
- Refine suggested question generation ([#234](https://github.com/radioso-ai/radioso/pull/234))
- Add organization roles and support access ([#233](https://github.com/radioso-ai/radioso/pull/233))
- Harden retrieval routing and answer formatting ([#232](https://github.com/radioso-ai/radioso/pull/232))
- Add answer feedback collection for chat flows ([#231](https://github.com/radioso-ai/radioso/pull/231))
- Add retrieval shape diagnostics ([#228](https://github.com/radioso-ai/radioso/pull/228))
- Refine SQL repository helpers ([#230](https://github.com/radioso-ai/radioso/pull/230))
- Fix XLSX hyperlink cell rendering ([#229](https://github.com/radioso-ai/radioso/pull/229))
- Add skills catalog diagnostics ([#227](https://github.com/radioso-ai/radioso/pull/227))
- Isolate settings and audit module contracts ([#226](https://github.com/radioso-ai/radioso/pull/226))
- Isolate documents and chat module contracts ([#224](https://github.com/radioso-ai/radioso/pull/224))
- Fix enterprise frontend Docker route sync ([#225](https://github.com/radioso-ai/radioso/pull/225))
- Enforce retrieval module boundaries ([#221](https://github.com/radioso-ai/radioso/pull/221))
- Improve API onboarding and SDK document imports ([#220](https://github.com/radioso-ai/radioso/pull/220))
- Fix chat human contact escalation ([#219](https://github.com/radioso-ai/radioso/pull/219))
- Add enterprise email verification resend endpoint ([#218](https://github.com/radioso-ai/radioso/pull/218))
- Add enterprise website crawler provider port ([#217](https://github.com/radioso-ai/radioso/pull/217))
- Fix OSS feature gating and chat polish ([#216](https://github.com/radioso-ai/radioso/pull/216))
- Use Radioso API token prefix ([#215](https://github.com/radioso-ai/radioso/pull/215))
- Fix Resend Terraform workflow wiring ([#213](https://github.com/radioso-ai/radioso/pull/213))
- Move auth mail to Enterprise Edition ([#209](https://github.com/radioso-ai/radioso/pull/209))
- Type account-created hook callback parameter ([`6d4e8b6`](https://github.com/radioso-ai/radioso/commit/6d4e8b686db9d6f231922b174341a3379f0671cc))
- Add enterprise starter usage defaults and usage page ([#210](https://github.com/radioso-ai/radioso/pull/210))
- Add enterprise Talk to a human flow ([#208](https://github.com/radioso-ai/radioso/pull/208))
- Make assistant greetings ephemeral ([#207](https://github.com/radioso-ai/radioso/pull/207))
- Remove retired eval references ([#206](https://github.com/radioso-ai/radioso/pull/206))
- Refactor dashboard around agents ([#205](https://github.com/radioso-ai/radioso/pull/205))
- Add AMQP document job queue support ([#201](https://github.com/radioso-ai/radioso/pull/201))
- Move local env and compose files to root ([#200](https://github.com/radioso-ai/radioso/pull/200))
- Fix anonymous chat session storage ([`c7a8e2b`](https://github.com/radioso-ai/radioso/commit/c7a8e2bf8b6c95059e95607f30830e3d1db84298))
- Move embed Enterprise Edition into local EE packages ([#202](https://github.com/radioso-ai/radioso/pull/202))
- Fix Terraform public chat session secret ([`9f7ba5f`](https://github.com/radioso-ai/radioso/commit/9f7ba5ff2fb7d61dbd1bd53c4f3c283bff58c876))
- Add modular extension composition ([#197](https://github.com/radioso-ai/radioso/pull/197))
- Rewrite AGENTS guide ([#196](https://github.com/radioso-ai/radioso/pull/196))
- Fix grounded suggestion gating ([#195](https://github.com/radioso-ai/radioso/pull/195))
- Add embedded page context and mobile chat layout improvements ([#194](https://github.com/radioso-ai/radioso/pull/194))
- Use tables for documents and history ([#193](https://github.com/radioso-ai/radioso/pull/193))
- Insulate assistant scope routing ([#192](https://github.com/radioso-ai/radioso/pull/192))
- Fix embedded chat collapse state ([#190](https://github.com/radioso-ai/radioso/pull/190))
- Fix direct chat intent routing ([#189](https://github.com/radioso-ai/radioso/pull/189))
- Tune embed layout and retrieval links ([#188](https://github.com/radioso-ai/radioso/pull/188))
- Harden anonymous chat and tighten deployment defaults ([#187](https://github.com/radioso-ai/radioso/pull/187))
- Simplify assistant setup ([#186](https://github.com/radioso-ai/radioso/pull/186))
- Add history counts and tab hovers ([#185](https://github.com/radioso-ai/radioso/pull/185))
- Adjust embed layout for mobile keyboard and history API shape ([#184](https://github.com/radioso-ai/radioso/pull/184))
- Polish dashboard document UI ([#183](https://github.com/radioso-ai/radioso/pull/183))
- Add merged chat and search history APIs ([#181](https://github.com/radioso-ai/radioso/pull/181))
- Add answer validation toggle ([#180](https://github.com/radioso-ai/radioso/pull/180))
- Make dashboard headers and chat composer sticky ([#179](https://github.com/radioso-ai/radioso/pull/179))
- Remove evals product surface ([#178](https://github.com/radioso-ai/radioso/pull/178))
- Fix backend build after prompt refactor ([#177](https://github.com/radioso-ai/radioso/pull/177))
- Structure lexical rewrite alternatives ([#174](https://github.com/radioso-ai/radioso/pull/174))
- Simplify retrieval prompts and routing ([#176](https://github.com/radioso-ai/radioso/pull/176))
- Refresh stale npm dependencies ([#175](https://github.com/radioso-ai/radioso/pull/175))
- Refactor chat services and frontend API client ([#173](https://github.com/radioso-ai/radioso/pull/173))
- Diversify retrieved prompt context by document ([#172](https://github.com/radioso-ai/radioso/pull/172))
- Fix document search proxy auth ([#171](https://github.com/radioso-ai/radioso/pull/171))
- Improve retrieval links and dev reload ([#169](https://github.com/radioso-ai/radioso/pull/169))
- Split assistant retrieval boundary ([#168](https://github.com/radioso-ai/radioso/pull/168))
- Simplify onboarding and stabilize dashboard loading ([#167](https://github.com/radioso-ai/radioso/pull/167))
- Refine prompt guidance and preflight timeout handling ([#166](https://github.com/radioso-ai/radioso/pull/166))
- Use numeric workspace route keys ([#165](https://github.com/radioso-ai/radioso/pull/165))
- Handle social chat turn intent ([#163](https://github.com/radioso-ai/radioso/pull/163))
- Trim brittle chat tests and route churn ([#164](https://github.com/radioso-ai/radioso/pull/164))
- Refine embed chat UX and prompt formatting ([#162](https://github.com/radioso-ai/radioso/pull/162))
- Fix history item click flicker ([#161](https://github.com/radioso-ai/radioso/pull/161))
- Improve grounded answer validation and diagnostics ([#160](https://github.com/radioso-ai/radioso/pull/160))
- Fix chat stream proxy auth forwarding ([#159](https://github.com/radioso-ai/radioso/pull/159))
- Update readme.md ([`ff06653`](https://github.com/radioso-ai/radioso/commit/ff0665376e8e771ba32283f48f692038b4681078))
- Add workspace-first dashboard routes ([#158](https://github.com/radioso-ai/radioso/pull/158))
- Clarify README local surfaces and MCP setup ([#157](https://github.com/radioso-ai/radioso/pull/157))
- Refine settings IA and assistant behavior ([#155](https://github.com/radioso-ai/radioso/pull/155))
- Fix deploy workflow OIDC permissions ([#156](https://github.com/radioso-ai/radioso/pull/156))
- Refine settings tab UX ([#154](https://github.com/radioso-ai/radioso/pull/154))
- Add staging and live Terraform wrappers ([#153](https://github.com/radioso-ai/radioso/pull/153))
- Fix chat streaming and localized fallbacks ([#151](https://github.com/radioso-ai/radioso/pull/151))
- Fix citation rendering and grounding fallbacks ([#150](https://github.com/radioso-ai/radioso/pull/150))
- Fix cited markdown rendering and source links ([#149](https://github.com/radioso-ai/radioso/pull/149))
- Borohhov/trigger filter fixes ([#147](https://github.com/radioso-ai/radioso/pull/147))
- Improve expansive follow-up suggestions ([#144](https://github.com/radioso-ai/radioso/pull/144))
- Speed up chat retrieval and suggestions ([#145](https://github.com/radioso-ai/radioso/pull/145))
- Improve filtered HNSW retrieval and chunk partitioning ([#146](https://github.com/radioso-ai/radioso/pull/146))
- Overhaul product and operator docs ([#142](https://github.com/radioso-ai/radioso/pull/142))
- Add standalone MCP server package ([#138](https://github.com/radioso-ai/radioso/pull/138))
- Add standalone docs portal scaffold ([#139](https://github.com/radioso-ai/radioso/pull/139))
- Improve retrieval continuity and validation ([#133](https://github.com/radioso-ai/radioso/pull/133))
- Refresh settings dashboard layout ([#131](https://github.com/radioso-ai/radioso/pull/131))
- Fix grounded miss regressions ([#132](https://github.com/radioso-ai/radioso/pull/132))
- Refine reply rewrite context behavior ([#129](https://github.com/radioso-ai/radioso/pull/129))
- Add grounded conversation modes ([#125](https://github.com/radioso-ai/radioso/pull/125))
- Add embed locale controls and new chat reset ([#128](https://github.com/radioso-ai/radioso/pull/128))
- Add autoscaled document worker dispatch ([#127](https://github.com/radioso-ai/radioso/pull/127))
- Prepare GCP deployment and local document storage ([#126](https://github.com/radioso-ai/radioso/pull/126))
- Add website embed widget and harden public auth ([#124](https://github.com/radioso-ai/radioso/pull/124))
- Add website embed widget and local test harness ([#122](https://github.com/radioso-ai/radioso/pull/122))
- Extract backend prompts into assets ([#123](https://github.com/radioso-ai/radioso/pull/123))
- Improve grounded miss suggestions ([#121](https://github.com/radioso-ai/radioso/pull/121))
- Add assistant bootstrap greetings and identity persistence ([#120](https://github.com/radioso-ai/radioso/pull/120))
- Fix bootstrap rate limiting and retry ([`2e81918`](https://github.com/radioso-ai/radioso/commit/2e8191817019e64ae81e4b9e8901802eb5ff011a))
- Refine unsupported answer responses ([`5ddf4e7`](https://github.com/radioso-ai/radioso/commit/5ddf4e74ca1b28518e732114e4e1138b9d017618))
- Fix document queue recovery and backend tests ([#114](https://github.com/radioso-ai/radioso/pull/114))
- Remove retrieval attribute extraction ([#113](https://github.com/radioso-ai/radioso/pull/113))
- Add external document id support ([#110](https://github.com/radioso-ai/radioso/pull/110))
- Improve operator README ([#112](https://github.com/radioso-ai/radioso/pull/112))
- Add performance benchmarking harness ([#111](https://github.com/radioso-ai/radioso/pull/111))
- Expand SDK token-first surface ([#108](https://github.com/radioso-ai/radioso/pull/108))
- Fix auth rollback and eval baseline selection ([#107](https://github.com/radioso-ai/radioso/pull/107))
- Refactor retrieval constraints and attributes ([#106](https://github.com/radioso-ai/radioso/pull/106))
- Add decomposed retrieval branches ([#105](https://github.com/radioso-ai/radioso/pull/105))
- Add account users and organization switching ([#104](https://github.com/radioso-ai/radioso/pull/104))
- Improve provider setup and failure handling ([#103](https://github.com/radioso-ai/radioso/pull/103))
- Add TypeScript SDK package and docs ([#102](https://github.com/radioso-ai/radioso/pull/102))
- Harden DB and tenant query scaling ([#101](https://github.com/radioso-ai/radioso/pull/101))
- Make eval inspection transparent and stabilize dev auth ([#99](https://github.com/radioso-ai/radioso/pull/99))
- Fix chat history import and dialog accessibility ([#98](https://github.com/radioso-ai/radioso/pull/98))
- Preserve grouped chat citations ([#97](https://github.com/radioso-ai/radioso/pull/97))
- Add eval regression lab ([#96](https://github.com/radioso-ai/radioso/pull/96))
- Fix frontend dev startup under Next 16 ([#94](https://github.com/radioso-ai/radioso/pull/94))
- Fix frontend dev entrypoint webpack mode ([#93](https://github.com/radioso-ai/radioso/pull/93))
- Rework settings flow documentation ([#92](https://github.com/radioso-ai/radioso/pull/92))
- Preserve grouped chat citations ([#91](https://github.com/radioso-ai/radioso/pull/91))
- Split semantic and lexical query rewrite ([#90](https://github.com/radioso-ai/radioso/pull/90))
- Prevent settings save audit failures ([#89](https://github.com/radioso-ai/radioso/pull/89))
- Fix settings tab navigation ([#88](https://github.com/radioso-ai/radioso/pull/88))
- Fix document page deep links ([#87](https://github.com/radioso-ai/radioso/pull/87))
- Add persistent dashboard deep links ([#86](https://github.com/radioso-ai/radioso/pull/86))
- Split semantic and lexical query rewrite ([#85](https://github.com/radioso-ai/radioso/pull/85))
- Improve document search latency and retrieval tracing ([#83](https://github.com/radioso-ai/radioso/pull/83))
- Add embedding latency instrumentation ([#80](https://github.com/radioso-ai/radioso/pull/80))
- Refresh radioso logo ([#79](https://github.com/radioso-ai/radioso/pull/79))
- Update radioso branding ([#78](https://github.com/radioso-ai/radioso/pull/78))
- Handle oversized inline document bodies ([#76](https://github.com/radioso-ai/radioso/pull/76))
- Split document worker runtime ([#75](https://github.com/radioso-ai/radioso/pull/75))
- Replace retrieval attribute controls with signal policies ([#67](https://github.com/radioso-ai/radioso/pull/67))
- Prevent document list polling flicker ([#74](https://github.com/radioso-ai/radioso/pull/74))
- Add safe markdown chat answers ([#69](https://github.com/radioso-ai/radioso/pull/69))
- Refactor frontend dashboard hotspots ([#73](https://github.com/radioso-ai/radioso/pull/73))
- Harden large result set paths ([#71](https://github.com/radioso-ai/radioso/pull/71))
- Add safe markdown chat answers ([#66](https://github.com/radioso-ai/radioso/pull/66))
- Add answer support validation enforcement ([#63](https://github.com/radioso-ai/radioso/pull/63))
- Delightful onboarding and bootstrap ([#62](https://github.com/radioso-ai/radioso/pull/62))
- Add document search and unified history ([#64](https://github.com/radioso-ai/radioso/pull/64))
- Add terminal bootstrap installer ([#60](https://github.com/radioso-ai/radioso/pull/60))
- Add retrieval trace diagnostics graph ([#61](https://github.com/radioso-ai/radioso/pull/61))
- Add core document import ([#43](https://github.com/radioso-ai/radioso/pull/43))
- Add ingestion settings controls ([#59](https://github.com/radioso-ai/radioso/pull/59))
- Rebrand hivec as radioso ([#58](https://github.com/radioso-ai/radioso/pull/58))
- Add provider-neutral LLM registry ([#57](https://github.com/radioso-ai/radioso/pull/57))
- Add code-first OpenAPI workflow ([#56](https://github.com/radioso-ai/radioso/pull/56))
- Refactor retrieval settings layout ([#55](https://github.com/radioso-ai/radioso/pull/55))
- Fix build failures ([`5cf0a1b`](https://github.com/radioso-ai/radioso/commit/5cf0a1b040f7ac788837a14eeb6a703d5e15b6ce))
- Refactor retrieval pipeline into stages ([#54](https://github.com/radioso-ai/radioso/pull/54))
- Polish anonymous chat link UI ([#53](https://github.com/radioso-ai/radioso/pull/53))
- Show workspace name on anonymous chat page ([#52](https://github.com/radioso-ai/radioso/pull/52))
- Add Docker hot reload workflow ([#49](https://github.com/radioso-ai/radioso/pull/49))
- Fix anonymous chat live response rendering ([#50](https://github.com/radioso-ai/radioso/pull/50))
- Improve chat feedback and anonymous response recovery ([#48](https://github.com/radioso-ai/radioso/pull/48))
- Show full public chat link in settings ([#47](https://github.com/radioso-ai/radioso/pull/47))
- Remove Vercel analytics and set frontend port to 3001 ([#44](https://github.com/radioso-ai/radioso/pull/44))
- Fix build failures ([`71823fd`](https://github.com/radioso-ai/radioso/commit/71823fd83f315cc8d080e3f4e1912191d164e425))
- Add anonymous public chat access ([#42](https://github.com/radioso-ai/radioso/pull/42))
- Stabilize document list, add metadata UI, consolidate settings ([#40](https://github.com/radioso-ai/radioso/pull/40))
- Fix GCP rollout and Cloud Run startup issues ([#39](https://github.com/radioso-ai/radioso/pull/39))
- Add Terraform IaC for GCP deployment ([#38](https://github.com/radioso-ai/radioso/pull/38))
- Add workspace chat connector system ([#36](https://github.com/radioso-ai/radioso/pull/36))
- Add per-workspace custom LLM instruction ([`3333938`](https://github.com/radioso-ai/radioso/commit/333393828e33fb677a9af3bee7b37b5dcf00099e))
- Fix duplicate default workspaces ([`973364e`](https://github.com/radioso-ai/radioso/commit/973364e3e91390fda89cb04fafdaa45eb7e02f10))
- Address code review feedback on workspace management ([`648fbf2`](https://github.com/radioso-ai/radioso/commit/648fbf27eb77edffe5b9071f6856f67c324cbda8))
- Add workspace rename and delete with cascading data cleanup ([`da9216c`](https://github.com/radioso-ai/radioso/commit/da9216cd51a62bce40eccf96b5926fd5ec47ddb1))
- Remove metadata from DocumentSummary required fields ([`2631eea`](https://github.com/radioso-ai/radioso/commit/2631eea8aa7f17079093395e8c810c904fee2e1c))
- Address third code review round on document metadata PR ([`2d8c54b`](https://github.com/radioso-ai/radioso/commit/2d8c54b4fef147ec9d4226315f1a8d5076e563bd))
- Address second code review round on document metadata PR ([`0e0bd0a`](https://github.com/radioso-ai/radioso/commit/0e0bd0a190ade75f2e858b5c7d15e00f662ff8fb))
- Address code review feedback on document metadata PR ([`5eb7953`](https://github.com/radioso-ai/radioso/commit/5eb79537b90eda0cca6a1cade55783e0a0d4a978))
- Add optional document metadata (JSONB) with retrieval filtering ([`00529a0`](https://github.com/radioso-ai/radioso/commit/00529a075df89843abdaeb43d6151c53388eebd5))
- Make migration 005 idempotent for re-runs ([`917e54d`](https://github.com/radioso-ai/radioso/commit/917e54dec4a1dd0509d9a084010489b35094a92b))
- Intent logic removal ([`f8fde43`](https://github.com/radioso-ai/radioso/commit/f8fde43a76c2235db15268bb38e8a3aa7eee88a3))
- Add workspace endpoints and schemas to openapi.yaml ([`d81179e`](https://github.com/radioso-ai/radioso/commit/d81179e1fd8298167a84bb8bab69f6bc4aab6afc))
- Add multi-workspace frontend support ([`c6a5836`](https://github.com/radioso-ai/radioso/commit/c6a5836d8e31d1b961316cc304604f974d1f24ac))
- Address code review feedback on multi-workspace PR ([`4e51c6a`](https://github.com/radioso-ai/radioso/commit/4e51c6ac126f22d7586aaff3534103e398d3615c))
- Add multi-workspace support (backend) ([`30ec04a`](https://github.com/radioso-ai/radioso/commit/30ec04a8f7878438af925867635cc1537c994e71))
- Polish dashboard UI: links, timestamps, layout fixes ([`f03d0d1`](https://github.com/radioso-ai/radioso/commit/f03d0d1d64c1118ea130957cf5cb828e0fe01c75))
- Clean up conversation detail panel UI ([`c552f8c`](https://github.com/radioso-ai/radioso/commit/c552f8c246bc371547d0cbd5d75f14445d19a1b5))
- Remove language-specific rewrite heuristics ([`1ec0b8d`](https://github.com/radioso-ai/radioso/commit/1ec0b8d1871fc1f5738b9d050a3484c02c906462))
- Address inline rewrite review comments ([`f3d65df`](https://github.com/radioso-ai/radioso/commit/f3d65df2ac7e891cfac7ad91bd2b6023b2199b0b))
- Address PR review findings ([`0173ce9`](https://github.com/radioso-ai/radioso/commit/0173ce9641bd79571f5411332411106aaaf929be))
- Add rewrite guardrails for retrieval continuity ([`1e5b455`](https://github.com/radioso-ai/radioso/commit/1e5b455868dac7283341c8ac54826fe8983ec066))
- Prevent stale document publishes and delete-race 500s ([`834eeb7`](https://github.com/radioso-ai/radioso/commit/834eeb7d7144f401c8e611dc74ae4c032a60fced))
- Fix terminal document failure ordering ([`ccd91dd`](https://github.com/radioso-ai/radioso/commit/ccd91dd17a1e43a2e2e64022d87daa27c6115daf))
- Add async document processing pipeline ([`d06e148`](https://github.com/radioso-ai/radioso/commit/d06e1485d795a0a9b27f1563c1de4fa9cfb316cf))
- Reduce entity integrity PR to chunk enrichment ([`fa52eef`](https://github.com/radioso-ai/radioso/commit/fa52eefcaa989d106df19fd048d2ce90f0700bc3))
- Trim entity integrity heuristics from retrieval ([`973629f`](https://github.com/radioso-ai/radioso/commit/973629faa9ced0c7279395534250c1db1bad54ec))
- Intent logic removal ([`2145f7f`](https://github.com/radioso-ai/radioso/commit/2145f7f70a7b0f07ec51a26bd605783b4b70d918))
- Follow-ups for conversation retrieval improvement ([`e3b5a98`](https://github.com/radioso-ai/radioso/commit/e3b5a98d2049616659368508197c568847b9043c))
- Refocus entity integrity on subject evidence ([`71016f4`](https://github.com/radioso-ai/radioso/commit/71016f47c7e533b2e76861a359ce2fd29a9765f0))
- Sync chat history API contract ([`1d7442e`](https://github.com/radioso-ai/radioso/commit/1d7442e67f1c182b4acb66daecbb9708c8dbf03f))
- Fix history route validation and nav state ([`43c9d76`](https://github.com/radioso-ai/radioso/commit/43c9d76aab3671c924f0581a3aa6403c2ca076e4))
- Fix entity ambiguity guard and correction parsing ([`345d188`](https://github.com/radioso-ai/radioso/commit/345d188aa9aff763b7fb1462ff4079ca549c92a5))
- Fix chat history failure sequencing ([`5c62e05`](https://github.com/radioso-ai/radioso/commit/5c62e05bf71d46ba79be32820a80fd1c2c18e396))
- Add chat history debug drawer ([`98d9427`](https://github.com/radioso-ai/radioso/commit/98d9427a78d156a38e6facf5c1077467997bd8bc))
- Add entity integrity guards to retrieval grounding ([`3e71a8d`](https://github.com/radioso-ai/radioso/commit/3e71a8dcf27f7c88097460ffd0072592b7cf9b96))
- Trim citation chrome and keep top claim source ([`32fa523`](https://github.com/radioso-ai/radioso/commit/32fa52312941a11ec5518ef50f15de5c5398d90f))
- Fix streamed citation completion parity ([`2f3a90b`](https://github.com/radioso-ai/radioso/commit/2f3a90b59e3084b462e1270ad6ecaea269d7fb5c))
- Implement precise backend citation placement ([`bbea4bd`](https://github.com/radioso-ai/radioso/commit/bbea4bdcb77522fdbfa8108382ebcb125986cd2f))
- Mark citation spec approved ([`6fac11f`](https://github.com/radioso-ai/radioso/commit/6fac11fb8257ac03a058afa4cf3d3aa81e1c7ec1))
- Precise citation anchors ([`61510e4`](https://github.com/radioso-ai/radioso/commit/61510e4802a9cb4ac26d0e58e3962fb3b07f47fc))
- Improved citation UI ([`59f1137`](https://github.com/radioso-ai/radioso/commit/59f11374d0b32d8eeddd5c47f37e83b4a965f689))
- Fix retrieval settings response schema docs ([`b7df084`](https://github.com/radioso-ai/radioso/commit/b7df0840230e3ec8c3829a4cc5032cef4743acc8))
- Fix retrieval contract and lexical normalization issues ([`4cc8bf7`](https://github.com/radioso-ai/radioso/commit/4cc8bf7caeb7dfc7e3bcec0cefc71e3aff4d75f5))
- Fix hybrid retrieval constraint recall behavior ([`e1c1a4e`](https://github.com/radioso-ai/radioso/commit/e1c1a4eada9773b0d5b29d4817d7b101765cbc17))
- Fix hybrid retrieval follow-up review findings ([`fe352c4`](https://github.com/radioso-ai/radioso/commit/fe352c4fc6377abd21564895f5f20fa6433f3927))
- Address hybrid retrieval review findings ([`3c38d6d`](https://github.com/radioso-ai/radioso/commit/3c38d6d75616c443deec465dd4b8664e97e05b77))
- Implement hybrid retrieval pipeline ([`a345a1c`](https://github.com/radioso-ai/radioso/commit/a345a1c4734e2138239c75764e4ca113e6387807))
- Show delete failures inside dialog ([`7252312`](https://github.com/radioso-ai/radioso/commit/7252312e2f9730ea459a9c1e8e0f67335d39e440))
- Add document list polish and deletion flow ([`b65245b`](https://github.com/radioso-ai/radioso/commit/b65245b1ae14282b98485a72375be9b4f4aefc70))
- Run database migrations on startup ([`7d8bf7a`](https://github.com/radioso-ai/radioso/commit/7d8bf7ab93998fdfe1558a14b5b098d8c4fb93a0))
- Fix structured parser fence and list handling ([`31e627c`](https://github.com/radioso-ai/radioso/commit/31e627c37ff8e3053fe12221693855d9d9a86496))
- Add selectable chunking strategies ([`af2e78e`](https://github.com/radioso-ai/radioso/commit/af2e78e168ba96d32e5e41f47fb91f96db1008f3))
- promptbuilder warmth slider wording ([`609207b`](https://github.com/radioso-ai/radioso/commit/609207b1225b8729e44cfa8f16740f73d36e2f21))
- Improve inline citation placement ([`33d7409`](https://github.com/radioso-ai/radioso/commit/33d740918d0a775ab100b5176c3d73e746597f3c))
- Proxy chat streaming through Next route ([`deda846`](https://github.com/radioso-ai/radioso/commit/deda846e1fd2277c7b90023002ecc8fdc361c2ea))
- Add chat response controls ([`c7696b2`](https://github.com/radioso-ai/radioso/commit/c7696b260f43de290faaa5a33c89f17c9eddd071))
- Fix real chat response streaming ([`af201b0`](https://github.com/radioso-ai/radioso/commit/af201b006c43769e2857a7943dc91d3a70729eeb))
- Update AGENTS.md ([`0b6514e`](https://github.com/radioso-ai/radioso/commit/0b6514e4911ad3dc86456faae9d77925c595137f))
- Handle unreadable account tokens during login bootstrap ([`948c881`](https://github.com/radioso-ai/radioso/commit/948c8814de8c3e07bda0173d12a494275483172d))
- Address PR review feedback ([`80aee78`](https://github.com/radioso-ai/radioso/commit/80aee781290a17973557391b48900a8b44f14009))
- Unify backend and compose env configuration ([`5f37e90`](https://github.com/radioso-ai/radioso/commit/5f37e90158ae5ecbcced464661bc9537dd381434))
- Implement routed chat frontend updates ([`a2e5048`](https://github.com/radioso-ai/radioso/commit/a2e5048a2fe2f3244584ec73139a7c6defd46e1b))
- Persist audit events in Postgres ([`0dd35fe`](https://github.com/radioso-ai/radioso/commit/0dd35fec4eecef766ca8bbd4bebcaac3d565699e))
- Keep document editor modal fixed size ([`5dbcf93`](https://github.com/radioso-ai/radioso/commit/5dbcf93a497675a71fbe4508894767c841a01b00))
- Fix chat error visibility and document ingestion state ([`2b54447`](https://github.com/radioso-ai/radioso/commit/2b54447a811e4b3879423d2dcf77699321ae0a5d))
- Address PR review comments ([`c937b78`](https://github.com/radioso-ai/radioso/commit/c937b78bfa0d36c3552944e4cefa233787f4f4a6))
- changed to small ([`41359c6`](https://github.com/radioso-ai/radioso/commit/41359c687bf10d75e180cf791b1934f8e42a867a))
- Record successful shared-stack verification ([`c9490b0`](https://github.com/radioso-ai/radioso/commit/c9490b0004fee9db0183ccffa2a628e9dd5679d0))
- Align retrieval embeddings to 1536 dimensions ([`40e6276`](https://github.com/radioso-ai/radioso/commit/40e62767459cb1eb2f1da3dc1cac0c5de7c50336))
- Fix document modal editing flow ([`0733e93`](https://github.com/radioso-ai/radioso/commit/0733e93935ac42e705da0d36aa0b246b9b8acd5a))
- Harden live retrieval fallback behavior ([`7169ae0`](https://github.com/radioso-ai/radioso/commit/7169ae07159048128542414a7462a04e61e7566f))
- Fix frontend proxy target in Docker build ([`031b9e8`](https://github.com/radioso-ai/radioso/commit/031b9e87e40d1a22225bf629378ceefc0a6f1d36))
- Improve retrieval pipeline architecture and diagnostics ([`66e9b6a`](https://github.com/radioso-ai/radioso/commit/66e9b6aadfa3f09255147c60f0bf196338591128))
- Add frontend app and wire it to backend ([`d06af55`](https://github.com/radioso-ai/radioso/commit/d06af55befca55419b3755f4765faf0ea3bde20a))

### Database migrations

This release adds 177 migrations. They run at service startup, so deploy one stack at a time; overlapping deploys contend on the same DDL lock and stall until one gives up.

- `002_chunking_strategy.sql`
- `003_hybrid_retrieval.sql`
- `004_async_document_processing.sql`
- `005_multi_workspace.sql`
- `006_document_metadata.sql`
- `007_audit_events_workspace_set_null.sql`
- `007_connector_config.sql`
- `008_custom_instruction.sql`
- `009_anonymous_chat.sql`
- `009_document_import_storage.sql`
- `009_ingestion_settings.sql`
- `010_abuse_controls.sql`
- `011_vector_search_indexes.sql`
- `012_cursor_pagination_indexes.sql`
- `013_workspace_message_indexes.sql`
- `014_account_multi_user.sql`
- `014_external_document_id.sql`
- `015_account_organization_names.sql`
- `016_account_email_non_unique.sql`
- `018_email_verification_tokens.sql`
- `038_drop_structured_attributes.sql`
- `039_assistant_bootstrap.sql`
- `040_website_embed.sql`
- `041_conversation_source_origin.sql`
- `042_bootstrap_greeting_cache_repair.sql`
- `043_message_input_metadata.sql`
- `044_partition_chunks_by_workspace.sql`
- `045_workspace_public_route_keys.sql`
- `047_drop_assistant_role.sql`
- `048_agents.sql`
- `048_roles_workspace_grants_support.sql`
- `049_document_sources.sql`
- `050_website_crawl_jobs.sql`
- `051_agent_source_scope.sql`
- `052_drop_support_impersonation_sessions.sql`
- `052_skill_intake_states.sql`
- `053_skill_intake_state_skill_scope.sql`
- `054_website_crawl_policy_checkpoint.sql`
- `055_connector_sync_state.sql`
- `055_website_crawl_resume_requests.sql`
- `056_ingestion_embedding_model.sql`
- `057_variable_embedding_dimensions.sql`
- `058_embedding_unbounded_compat.sql`
- `058_workspace_provider_credentials.sql`
- `059_auth_email_tokens.sql`
- `059_document_content_size_bytes.sql`
- `059_workspace_llm_capability_settings.sql`
- `060_agent_source_scope_unassigned_filter.sql`
- `060_agents_chat_model_override.sql`
- `060_document_content_hash.sql`
- `061_drop_workspace_provider_credentials_encryption_key_id.sql`
- `062_connector_sync_ingested_count.sql`
- `063_assistant_answer_feedback.sql`
- `064_workspace_token_revocation.sql`
- `065_message_skill_turn_outcome.sql`
- `066_eval_harness.sql`
- `067_usage_ledger_oss.sql`
- `068_assistant_answer_triage.sql`
- `069_quality_turn_query_indexes.sql`
- `070_drop_retrieval_citation_display.sql`
- `071_routine_states.sql`
- `072_routine_action_requests.sql`
- `073_routine_action_requests_lease.sql`
- `074_agents_skill_settings.sql`
- `075_agent_suggested_questions_skill_override.sql`
- `076_agent_directives.sql`
- `077_drop_agent_directive_criticality.sql`
- `078_agent_access_grants.sql`
- `079_eval_snapshot_full_agent_config.sql`
- `080_migrate_workspace_retrieval_to_agent_skill_settings.sql`
- `081_drop_workspace_retrieval_columns.sql`
- `082_agent_directive_scope_tags.sql`
- `083_usage_trends_conversation_created_at_index.sql`
- `084_routine_definitions.sql`
- `085_structured_routine_guards.sql`
- `086_action_routine_steps.sql`
- `087_whatsapp_connector.sql`
- `088_clarification_states.sql`
- `089_routine_default_guard_schema_cut.sql`
- `089_workspace_webhook_destinations.sql`
- `090_routine_lineage_lifecycle.sql`
- `091_routine_scope_tag_definition_ids.sql`
- `092_clarification_original_query.sql`
- `093_external_skills.sql`
- `094_external_skills_oauth_flow.sql`
- `095_integration_oauth_connections.sql`
- `096_customer_email_connections.sql`
- `097_email_skill_definitions.sql`
- `098_email_skill_activity.sql`
- `099_agent_skills_spine.sql`
- `100_email_skills_into_spine.sql`
- `101_agent_skills_generic_targets.sql`
- `102_message_source_discriminator.sql`
- `104_pending_decisions.sql`
- `105_conversation_ownership.sql`
- `105_integration_connections.sql`
- `105_routine_reentry_mode.sql`
- `106_customer_email_connections_to_integration_connections.sql`
- `106_routine_slot_mutable.sql`
- `107_routine_field_guards.sql`
- `107_slack_keystone.sql`
- `108_routine_approval_steps.sql`
- `108_slack_agent_skill_kind.sql`
- `109_agent_skills_invocation_mode.sql`
- `109_webhook_destination_local_dev_hosts.sql`
- `110_conversation_channel_context.sql`
- `110_retrieve_skills_spine.sql`
- `111_notify_and_completion_export_skills.sql`
- `112_context_variables.sql`
- `112_slack_gap_escalation_optin.sql`
- `113_context_identity_nonces.sql`
- `114_conversation_verified_customer.sql`
- `115_agent_access_grants_mcp_converse.sql`
- `115_eval_snapshot_routine_state.sql`
- `116_agent_internal_name.sql`
- `116_eval_snapshot_replay_target.sql`
- `116_slack_channel_scoped_bindings.sql`
- `117_integration_connections_account_owner.sql`
- `118_slack_installation_account_authoritative.sql`
- `119_agent_directive_binding.sql`
- `119_date_aware_event_retrieval.sql`
- `120_document_enrichment_column.sql`
- `121_document_processing_job_kind.sql`
- `122_document_retrieval_eligibility.sql`
- `123_agent_directive_lifecycle.sql`
- `124_directive_states.sql`
- `125_conversation_summaries.sql`
- `126_eval_snapshot_conversation_summary.sql`
- `127_connector_sync_last_error.sql`
- `128_routine_trigger_embeddings.sql`
- `129_embedding_profiles.sql`
- `130_ingestion_settings_revision.sql`
- `131_message_total_latency.sql`
- `132_message_grounding_diagnostics.sql`
- `133_quality_eval_learning_loop.sql`
- `134_usage_event_detail_dimensions.sql`
- `135_audience_pulse_snapshots.sql`
- `136_conversation_entry_page.sql`
- `137_topic_census.sql`
- `138_topic_transition_centroid_fallback.sql`
- `139_chat_answer_user_message_unanswered_idx.sql`
- `139_routine_action_requests_skill_name.sql`
- `140_operator_copilot.sql`
- `141_copilot_proposals.sql`
- `142_completion_export_skill_published_target.sql`
- `143_copilot_proposal_routine_target.sql`
- `144_chunks_search_text_backfill.sql`
- `146_chunk_embeddings_hash_partitions.sql`
- `147_manual_document_enrichment_override.sql`
- `148_document_type_catalogs.sql`
- `149_copilot_replay_evidence.sql`
- `149_website_crawl_stale_recovery.sql`
- `150_agent_directive_surfaces.sql`
- `150_copilot_proposal_agent_skill_target.sql`
- `151_copilot_proposal_context_variable_target.sql`
- `152_copilot_replay_evidence_directives_excluded.sql`
- `153_agent_directive_enabled.sql`
- `154_context_variable_enablement_references.sql`
- `155_disable_context_variable_enablements_with_resolver_skill.sql`
- `156_conversation_title.sql`
- `156_repair_topic_census_workspace_scope.sql`
- `157_copilot_proposal_knowledge_targets.sql`
- `158_copilot_conversation_retention.sql`
- `159_copilot_proposal_agent_target.sql`
- `160_machine_access.sql`
- `161_api_credentials_optional_expiry.sql`
- `162_agent_channel_credentials.sql`
- `163_mcp_converse_session_mappings.sql`
- `164_eval_case_execution_mode.sql`
- `165_copilot_proposal_workspace_setting_target.sql`
- `166_operator_mcp_oauth.sql`
- `166_user_federated_identities.sql`
- `167_agent_bundle_imports.sql`
- `167_operator_mcp_invocation_recovery.sql`
- `168_topic_transitions_run_topic_unique.sql`
- `169_topic_transition_membership_overlap.sql`
- `170_topic_transition_title.sql`

[0.1.0]: https://github.com/radioso-ai/radioso/releases/tag/v0.1.0
