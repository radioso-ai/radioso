-- Colleague onboarding (#1153): one brief per agent, the sources the operator gave, the typed answers
-- the interview settles, and the generic cards Ray attaches to its messages.
--
-- The brief is bound to one operator and one Ray thread. The slot keys are a closed set owned by the
-- application (onboarding/domain/slots.ts), so a later slice adds a slot without a migration. No slot
-- and no column holds visitor content: first_conversation_id is a bare reference that goes null when
-- the conversation is erased.
--
-- Nothing writes these tables yet; the setup outcomes read onboarding_briefs and treat a missing row
-- as "not started".
--
-- Locks: four new tables, whose foreign keys take SHARE ROW EXCLUSIVE on the referenced tables for
-- the instant each is created. The wait is bounded; a retry is safe.
SET LOCAL lock_timeout = '3s';

CREATE TABLE onboarding_briefs (
  id UUID PRIMARY KEY,
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  agent_id UUID NOT NULL UNIQUE REFERENCES agents(id) ON DELETE CASCADE,
  operator_user_id UUID NOT NULL,
  -- A deleted thread leaves the brief; the next visit opens a new thread bound to it.
  copilot_conversation_id UUID UNIQUE REFERENCES copilot_conversations(id) ON DELETE SET NULL,
  version INTEGER NOT NULL DEFAULT 1,
  operator_language TEXT CONSTRAINT onboarding_briefs_operator_language_check CHECK (char_length(operator_language) <= 35),
  agent_language TEXT CONSTRAINT onboarding_briefs_agent_language_check CHECK (char_length(agent_language) <= 35),
  signed_at TIMESTAMPTZ,
  signed_by_user_id UUID,
  signed_version INTEGER,
  signed_proposal_id UUID,
  -- Set when "was that you?" is answered; ends onboarding mode.
  setup_completed_at TIMESTAMPTZ,
  first_conversation_id UUID REFERENCES conversations(id) ON DELETE SET NULL,
  first_conversation_by TEXT
    CONSTRAINT onboarding_briefs_first_conversation_by_check
    CHECK (first_conversation_by IN ('operator', 'visitor')),
  first_conversation_answered_at TIMESTAMPTZ,
  -- Reconcile snapshot: outcome states and fired transitions, ids only.
  observed JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX onboarding_briefs_open_idx ON onboarding_briefs (workspace_id) WHERE setup_completed_at IS NULL;
-- The SET NULL when a conversation is erased finds its brief by this column.
CREATE INDEX onboarding_briefs_first_conversation_idx ON onboarding_briefs (first_conversation_id) WHERE first_conversation_id IS NOT NULL;

CREATE TABLE onboarding_brief_sources (
  id UUID PRIMARY KEY,
  brief_id UUID NOT NULL REFERENCES onboarding_briefs(id) ON DELETE CASCADE,
  kind TEXT NOT NULL
    CONSTRAINT onboarding_brief_sources_kind_check
    CHECK (kind IN ('website', 'file', 'text', 'tell_myself')),
  document_source_id UUID REFERENCES document_sources(id) ON DELETE SET NULL,
  document_id UUID REFERENCES documents(id) ON DELETE SET NULL,
  crawl_job_id UUID REFERENCES website_crawl_jobs(id) ON DELETE SET NULL,
  submitted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  before_first_question BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE INDEX onboarding_brief_sources_brief_idx ON onboarding_brief_sources (brief_id);
CREATE INDEX onboarding_brief_sources_document_source_idx ON onboarding_brief_sources (document_source_id) WHERE document_source_id IS NOT NULL;
CREATE INDEX onboarding_brief_sources_document_idx ON onboarding_brief_sources (document_id) WHERE document_id IS NOT NULL;
CREATE INDEX onboarding_brief_sources_crawl_job_idx ON onboarding_brief_sources (crawl_job_id) WHERE crawl_job_id IS NOT NULL;

CREATE TABLE onboarding_brief_slots (
  brief_id UUID NOT NULL REFERENCES onboarding_briefs(id) ON DELETE CASCADE,
  slot_key TEXT NOT NULL
    CONSTRAINT onboarding_brief_slots_slot_key_check
    CHECK (slot_key ~ '^[a-z][a-z0-9_]{0,62}$'),
  value JSONB NOT NULL,
  origin TEXT NOT NULL
    CONSTRAINT onboarding_brief_slots_origin_check
    CHECK (origin IN ('source', 'operator', 'operator_choice', 'operator_kept', 'assumed', 'generated', 'fixed')),
  status TEXT NOT NULL
    CONSTRAINT onboarding_brief_slots_status_check
    CHECK (status IN ('pending', 'proposed', 'settled', 'skipped', 'declined')),
  source_ref JSONB,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (brief_id, slot_key)
);

-- Generic message attachments Ray's thread renders; owned by operatorCopilot, contributed to by card types.
CREATE TABLE copilot_message_cards (
  id UUID PRIMARY KEY,
  workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  conversation_id UUID NOT NULL REFERENCES copilot_conversations(id) ON DELETE CASCADE,
  -- Attached at terminal persistence, like proposals.
  message_id UUID REFERENCES copilot_messages(id) ON DELETE CASCADE,
  card_type TEXT NOT NULL
    CONSTRAINT copilot_message_cards_card_type_check
    CHECK (card_type ~ '^[a-z][a-z0-9_]{0,62}$'),
  card_ref JSONB NOT NULL DEFAULT '{}'::jsonb,
  answered_at TIMESTAMPTZ,
  answer_message_id UUID REFERENCES copilot_messages(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX copilot_message_cards_conversation_idx ON copilot_message_cards (conversation_id, created_at);
CREATE INDEX copilot_message_cards_message_idx ON copilot_message_cards (message_id) WHERE message_id IS NOT NULL;
CREATE INDEX copilot_message_cards_answer_message_idx ON copilot_message_cards (answer_message_id) WHERE answer_message_id IS NOT NULL;
