- "answersStep": the assistant has not asked the current step yet, and the latest user
  message is the request that started this routine, not a reply to the step. true when that
  message already gives what the current step asks the user for: the information it asks
  for, or the choice it asks them to make. false when it does not, for example when it only
  asks for what this routine offers. Asking for what this routine offers never declines,
  cancels, or refuses it.
