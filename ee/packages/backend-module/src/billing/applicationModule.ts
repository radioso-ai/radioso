import { STRIPE_PLAN_METADATA_KEY } from "@radioso/plan-catalog";

import type { ApplicationModule, PeriodicTaskContext, UsageLimitDatabasePort } from "../radiosoModuleTypes.js";
import type { VoiceBalanceLowListener } from "../usageLimits/voiceBalance.js";

import { createPlansRoutes } from "./plansRoutes.js";
import { EnterpriseManagedModelPolicy } from "../managedModels/managedModelPolicy.js";
import { EnterpriseVoicePlatformPolicy } from "../platformVoice/voicePlatformPolicy.js";
import { EnterpriseUsageLimitService } from "../usageLimits/usageLimitService.js";
import { billingMigrator } from "./billingMigrator.js";
import { createBillingRoutes, type BillingConfig } from "./billingRoutes.js";
import { AutoTopUpDispatcher } from "./autoTopUpDispatcher.js";
import { StripeSdkGateway } from "./stripeSdkGateway.js";
import { createBillingSweep } from "./billingSweep.js";
import { topUpPackSales } from "./topUpPacks.js";
import { VoiceRunOutNotifier } from "./voiceRunOutNotifier.js";
import { voiceMinuteTopUpsOnLowBalance } from "./voiceMinuteTopUps.js";

// 60s: the same sweep-latency ceiling the usage-alert dispatcher uses -- auto top-up reacts to
// a usage level that the alert sweep already reports on the same cadence, so there is no reason
// for this sweep to run any tighter or looser.
const AUTO_TOP_UP_SWEEP_INTERVAL_MS = 60_000;

/**
 * Reads Stripe config from the environment, the way `googleLogin/applicationModule.ts` reads its
 * OAuth config. Missing `STRIPE_SECRET_KEY` or `STRIPE_WEBHOOK_SECRET` means billing is
 * unconfigured -- self-hosted installs never set these -- and `createBillingRoutes` degrades
 * `/me` to `{configured:false}` and 503s checkout/portal/webhook instead of throwing at boot.
 */
export const resolveBillingConfig = (processEnv: NodeJS.ProcessEnv = process.env): BillingConfig => {
  const secretKey = processEnv.STRIPE_SECRET_KEY?.trim() || null;
  const webhookSecret = processEnv.STRIPE_WEBHOOK_SECRET?.trim() || null;
  const metadataKey = processEnv.STRIPE_PLAN_METADATA_KEY?.trim() || STRIPE_PLAN_METADATA_KEY;
  return { configured: Boolean(secretKey && webhookSecret), secretKey, webhookSecret, metadataKey };
};

/** What voice auto top-up needs from the runtime that records a call's seconds. */
interface VoiceMinuteTopUpContext {
  database: UsageLimitDatabasePort;
  audit: PeriodicTaskContext["audit"];
  logger: { warn(entry: unknown, message?: string): void };
}

/**
 * The billing module, plus what the usage-limit module asks of it: the voice auto top-up a call's
 * debit sets off (the usage-limit policy records the seconds, so the backend module hands it this
 * listener rather than billing reaching into the policy), and whether an account's plan buys voice
 * minutes here, for Ray's usage read.
 */
interface BillingApplicationModule extends ApplicationModule {
  voiceMinuteTopUps(context: VoiceMinuteTopUpContext): VoiceBalanceLowListener;
  sellsVoiceMinutes(planId: string): boolean;
}

export const createBillingApplicationModule = (): BillingApplicationModule => {
  const config = resolveBillingConfig();
  // Shared between the route mount and the auto-top-up sweep below -- one Stripe client per
  // process, not one per consumer. `undefined` when billing is unconfigured (self-hosted
  // installs without Stripe); both consumers degrade accordingly (routes 503, the sweep no-ops).
  const gateway =
    config.configured && config.secretKey && config.webhookSecret
      ? new StripeSdkGateway({ secretKey: config.secretKey, webhookSecret: config.webhookSecret })
      : undefined;
  // What this stack sells: voice-minute packs only where its voice runtimes run calls on Radioso's
  // own account, the calls those minutes pay for. The host says which at registration, before it
  // builds any policy or tool that asks; until then nothing of the kind is on sale.
  let sales = topUpPackSales({ offered: false });

  return {
    id: "radioso-enterprise-billing",
    name: "Radioso Enterprise Billing",
    voiceMinuteTopUps: (context) => voiceMinuteTopUpsOnLowBalance({ ...context, gateway }, sales),
    sellsVoiceMinutes: (planId) => sales.sells(planId, "voice_minutes"),
    register(context) {
      sales = topUpPackSales(context.voicePlatform);
      context.registerRouteMount({
        path: "/api/v1/plans",
        createRouter: () => createPlansRoutes(sales),
      });
      // The plan decides which models a managed workspace runs; the usage-limit service already
      // knows which plan an account is on, so the policy reads through it rather than re-deriving.
      context.registerManagedModelPolicy?.(({ database }) =>
        new EnterpriseManagedModelPolicy(new EnterpriseUsageLimitService(database)));
      // Voice calls on Radioso's own vendor account follow the plan, what this stack sells, and the
      // prepaid voice balance, read the same way.
      context.registerVoicePlatformPolicy?.(({ database }) =>
        new EnterpriseVoicePlatformPolicy(new EnterpriseUsageLimitService(database), sales));

      context.registerDatabaseMigrator(billingMigrator);
      context.registerRouteMount({
        path: "/api/v1/ee/billing",
        createRouter: (dependencies) => createBillingRoutes(dependencies, config, sales, { gateway }),
      });

      // Opt-in auto top-up's sweep, 60s tick, for each pack this stack sells, then, where it sells
      // voice minutes, the ran-out notice; one step throwing leaves the others to run that tick.
      // Runs only where `registerPeriodicTask` is wired -- the worker runtime's poll loop locally,
      // and the Cloud Scheduler-driven worker task route in production -- never the API or
      // migrator. The top-ups no-op when `gateway` is undefined; the notice still runs.
      context.registerPeriodicTask?.({
        id: "ee-billing-auto-top-up",
        intervalMs: AUTO_TOP_UP_SWEEP_INTERVAL_MS,
        create: (taskContext) => createBillingSweep({
          sales,
          autoTopUp: (pack) => new AutoTopUpDispatcher({
            database: taskContext.database,
            pack,
            gateway,
            audit: taskContext.audit,
            logger: taskContext.logger,
          }),
          voiceRunOuts: () => new VoiceRunOutNotifier(taskContext),
          logger: taskContext.logger,
        }),
      });
    },
  };
};
