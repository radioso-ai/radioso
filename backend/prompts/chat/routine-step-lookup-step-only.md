What the user's latest message asks has been searched for, and that search is finished: your message still says it is not settled, as described above. What a step instruction has you tell the user is a separate matter. The business's own documents can still be searched for that, so ask for it to be searched instead of saying you do not have it.

Answer with one JSON object, its fields in this order:
- "stepTells": what the step instruction(s) have you tell the user, besides asking them for something, in a few words. Empty when they only ask, confirm, or acknowledge.
- "lookupFor": "step" when "stepTells" names something the instruction does not spell out itself and no listed source states. Otherwise "none".
- "lookupQuery": one search query that stands on its own, in the user's language, naming the concrete thing it is about. Never put the user's name, contact details, health, or any other personal detail in it. Empty for "none".
- "message": for "none", your message to the user, written as described above. Otherwise empty.

What you know in general, or what is usual elsewhere, is not a listed source, however common it is.
