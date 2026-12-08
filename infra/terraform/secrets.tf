locals {
  posthog_api_key_configured            = nonsensitive(try(length(trimspace(var.posthog_api_key)) > 0, false))
  slack_oauth_client_id_configured      = nonsensitive(try(length(trimspace(var.slack_oauth_client_id)) > 0, false))
  slack_oauth_client_secret_configured  = nonsensitive(try(length(trimspace(var.slack_oauth_client_secret)) > 0, false))
  slack_signing_secret_configured       = nonsensitive(try(length(trimspace(var.slack_signing_secret)) > 0, false))
  google_login_client_id_configured     = nonsensitive(try(length(trimspace(var.google_login_client_id)) > 0, false))
  google_login_client_secret_configured = nonsensitive(try(length(trimspace(var.google_login_client_secret)) > 0, false))
  stripe_secret_key_configured          = nonsensitive(try(length(trimspace(var.stripe_secret_key)) > 0, false))
  stripe_webhook_secret_configured      = nonsensitive(try(length(trimspace(var.stripe_webhook_secret)) > 0, false))
  ee_usage_admin_token_configured       = nonsensitive(try(length(trimspace(var.ee_usage_admin_token)) > 0, false))
  ops_event_webhook_secret_configured   = nonsensitive(try(length(trimspace(var.ops_event_webhook_secret)) > 0, false))
  elevenlabs_api_key_configured         = nonsensitive(try(length(trimspace(var.elevenlabs_api_key)) > 0, false))

  secret_values = merge(
    {
      "database-url"                 = "postgres://${google_sql_user.radioso.name}:${random_password.db_password.result}@${google_sql_database_instance.postgres.private_ip_address}:5432/${google_sql_database.radioso.name}"
      "database-password"            = random_password.db_password.result
      "worker-task-auth-token"       = random_password.worker_task_auth_token.result
      "openai-api-key"               = var.openai_api_key
      "session-cookie-secret"        = var.session_cookie_secret
      "workspace-token-secret"       = var.workspace_token_secret
      "public-chat-session-secret"   = var.public_chat_session_secret
      "connector-encryption-key"     = var.connector_encryption_key
      "radioso-mcp-signing-secret"   = random_password.radioso_mcp_signing_secret.result
      "operator-mcp-internal-secret" = random_password.operator_mcp_internal_secret.result
      "edge-proof-secret"            = random_password.edge_proof_secret.result
    },
    var.resend_mail_api_key != null ? {
      "resend-mail-api-key" = var.resend_mail_api_key
    } : {},
    local.elevenlabs_api_key_configured ? {
      "elevenlabs-api-key" = var.elevenlabs_api_key
    } : {},
    var.resend_channel_api_key != null ? {
      "resend-channel-api-key" = var.resend_channel_api_key
    } : {},
    var.lettermint_project_token != null ? {
      "lettermint-project-token" = var.lettermint_project_token
    } : {},
    var.lettermint_team_token != null ? {
      "lettermint-team-token" = var.lettermint_team_token
    } : {},
    var.email_channel_webhook_secret != null ? {
      "email-channel-webhook-secret" = var.email_channel_webhook_secret
    } : {},
    var.email_channel_webhook_secret_previous != null ? {
      "email-channel-webhook-secret-previous" = var.email_channel_webhook_secret_previous
    } : {},
    nonsensitive(var.metrics_auth_token) == null ? {} : {
      "metrics-auth-token" = var.metrics_auth_token
    },
    local.posthog_api_key_configured ? {
      "posthog-api-key" = var.posthog_api_key
    } : {},
    local.slack_oauth_client_id_configured ? {
      "slack-oauth-client-id" = var.slack_oauth_client_id
    } : {},
    local.slack_oauth_client_secret_configured ? {
      "slack-oauth-client-secret" = var.slack_oauth_client_secret
    } : {},
    local.slack_signing_secret_configured ? {
      "slack-signing-secret" = var.slack_signing_secret
    } : {},
    local.google_login_client_id_configured ? {
      "google-login-client-id" = var.google_login_client_id
    } : {},
    local.google_login_client_secret_configured ? {
      "google-login-client-secret" = var.google_login_client_secret
    } : {},
    local.stripe_secret_key_configured ? {
      "stripe-secret-key" = var.stripe_secret_key
    } : {},
    local.stripe_webhook_secret_configured ? {
      "stripe-webhook-secret" = var.stripe_webhook_secret
    } : {},
    local.ee_usage_admin_token_configured ? {
      "ee-usage-admin-token" = var.ee_usage_admin_token
    } : {},
    local.ops_event_webhook_secret_configured ? {
      "ops-event-webhook-secret" = var.ops_event_webhook_secret
    } : {},
  )

  secret_names = nonsensitive(toset(keys(merge(
    {
      "database-url"                 = true
      "database-password"            = true
      "worker-task-auth-token"       = true
      "openai-api-key"               = true
      "session-cookie-secret"        = true
      "workspace-token-secret"       = true
      "public-chat-session-secret"   = true
      "connector-encryption-key"     = true
      "radioso-mcp-signing-secret"   = true
      "operator-mcp-internal-secret" = true
      "edge-proof-secret"            = true
    },
    var.resend_mail_api_key != null ? {
      "resend-mail-api-key" = true
    } : {},
    local.elevenlabs_api_key_configured ? {
      "elevenlabs-api-key" = true
    } : {},
    var.resend_channel_api_key != null ? {
      "resend-channel-api-key" = true
    } : {},
    var.lettermint_project_token != null ? {
      "lettermint-project-token" = true
    } : {},
    var.lettermint_team_token != null ? {
      "lettermint-team-token" = true
    } : {},
    var.email_channel_webhook_secret != null ? {
      "email-channel-webhook-secret" = true
    } : {},
    var.email_channel_webhook_secret_previous != null ? {
      "email-channel-webhook-secret-previous" = true
    } : {},
    nonsensitive(var.metrics_auth_token) == null ? {} : {
      "metrics-auth-token" = true
    },
    local.posthog_api_key_configured ? {
      "posthog-api-key" = true
    } : {},
    local.slack_oauth_client_id_configured ? {
      "slack-oauth-client-id" = true
    } : {},
    local.slack_oauth_client_secret_configured ? {
      "slack-oauth-client-secret" = true
    } : {},
    local.slack_signing_secret_configured ? {
      "slack-signing-secret" = true
    } : {},
    local.google_login_client_id_configured ? {
      "google-login-client-id" = true
    } : {},
    local.google_login_client_secret_configured ? {
      "google-login-client-secret" = true
    } : {},
    local.stripe_secret_key_configured ? {
      "stripe-secret-key" = true
    } : {},
    local.stripe_webhook_secret_configured ? {
      "stripe-webhook-secret" = true
    } : {},
    local.ee_usage_admin_token_configured ? {
      "ee-usage-admin-token" = true
    } : {},
    local.ops_event_webhook_secret_configured ? {
      "ops-event-webhook-secret" = true
    } : {},
  ))))
}

