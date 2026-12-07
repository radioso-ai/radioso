# Alerting that keeps working when Radioso does not.
#
# Every signal here comes from Google Cloud's own metrics and logs, so a hard-down
# backend, a crash-looping revision, or a database that has stopped answering still
# reaches an operator. Signals the application derives about itself (signups,
# completed conversations) travel through the product analytics sinks instead.
#
# `live` and `live-eu` are two regional stacks in one project. Every resource here is
# named from local.resource_name_prefix and every condition filters to this stack's own
# services, so the two stacks alert independently without colliding in project state.

locals {
  monitoring_enabled = var.monitoring_enabled && var.deploy_services

  # Derived from configuration rather than from the resources themselves. These lists feed
  # `count`, which Terraform must resolve during plan; reading a not-yet-created resource's
  # attributes here would make a first apply fail instead of creating the alerts.
  monitored_service_names = var.deploy_services ? compact([
    "${local.resource_name_prefix}-backend",
    var.radioso_mcp_enabled ? "${local.resource_name_prefix}-mcp" : null,
    "${local.resource_name_prefix}-frontend",
    "${local.resource_name_prefix}-worker",
    "${local.resource_name_prefix}-crawler-worker",
  ]) : []

  monitored_queue_names = var.deploy_services ? [
    var.worker_task_queue_name,
    var.worker_crawl_task_queue_name,
    var.action_dispatch_task_queue_name,
    var.background_job_task_queue_name,
  ] : []

  monitored_scheduler_job_names = var.deploy_services ? [
    "${local.resource_name_prefix}-document-worker-recovery",
    "${local.resource_name_prefix}-crawler-worker-recovery",
    "${local.resource_name_prefix}-action-dispatch-recovery",
    "${local.resource_name_prefix}-background-job-recovery",
    "${local.resource_name_prefix}-background-job-retention",
    "${local.resource_name_prefix}-copilot-retention",
    "${local.resource_name_prefix}-slack-inbound-event-retention",
    "${local.resource_name_prefix}-agent-bundle-import-cleanup",
    "${local.resource_name_prefix}-conversation-retention",
    "${local.resource_name_prefix}-voice-recording-erasure-recovery",
    "${local.resource_name_prefix}-identity-nonce-prune",
    "${local.resource_name_prefix}-workspace-event-delivery",
    "${local.resource_name_prefix}-website-recrawl",
  ] : []

  # Cloud Monitoring filters use one_of(); Cloud Logging filters use (a OR b). The two
  # query languages are not interchangeable, so each list is rendered for its consumer.
  monitoring_service_filter = join(",", [for name in local.monitored_service_names : "\"${name}\""])
  logging_service_filter    = join(" OR ", [for name in local.monitored_service_names : "\"${name}\""])
  monitoring_queue_filter   = join(",", [for name in local.monitored_queue_names : "\"${name}\""])
  logging_scheduler_filter = join(" OR ", [
    for name in local.monitored_scheduler_job_names : "\"${name}\""
  ])

  # coalesce() errors when every argument is null, which is the ordinary state before the
  # first apply creates the backend service. try() keeps that a null host — and so a
  # skipped uptime check — rather than a plan-time failure.
  backend_uptime_host = try(coalesce(
    var.monitoring_uptime_host,
    try(trimprefix(google_cloud_run_v2_service.backend[0].uri, "https://"), null),
  ), null)

  # Cloud SQL reports under `project:instance`, which is not the `project:region:instance`
  # connection name the rest of the stack uses.
  monitored_database_id = "${var.project_id}:${google_sql_database_instance.postgres.name}"

  # Alert policies address channels by ID. Email channels are created here. Slack channels
  # are not: that channel type stores an OAuth token Terraform would have to hold in state,
  # so create it once in the console and pass its ID through the extra-channels variable.
  notification_channel_ids = concat(
    [for channel in google_monitoring_notification_channel.email : channel.id],
    var.monitoring_extra_notification_channel_ids,
  )

  alert_documentation = "Radioso ${var.environment} (${var.region}). Runbook: docs/monitoring-alerts.md"

  # Fifteen minutes' worth. A person mistyping a password stays well under it; the per-source
  # sign-in limit still lets a patient guesser well over it.
  staff_sign_in_failure_threshold = 20
}

