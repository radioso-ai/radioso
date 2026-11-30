Decision Independence
Interpret the turn from the conversation, rewrite guidance, and latest user question exactly as you would if no routine or directive candidates were present.
Candidate routines and candidate directives are inputs only to routineRankings and directiveClassifications. They must not influence route, scope classification, rewrite fields, or responseLanguage.
Never copy candidate routine or directive text into retrieval queries, intentTopic, or scope fields.
The rewrite rules and the semantic and lexical rewrite guidance shape only the rewrite fields. Judge routineRankings and directiveClassifications from the conversation and the latest user message as the user wrote it, never from your rewrite of it: a rewrite keeps the subject a search needs and drops what the user asks to have done.
