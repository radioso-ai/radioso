import { hasConfiguredContactDestination, readNotifyContactDelivery } from "../../../agents/public.js";
import type { AgentContactRequestDelivery, AgentContactWebhook } from "../../../agents/public.js";
import type { ActionFailureOutcome } from "../../../../db/repositories/actionRequestRepository.js";
import type { ContactDeliveryRoute } from "../../../../shared/domain/contactDeliveryRoute.js";
import type { ConversationSkill, ConversationSkillSet } from "../../../../shared/domain/conversationSkills.js";
import { ActionDispatchSkippedError, type ActionDispatchOutcome } from "../../../../shared/domain/actionDispatchOutcome.js";
import type { ErrorReporter } from "../../../../shared/errors/errorReporter.js";
import {
  boundedVisitorText,
  CONTACT_MESSAGE_MAX_LENGTH,
  CONTACT_NAME_MAX_LENGTH,
  REPLY_TO_MAX_LENGTH,
  deliverNotification,
  planNotificationEmail,
  validVisitorReplyTo,
  webhookHost,
  type NotificationAdministratorFallbackPort,
  type NotificationDeliveryAdmissionPort,
  type NotificationDeliveryRecorderPort,
  type NotificationRecipientPolicyPort,
} from "../../../operatorNotifications/public.js";
import type { ActionHandler, ActionHandlerContext } from "./actionDispatcher.js";
import {
  createSignedWebhookHeaders,
  FetchWebhookHttpClient,
  type WebhookHttpClient,
} from "./webhookDelivery.js";

/**
 * Narrow mail port this handler needs — a host adapts its real mail transport to it.
 * Kept local so the handler depends on what it uses, not the app-wide transport type.
 */
export interface ContactNotificationMailer {
  send(message: {
    to: string;
    kind: "contact_notification" | "operator_notice";
    replyTo?: string | null;
    subject: string;
    text: string;
    idempotencyKey?: string | null;
    listUnsubscribeUrl?: string | null;
    // The result is deliberately unconstrained: this handler needs the send to happen and
    // does not read what the transport reports back.
  }): Promise<unknown>;
}

interface ContactDeliveryTarget {
  emails: string[];
  webhook: AgentContactWebhook | null;
  /** The agent the destination was resolved for, when the request had one. */
  agentId?: string | null;
}

export interface RoutedContactDeliveryTarget extends ContactDeliveryTarget {
  via: ContactDeliveryRoute;
  /** The emails are the workspace owner's because the chosen route lists no recipients of its own. */
  recipientsFromWorkspaceOwner: boolean;
}

/** The part of a request that decides where it goes; no field of its delivery takes part. */
export type ContactRouteRequest = Pick<ActionHandlerContext, "workspaceId" | "conversationId" | "skillName">;

/**
 * Resolves where a workspace's contact notifications go. Injected because the
 * destination is host/product policy (workspace owner, configured inboxes, webhook),
 * not something this generic handler should hard-code.
 */
interface ContactRecipientResolver {
  resolve(context: ActionHandlerContext): Promise<ContactDeliveryTarget>;
}

/** A {@link ContactRecipientResolver} that also says which rule picked the destination. */
export interface RoutedContactRecipientResolver extends ContactRecipientResolver {
  resolve(context: ActionHandlerContext): Promise<RoutedContactDeliveryTarget>;
}

/** The last-resort recipient when no route configures one; only the workspace is known. */
interface ContactOwnerFallback {
  resolve(context: Pick<ActionHandlerContext, "workspaceId">): Promise<ContactDeliveryTarget>;
}

interface ContactConversationLookup {
  findByIdAndWorkspaceId(conversationId: string, workspaceId: string): Promise<{ agentId: string | null } | null>;
}

interface ContactAgentLookup {
  findByIdAndWorkspaceId(agentId: string, workspaceId: string): Promise<{
    contactRequestDelivery: AgentContactRequestDelivery;
  } | null>;
}

type ContactNotifySkill = Pick<ConversationSkill, "kind" | "enabled" | "invocationMode" | "config">;