resource "google_monitoring_notification_channel" "email" {
  for_each = local.monitoring_enabled ? toset(var.monitoring_notification_emails) : toset([])

  display_name = "Radioso ${var.environment} ops (${each.value})"
  type         = "email"

  labels = {
    email_address = each.value
  }

  depends_on = [google_project_service.apis]
}

# --- Is the API answering at all ---

resource "google_monitoring_uptime_check_config" "backend" {
  count = local.monitoring_enabled ? 1 : 0

  display_name = "${local.resource_name_prefix}-backend-health"
  timeout      = "10s"
  period       = "60s"

  http_check {
    path         = "/health"
    port         = 443
    use_ssl      = true
    validate_ssl = true
  }

  monitored_resource {
    type = "uptime_url"
    labels = {
      project_id = var.project_id
      host       = local.backend_uptime_host
    }
  }

  depends_on = [google_project_service.apis]
}

resource "google_monitoring_alert_policy" "backend_unreachable" {
  count = local.monitoring_enabled ? 1 : 0

  display_name = "${local.resource_name_prefix} backend unreachable"
  combiner     = "OR"

  conditions {
    display_name = "Health check failing from more than one probe location"

    condition_threshold {
      filter = join(" AND ", [
        "metric.type=\"monitoring.googleapis.com/uptime_check/check_passed\"",
        "resource.type=\"uptime_url\"",
        "metric.label.\"check_id\"=\"${google_monitoring_uptime_check_config.backend[0].uptime_check_id}\"",
      ])
      comparison      = "COMPARISON_GT"
      threshold_value = 1
      duration        = "60s"

      aggregations {
        alignment_period     = "300s"
        per_series_aligner   = "ALIGN_NEXT_OLDER"
        cross_series_reducer = "REDUCE_COUNT_FALSE"
        group_by_fields      = ["resource.label.host"]
      }

      trigger {
        count = 1
      }
    }
  }

  notification_channels = local.notification_channel_ids
  depends_on            = [google_project_service.apis]
  documentation {
    content = "The backend stopped answering /health. Check Cloud Run revision health and Cloud SQL availability first. ${local.alert_documentation}"
  }
}

# --- Is it answering correctly ---

resource "google_monitoring_alert_policy" "cloud_run_server_errors" {
  count = local.monitoring_enabled && length(local.monitored_service_names) > 0 ? 1 : 0

  display_name = "${local.resource_name_prefix} Cloud Run 5xx rate"
  combiner     = "OR"

  conditions {
    display_name = "Sustained 5xx responses"

    condition_threshold {
      filter = join(" AND ", [
        "metric.type=\"run.googleapis.com/request_count\"",
        "resource.type=\"cloud_run_revision\"",
        "metric.label.\"response_code_class\"=\"5xx\"",
        "resource.label.\"service_name\"=one_of(${local.monitoring_service_filter})",
      ])
      comparison      = "COMPARISON_GT"
      threshold_value = var.monitoring_server_error_rate_threshold
      duration        = "300s"

      aggregations {
        alignment_period     = "300s"
        per_series_aligner   = "ALIGN_RATE"
        cross_series_reducer = "REDUCE_SUM"
        group_by_fields      = ["resource.label.service_name"]
      }
    }
  }

  notification_channels = local.notification_channel_ids
  depends_on            = [google_project_service.apis]
  documentation {
    content = "A Cloud Run service is returning 5xx responses above ${var.monitoring_server_error_rate_threshold}/s averaged over five minutes. ${local.alert_documentation}"
  }
}

