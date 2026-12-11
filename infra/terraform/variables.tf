variable "project_id" {
  description = "GCP project ID"
  type        = string
}

variable "environment" {
  description = "Deployment environment name used in resource naming and runtime configuration."
  type        = string

  validation {
    condition     = contains(["staging", "live", "live-eu"], var.environment)
    error_message = "environment must be staging, live, or live-eu."
  }
}

variable "manage_project_services" {
  description = "Whether this stack owns the project-wide resources: Google API enablement and the `_Default` log bucket's retention. Disable for additional regional stacks in a project whose primary Terraform state already manages them."
  type        = bool
  default     = true
}

variable "region" {
  description = "GCP region for all resources"
  type        = string
  default     = "us-central1"
}

# --- Container images ---

variable "backend_image" {
  description = "Full image URL for the backend Cloud Run service (e.g. us-central1-docker.pkg.dev/PROJECT/radioso/backend:latest)"
  type        = string
  default     = null

  validation {
    condition     = !var.deploy_services || var.backend_image != null
    error_message = "backend_image must be set when deploy_services is true."
  }
}

variable "frontend_image" {
  description = "Full image URL for the frontend Cloud Run service (e.g. us-central1-docker.pkg.dev/PROJECT/radioso/frontend:latest)"
  type        = string
  default     = null

  validation {
    condition     = !var.deploy_services || var.frontend_image != null
    error_message = "frontend_image must be set when deploy_services is true."
  }
}

variable "deploy_services" {
  description = "Whether to create the backend and frontend Cloud Run services. Set false on the first apply to create shared infrastructure before images exist."
  type        = bool
  default     = true
}

variable "backend_public_invocation_enabled" {
  description = "Whether to grant unauthenticated Cloud Run invocation on the backend service."
  type        = bool
  default     = true
}

variable "radioso_edition" {
  description = "Radioso edition deployed to Cloud Run. Enterprise enables the hosted website embed module and frontend routes."
  type        = string
  default     = "oss"

  validation {
    condition     = contains(["oss", "enterprise"], var.radioso_edition)
    error_message = "radioso_edition must be either oss or enterprise."
  }
}

variable "worker_min_instances" {
  description = "Minimum number of worker Cloud Run instances (0 = scale to zero). Set above 0 only when the polling fallback must stay warm continuously."
  type        = number
  default     = 0

  validation {
    condition     = var.worker_min_instances >= 0
    error_message = "worker_min_instances must be 0 or greater."
  }
}

variable "worker_max_instances" {
  description = "Maximum number of worker Cloud Run instances"
  type        = number
  default     = 5
}

variable "crawler_worker_min_instances" {
  description = "Minimum number of crawler worker Cloud Run instances (0 = scale to zero). Scheduled recovery handles missed Cloud Tasks dispatches."
  type        = number
  default     = 0

  validation {
    condition     = var.crawler_worker_min_instances >= 0
    error_message = "crawler_worker_min_instances must be 0 or greater."
  }
}

variable "crawler_worker_max_instances" {
  description = "Maximum number of crawler worker Cloud Run instances. Crawls are network-bound and can run in parallel without contending with embedding workloads."
  type        = number
  default     = 3
}

# --- Database ---

variable "db_tier" {
  description = "Cloud SQL machine tier"
  type        = string
  default     = "db-f1-micro"
}

variable "db_point_in_time_recovery_enabled" {
  description = "Whether Cloud SQL keeps transaction logs for point-in-time recovery, retained 7 days. Changing it restarts the instance, so enable it per stack deliberately."
  type        = bool
  default     = false
}

variable "db_require_encrypted_connections" {
  description = "Whether Cloud SQL refuses connections that are not encrypted with TLS. Turn it on only after the stack's runtimes connect with PGSSLMODE set."
  type        = bool
  default     = false
}

variable "db_support_access_enabled" {
  description = "Whether engineers reach this stack's database through the audited support job: an IAM-authenticated identity whose statements pgAudit records. Turning it on restarts the instance, and the foundation root must have created the db-support service account first."
  type        = bool
  default     = false
}

variable "db_maintenance_window" {
  description = "Weekly hour in which Cloud SQL may restart the instance for planned maintenance. day is 1 (Monday) to 7 (Sunday) and hour is 0 to 23, both in UTC; update_track is \"stable\", \"canary\" or \"week5\". Null leaves the timing to Google, which can then restart the instance at any hour."
  type = object({
    day          = number
    hour         = number
    update_track = optional(string, "stable")
  })
  default = null

  validation {
    condition = var.db_maintenance_window == null || try(
      contains([1, 2, 3, 4, 5, 6, 7], var.db_maintenance_window.day) &&
      contains(range(0, 24), var.db_maintenance_window.hour) &&
      contains(["stable", "canary", "week5"], var.db_maintenance_window.update_track),
      false
    )
    error_message = "db_maintenance_window needs day 1-7, hour 0-23 (UTC) and update_track \"stable\", \"canary\" or \"week5\"."
  }
}

variable "db_deletion_protection" {
  description = "Enable deletion protection on Cloud SQL instance (disable for dev/staging)"
  type        = bool
  default     = false
}

