import { PLAN_CATALOG } from "@radioso/plan-catalog";
import type { AccountAdministratorContact, NoticeEmailContent } from "../radiosoModuleTypes.js";
import type { TopUpPackKind } from "./topUpPacks.js";

/**
 * Pure branded billing-notice builders, mirroring `usageLimits/alerts/alertContent.ts`'s split
 * from its dispatcher: this file only assembles `{ subject, content }`; `billingWebhookHandler.ts`
 * resolves recipients and sends. English-only copy, matching every other transactional template
 * (`backend/src/modules/mail/templates/`) -- these are account-admin notices the platform sends,
 * not agent output, so the multilingual rule for conversational copy does not apply.
 */

interface BillingEmail {
  subject: string;
  content: NoticeEmailContent;
}

const usageCta = (accountId: string, appBaseUrl: string | null): NoticeEmailContent["cta"] =>
  appBaseUrl ? { href: `${appBaseUrl}/account/${accountId}/account?tab=usage`, label: "View usage and billing" } : undefined;

export const buildPlanChangedEmail = (input: {
  accountId: string;
  planName: string;
  monthlyConversations: number;
  appBaseUrl: string | null;
}): BillingEmail => {
  const cta = usageCta(input.accountId, input.appBaseUrl);
  return {
    subject: `Your plan is now ${input.planName}`,
    content: {
      preheader: `Your plan is now ${input.planName}.`,
      heading: `Your plan is now ${input.planName}`,
      paragraphs: [`Your plan is now ${input.planName}: ${input.monthlyConversations} conversations a month.`],
      ...(cta ? { cta } : {}),
    },
  };
};

export const buildSubscriptionEndedEmail = (input: {
  accountId: string;
  planName: string;
  monthlyConversations: number;
  appBaseUrl: string | null;
}): BillingEmail => {
  const cta = usageCta(input.accountId, input.appBaseUrl);
  return {
    subject: "Your subscription ended",
    content: {
      preheader: "Your subscription ended.",
      heading: "Your subscription ended",
      paragraphs: [
        `Your subscription ended. You're on ${input.planName}: ${input.monthlyConversations} conversations a month.`,
      ],
      ...(cta ? { cta } : {}),
    },
  };
};

export const buildPaymentFailedEmail = (input: { accountId: string; appBaseUrl: string | null }): BillingEmail => {
  const cta = usageCta(input.accountId, input.appBaseUrl);
  return {
    subject: "Your Radioso payment didn't go through",
    content: {
      preheader: "We couldn't process your latest payment.",
      heading: "Your payment didn't go through",
      paragraphs: ["We couldn't process your latest payment.", "Update your billing details to keep agents answering."],
      ...(cta ? { cta } : {}),
    },
  };
};

export const buildAutoTopUpFailedEmail = (input: {
  accountId: string;
  appBaseUrl: string | null;
  pack: TopUpPackKind;
}): BillingEmail => {
  const cta = usageCta(input.accountId, input.appBaseUrl);
  const voice = input.pack === "voice_minutes";
  const packName = voice
    ? `${PLAN_CATALOG.voiceMinutes.packMinutes}-minute voice pack`
    : `${PLAN_CATALOG.topUp.conversations}-conversation top-up pack`;
  const feature = voice ? "voice auto top-up" : "auto top-up";
  return {
    subject: voice ? "Voice auto top-up is off" : "Auto top-up is off",
    content: {
      preheader: `Your payment for a ${voice ? "voice pack" : "top-up pack"} didn't go through.`,
      heading: `${voice ? "Voice auto top-up" : "Auto top-up"} is off — your payment didn't go through`,
      paragraphs: [
        `We couldn't charge your payment method for a ${packName}, so we turned ${feature} off.`,
        `Update your payment method under Manage billing, then turn ${feature} back on.`,
      ],
      ...(cta ? { cta } : {}),
    },
  };
};

/** Once per run-out of the prepaid voice balance on Radioso's voice account. */
export const buildVoiceMinutesRanOutEmail = (input: { accountId: string; appBaseUrl: string | null }): BillingEmail => {
  const cta = usageCta(input.accountId, input.appBaseUrl);
  return {
    subject: "Voice minutes ran out",
    content: {
      preheader: "Calls on Radioso's voice account are paused.",
      heading: "Your voice minutes ran out",
      paragraphs: [
        "Calls on Radioso's voice account stop until the balance holds a minute again. Calls on your own voice vendor key keep running.",
        "Buy voice minutes under Plan & usage, or turn on voice auto top-up.",
      ],
      ...(cta ? { cta } : {}),
    },
  };
};

/** Active owners and admins -- the only recipients of a billing notice. Not the Stripe
 *  customer's billing email: that address can outlive its owner's membership, and a billing or
 *  usage notice must never reach someone who no longer has access to the account. */
export const resolveBillingNoticeRecipients = (administrators: readonly AccountAdministratorContact[]): string[] =>
  administrators.map((admin) => admin.email);