resource "google_monitoring_alert_policy" "backend_latency" {
  count = local.monitoring_enabled && var.deploy_services ? 1 : 0

  display_name = "${local.resource_name_prefix} backend p95 latency"
  combiner     = "OR"

  conditions {
    display_name = "p95 request latency above threshold"

    condition_threshold {
      filter = join(" AND ", [
        "metric.type=\"run.googleapis.com/request_latencies\"",
        "resource.type=\"cloud_run_revision\"",
        "resource.label.\"service_name\"=\"${local.resource_name_prefix}-backend\"",
      ])
      comparison      = "COMPARISON_GT"
      threshold_value = var.monitoring_backend_latency_p95_ms
      duration        = "300s"

      aggregations {
        alignment_period     = "300s"
        per_series_aligner   = "ALIGN_PERCENTILE_95"
        cross_series_reducer = "REDUCE_MEAN"
        group_by_fields      = ["resource.label.service_name"]
      }
    }
  }

  notification_channels = local.notification_channel_ids
  depends_on            = [google_project_service.apis]
  documentation {
    content = "Backend p95 latency exceeded ${var.monitoring_backend_latency_p95_ms}ms for five minutes. Chat turns time out well before an operator notices them individually. ${local.alert_documentation}"
  }
}

# --- What the application itself is reporting ---

# The backend writes Pino JSON to stdout. Cloud Logging classifies a line by its
# `severity` field, which the backend logger sets from the numeric pino level; the
# `jsonPayload.level` clause keeps this metric accurate for revisions predating that.
resource "google_logging_metric" "application_errors" {
  count = local.monitoring_enabled && length(local.monitored_service_names) > 0 ? 1 : 0

  name = "${local.resource_name_prefix}-application-errors"
  filter = join(" AND ", [
    "resource.type=\"cloud_run_revision\"",
    "resource.labels.service_name=(${local.logging_service_filter})",
    "(severity>=ERROR OR jsonPayload.level>=50)",
  ])

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    unit        = "1"

    labels {
      key         = "service_name"
      value_type  = "STRING"
      description = "Cloud Run service that logged the error."
    }
  }

  label_extractors = {
    "service_name" = "EXTRACT(resource.labels.service_name)"
  }

  depends_on = [google_project_service.apis]
}

resource "google_monitoring_alert_policy" "application_error_rate" {
  count = local.monitoring_enabled && length(local.monitored_service_names) > 0 ? 1 : 0

  display_name = "${local.resource_name_prefix} application error logs"
  combiner     = "OR"

  conditions {
    display_name = "Error-level log volume above threshold"

    condition_threshold {
      filter = join(" AND ", [
        "metric.type=\"logging.googleapis.com/user/${google_logging_metric.application_errors[0].name}\"",
        "resource.type=\"cloud_run_revision\"",
      ])
      comparison      = "COMPARISON_GT"
      threshold_value = var.monitoring_error_log_threshold
      duration        = "0s"

      aggregations {
        alignment_period     = "300s"
        per_series_aligner   = "ALIGN_SUM"
        cross_series_reducer = "REDUCE_SUM"
        group_by_fields      = ["metric.label.service_name"]
      }
    }
  }

  notification_channels = local.notification_channel_ids
  depends_on            = [google_project_service.apis]
  documentation {
    content = "More than ${var.monitoring_error_log_threshold} error-level log lines in five minutes. Open Cloud Logging for the named service and read the stack traces. ${local.alert_documentation}"
  }
}

# --- Are calls answered in time ---

# The voice turn counters are process-local (/metrics, not exported to Cloud Monitoring), so these
# metrics count the backend's one log line per voice turn by its structured fields: its `event`
# (VOICE_TURN_LOG_EVENT in backend/src/modules/voiceChannel/domain.ts) with `turnLimitReached` for
# a turn that hit the turn limit, whatever became of it, or with `streamAbandoned` for one whose
# request the voice runtime closed before the outcome reached it, however the turn ended.
# backend/tests/unit/voice-channel-alert-log-events.test.ts holds the names in step, and rewording
# a line's message leaves the metrics counting.
resource "google_logging_metric" "voice_turn_limit" {
  count = local.monitoring_enabled && var.deploy_services ? 1 : 0

  name = "${local.resource_name_prefix}-voice-turn-limit"
  filter = join(" AND ", [
    "resource.type=\"cloud_run_revision\"",
    "resource.labels.service_name=\"${local.resource_name_prefix}-backend\"",
    "jsonPayload.event=\"voice.turn\" AND jsonPayload.turnLimitReached=true",
  ])

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    unit        = "1"
  }

  depends_on = [google_project_service.apis]
}