variable "secret_replication_locations" {
  description = "Locations used for Secret Manager user-managed replication. Leave empty for automatic replication."
  type        = set(string)
  default     = []

  validation {
    condition     = alltrue([for location in var.secret_replication_locations : length(trimspace(location)) > 0])
    error_message = "secret_replication_locations cannot contain empty location names."
  }
}

# --- Cloud Run scaling ---

variable "backend_min_instances" {
  description = "Minimum number of backend Cloud Run instances (0 = scale to zero)"
  type        = number
  default     = 0
}

variable "backend_max_instances" {
  description = "Maximum number of backend Cloud Run instances"
  type        = number
  default     = 2
}

variable "frontend_min_instances" {
  description = "Minimum number of frontend Cloud Run instances (0 = scale to zero)"
  type        = number
  default     = 0
}

variable "frontend_max_instances" {
  description = "Maximum number of frontend Cloud Run instances"
  type        = number
  default     = 2
}

variable "frontend_cdn_domain" {
  description = "Domain to serve the frontend behind an external HTTPS load balancer with Cloud CDN for the website-embed assets (e.g. \"radioso.ai\"). Leave empty to keep serving Cloud Run directly with no load balancer or CDN."
  type        = string
  default     = ""
}

variable "worker_task_queue_name" {
  description = "Cloud Tasks queue name used to dispatch document processing jobs."
  type        = string
  default     = "radioso-document-processing"
}

variable "worker_crawl_task_queue_name" {
  description = "Cloud Tasks queue name used to dispatch website crawl jobs."
  type        = string
  default     = "radioso-website-crawls"
}

variable "worker_task_max_dispatches_per_second" {
  description = "Cloud Tasks dispatch rate for document worker jobs."
  type        = number
  default     = 10
}

variable "worker_task_max_concurrent_dispatches" {
  description = "Maximum concurrent Cloud Tasks dispatches for document worker jobs."
  type        = number
  default     = 20
}

variable "worker_crawl_task_max_dispatches_per_second" {
  description = "Cloud Tasks dispatch rate for website crawl jobs."
  type        = number
  default     = 1
}

variable "worker_crawl_task_max_concurrent_dispatches" {
  description = "Maximum concurrent Cloud Tasks dispatches for website crawl jobs."
  type        = number
  default     = 5
}

variable "document_worker_memory" {
  description = "Memory limit of the document worker service. PDF page reading and picture capture of figure-heavy documents peak near 512Mi, so a stack that takes such uploads raises it."
  type        = string
  default     = "512Mi"
}

variable "document_processing_job_lease_ms" {
  description = "Lease duration for an in-flight document-processing job before a later delivery may reclaim it."
  type        = number
  default     = 300000
}

variable "website_crawl_job_lease_ms" {
  description = "Lease duration for an in-flight website crawl job before a later delivery may reclaim it."
  type        = number
  default     = 900000
}

variable "worker_recovery_schedule" {
  description = "Deprecated fallback cron schedule for both worker recovery jobs. Prefer document_worker_recovery_schedule and crawler_worker_recovery_schedule."
  type        = string
  default     = null
}

variable "document_worker_recovery_schedule" {
  description = "Optional cron schedule for bounded document worker recovery requests that process jobs missed by Cloud Tasks dispatch."
  type        = string
  default     = null
}

variable "crawler_worker_recovery_schedule" {
  description = "Optional cron schedule for bounded crawler worker recovery requests. Crawls are Cloud Tasks driven, so this can usually be much less frequent than document recovery."
  type        = string
  default     = null
}

variable "worker_recovery_max_jobs" {
  description = "Maximum jobs each scheduled worker recovery request may process."
  type        = number
  default     = 5

  validation {
    condition     = var.worker_recovery_max_jobs >= 1 && var.worker_recovery_max_jobs <= 50
    error_message = "worker_recovery_max_jobs must be between 1 and 50."
  }
}

# --- Conversation-action outbox drain (routine_action_requests) ---
# Pushed per action-emitting turn from the backend, drained on the same worker task
# Cloud Run service that handles document-processing pushes; the recovery sweep below
# is the safety net for pushes that were never sent or were lost.

variable "action_dispatch_task_queue_name" {
  description = "Cloud Tasks queue name used to push conversation-action outbox drain requests."
  type        = string
  default     = "radioso-conversation-actions"
}

variable "action_dispatch_task_max_dispatches_per_second" {
  description = "Cloud Tasks dispatch rate for conversation-action drain pushes."
  type        = number
  default     = 10
}

variable "action_dispatch_task_max_concurrent_dispatches" {
  description = "Maximum concurrent Cloud Tasks dispatches for conversation-action drain pushes."
  type        = number
  default     = 20
}

variable "action_dispatch_recovery_schedule" {
  description = "Optional cron schedule for the conversation-action outbox recovery sweep, covering drain pushes that were never sent or were lost. Defaults tighter than document recovery: a stuck outbox silently drops customer-facing leads (e.g. contact requests) rather than just delaying document indexing."
  type        = string
  default     = null
}

variable "action_dispatch_recovery_max_jobs" {
  description = "Maximum individual action-dispatch jobs each scheduled recovery request may drain in one call, bounded further by the drain route's own time budget. Defaults well above one pushed wake's own batch, since this sweep exists to clear a backlog a push never reached."
  type        = number
  default     = 200

  validation {
    condition     = var.action_dispatch_recovery_max_jobs >= 1 && var.action_dispatch_recovery_max_jobs <= 500
    error_message = "action_dispatch_recovery_max_jobs must be between 1 and 500."
  }
}

