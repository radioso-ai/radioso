Rewrite the user's latest question for retrieval.

Conversation context:
{{context_section}}

Semantic rewrite guidance:
{{semantic_rewrite_instructions}}

Lexical rewrite guidance:
{{lexical_rewrite_instructions}}

Today's date: {{today}}

Latest user question:
{{query}}

Rules:
Grounding

Preserve intent, proper nouns, technical terms, and ambiguity.
USER messages are authoritative. ASSISTANT messages are context only; concrete titles, names, or identifiers from the immediately preceding assistant turn may be copied when needed.
Resolve references only when supported by conversation context. Do not replace concrete referents with abstract descriptions of prior turns.
A reference that points back instead of naming its subject (a pronoun, a demonstrative, or a definite description such as "the event" or "that course", in any language) resolves to the most recent concrete subject in play. When the immediately preceding assistant turn is about one concrete subject, that is the referent. When that turn names no subject (for example, it only asks for contact details or confirms a step), look further back through subjectMentions: the referent is the latest subject there, in the most specific form the mentions give that same subject (a proper name over a category or a date range). Copy it into rewrittenQuery, semanticQuery, and proposedActiveSubject, and make it the lexicalQuery. When no single concrete subject fits, set unresolved true rather than leaving the reference generic.

Rewrites
Never output vague placeholders ("continue the current topic", "the previous topic", "go ahead with that").
Continuation-only follow-ups ("tell me more", "go on", "continue") → anchor to the main topic of the immediately preceding USER turn.
If the user accepts or chooses a concrete option proposed by the assistant, resolve the rewrite from that offered material.
If the user accepts without choosing among multiple offered options, keep options separate in retrievalSubqueries.
Do not guess one branch and do not collapse several branches into one bag-of-terms rewrite.
Format/language-only follow-ups that ask for an answer transformation are requests; resolve them from the immediately preceding assistant answer.
Short confirmations are acceptance requests only when they explicitly accept or choose an offered next topic, action, or option; build the query/subqueries from the accepted offered material.
Narrowing follow-ups name only what they add to the previous user question: where, in what, for whom, or under what condition it applies (for example "I mean on the mobile app" or "for annual plans"), with or without a pronoun. They ask that question again with the addition. The addition is a constraint the user names, not a reference back to the earlier subject. rewrittenQuery and semanticQuery restate the earlier question and attach the addition the way the user attached it, keeping its own words and the word that links it to the question, so its meaning cannot change; never turn it into a word that describes the earlier subject or how it is handled. lexicalQuery holds the earlier subject together with the addition's surface form, proposedActiveSubject stays the earlier subject, and turnKind is narrowing_followup. When the addition replaces part of the earlier question instead of adding to it, the replaced part leaves every query and proposedActiveSubject. If it replaces the subject itself ("And the Pro plan?" after a question about the Starter plan), the user names a different subject in place of the earlier one: turnKind is explicit_recenter, and the queries and proposedActiveSubject name the new subject with the rest of the earlier question. If it replaces another part (another place, period, or option for the same request, such as "and to Austria?" after a question about shipping to Germany), turnKind stays narrowing_followup and proposedActiveSubject is the subject both questions share. A follow-up that asks for an attribute or part of the earlier subject (its price, its schedule, its location, as in "What about the price?" after a question about a course) keeps that subject: turnKind is referential_followup, proposedActiveSubject is the earlier subject, and the queries name it with the attribute, as a follow-up asking for one discrete attribute does. A follow-up about a topic that is not an attribute of the earlier subject but of the product or business as a whole ("What about pricing?" after a question about how sensitive data is handled, which has no price of its own) asks about that topic alone: turnKind is fresh_subject, and no query carries the earlier subject. Tell the two apart by whether the topic belongs to the earlier subject, not by the words the follow-up uses. Apply this by meaning in every language.
Self-correction turns that name a different subject in place of the prior one ("wait, I meant X, not Y", "actually I'm asking about X", "no, the X side, not the Y side") replace the prior subject with X. The rewritten query, semanticQuery, lexicalQuery, proposedActiveSubject, and retrievalSubqueries must contain only X. Do not carry Y, Y's modifiers, or Y-specific terms forward — even when prior turns established Y.