resource "google_logging_metric" "voice_turn_abandoned" {
  count = local.monitoring_enabled && var.deploy_services ? 1 : 0

  name = "${local.resource_name_prefix}-voice-turn-abandoned"
  filter = join(" AND ", [
    "resource.type=\"cloud_run_revision\"",
    "resource.labels.service_name=\"${local.resource_name_prefix}-backend\"",
    "jsonPayload.event=\"voice.turn\" AND jsonPayload.streamAbandoned=true",
  ])

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    unit        = "1"
  }

  depends_on = [google_project_service.apis]
}

resource "google_monitoring_alert_policy" "voice_turn_health" {
  count = local.monitoring_enabled && var.deploy_services ? 1 : 0

  display_name = "${local.resource_name_prefix} voice turn health"
  combiner     = "OR"

  dynamic "conditions" {
    for_each = {
      turn_limit = {
        display_name = "Voice turns hitting the turn limit"
        metric_name  = google_logging_metric.voice_turn_limit[0].name
        threshold    = var.monitoring_voice_turn_limit_threshold
      }
      abandoned = {
        display_name = "Voice requests closed before the outcome reached the runtime"
        metric_name  = google_logging_metric.voice_turn_abandoned[0].name
        threshold    = var.monitoring_voice_abandoned_turn_threshold
      }
    }

    content {
      display_name = conditions.value.display_name

      condition_threshold {
        filter = join(" AND ", [
          "metric.type=\"logging.googleapis.com/user/${conditions.value.metric_name}\"",
          "resource.type=\"cloud_run_revision\"",
        ])
        comparison      = "COMPARISON_GT"
        threshold_value = conditions.value.threshold
        duration        = "0s"

        aggregations {
          alignment_period     = "900s"
          per_series_aligner   = "ALIGN_SUM"
          cross_series_reducer = "REDUCE_SUM"
        }
      }
    }
  }

  notification_channels = local.notification_channel_ids
  depends_on            = [google_project_service.apis]
  documentation {
    content = "More than ${var.monitoring_voice_turn_limit_threshold} voice turns hit the turn limit, or the voice runtime closed more than ${var.monitoring_voice_abandoned_turn_threshold} turns' requests before their outcome reached it, in fifteen minutes; the incident names the condition. A turn at the limit spoke the fallback line (or kept the caller waiting without one). A closed request is a runtime that stopped waiting for the answer, or a caller who hung up mid-turn; one or two are normal, and a burst is a runtime timing out on slow answers. Search the backend's logs for jsonPayload.event=\"voice.turn\" with jsonPayload.turnLimitReached=true or jsonPayload.streamAbandoned=true: each line carries agentId, vendor, conversationId, durationMs and result, never what was said. ${local.alert_documentation}"
  }
}

# The model-call counters are process-local too, so this metric counts the backend's one log line
# per pressure event by its `event` (MODEL_CALL_PRESSURE_LOG_EVENT in
# backend/src/shared/infra/llm/modelCallGovernance.ts): an attempt at a model call a conversation
# turn waits on that the provider rate-limited, refused for quota, or failed as unavailable (a
# retried call writes a line per failed attempt), or a turn call this instance shed at its
# concurrent call limit. Best-effort work is counted by the process-local metrics only and writes
# no such line. backend/tests/unit/model-call-pressure-alert-log-event.test.ts holds the name in
# step.
resource "google_logging_metric" "model_call_pressure" {
  count = local.monitoring_enabled && var.deploy_services ? 1 : 0

  name = "${local.resource_name_prefix}-model-call-pressure"
  filter = join(" AND ", [
    "resource.type=\"cloud_run_revision\"",
    "resource.labels.service_name=\"${local.resource_name_prefix}-backend\"",
    "jsonPayload.event=\"llm.call_pressure\"",
  ])

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    unit        = "1"
  }

  depends_on = [google_project_service.apis]
}