# --- Background jobs (background_jobs) ---
# Durable work the worker runs, such as conversation summary refresh. The backend and
# the worker push a Cloud Task when they write a job (or schedule one for a retry's due
# time); the recovery sweep below drains jobs whose push was lost or never sent and
# reclaims jobs whose lease expired, and a daily sweep removes old dead-lettered jobs.

variable "background_job_task_queue_name" {
  description = "Cloud Tasks queue name used to wake the worker for background jobs."
  type        = string
  default     = "radioso-background-jobs"
}

variable "background_job_task_max_dispatches_per_second" {
  description = "Cloud Tasks dispatch rate for background job wakes."
  type        = number
  default     = 10
}

variable "background_job_task_max_concurrent_dispatches" {
  description = "Maximum concurrent Cloud Tasks dispatches for background job wakes. Each dispatch can run model calls, so this bounds the worker's concurrent background model work."
  type        = number
  default     = 10
}

variable "background_job_recovery_schedule" {
  description = "Optional cron schedule for the background job recovery sweep, covering wakes that were lost or never sent and jobs whose lease expired."
  type        = string
  default     = null
}

variable "background_job_recovery_max_jobs" {
  description = "Maximum background jobs each scheduled recovery request may run. Jobs run one after another inside the drain's 240 s budget, which also stops claiming once the next job's deadline no longer fits."
  type        = number
  default     = 10

  validation {
    condition     = var.background_job_recovery_max_jobs >= 1 && var.background_job_recovery_max_jobs <= 50
    error_message = "background_job_recovery_max_jobs must be between 1 and 50."
  }
}

variable "background_job_retention_schedule" {
  description = "Optional cron schedule for the sweep that removes dead-lettered background jobs once their 14-day retention window has passed."
  type        = string
  default     = null
}

# --- Email channel (inbound email conversations) ---
# Cloud Tasks queue for scheduled inbound/review/reconcile drains, plus a Cloud
# Scheduler sweep for lease recovery, domain refresh, send reconciliation claims
# and event-log retention (research B7, B12). The queue is created whenever
# deploy_services is true, so it can be provisioned ahead of a rollout; the
# scheduler job is created only once email_channel_provider below is set, the
# runtime switch that turns the channel on and mounts the sweep route.

variable "email_channel_task_queue_name" {
  description = "Cloud Tasks queue name used to push email-channel drain requests (inbound, review, reconcile)."
  type        = string
  default     = "radioso-email-channel"
}

variable "email_channel_task_max_dispatches_per_second" {
  description = "Cloud Tasks dispatch rate for email-channel drain pushes. Kept low: the receiving provider's rate limits are undocumented."
  type        = number
  default     = 5
}

variable "email_channel_task_max_concurrent_dispatches" {
  description = "Maximum concurrent Cloud Tasks dispatches for email-channel drain pushes."
  type        = number
  default     = 5
}

variable "email_channel_sweep_schedule" {
  description = "Optional cron schedule for the email-channel sweep: lease recovery, domain refresh, send reconciliation claims and event-log retention."
  type        = string
  default     = null
}

variable "email_channel_sweep_max_jobs" {
  description = "Maximum items each scheduled email-channel sweep request may process."
  type        = number
  default     = 20

  validation {
    condition     = var.email_channel_sweep_max_jobs >= 1 && var.email_channel_sweep_max_jobs <= 50
    error_message = "email_channel_sweep_max_jobs must be between 1 and 50."
  }
}

variable "email_channel_workers_enabled" {
  description = "Whether the email-channel worker (interval loop, drain and sweep routes) runs (EMAIL_CHANNEL_WORKERS_ENABLED). Defaults to false so Terraform can provision the queue, domain and secrets ahead of a rollout."
  type        = bool
  default     = false
}

variable "copilot_probe_budget_per_turn" {
  description = "Replayed turns one Ray turn may spend across its verification tools. A suite run is charged one per case, so this is a ceiling on model-backed work per turn rather than on tool calls."
  type        = number
  default     = 6

  # Whole numbers only. Terraform's number type accepts 1.5 happily; the backend parses this env
  # var as an integer and refuses to start, so a fractional value turns a config typo into a boot
  # failure rather than a plan error.
  validation {
    condition     = var.copilot_probe_budget_per_turn >= 1 && floor(var.copilot_probe_budget_per_turn) == var.copilot_probe_budget_per_turn
    error_message = "copilot_probe_budget_per_turn must be a whole number of at least 1."
  }
}

variable "copilot_conversation_retention_days" {
  description = "Days a Ray conversation is kept after its last activity before the worker sweep removes it, along with its messages and proposals. 0 keeps conversations indefinitely."
  type        = number
  default     = 90

  # Whole numbers only, for the same reason the probe budget is: the worker parses this as an
  # integer at startup.
  validation {
    condition     = var.copilot_conversation_retention_days >= 0 && floor(var.copilot_conversation_retention_days) == var.copilot_conversation_retention_days
    error_message = "copilot_conversation_retention_days must be a whole number of zero or greater."
  }
}