resource "google_secret_manager_secret" "secrets" {
  for_each  = local.secret_names
  secret_id = "${local.resource_name_prefix}-${each.key}"

  replication {
    dynamic "auto" {
      for_each = length(var.secret_replication_locations) == 0 ? [true] : []
      content {}
    }

    dynamic "user_managed" {
      for_each = length(var.secret_replication_locations) == 0 ? [] : [true]
      content {
        dynamic "replicas" {
          for_each = var.secret_replication_locations
          content {
            location = replicas.value
          }
        }
      }
    }
  }

  depends_on = [google_project_service.apis]
}

resource "google_secret_manager_secret_version" "secrets" {
  for_each    = local.secret_names
  secret      = google_secret_manager_secret.secrets[each.key].id
  secret_data = local.secret_values[each.key]
}

# Grant Cloud Run backend service account access to all secrets
resource "google_secret_manager_secret_iam_member" "backend_access" {
  for_each  = local.secret_names
  secret_id = google_secret_manager_secret.secrets[each.key].secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${data.google_service_account.backend.email}"
}

# Workers read every secret but the usage-limits admin token: only the backend serves that API,
# and workers handle crawled pages and uploaded files.
resource "google_secret_manager_secret_iam_member" "worker_access" {
  for_each  = setsubtract(local.secret_names, ["ee-usage-admin-token"])
  secret_id = google_secret_manager_secret.secrets[each.key].secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${data.google_service_account.worker.email}"
}

# Frontend mounts no other secrets today; grant only the one it needs to sign
# visitor request facts for the backend.
resource "google_secret_manager_secret_iam_member" "frontend_edge_proof_secret_access" {
  secret_id = google_secret_manager_secret.secrets["edge-proof-secret"].secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${data.google_service_account.frontend.email}"
}
