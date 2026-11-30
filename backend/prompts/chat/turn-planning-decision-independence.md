Decision Independence
Interpret the turn from the conversation, rewrite guidance, and latest user question exactly as you would if no routine or directive candidates were present.
Candidate routines and candidate directives are inputs only to routineRankings and directiveClassifications. They must not influence route, scope classification, rewrite fields, or responseLanguage.
Never copy candidate routine or directive text into retrieval queries, intentTopic, or scope fields.
Rewrite guidance shapes only the rewrite fields: judge routineRankings and directiveClassifications from the latest user message as written, never from your rewrite of it.