variable "copilot_retention_schedule" {
  description = "Optional cron schedule for the Ray conversation retention sweep. The worker enforces COPILOT_CONVERSATION_RETENTION_DAYS only when this sweep runs, so a deployment without it keeps copilot conversations forever."
  type        = string
  default     = null
}

variable "conversation_retention_schedule" {
  description = "Optional cron schedule for the conversation retention sweep, which erases conversations past each workspace's retention window and enforces the fixed windows on summaries, routine states and raw inbound mail. Defaults to every 15 minutes, the worker poll loop's own cadence."
  type        = string
  default     = null
}

variable "voice_recording_erasure_recovery_schedule" {
  description = "Optional cron schedule for the voice recording erasure recovery sweep, which queues the erasure job again for recordings a deletion handed off that no job is working on. Defaults to every 15 minutes, the worker poll loop's own cadence."
  type        = string
  default     = null
}

variable "identity_nonce_prune_schedule" {
  description = "Optional cron schedule for the visitor identity nonce prune, which deletes the single-use nonces of verified visitor identities once their window has passed. Defaults to every 15 minutes, the worker poll loop's own cadence."
  type        = string
  default     = null
}

variable "slack_inbound_event_retention_schedule" {
  description = "Optional cron schedule for the Slack inbound-event dedup ledger sweep. The worker deletes event ids older than SLACK_INBOUND_EVENT_RETENTION_DAYS only when this sweep runs, so a deployment without it keeps the ledger forever."
  type        = string
  default     = null
}

variable "credential_expiry_warning_schedule" {
  description = "Optional cron schedule for the machine-access credential expiry warning scan. The document worker's own poll loop scans daily; this sweep is the production worker task service's push-driven equivalent."
  type        = string
  default     = null
}

# --- Generic registerPeriodicTask contributions ---
# `registerPeriodicTask` lets any application module schedule a recurring background task
# (e.g. EE's usage-limit alert sweep below); the worker task route that drains one is generic
# by registration id (/internal/tasks/periodic-tasks/{task_id}/run), but each task still needs
# its own Cloud Scheduler job here, the same way every named retention sweep above does.

variable "usage_limit_alert_sweep_schedule" {
  description = "Optional cron schedule for the Enterprise usage-limit alert sweep (registerPeriodicTask id ee-usage-limit-alerts). Only created when radioso_edition is enterprise. Cloud Scheduler's minimum granularity is one minute, matching the dispatcher's own ~1 minute alert-latency design."
  type        = string
  default     = null
}

variable "billing_auto_top_up_sweep_schedule" {
  description = "Optional cron schedule for the Enterprise auto-top-up sweep (registerPeriodicTask id ee-billing-auto-top-up). Only created when radioso_edition is enterprise. Cloud Scheduler's minimum granularity is one minute, matching AUTO_TOP_UP_SWEEP_INTERVAL_MS (60s) in ee/packages/backend-module/src/billing/applicationModule.ts."
  type        = string
  default     = null
}

variable "agent_bundle_import_orphan_age_ms" {
  description = "Milliseconds an active bundle-import job may run before orphan cleanup reclaims it. Imports normally take seconds; use a larger value only for a deployment with known slow imports."
  type        = number
  default     = 900000

  validation {
    condition     = var.agent_bundle_import_orphan_age_ms > 0 && floor(var.agent_bundle_import_orphan_age_ms) == var.agent_bundle_import_orphan_age_ms
    error_message = "agent_bundle_import_orphan_age_ms must be a whole number greater than zero."
  }
}

variable "agent_bundle_import_cleanup_schedule" {
  description = "Optional cron schedule for the Cloud Run bundle-import orphan cleanup sweep."
  type        = string
  default     = null
}

# --- Document storage ---

variable "document_storage_bucket_name" {
  description = "Optional override for the GCS bucket that stores original uploaded document files."
  type        = string
  default     = null
}

variable "document_upload_max_bytes" {
  description = "Maximum accepted uploaded file size in bytes."
  type        = number
  default     = 10485760
}

# --- Secrets (sensitive) ---

variable "openai_api_key" {
  description = "OpenAI API key"
  type        = string
  sensitive   = true
}

variable "session_cookie_secret" {
  description = "Session cookie signing secret"
  type        = string
  sensitive   = true
}

variable "workspace_token_secret" {
  description = "Workspace API token encryption secret"
  type        = string
  sensitive   = true
}

variable "public_chat_session_secret" {
  description = "Public chat session signing secret"
  type        = string
  sensitive   = true
}

variable "connector_encryption_key" {
  description = "Connector secret encryption key (32 bytes, base64-encoded)"
  type        = string
  sensitive   = true
}

variable "resend_mail_api_key" {
  description = "Resend API key used by transactional auth mail."
  type        = string
  sensitive   = true
  default     = null
}

variable "elevenlabs_api_key" {
  description = "Radioso's own ElevenLabs API key (ELEVENLABS_API_KEY), with the Agents permission: voice calls of workspaces whose plan includes them and that store no key of their own run on its account. Its account's data residency must match the stack's region (an EU stack holds an EU-residency account's key). Unset, every workspace brings its own key."
  type        = string
  sensitive   = true
  default     = null
}