interface ContactNotifySkillLookup {
  findByName(workspaceId: string, agentId: string, skillName: string): Promise<ContactNotifySkill | null>;
}

/** The skills of the release a stored conversation is pinned to (`ConversationSkills.forConversation`). */
interface ContactConversationSkills {
  forConversation(input: { workspaceId: string; agentId: string; conversationId: string }): Promise<ConversationSkillSet>;
}

type ContactSkillNamed = (skillName: string) => Promise<ContactNotifySkill | null>;

export type ContactWebhookHttpClient = WebhookHttpClient;

/** Narrow lookups the workspace-owner resolver needs (a `WorkspaceRepository` satisfies it). */
interface ContactWorkspaceLookup {
  findById(workspaceId: string): Promise<{ accountId: string } | null>;
}
/** Narrow lookup for an account's active members (an `AccountMembershipRepository` satisfies it). */
interface ContactMembershipLookup {
  listActiveByAccount(accountId: string): Promise<{ role: string; email: string }[]>;
}

/**
 * The default generic recipient: the workspace owner's email (falling back to an admin).
 * A sensible destination with no extra configuration — a host that wants a dedicated
 * contact inbox registers its own {@link ContactRecipientResolver} instead.
 */
export class WorkspaceOwnerContactRecipientResolver implements ContactRecipientResolver, ContactOwnerFallback {
  constructor(
    private readonly workspaces: ContactWorkspaceLookup,
    private readonly members: ContactMembershipLookup,
  ) {}

  async resolve(context: Pick<ActionHandlerContext, "workspaceId">): Promise<ContactDeliveryTarget> {
    if (!context.workspaceId) {
      return { emails: [], webhook: null };
    }
    const workspace = await this.workspaces.findById(context.workspaceId);
    if (!workspace) {
      return { emails: [], webhook: null };
    }
    const active = await this.members.listActiveByAccount(workspace.accountId);
    const owner = active.find((member) => member.role === "owner")
      ?? active.find((member) => member.role === "admin");
    return { emails: owner?.email ? [owner.email] : [], webhook: null };
  }
}

export class ConfiguredContactDeliveryResolver implements RoutedContactRecipientResolver {
  constructor(
    private readonly conversations: ContactConversationLookup,
    private readonly agents: ContactAgentLookup,
    private readonly fallback: ContactOwnerFallback,
    private readonly notifySkills?: ContactNotifySkillLookup,
    /** A queued request routes through the skills of its conversation's release, not the live rows. */
    private readonly conversationSkills?: ContactConversationSkills,
  ) {}

  /**
   * Where a queued request goes: its conversation's agent decides, through the skills of the release
   * the conversation is pinned to, so a skill edit since that release is not what delivers it.
   */
  async resolve(context: ContactRouteRequest): Promise<RoutedContactDeliveryTarget> {
    if (!context.workspaceId || !context.conversationId) {
      return this.workspaceOwnerTarget(context.workspaceId);
    }
    const conversation = await this.conversations.findByIdAndWorkspaceId(context.conversationId, context.workspaceId);
    if (!conversation?.agentId) {
      return this.workspaceOwnerTarget(context.workspaceId);
    }
    const agentId = conversation.agentId;
    const releaseSkills = await this.conversationSkills?.forConversation({
      workspaceId: context.workspaceId,
      agentId,
      conversationId: context.conversationId,
    });
    const skillNamed: ContactSkillNamed = releaseSkills
      ? async (skillName) => releaseSkills.find((skill) => skill.skillName === skillName) ?? null
      : this.liveSkillNamed(context.workspaceId, agentId);
    return { ...await this.routeForAgent({ workspaceId: context.workspaceId, agentId, skillName: context.skillName }, skillNamed), agentId };
  }

  /**
   * Where a request from this agent goes, optionally routed through a named notify skill, read from
   * the agent's current skills: the dashboard calls it to show an operator where a notice will be
   * sent before anything is. A queued request takes the same precedence over its release's skills.
   */
  async resolveForAgent(input: {
    workspaceId: string;
    agentId: string;
    skillName: string | null;
  }): Promise<RoutedContactDeliveryTarget> {
    return { ...await this.routeForAgent(input, this.liveSkillNamed(input.workspaceId, input.agentId)), agentId: input.agentId };
  }

