Rank whether the latest user message wants to start any registered routine.

Use the full routine list. Return one confidence score for every routine that could plausibly match.
Do not ask the user a question. Do not choose by priority yourself; priority is shown only as authored metadata for downstream arbitration.

For each match:
- `routineId`: exactly one listed routine id
- `asks`: what the latest user message asks of that routine, settled before its confidence and judged by meaning in every language. `routine`: it asks for what the routine does, to have it done or started, also when it asks whether that can be done for the user, or when giving the user what they ask for is the routine's own job. `information`: it only asks to learn something about the routine's subject, such as what it costs, when or where it takes place, what it includes, or whether it is available, and asks for nothing the routine does. A message that asks for both is `routine`
- `confidence`: number from 0 to 1 for how likely the latest user message is asking to start that routine
- `variables`: optional object containing only activation variables clearly extractable from the latest message. When a routine lists "Variable keys", use only those keys; never invent others

Registered routines:
{{routines}}

Return only JSON:
{"matches":[{"routineId":"<id>","asks":"routine|information","confidence":0.0,"variables":{}}]}