variable "lettermint_project_token" {
  description = "Lettermint project token (lm_...), used by transactional auth mail (MAIL_DRIVER=lettermint) and, shared with the email channel, by channel mail sent through the lettermint provider."
  type        = string
  sensitive   = true
  default     = null
}

variable "mail_driver" {
  description = "Transactional auth mail driver override (MAIL_DRIVER): resend, lettermint, log or noop. Unset, a Resend key keeps Resend and a Lettermint project token alone picks Lettermint, so set it to lettermint to move a stack with a Resend key onto Lettermint."
  type        = string
  default     = null

  validation {
    condition     = var.mail_driver == null || contains(["resend", "lettermint", "log", "noop"], coalesce(var.mail_driver, "resend"))
    error_message = "mail_driver must be unset or one of resend, lettermint, log, noop."
  }
}

variable "mail_from_email" {
  description = "Verified sender email address for transactional auth mail."
  type        = string
  default     = null
}

variable "mail_from_name" {
  description = "Sender display name for transactional auth mail."
  type        = string
  default     = "Radioso"
}

variable "email_channel_provider" {
  description = "Email channel provider (EMAIL_CHANNEL_PROVIDER). Unset leaves the email plugin, routes and workers unregistered. The supported deployed values are \"resend\" and \"lettermint\"; \"local\" is development-only."
  type        = string
  default     = null

  validation {
    condition     = var.email_channel_provider == null || contains(["resend", "lettermint"], var.email_channel_provider)
    error_message = "email_channel_provider must be unset, \"resend\" or \"lettermint\"."
  }
}

variable "email_channel_inbound_domain" {
  description = "DNS hostname that receives inbound email-channel relay addresses (EMAIL_CHANNEL_INBOUND_DOMAIN). No default: an operator must provision and verify the domain before setting it."
  type        = string
  default     = null
}

variable "email_channel_webhook_secret" {
  description = "Signing secret the email provider uses to sign inbound webhook deliveries (EMAIL_CHANNEL_WEBHOOK_SECRET)."
  type        = string
  sensitive   = true
  default     = null
}

variable "email_channel_webhook_secret_previous" {
  description = "Optional previous webhook signing secret, accepted beside email_channel_webhook_secret while a rotation overlaps (EMAIL_CHANNEL_WEBHOOK_SECRET_PREVIOUS). Set it to the old value when rotating, and unset it once the provider's retries signed with the old value have passed."
  type        = string
  sensitive   = true
  default     = null

  validation {
    condition     = var.email_channel_webhook_secret_previous == null || var.email_channel_webhook_secret != null
    error_message = "email_channel_webhook_secret_previous needs email_channel_webhook_secret: the previous secret only overlaps a current one."
  }
}

variable "resend_channel_api_key" {
  description = "Optional Resend API key the email channel receives and sends channel mail with (RESEND_CHANNEL_API_KEY). Unset, the channel uses resend_mail_api_key, transactional auth mail's key."
  type        = string
  sensitive   = true
  default     = null
}

variable "lettermint_team_token" {
  description = "Lettermint team token (lm_team_..., Team API: reads messages, manages domains and inbound routes). Required with email_channel_provider = \"lettermint\" (LETTERMINT_TEAM_TOKEN)."
  type        = string
  sensitive   = true
  default     = null
}

variable "lettermint_project_id" {
  description = "Lettermint project id the team token's domain and route calls act on. Required with email_channel_provider = \"lettermint\" (LETTERMINT_PROJECT_ID)."
  type        = string
  default     = null
}

variable "metrics_auth_token" {
  description = "Optional bearer token required to read the Prometheus metrics endpoint when enabled."
  type        = string
  sensitive   = true
  default     = null

  validation {
    condition     = !var.metrics_enabled || var.metrics_auth_token != null
    error_message = "metrics_auth_token must be set when metrics_enabled is true."
  }
}

variable "posthog_api_key" {
  description = "Optional PostHog project token used by Enterprise observability sinks."
  type        = string
  sensitive   = true
  default     = null
}

variable "slack_oauth_client_id" {
  description = "Optional Slack app OAuth client ID for the Slack channel. Enables the backend Slack install flow when set."
  type        = string
  sensitive   = true
  default     = null
}

variable "slack_oauth_client_secret" {
  description = "Optional Slack app OAuth client secret for the Slack channel."
  type        = string
  sensitive   = true
  default     = null
}

variable "slack_signing_secret" {
  description = "Optional Slack app signing secret used to verify inbound Slack event requests."
  type        = string
  sensitive   = true
  default     = null
}

variable "google_login_client_id" {
  description = "Optional Google OAuth web client ID for Enterprise 'Sign in with Google'. The login page shows the Google button only when both client credentials are set."
  type        = string
  sensitive   = true
  default     = null
}

variable "google_login_client_secret" {
  description = "Optional Google OAuth web client secret for Enterprise 'Sign in with Google'."
  type        = string
  sensitive   = true
  default     = null
}

variable "stripe_secret_key" {
  description = "Optional Stripe secret API key for Enterprise billing. Billing stays unconfigured until both Stripe credentials are set."
  type        = string
  sensitive   = true
  default     = null
}

variable "stripe_webhook_secret" {
  description = "Optional Stripe webhook signing secret for Enterprise billing."
  type        = string
  sensitive   = true
  default     = null
}