resource "google_monitoring_alert_policy" "model_call_pressure" {
  count = local.monitoring_enabled && var.deploy_services ? 1 : 0

  display_name = "${local.resource_name_prefix} model provider pressure"
  combiner     = "OR"

  conditions {
    display_name = "Conversation turns' model call attempts rate-limited, out of quota, unavailable, or shed"

    condition_threshold {
      filter = join(" AND ", [
        "metric.type=\"logging.googleapis.com/user/${google_logging_metric.model_call_pressure[0].name}\"",
        "resource.type=\"cloud_run_revision\"",
      ])
      comparison      = "COMPARISON_GT"
      threshold_value = var.monitoring_model_call_pressure_threshold
      duration        = "0s"

      aggregations {
        alignment_period     = "900s"
        per_series_aligner   = "ALIGN_SUM"
        cross_series_reducer = "REDUCE_SUM"
      }
    }
  }

  notification_channels = local.notification_channel_ids
  depends_on            = [google_project_service.apis]
  documentation {
    content = "More than ${var.monitoring_model_call_pressure_threshold} conversation-turn model call attempts met provider pushback, or turn calls were shed by an API instance, in fifteen minutes. Search the backend's logs for jsonPayload.event=\"llm.call_pressure\": jsonPayload.signal says which. provider_quota_exhausted means the platform key has no credit left and every turn on it fails until someone adds some. provider_rate_limited or provider_unavailable means the provider is saturated or down; turns fail fast instead of retrying into it. capacity_shed means an instance reached LLM_MAX_CONCURRENT_TURN_CALLS, usually because provider latency rose. Each line carries lane, provider, providerStatus, providerCode, retried and reason, never prompts or answers. ${local.alert_documentation}"
  }
}

# --- Can it still reach its own state ---

# The operator console writes one log line per sign-in attempt and one per change to who holds
# staff access. EE's staffSecurityEvents.ts names both events, and its test holds these filters in
# step with them. Lines carry staff ids and reasons, never addresses.
resource "google_logging_metric" "staff_sign_in_failures" {
  count = local.monitoring_enabled ? 1 : 0

  name = "${local.resource_name_prefix}-staff-sign-in-failures"
  filter = join(" AND ", [
    "resource.type=\"cloud_run_revision\"",
    "resource.labels.service_name=\"${local.resource_name_prefix}-backend\"",
    "jsonPayload.event=\"staff_console.sign_in\" AND jsonPayload.outcome=\"failure\"",
    # Any Google account, inside the Workspace or not, can produce these: the round trip's own
    # failures, and the two checks made before the domain is known to match.
    "NOT jsonPayload.reason=(\"provider_error\" OR \"invalid_state\" OR \"oauth_exchange_failed\" OR \"email_unverified\" OR \"wrong_workspace\")",
  ])

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    unit        = "1"
  }

  depends_on = [google_project_service.apis]
}

resource "google_monitoring_alert_policy" "staff_sign_in_failures" {
  count = local.monitoring_enabled ? 1 : 0

  display_name = "${local.resource_name_prefix} operator console sign-in failures"
  combiner     = "OR"

  conditions {
    display_name = "Refused staff sign-ins above threshold"

    condition_threshold {
      filter = join(" AND ", [
        "metric.type=\"logging.googleapis.com/user/${google_logging_metric.staff_sign_in_failures[0].name}\"",
        "resource.type=\"cloud_run_revision\"",
      ])
      comparison      = "COMPARISON_GT"
      threshold_value = local.staff_sign_in_failure_threshold
      duration        = "0s"

      aggregations {
        alignment_period     = "900s"
        per_series_aligner   = "ALIGN_SUM"
        cross_series_reducer = "REDUCE_SUM"
      }
    }
  }

  notification_channels = local.notification_channel_ids
  depends_on            = [google_project_service.apis]
  documentation {
    content = "More than ${local.staff_sign_in_failure_threshold} operator console sign-ins were refused in fifteen minutes. Someone may be guessing at staff accounts. Search the backend's logs for jsonPayload.event=\"staff_console.sign_in\": reason says why each attempt failed and targetStaffId names the account when the address matched one. ${local.alert_documentation}"
  }
}