  private liveSkillNamed(workspaceId: string, agentId: string): ContactSkillNamed {
    return async (skillName) => await this.notifySkills?.findByName(workspaceId, agentId, skillName) ?? null;
  }

  private async routeForAgent(input: {
    workspaceId: string;
    agentId: string;
    skillName: string | null;
  }, skillNamed: ContactSkillNamed): Promise<RoutedContactDeliveryTarget> {
    // The skill a request names (an outbox row's skill_name, or the notify skill an ending's notice
    // names) wins over the `contact_human` lookup below: two notify skills on one agent must be
    // able to deliver to different recipients, not collide on one shared config.
    //
    // Any enabled notify skill delivers, whatever its invocation mode: `contact.send` rows name the
    // skill that fired them, and an ending's notice was checked against the routine-named catalog
    // when it was published. A named skill that is gone or turned off falls through to the
    // lookups below instead of short-circuiting to no recipient. `contact_human` is one well-known
    // skill an operator turns off deliberately, expecting contact requests to stop, so it
    // short-circuits only a request that names no skill; a named skill going away is more likely a
    // rename or an authoring change, and a request routed through it must still reach somebody.
    if (input.skillName) {
      const namedSkill = await skillNamed(input.skillName);
      const delivery = namedSkill?.kind === "notify" && namedSkill.enabled ? readNotifyContactDelivery(namedSkill.config) : null;
      if (delivery) {
        return this.resolveConfiguredDelivery(delivery, "named_skill", input.workspaceId);
      }
    }

    const notifySkill = await skillNamed("contact_human");
    if (notifySkill?.kind === "notify" && !notifySkill.enabled && !input.skillName) {
      return { emails: [], webhook: null, via: "contact_human_off", recipientsFromWorkspaceOwner: false };
    }
    const contactHumanDelivery = notifySkill?.kind === "notify" && notifySkill.enabled
      ? readNotifyContactDelivery(notifySkill.config)
      : null;
    if (contactHumanDelivery) {
      return this.resolveConfiguredDelivery(contactHumanDelivery, "contact_human", input.workspaceId);
    }
    const agent = await this.agents.findByIdAndWorkspaceId(input.agentId, input.workspaceId);
    if (!agent || !hasConfiguredContactDestination(agent.contactRequestDelivery)) {
      return this.workspaceOwnerTarget(input.workspaceId);
    }
    return this.resolveConfiguredDelivery(agent.contactRequestDelivery, "agent_setting", input.workspaceId);
  }

  /** Configured recipients win; empty recipients fall back to the owner while keeping the configured webhook. */
  private async resolveConfiguredDelivery(
    delivery: AgentContactRequestDelivery,
    via: ContactDeliveryRoute,
    workspaceId: string,
  ): Promise<RoutedContactDeliveryTarget> {
    if (delivery.recipientEmails.length > 0) {
      return { emails: delivery.recipientEmails, webhook: delivery.webhook, via, recipientsFromWorkspaceOwner: false };
    }
    const owner = await this.fallback.resolve({ workspaceId });
    return { emails: owner.emails, webhook: delivery.webhook, via, recipientsFromWorkspaceOwner: owner.emails.length > 0 };
  }

  private async workspaceOwnerTarget(workspaceId: string | null): Promise<RoutedContactDeliveryTarget> {
    const owner = await this.fallback.resolve({ workspaceId });
    if (owner.emails.length === 0 && !owner.webhook) {
      return { emails: [], webhook: null, via: "none", recipientsFromWorkspaceOwner: false };
    }
    return { ...owner, via: "workspace_owner", recipientsFromWorkspaceOwner: owner.emails.length > 0 };
  }
}


export class FetchContactWebhookHttpClient extends FetchWebhookHttpClient {}

/**
 * A caught delivery failure's HTTP status, if the error's own message (see
 * `BackgroundJobFailureContext.cause`, extracted by `actionDispatchJob.ts`'s `causeMessage`) ends
 * in one — `ResendEmailDeliveryError` and the webhook client's own errors both format theirs this
 * way. Structural, not content-based: it never echoes the surrounding text, only a 3-digit code.
 */