# --- Backend env vars (non-secret) ---

variable "product_analytics_sinks" {
  description = "Comma-separated product analytics sink list passed to the backend runtime."
  type        = string
  default     = "audit"
}

variable "error_sinks" {
  description = "Comma-separated error sink list passed to the backend runtime."
  type        = string
  default     = "audit"
}

variable "posthog_host" {
  description = "Optional PostHog ingestion host used by Enterprise observability sinks."
  type        = string
  default     = null
}

variable "otel_logs_enabled" {
  description = "Whether backend Cloud Run services export structured logs to the OTLP logs endpoint."
  type        = bool
  default     = false
}

variable "otel_logs_endpoint" {
  description = "Optional OTLP HTTP logs endpoint. Defaults to <posthog_host>/i/v1/logs when logs are enabled for the PostHog sink."
  type        = string
  default     = null
}

variable "otel_logs_min_level" {
  description = "Minimum backend log level exported through OpenTelemetry logs."
  type        = string
  default     = "info"

  validation {
    condition     = contains(["trace", "debug", "info", "warn", "error", "fatal"], var.otel_logs_min_level)
    error_message = "otel_logs_min_level must be one of trace, debug, info, warn, error, or fatal."
  }
}

variable "openai_chat_model" {
  description = "OpenAI chat model name"
  type        = string
  default     = "gpt-5-mini"
}

variable "openai_rerank_model" {
  description = "OpenAI rerank model name"
  type        = string
  default     = "gpt-4.1-mini"
}

variable "openai_vector_model" {
  description = "OpenAI embedding model name"
  type        = string
  default     = "text-embedding-3-small"
}

variable "openai_data_residency" {
  description = "Endpoint the platform-held openai_api_key calls: global (default), us, or eu. Never applies to a workspace's own OpenAI key."
  type        = string
  default     = "global"

  validation {
    condition     = contains(["global", "us", "eu"], var.openai_data_residency)
    error_message = "openai_data_residency must be global, us, or eu."
  }
}

variable "azure_openai_endpoint" {
  description = "Azure OpenAI resource endpoint the platform-held openai_api_key (then an Azure key) calls instead of OpenAI's own host. Empty (default) keeps the key on OpenAI. Only takes effect when openai_data_residency is global; never applies to a workspace's own OpenAI key."
  type        = string
  default     = ""

  validation {
    # Mirrors the host suffixes and the path shape env.ts's AZURE_OPENAI_ENDPOINT schema accepts
    # (empty path, or exactly /openai/v1, each with an optional trailing slash). Terraform does
    # not normalize the value the way env.ts does, so a path this regex would otherwise accept
    # but env.ts would reject crash-loops the app at startup instead of failing a `plan`.
    condition     = var.azure_openai_endpoint == "" || can(regex("^https://[A-Za-z0-9.-]+\\.(openai\\.azure\\.com|services\\.ai\\.azure\\.com|cognitiveservices\\.azure\\.com)(|/|/openai/v1|/openai/v1/)$", var.azure_openai_endpoint))
    error_message = "azure_openai_endpoint must be empty, or an https URL whose host ends in openai.azure.com, services.ai.azure.com, or cognitiveservices.azure.com, with no path or exactly /openai/v1."
  }
}

variable "session_ttl_hours" {
  description = "Session TTL in hours"
  type        = number
  default     = 168
}

variable "staff_session_ttl_hours" {
  description = "Enterprise operator console staff session TTL in hours"
  type        = number
  default     = 8
}

variable "staff_google_workspace_domain" {
  description = "Google Workspace domain whose accounts sign in to the Enterprise operator console. Setting it turns password sign-in off, so register the console's callback on the Google login client first. Leave unset to keep password sign-in."
  type        = string
  default     = null
}

variable "ee_usage_admin_token" {
  description = "Bearer token for the Enterprise usage-limits admin API. Leave unset to disable it."
  type        = string
  default     = null
  sensitive   = true
}

variable "metrics_enabled" {
  description = "Whether to expose the Prometheus metrics endpoint on the backend service."
  type        = bool
  default     = false
}

variable "connector_public_base_url" {
  description = "Optional public base URL used by connector callbacks. Set this to the backend public URL or custom domain after the service exists."
  type        = string
  default     = null
}

variable "radioso_mcp_enabled" {
  description = "Whether Terraform should deploy the standalone public MCP Cloud Run service."
  type        = bool
  default     = false
}

variable "mcp_public_origin" {
  description = "Optional canonical HTTPS origin for the standalone MCP service. GitHub Actions discovers the Cloud Run URL after the service exists; set this only for a custom domain or a direct Terraform run."
  type        = string
  default     = null

  validation {
    condition = (
      var.mcp_public_origin == null ||
      can(regex("^https://[^/?#]+$", var.mcp_public_origin))
    )
    error_message = "mcp_public_origin must be an HTTPS origin without a path, query, fragment, or trailing slash."
  }
}

variable "operator_mcp_credential_epoch" {
  description = "Externally monotonic Operator MCP credential/key generation. Increase this explicitly during rotation or restore; every enabled replica must use the same value."
  type        = string
  default     = "1"

  validation {
    condition     = can(regex("^[1-9][0-9]*$", var.operator_mcp_credential_epoch))
    error_message = "operator_mcp_credential_epoch must be a canonical positive decimal integer."
  }
}

