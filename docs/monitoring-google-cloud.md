---
title: "Monitoring On Google Cloud"
description: "Terraform-managed Cloud Monitoring alerting for a Radioso deployment on Google Cloud: uptime check, alert policies, log-based error, voice turn, model provider pressure and staff sign-in metrics, and Cloud Run health probes."
last_updated: 2026-12-07
---

# Monitoring On Google Cloud

The Terraform under `infra/terraform/` deploys Radioso to Cloud Run with Cloud SQL, and it can build the alerting to go with it. This page is for that deployment. If you run Radioso anywhere else, [Monitoring And Alerts](monitoring-alerts.md) covers the portable path through Prometheus and the ops event feed.

What you get here that a metrics scrape can't give you: these signals come from Google Cloud rather than from Radioso, so they survive the process they watch. A backend that is hard down, a revision stuck in a crash loop, or a database that has stopped answering can't report on itself.

## Turn it on

Alerting is off until you set the flag and somewhere to send it:

```hcl
# infra/terraform/environments/live/terraform.tfvars
monitoring_enabled             = true
monitoring_notification_emails = ["ops@your-domain.example"]
```

Deploying through the repository's Terraform workflow instead of a local `terraform apply`? It reads the same two settings from the GitHub environment, as comma-separated strings:

```
MONITORING_ENABLED=true
MONITORING_NOTIFICATION_EMAILS=ops@your-domain.example,oncall@your-domain.example
```

Either way, Terraform creates one email notification channel per address, an uptime check, the log-based metrics, and the alert policies below. Every resource is named from the stack prefix (`radioso-live-…`), so two stacks sharing one project alert independently.

A `precondition` fails the plan if you enable alerting with no notification target, because alerting that applies cleanly and stays silent is worse than none.

### Sending alerts to Slack

Terraform creates email channels only. A Cloud Monitoring Slack channel stores an OAuth token that would end up in Terraform state, so create that one by hand and hand Terraform its ID:

1. In the Google Cloud console, go to **Monitoring → Alerting → Edit notification channels**.
2. Under **Slack**, click **Add new**, authorize the workspace, and pick the channel.
3. Copy the channel ID from **Manage notification channels**. It looks like `projects/radioso-494120/notificationChannels/1234567890123456789`.

```hcl
monitoring_extra_notification_channel_ids = [
  "projects/radioso-494120/notificationChannels/1234567890123456789",
]
```

Through the Terraform workflow, the same IDs go in `MONITORING_EXTRA_NOTIFICATION_CHANNEL_IDS`, comma-separated.

Every policy delivers to the union of the email channels and this list.

## What each alert watches

**Backend unreachable.** An uptime check hits `/health` on this stack's Cloud Run backend every 60 seconds from several probe locations, and the alert fires when more than one location fails — a single flaky prober shouldn't wake you. It probes the per-region Cloud Run host rather than a shared public hostname, so when one region is sick the alert names it. Set `monitoring_uptime_host` to watch the public hostname instead.

**Cloud Run 5xx rate.** Fires when any service in the stack — backend, MCP, frontend, or either worker — sustains more than `monitoring_server_error_rate_threshold` server errors per second over five minutes. The default of `0.1` is six errors a minute: low enough to catch a broken deploy, high enough to sleep through one unlucky request.

**Backend p95 latency.** Fires when p95 request latency stays above `monitoring_backend_latency_p95_ms` (default 5000) for five minutes. Slow turns matter more than they look — a chat request that crawls hits its statement timeout and dies, and the customer sees a dead conversation rather than an error.

**Application error logs.** A log-based metric counts error-level lines per service, and the alert fires above `monitoring_error_log_threshold` (default 10) in five minutes. This is the broad net: it catches anything that throws, whether or not it became a 5xx.

**Cloud SQL saturation.** Three conditions on one policy — memory, CPU, and disk above 90%, 90%, and 85%. A starved database returns no errors; it answers slowly enough that turns time out, so the symptom arrives as "the agent stopped replying" with empty error logs. If this fires steadily rather than in spikes, raise `db_tier`.

**Task queue backlog.** Fires when a Cloud Tasks queue holds more than `monitoring_queue_depth_threshold` tasks (default 100) for fifteen minutes. While a queue is stuck, documents stop being indexed and conversation actions stop being delivered, and neither produces a user-visible error.

**Scheduler job failures.** A log-based metric counts error-level Cloud Scheduler `AttemptFinished` execution logs. Those jobs are the recovery path for document processing, website crawls, and conversation-action delivery, so a quiet failure here surfaces later as a stalled queue.

**Voice turn health.** Two log-based metrics on the backend service feed one policy, and either condition opens it. Each counts the backend's one log line per voice turn by its structured fields, `event: "voice.turn"` with `turnLimitReached: true` or with `streamAbandoned: true`, so the count holds however the line's message is worded. The turn-limit condition fires when more than `monitoring_voice_turn_limit_threshold` (default 5) voice turns hit the turn limit in fifteen minutes: the caller waited out the limit and heard the fallback line, or kept waiting when the agent has none for the call's language. The abandoned condition fires when the voice runtime closed more than `monitoring_voice_abandoned_turn_threshold` (default 5) turns' requests before their outcome reached it in fifteen minutes, however the turn itself ended: a runtime that stops waiting at 20 seconds while the answer lands at 30 still counts. It also counts a caller who hangs up while the agent is thinking or speaking, so a few a day are normal; set the threshold for a burst, which is what a runtime timing out on slow answers looks like. A turn that hit the limit counts toward the first condition whatever became of it, so a turn whose request closed after the limit counts toward both.