const trailingStatusCode = (message: string): number | undefined => {
  const match = /\b([1-5]\d{2})\D*$/u.exec(message);
  return match ? Number(match[1]) : undefined;
};

/** A bounded, non-free-text classification of a caught delivery failure — see the
 * {@link ContactSendActionHandler.recordFailureOutcome} doc comment for why the
 * raw caught error text must not reach {@link ErrorReporter}. */
class ContactSendDeliveryFailureError extends Error {
  constructor(statusCode: number | undefined) {
    super(statusCode ? `contact.send delivery failed with status ${statusCode}` : "contact.send delivery failed");
    this.name = "ContactSendDeliveryFailure";
  }
}

/**
 * The reference action handler for `contact.send`: emails a gathered contact request
 * (collected by the chat-only contact routine) to the workspace's resolved recipient.
 * Generic and self-contained — it reads the routine's variables off the payload and
 * sends through an injected mailer; it knows nothing about routines or the engine.
 *
 * Dispatch supplies the outbox idempotency key and the mail transport forwards it to
 * providers that support send de-duplication. With no recipient or webhook configured it settles
 * as skipped (a missing destination is not a failure to retry). It resolves `partial` when some
 * configured destination was left out by design, such as an address that has not confirmed, and
 * when the request went to the workspace's administrators because no configured address could take it.
 */
export class ContactSendActionHandler implements ActionHandler {
  constructor(
    private readonly mailer: ContactNotificationMailer,
    private readonly recipients: ContactRecipientResolver,
    private readonly logger: { warn(payload: Record<string, unknown>, message: string): void } | undefined,
    private readonly webhookClient: ContactWebhookHttpClient | undefined,
    // Terminal (retry-budget-exhausted) failures are alertable — see recordFailureOutcome.
    private readonly errorReporter: ErrorReporter | undefined,
    private readonly admission: NotificationDeliveryAdmissionPort | undefined,
    private readonly recipientPolicy: Pick<NotificationRecipientPolicyPort, "prepareDelivery">,
    private readonly recorder?: NotificationDeliveryRecorderPort,
    private readonly administratorFallback?: NotificationAdministratorFallbackPort,
  ) {}

  async handle(input: { payload: Record<string, unknown>; context: ActionHandlerContext }): Promise<ActionDispatchOutcome> {
    const target = await this.recipients.resolve(input.context);
    if (target.emails.length === 0 && !target.webhook) {
      this.logger?.warn(
        { workspaceId: input.context.workspaceId, conversationId: input.context.conversationId },
        "contact.send: no recipient configured for workspace; skipping",
      );
      throw new ActionDispatchSkippedError("contact_destination_not_configured");
    }
    if (!input.context.workspaceId) {
      throw new ActionDispatchSkippedError("contact_destination_not_configured");
    }

    const baseIdempotencyKey = input.context.idempotencyKey ?? input.context.requestId;
    const email = boundedVisitorText(input.payload.email, REPLY_TO_MAX_LENGTH);
    const replyTo = validVisitorReplyTo(input.payload.email);
    const message = boundedVisitorText(input.payload.message, CONTACT_MESSAGE_MAX_LENGTH) ?? "";
    const name = boundedVisitorText(input.payload.name, CONTACT_NAME_MAX_LENGTH);

    const lines = [
      name ? `Name: ${name}` : null,
      email ? `Email: ${email}` : null,
      "",
      message,
    ].filter((line): line is string => line !== null);
    const plan = await planNotificationEmail({
      recipientPolicy: this.recipientPolicy,
      admission: this.admission,
      administratorFallback: this.administratorFallback,
      webhookConfigured: target.webhook !== null,
      onPreparationFailure: (error) => this.logger?.warn(
        { workspaceId: input.context.workspaceId, errorName: error instanceof Error ? error.name : "unknown" },
        "contact.send: recipient state unavailable; email skipped, webhook still posted",
      ),
      request: {
        requestId: input.context.requestId,
        workspaceId: input.context.workspaceId,
        accountId: input.context.accountId,
        conversationId: input.context.conversationId,
        agentId: target.agentId ?? null,
        emails: target.emails,
        idempotencyKey: baseIdempotencyKey,
      },
    });
    const webhook = target.webhook;
    const outcome = await deliverNotification({
      plan,
      subject: {
        workspaceId: input.context.workspaceId,
        agentId: target.agentId ?? null,
        conversationId: input.context.conversationId,
        requestId: input.context.requestId,
        kind: "contact_request",
      },
      recorder: this.recorder,
      logger: this.logger,
      message: { subject: "New contact request", text: lines.join("\n"), idempotencyKey: baseIdempotencyKey },
      sendEmail: (email) => this.mailer.send({ ...email, kind: "contact_notification", replyTo }),
      webhook: webhook ? {
        host: webhookHost(webhook.url),
        post: () => this.postWebhook({
          webhook,
          payload: {
            name,
            email,
            message,
            workspaceId: input.context.workspaceId,
            conversationId: input.context.conversationId,
            requestId: input.context.requestId,
          },
          idempotencyKey: `${baseIdempotencyKey}:webhook`,
        }),
      } : null,
    });
    if (outcome.disposition === "skipped") {
      throw new ActionDispatchSkippedError(outcome.reason);
    }
    return outcome.disposition === "partial"
      ? { disposition: "partial", reason: outcome.reason }
      : { disposition: "dispatched" };
  }