variable "frontend_backend_internal_url_override" {
  description = "Optional backend URL used by the frontend server-side proxy. Defaults to the backend service in this stack."
  type        = string
  default     = null

  validation {
    condition = (
      var.frontend_backend_internal_url_override == null ||
      can(regex("^https://", var.frontend_backend_internal_url_override))
    )
    error_message = "frontend_backend_internal_url_override must be an HTTPS URL when set."
  }
}

variable "app_base_url_override" {
  description = "Optional override for the main public Radioso app URL. Required for Enterprise so backend-generated auth links use a real frontend URL."
  type        = string
  default     = null

  validation {
    condition = (
      var.radioso_edition != "enterprise" ||
      (
        var.app_base_url_override != null &&
        length(trimspace(var.app_base_url_override)) > 0
      )
    )
    error_message = "app_base_url_override must be set when radioso_edition is enterprise."
  }
}

variable "cloud_regions" {
  description = "Regions the sign-in and signup pages offer, each a separate Radioso deployment with its own accounts and data: a label, that deployment's dashboard URL, and an optional two-letter flag code (eu and us have artwork). Give every region's stack the same list; the page marks the one it is served from. Empty (default) offers no region."
  type = list(object({
    label   = string
    app_url = string
    flag    = optional(string)
  }))
  default = []

  validation {
    condition = alltrue([
      for region in var.cloud_regions :
      length(trimspace(region.label)) > 0 &&
      can(regex("^https?://[^/?#@\\s]+/?$", region.app_url)) &&
      (region.flag == null || can(regex("^[a-z]{2}$", region.flag)))
    ])
    error_message = "Each cloud region needs a label, an app_url that is an http(s) origin such as https://app.example.com, and a flag that is unset or a lower-case two-letter code such as eu."
  }
}

variable "public_chat_base_url_override" {
  description = "Optional override for the public chat base URL. Defaults to app_base_url_override + /chat when that override is set."
  type        = string
  default     = null
}

variable "worker_tasks_service_url_override" {
  description = "Override for the document worker HTTPS endpoint used by Cloud Tasks. Supply a pre-routed stable endpoint during bootstrap; established workflows can use the discovered worker run.app URL. The crawler worker URL is discovered automatically and needs no override."
  type        = string
  default     = null
}

# --- Monitoring and alerting ---

variable "monitoring_enabled" {
  description = "Whether this stack creates Cloud Monitoring alert policies, the backend uptime check, and the application error log metric."
  type        = bool
  default     = false
}

variable "monitoring_notification_emails" {
  description = "Addresses that receive alert notifications. One Cloud Monitoring email channel is created per address."
  type        = list(string)
  default     = []
}

variable "monitoring_extra_notification_channel_ids" {
  description = "Full IDs of notification channels created outside Terraform, such as a Slack channel whose OAuth token should not live in state. Format: projects/<project>/notificationChannels/<id>."
  type        = list(string)
  default     = []
}

variable "monitoring_uptime_host" {
  description = "Hostname the backend uptime check probes. Defaults to this stack's own Cloud Run backend host, which isolates the alert to one region."
  type        = string
  default     = null
}

variable "monitoring_server_error_rate_threshold" {
  description = "Cloud Run 5xx responses per second, averaged over five minutes, that trigger the server-error alert."
  type        = number
  default     = 0.1
}

variable "monitoring_backend_latency_p95_ms" {
  description = "Backend p95 request latency in milliseconds that triggers the latency alert."
  type        = number
  default     = 5000
}

variable "monitoring_error_log_threshold" {
  description = "Error-level log lines from one service in five minutes that trigger the application error alert."
  type        = number
  default     = 10
}

variable "monitoring_cloudsql_memory_threshold" {
  description = "Cloud SQL memory utilization ratio that triggers the saturation alert."
  type        = number
  default     = 0.9

  validation {
    condition     = var.monitoring_cloudsql_memory_threshold > 0 && var.monitoring_cloudsql_memory_threshold <= 1
    error_message = "monitoring_cloudsql_memory_threshold is a utilization ratio between 0 and 1."
  }
}

variable "monitoring_cloudsql_cpu_threshold" {
  description = "Cloud SQL CPU utilization ratio that triggers the saturation alert."
  type        = number
  default     = 0.9

  validation {
    condition     = var.monitoring_cloudsql_cpu_threshold > 0 && var.monitoring_cloudsql_cpu_threshold <= 1
    error_message = "monitoring_cloudsql_cpu_threshold is a utilization ratio between 0 and 1."
  }
}

variable "monitoring_cloudsql_disk_threshold" {
  description = "Cloud SQL disk utilization ratio that triggers the saturation alert."
  type        = number
  default     = 0.85

  validation {
    condition     = var.monitoring_cloudsql_disk_threshold > 0 && var.monitoring_cloudsql_disk_threshold <= 1
    error_message = "monitoring_cloudsql_disk_threshold is a utilization ratio between 0 and 1."
  }
}

variable "monitoring_queue_depth_threshold" {
  description = "Cloud Tasks queue depth held for fifteen minutes that triggers the backlog alert."
  type        = number
  default     = 100
}