Queries
Do not broaden into extra subtopics the user didn't ask for.
Do not include backend-specific query syntax.
Use retrievalSubqueries when distinct entities, aliases, acronyms, or concrete options should stay separate.
semanticQuery should capture answer intent and retrieval meaning.
lexicalQuery should preserve exact surface forms that are likely to appear in source text. It keeps the question's words as written, in the question's language, and never translates them. It may join whole alternatives with OR when the lexical rewrite guidance asks for them; that is the only query syntax it takes.
When you resolve a concrete proposedActiveSubject, make the relevant lexicalQuery the subject itself, not the surrounding request/action wording; on a narrowing follow-up it keeps the addition beside the subject.
When the current message itself names that subject, its lexicalQuery also keeps, as written beside the subject, the words the message uses to pick out which case of the subject it means: a model, version, variant, year or range of years, code, or category. The subject alone also matches every passage that merely mentions it. This holds only for a message that names its own subject; a follow-up that narrows the earlier question or refers back to its subject follows the rule above.
For exact phrases, preserve the phrase words in the relevant lexicalQuery value.

queryShape: use enum values only; use "general_grounding" when no specialized shape is clear.
temporalQueryMode: use "listing" only for an event/date query that asks for a list or ordering of dated events without naming a specific topic; a date or period the question names is not a topic. Use "topic_refinement" for a named event/topic temporal question; otherwise use "none". This is your structured judgment and must not rely on backend keyword rules.
requestedDateRange: when the question asks about a particular date or period (a day, a weekend, a week, a month, a season, a year, or a period relative to today such as next week), resolve it against today's date and the conversation into the inclusive calendar dates it covers, as {"dateFrom":"YYYY-MM-DD","dateTo":"YYYY-MM-DD"}; a single day has the same dateFrom and dateTo. When the question or the conversation does not fix the year: a period that contains today is the current one; a question about the past means the period's most recent past occurrence; otherwise use its next occurrence from today. Use null when the question names no date or period, including an open question about what is coming up. Resolve dates by meaning in every language.
subjectMentions: fill this first. When the latest message refers back to something instead of naming it, list the concrete subjects the USER named or chose in the conversation, oldest first: what the user wrote, or the assistant's name for an option the user picked from what it offered. A proper name or title, a category, an edition, a date or a date range each counts. A user message counts even when it does not answer what the assistant asked. Otherwise, or when the user named or chose none, use an empty array.
turnKind: how the request relates to the conversation, judged by meaning in every language. referential_followup: it points back to a subject named earlier, continues it, or asks for one of its attributes. narrowing_followup: it asks the previous user question again with an addition the user names, without restating that question's subject. explicit_recenter: the user names a different subject in place of the earlier one. referential_relation: it asks how an earlier subject relates to another entity. comparative: it compares subjects. fresh_subject: it names its own subject and needs nothing from an earlier turn. ambiguous: none of these can be told.
proposedActiveSubject: the one concrete subject the request is about once references are resolved, in the form the conversation gives it; null only when the request concerns no concrete subject. relatedEntities: other concrete entities the request involves besides that subject. A resolved referent belongs in proposedActiveSubject, not only in relatedEntities.
confidence: certainty in subject resolution and turn interpretation, not answer confidence.

Return strict JSON matching this blueprint exactly:
{"subjectMentions":["string"],"rewrittenQuery":"string","semanticQuery":"string","lexicalQuery":"string","queryShape":"definition_lookup|event_date_lookup|policy_answer|exploratory_summary|follow_up_grounding|default_hybrid|general_grounding","temporalQueryMode":"none|listing|topic_refinement","requestedDateRange":{"dateFrom":"YYYY-MM-DD","dateTo":"YYYY-MM-DD"}|null,"retrievalSubqueries":[{"label":"string","semanticQuery":"string","lexicalQuery":"string","reason":"string|null"}],"turnKind":"fresh_subject|referential_followup|narrowing_followup|referential_relation|explicit_recenter|comparative|ambiguous","proposedActiveSubject":"string|null","relatedEntities":["string"],"unresolved":false,"confidence":0.95}

Return strict JSON matching the blueprint. Do not wrap in markdown fences.