  private async postWebhook(input: {
    webhook: AgentContactWebhook;
    payload: Record<string, unknown>;
    idempotencyKey: string;
  }): Promise<void> {
    if (!this.webhookClient) {
      throw new Error("Contact webhook delivery is not configured");
    }
    const rawBody = JSON.stringify(input.payload);
    await this.webhookClient.post({
      url: input.webhook.url,
      rawBody,
      headers: createSignedWebhookHeaders({ rawBody, secret: input.webhook.url, idempotencyKey: input.idempotencyKey }),
    });
  }

  /**
   * Only a terminal (`failed`, retry budget exhausted) outcome is alertable — a
   * `retry` is expected, transient behavior the dispatcher already handles. Before
   * this, a permanently failed contact.send produced no log and no error report (the
   * gap that let the outbox drain outage go unnoticed for two months); this closes
   * it without logging the visitor's email, name, or message.
   *
   * `input.error` is `actionDispatchJob.ts`'s extraction of the background-job runtime's `cause`
   * (see `BackgroundJobFailureContext`) — this handler's own bounded messages today, but it
   * flows from an injected {@link ContactNotificationMailer} / {@link ContactWebhookHttpClient},
   * so a host-supplied transport could echo a provider response body, a reply-to address, or a
   * webhook URL with a token in its query string. The error reporter is an external sink, so that
   * raw text must never reach it — only a bounded classification (a status code, when the text
   * ends in one) does. The outbox's own `last_error` column never holds this text either: the
   * runtime writes only the error's class there.
   */
  async recordFailureOutcome(input: {
    payload: Record<string, unknown>;
    context: ActionHandlerContext;
    outcome: Exclude<ActionFailureOutcome, "superseded">;
    error: string;
  }): Promise<void> {
    if (input.outcome !== "failed") {
      return;
    }
    this.logger?.warn(
      {
        workspaceId: input.context.workspaceId,
        conversationId: input.context.conversationId,
        requestId: input.context.requestId,
        attempt: input.context.attempt,
      },
      "contact.send delivery permanently failed after exhausting retries",
    );
    try {
      await this.errorReporter?.report({
        errorType: "action.contact_send.delivery_failed",
        error: new ContactSendDeliveryFailureError(trailingStatusCode(input.error)),
        severity: "error",
        metadata: {
          workspaceId: input.context.workspaceId ?? undefined,
          conversationId: input.context.conversationId ?? undefined,
          requestId: input.context.requestId,
        },
      });
    } catch {
      // The warn log above is already the durable trail; a reporting-sink outage
      // must not surface as a second failure on top of the delivery failure itself.
    }
  }
}