Both thresholds count turns per window rather than a share of all voice turns, so a busy deployment wants a higher number than a quiet one; a true ratio would need a third log metric counting every voice turn. To see the turns behind an incident, search the backend's logs for `jsonPayload.event="voice.turn"` with `jsonPayload.turnLimitReached=true` or `jsonPayload.streamAbandoned=true`. Each line carries `agentId`, `vendor`, `conversationId`, `durationMs` and `result`, never what was said. The Quality page's Voice card shows the period's turn-limit turns out of all its voice turns; see [Call numbers on the Quality page](voice-channel.md#call-numbers-on-the-quality-page). The card has no row for closed requests: they show in the logs and this alert.

**Model provider pressure.** A log-based metric on the backend service counts its `event: "llm.call_pressure"` lines: one per attempt at a model call a conversation turn waits on that the provider rate-limited, refused for quota, or failed as unavailable (a call retried once after a rate limit can write two), and one per turn call an instance shed at `LLM_MAX_CONCURRENT_TURN_CALLS`. Best-effort work, such as the coverage shadow assessment, is counted by `radioso_llm_provider_pressure_total{lane="deferrable"}` and writes no line. The policy fires when more than `monitoring_model_call_pressure_threshold` (default 10) arrive in fifteen minutes. A provider that pushes back now and then stays under it; a saturated or out-of-credit provider crosses it within minutes, because turns then fail fast instead of retrying into it. Search the backend's logs for `jsonPayload.event="llm.call_pressure"` and read `jsonPayload.signal`: `provider_quota_exhausted` means the platform key has no credit left and every turn on it fails until someone adds some; `provider_rate_limited` and `provider_unavailable` mean the provider is saturated or down; `capacity_shed` means an instance reached its call limit, usually because provider latency rose. Each line carries `lane`, `provider`, `providerStatus`, `providerCode`, `retried` and `reason`, never a prompt or an answer.

**Operator console sign-in failures.** A log-based metric on the backend service counts the console's one log line per refused sign-in, `event: "staff_console.sign_in"` with `outcome: "failure"`. It counts every password refusal (`unknown_email`, `wrong_password`, `disabled`) and the Google refusals that take an account inside your Workspace to reach (`not_staff`, `disabled`, `subject_mismatch`). It leaves out the ones any Google account can produce, whichever domain it belongs to: `provider_error`, `invalid_state` and `oauth_exchange_failed` from the round trip itself, and `email_unverified` and `wrong_workspace`, which are checked before the account's domain is known to match. Every refusal still writes its log line and audit event. The policy fires above 20 in fifteen minutes, which a person mistyping a password stays well under and someone guessing at staff accounts does not. Search the backend's logs for `jsonPayload.event="staff_console.sign_in"`: `reason` says why each attempt failed, and `targetStaffId` names the account when the address matched one. Lines never carry the address.

**Operator console staff access changed.** This policy matches log entries directly and fires on every `event: "staff_console.privileged_change"` line in the stack's region: a staff identity created, its role or status changed, or the bootstrap command run. It watches Cloud Run jobs as well as the backend service, because the bootstrap command runs as a job. Unlike the other alerts, one match is enough; if nobody on your team made the change, disable the identity and rotate access. `eventType` says what changed, and `actorStaffId` and `targetStaffId` say who.

## Health probes

Cloud Run's default startup probe opens a TCP connection to the container port, and a process that boots, binds, then fails to serve satisfies it and starts taking traffic. Set `container_health_probes_enabled = true` and the backend and MCP services probe their health routes (`/health` and `/healthz`) instead, so a revision that can't serve fails its rollout.

This is a separate flag from `monitoring_enabled` because it changes deployment behavior rather than only observing it. Turn it on when you can watch the rollout.

## Confirm it works

Check that error logs are classified correctly, since that is what the log-based metric counts:

```bash
gcloud logging read \
  'resource.type="cloud_run_revision" AND severity>=ERROR' \
  --project radioso-494120 --limit 5 --freshness 1h
```

`live-eu` stores its entries in its own `europe-west1` bucket (`infra/terraform/foundation/logging.tf`), so read them with `--bucket radioso-live-eu-logs --location europe-west1 --view _AllLogs` added. The log-based metric counts entries whatever bucket stores them.

Entries with real stack traces mean the metric is counting. Nothing returned while you know errors are happening means the running revision predates the logger's severity mapping — redeploy the backend.

To sanity-check a threshold, open **Monitoring → Metrics Explorer**, chart the metric named in the policy, and look at a week of history.

## Common failure modes

**Alerts create but never fire.** Cloud Monitoring accepts a filter matching no time series. Chart the policy's metric in Metrics Explorer; an empty chart means the filter is wrong, not that the system is healthy. Check the Scheduler log-based metric first: it should count `cloud_scheduler_job` entries from `cloudscheduler.googleapis.com/executions` with `severity>=ERROR`.

**Two of every alert.** Both regional stacks are running with the same notification emails, which is intended: each stack watches itself. The stack name is in every alert's display name.

**Uptime check fails while the service is fine.** The check probes the public Cloud Run URL, so it needs `backend_public_invocation_enabled = true`. With public invocation off, the probers get a 403 and the alert measures IAM rather than health.

**No notifications despite a firing policy.** An email channel is unverified until someone clicks the link Google sends when it is created. Check **Monitoring → Alerting → Notification channels** for its state.

## Read next

- [Monitoring And Alerts](monitoring-alerts.md) — the signals themselves, and alerting on them without Google Cloud
- [Ops Event Feed](ops-event-feed.md) — push signups, completed conversations, and errors to Slack or an automation tool