# Fires on every match rather than on a rate, because even one unexpected change to staff access
# matters. The bootstrap command runs as a Cloud Run job, so this also watches this stack's region
# for job logs; the service filter alone would miss the most powerful change there is.
resource "google_monitoring_alert_policy" "staff_privileged_change" {
  count = local.monitoring_enabled ? 1 : 0

  display_name = "${local.resource_name_prefix} operator console staff access changed"
  combiner     = "OR"

  conditions {
    display_name = "Staff created, changed, or bootstrapped"

    condition_matched_log {
      filter = join(" AND ", [
        "jsonPayload.event=\"staff_console.privileged_change\"",
        "resource.labels.location=\"${var.region}\"",
        "(resource.type=\"cloud_run_job\" OR (resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"${local.resource_name_prefix}-backend\"))",
      ])
    }
  }

  alert_strategy {
    auto_close = "1800s"

    notification_rate_limit {
      period = "300s"
    }
  }

  notification_channels = local.notification_channel_ids
  depends_on            = [google_project_service.apis]
  documentation {
    content = "A staff identity was created, changed role or status, or went through the bootstrap command. If nobody on the team did this, treat it as a compromise: disable the identity and rotate access. Search the logs for jsonPayload.event=\"staff_console.privileged_change\": eventType says what changed, and targetStaffId and actorStaffId say who. ${local.alert_documentation}"
  }
}

resource "google_monitoring_alert_policy" "cloudsql_saturation" {
  count = local.monitoring_enabled ? 1 : 0

  display_name = "${local.resource_name_prefix} Cloud SQL saturation"
  combiner     = "OR"

  dynamic "conditions" {
    for_each = {
      memory = {
        metric      = "cloudsql.googleapis.com/database/memory/utilization"
        threshold   = var.monitoring_cloudsql_memory_threshold
        description = "memory"
      }
      cpu = {
        metric      = "cloudsql.googleapis.com/database/cpu/utilization"
        threshold   = var.monitoring_cloudsql_cpu_threshold
        description = "CPU"
      }
      disk = {
        metric      = "cloudsql.googleapis.com/database/disk/utilization"
        threshold   = var.monitoring_cloudsql_disk_threshold
        description = "disk"
      }
    }

    content {
      display_name = "Cloud SQL ${conditions.value.description} utilization high"

      condition_threshold {
        filter = join(" AND ", [
          "metric.type=\"${conditions.value.metric}\"",
          "resource.type=\"cloudsql_database\"",
          "resource.label.\"database_id\"=\"${local.monitored_database_id}\"",
        ])
        comparison      = "COMPARISON_GT"
        threshold_value = conditions.value.threshold
        duration        = "300s"

        aggregations {
          alignment_period   = "300s"
          per_series_aligner = "ALIGN_MEAN"
        }
      }
    }
  }

  # Enabling alerting with nowhere to deliver it is a configuration mistake that would
  # otherwise apply cleanly and stay silent. One policy carries the check for all of them.
  lifecycle {
    precondition {
      condition     = length(local.notification_channel_ids) > 0
      error_message = "monitoring_enabled requires at least one notification target: set monitoring_notification_emails or monitoring_extra_notification_channel_ids."
    }
  }

  notification_channels = local.notification_channel_ids
  depends_on            = [google_project_service.apis]
  documentation {
    content = "The Cloud SQL instance backing this stack is saturated. A starved instance answers slowly enough that chat turns hit their statement timeout and die without an application-level error. Raise db_tier if this is sustained rather than spiky. ${local.alert_documentation}"
  }
}

