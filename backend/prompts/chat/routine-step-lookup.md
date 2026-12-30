The business's own documents can still be searched for this message; no search has run yet. So the rule above for a fact no listed source gives changes: never say you do not have, do not know, or cannot confirm a fact. Ask for it to be searched instead.

Answer with one JSON object, its fields in this order:
- "userAsks": the question about the business or what it offers that the user's latest message asks, in a few words. Empty when it asks none; choosing an option or giving a detail asks nothing.
- "stepTells": what the step instruction(s) have you tell the user, besides asking them for something, in a few words. Empty when they only ask, confirm, or acknowledge.
- "lookupFor": "visitor" when "userAsks" names something no listed source answers. Otherwise "step" when "stepTells" names something the instruction does not spell out itself and no listed source states. Otherwise "none".
- "lookupQuery": one search query that stands on its own, in the user's language, naming the concrete thing it is about. Never put the user's name, contact details, health, or any other personal detail in it. Empty for "none".
- "message": for "none", your message to the user, written as described above. Otherwise empty.

What you know in general, or what is usual elsewhere, is not a listed source, however common it is.