variable "monitoring_scheduler_failure_threshold" {
  description = "Error-level Cloud Scheduler execution logs in fifteen minutes that trigger the scheduler alert."
  type        = number
  default     = 0
}

variable "monitoring_voice_turn_limit_threshold" {
  description = "Voice turns on the backend service that hit the turn limit in fifteen minutes that trigger the voice turn health alert."
  type        = number
  default     = 5

  validation {
    condition     = var.monitoring_voice_turn_limit_threshold >= 1 && floor(var.monitoring_voice_turn_limit_threshold) == var.monitoring_voice_turn_limit_threshold
    error_message = "monitoring_voice_turn_limit_threshold must be a whole number of at least 1."
  }
}

variable "monitoring_voice_abandoned_turn_threshold" {
  description = "Voice turns on the backend service whose request the voice runtime closed before the outcome reached it, in fifteen minutes, that trigger the voice turn health alert."
  type        = number
  default     = 5

  validation {
    condition     = var.monitoring_voice_abandoned_turn_threshold >= 1 && floor(var.monitoring_voice_abandoned_turn_threshold) == var.monitoring_voice_abandoned_turn_threshold
    error_message = "monitoring_voice_abandoned_turn_threshold must be a whole number of at least 1."
  }
}

variable "monitoring_model_call_pressure_threshold" {
  description = "Attempts at conversation-turn model calls on the backend service that the provider rate-limited, refused for quota, or failed as unavailable, plus turn calls an instance shed at its concurrent call limit, in fifteen minutes, that trigger the model provider pressure alert."
  type        = number
  default     = 10

  validation {
    condition     = var.monitoring_model_call_pressure_threshold >= 1 && floor(var.monitoring_model_call_pressure_threshold) == var.monitoring_model_call_pressure_threshold
    error_message = "monitoring_model_call_pressure_threshold must be a whole number of at least 1."
  }
}

variable "container_health_probes_enabled" {
  description = "Whether the backend and MCP Cloud Run services probe their health routes for startup and liveness. Enabling this makes a revision that boots but cannot serve fail its rollout instead of receiving traffic."
  type        = bool
  default     = false
}

# --- Ops event feed ---

variable "ops_event_webhook_url" {
  description = "Destination for the ops event feed. Required when a sink list includes ops_webhook."
  type        = string
  default     = null
}

variable "ops_event_webhook_secret" {
  description = "Shared secret the ops event feed signs each delivery with. Required when a sink list includes ops_webhook."
  type        = string
  sensitive   = true
  default     = null
}

variable "ops_event_webhook_events" {
  description = "Comma-separated product analytics event names to forward. Every event is forwarded when unset."
  type        = string
  default     = null
}

variable "ops_event_webhook_min_error_severity" {
  description = "Lowest error severity the ops event feed forwards."
  type        = string
  default     = "error"

  validation {
    condition     = contains(["info", "warn", "error"], var.ops_event_webhook_min_error_severity)
    error_message = "ops_event_webhook_min_error_severity must be info, warn, or error."
  }
}

variable "ops_event_webhook_queue_limit" {
  description = "Bounded in-memory ops event queue depth before the oldest events are dropped."
  type        = number
  default     = 500

  validation {
    condition     = var.ops_event_webhook_queue_limit > 0 && floor(var.ops_event_webhook_queue_limit) == var.ops_event_webhook_queue_limit
    error_message = "ops_event_webhook_queue_limit must be a positive integer."
  }
}

# --- Public voice session start rate limits ---
# Default budgets (3 call starts per 10-minute window, per visitor session and per request
# source) assume one visitor per source. A shared NAT in front of many visitors, such as a
# trade-show booth, exhausts them for everyone behind it; these raise the stack's budget
# without touching the per-workspace cap.

variable "public_voice_session_start_rate_limit_max_attempts" {
  description = "Optional override for PUBLIC_VOICE_SESSION_START_RATE_LIMIT_MAX_ATTEMPTS: voice call starts allowed per visitor session and request source, per window. Leave unset to keep the app default (3)."
  type        = number
  default     = null

  validation {
    condition     = var.public_voice_session_start_rate_limit_max_attempts == null || (var.public_voice_session_start_rate_limit_max_attempts > 0 && floor(var.public_voice_session_start_rate_limit_max_attempts) == var.public_voice_session_start_rate_limit_max_attempts)
    error_message = "public_voice_session_start_rate_limit_max_attempts must be a positive integer when set."
  }
}

variable "public_voice_session_start_source_rate_limit_max_attempts" {
  description = "Optional override for PUBLIC_VOICE_SESSION_START_SOURCE_RATE_LIMIT_MAX_ATTEMPTS: voice call starts allowed per request source, across every public session it holds, per window. Leave unset to keep the app default (3)."
  type        = number
  default     = null

  validation {
    condition     = var.public_voice_session_start_source_rate_limit_max_attempts == null || (var.public_voice_session_start_source_rate_limit_max_attempts > 0 && floor(var.public_voice_session_start_source_rate_limit_max_attempts) == var.public_voice_session_start_source_rate_limit_max_attempts)
    error_message = "public_voice_session_start_source_rate_limit_max_attempts must be a positive integer when set."
  }
}