# --- Are the queues draining ---

resource "google_monitoring_alert_policy" "task_queue_backlog" {
  count = local.monitoring_enabled && length(local.monitored_queue_names) > 0 ? 1 : 0

  display_name = "${local.resource_name_prefix} task queue backlog"
  combiner     = "OR"

  conditions {
    display_name = "Queue depth stuck above threshold"

    condition_threshold {
      filter = join(" AND ", [
        "metric.type=\"cloudtasks.googleapis.com/queue/depth\"",
        "resource.type=\"cloud_tasks_queue\"",
        "resource.label.\"queue_id\"=one_of(${local.monitoring_queue_filter})",
      ])
      comparison      = "COMPARISON_GT"
      threshold_value = var.monitoring_queue_depth_threshold
      duration        = "900s"

      aggregations {
        alignment_period     = "300s"
        per_series_aligner   = "ALIGN_MAX"
        cross_series_reducer = "REDUCE_MAX"
        group_by_fields      = ["resource.label.queue_id"]
      }
    }
  }

  notification_channels = local.notification_channel_ids
  depends_on            = [google_project_service.apis]
  documentation {
    content = "A Cloud Tasks queue has held more than ${var.monitoring_queue_depth_threshold} tasks for fifteen minutes. Documents stop being indexed and conversation actions stop being delivered while this is true, with no user-visible error. ${local.alert_documentation}"
  }
}

resource "google_logging_metric" "scheduler_job_failures" {
  count = local.monitoring_enabled && length(local.monitored_scheduler_job_names) > 0 ? 1 : 0

  name = "${local.resource_name_prefix}-scheduler-job-failures"
  filter = join(" AND ", [
    "resource.type=\"cloud_scheduler_job\"",
    "resource.labels.job_id=(${local.logging_scheduler_filter})",
    "resource.labels.location=\"${var.region}\"",
    "logName=\"projects/${var.project_id}/logs/cloudscheduler.googleapis.com%2Fexecutions\"",
    "jsonPayload.\"@type\"=\"type.googleapis.com/google.cloud.scheduler.logging.AttemptFinished\"",
    "severity>=ERROR",
  ])

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    unit        = "1"

    labels {
      key         = "job_id"
      value_type  = "STRING"
      description = "Cloud Scheduler job that logged a failed execution attempt."
    }
  }

  label_extractors = {
    "job_id" = "EXTRACT(resource.labels.job_id)"
  }

  depends_on = [google_project_service.apis]
}

resource "google_monitoring_alert_policy" "scheduler_job_failures" {
  count = local.monitoring_enabled && length(local.monitored_scheduler_job_names) > 0 ? 1 : 0

  display_name = "${local.resource_name_prefix} scheduler job failures"
  combiner     = "OR"

  conditions {
    display_name = "Scheduled job execution attempts logging errors"

    condition_threshold {
      filter = join(" AND ", [
        "metric.type=\"logging.googleapis.com/user/${google_logging_metric.scheduler_job_failures[0].name}\"",
        "resource.type=\"cloud_scheduler_job\"",
      ])
      comparison      = "COMPARISON_GT"
      threshold_value = var.monitoring_scheduler_failure_threshold
      duration        = "0s"

      aggregations {
        alignment_period     = "900s"
        per_series_aligner   = "ALIGN_SUM"
        cross_series_reducer = "REDUCE_SUM"
        group_by_fields      = ["metric.label.job_id"]
      }
    }
  }

  notification_channels = local.notification_channel_ids
  depends_on            = [google_project_service.apis]
  documentation {
    content = "A Cloud Scheduler job is failing. These jobs are the recovery path for document processing, website crawls, and conversation-action delivery, so a silent failure here shows up later as a stalled queue. ${local.alert_documentation}"
  }
}
