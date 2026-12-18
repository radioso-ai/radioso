import { z } from "zod";
import type { OpenAPIRegistry } from "@asteasolutions/zod-to-openapi";

import {
  STARTER_PACK_MAX_APPLY_ITEMS,
  STARTER_PACK_MAX_DIRECTIVES,
  starterPackAppliedDirectiveSchema,
  starterPackAppliedRoutineSchema,
  starterPackApplyRequestSchema,
  starterPackDraftRequestSchema,
  starterPackIdempotencyKeySchema,
  starterPackItemKeySchema,
  starterPackRoutineOrigins,
} from "../../../../modules/agentStarterPack/public.js";
import type { OpenApiSchemaCatalog } from "../openApiRegistry.js";

/**
 * The starter pack items reuse the directive and routine authoring schemas, so a suggestion is
 * documented as exactly what the directive and routine create endpoints accept. Must run after
 * `registerAgentSchemas`, which registers those. The apply request's own fields and limits come
 * from the runtime schema; only its items are swapped for the registered authoring components.
 */
export const registerAgentStarterPackSchemas = (registry: OpenAPIRegistry, schemas: OpenApiSchemaCatalog) => {
  const itemKey = starterPackItemKeySchema.openapi({ description: "Identifies the suggestion within one draft; send it back unchanged when applying." });
  const conflict = z.enum(["name_exists"]).nullable().openapi({
    description: "name_exists when the agent already has a directive or routine with this name. Applying a pack that includes it is refused with 409 starter_pack_name_conflict; nothing existing is ever overwritten.",
  });

  schemas.StarterPackDraftRequestSchema = registry.register("StarterPackDraftRequest", starterPackDraftRequestSchema.openapi({
    description: "The agent's purpose in plain language, in any language. The suggestions are written in the language it is detected to be in.",
  }));

  schemas.StarterPackDraftResponseSchema = registry.register("StarterPackDraftResponse", z.object({
    outputLanguage: z.string().nullable().openapi({ description: "The detected language label, such as German, or null when it could not be detected and the suggestions mirror the purpose's language." }),
    routineOrigin: z.enum(starterPackRoutineOrigins).openapi({
      description: "How the routine came to be. drafted: the model's first draft validates. repaired: the first draft did not validate and a second one, written with its validation diagnostics, does. fallback: neither validated, so the routine is the fixed message-taking routine, which collects a request and an email address and hands off to the team, with its text written in the suggestions' language.",
    }),
    items: z.array(z.union([
      z.object({
        itemKey,
        kind: z.literal("directive"),
        directive: schemas.AuthoredDirectiveCreateRequestSchema,
        conflict,
      }),
      z.object({
        itemKey,
        kind: z.literal("routine"),
        routine: schemas.RoutineDefinitionCreateRequestSchema,
        procedure: z.string().openapi({ description: "The plain-language procedure the routine definition was drafted from." }),
        validation: schemas.RoutineValidationResultSchema,
        conflict,
      }),
    ])).openapi({ description: `One to ${STARTER_PACK_MAX_DIRECTIVES} directives and exactly one routine. Nothing is saved.` }),
  }));

  schemas.StarterPackApplyRequestSchema = registry.register("StarterPackApplyRequest", z.object({
    ...starterPackApplyRequestSchema.shape,
    idempotencyKey: starterPackIdempotencyKeySchema.openapi({
      description: "Client-chosen key for this apply. Sending the same key with the same items returns the first result instead of creating anything again; the same key with different items is refused.",
    }),
    items: z.array(z.union([
      z.object({ itemKey, kind: z.literal("directive"), directive: schemas.AuthoredDirectiveCreateRequestSchema }).strict(),
      z.object({ itemKey, kind: z.literal("routine"), routine: schemas.RoutineDefinitionCreateRequestSchema }).strict(),
    ])).min(1).max(STARTER_PACK_MAX_APPLY_ITEMS).openapi({
      description: `Only the items the user selected, possibly edited: at most ${STARTER_PACK_MAX_DIRECTIVES} directives and one routine, with unique item keys and directive names. A draft's directive item sends its itemKey, kind, and directive; a draft's routine item sends its itemKey, kind, and routine, without procedure, validation, or conflict.`,
    }),
  }).strict());

  // Each created directive carries its coherence verdict: whether it can be followed together with
  // the agent's other directives, the built-ins, and the pack's earlier directives. It is advisory
  // and never blocks the apply; a verdict whose check could not run says so in its rationale. The
  // routine item carries its validation as the routine authoring endpoints report it.
  schemas.StarterPackApplyResponseSchema = registry.register("StarterPackApplyResponse", z.object({
    applyId: z.string(),
    items: z.array(z.union([
      starterPackAppliedDirectiveSchema,
      starterPackAppliedRoutineSchema.extend({ validation: schemas.RoutineValidationResultSchema }),
    ])),
    replayed: z.boolean().openapi({ description: "True when this request repeated an earlier one with the same key; nothing new was created." }),
  }).strict().openapi({
    description: "Created items with their ids. Each directive item includes its advisory coherence verdict; a conflict's directiveId names the directive it conflicts with, including one created by the same apply. The routine item includes its validation, as the routine create endpoint returns it: a routine that is not ok is saved, and publishing the agent's draft is refused until it is fixed or disabled.",
  }));
};
