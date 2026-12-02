import { createAudiencePulseRoutes, createAudiencePulseShareRoutes } from "../../../modules/audiencePulse/composition.js";
import type { AudiencePulseShareService } from "../../../modules/audiencePulse/composition.js";
import { createPublicAudiencePulseShareRoutes } from "../../http/routes/publicAudiencePulseShareRoutes.js";
import { buildAudiencePulseShareService } from "../../server/builders/audiencePulseShare.js";
import type { AppDependencies } from "../../server/types.js";
import type { ApplicationModule } from "../applicationModule.js";

/**
 * Default assembly owns the route mounts; the Pulse service is composed once with the app
 * dependencies, and the share service once per dependency set for both its operator and public
 * routers.
 */
export const createAudiencePulseApplicationModule = (): ApplicationModule => ({
  id: "radioso-audience-pulse",
  name: "Audience Pulse",
  register(context) {
    const shareServices = new WeakMap<AppDependencies, AudiencePulseShareService>();
    const shareServiceFor = (dependencies: AppDependencies): AudiencePulseShareService => {
      const existing = shareServices.get(dependencies);
      if (existing) return existing;
      const created = buildAudiencePulseShareService({
        kysely: dependencies.connectorDb.kysely,
        audiencePulse: dependencies.audiencePulseService,
        agentRepository: dependencies.agentRepository,
        llmCapabilityResolver: dependencies.llmCapabilityResolver,
        usageEventRecorder: dependencies.usageEventRecorder,
        auditService: dependencies.auditService,
        telemetryService: dependencies.telemetryService,
        logger: dependencies.logger,
        abuseControlService: dependencies.abuseControlService,
      });
      shareServices.set(dependencies, created);
      return created;
    };

    context.registerRouteMount({
      path: "/api/v1/quality/audience-pulse",
      createRouter: (dependencies) => createAudiencePulseRoutes(dependencies, dependencies.audiencePulseService),
    });
    context.registerRouteMount({
      path: "/api/v1/quality/audience-pulse/shares",
      createRouter: (dependencies) => createAudiencePulseShareRoutes(dependencies, shareServiceFor(dependencies)),
    });
    context.registerRouteMount({
      path: "/api/v1/public/audience-pulse-shares",
      createRouter: (dependencies) => createPublicAudiencePulseShareRoutes(dependencies, shareServiceFor(dependencies)),
    });
  },
});
