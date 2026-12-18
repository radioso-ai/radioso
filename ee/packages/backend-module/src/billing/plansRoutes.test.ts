import express from "express";
import request from "supertest";
import { describe, expect, it } from "vitest";

import { PLAN_CATALOG } from "@radioso/plan-catalog";

import { createPlansRoutes } from "./plansRoutes.js";
import { topUpPackSales } from "./topUpPacks.js";

/** `offered`: whether the stack runs voice calls on Radioso's own account, so sells voice minutes. */
const createApp = (offered = true) => {
  const app = express();
  app.use("/api/v1/plans", createPlansRoutes(topUpPackSales({ offered })));
  return app;
};

describe("GET /api/v1/plans", () => {
  it("advertises no voice-minute pack, and no plan selling one, on a stack that runs no voice call on Radioso's account", async () => {
    const response = await request(createApp(false))
      .get("/api/v1/plans")
      .expect(200);

    expect(response.body).not.toHaveProperty("voiceMinutes");
    expect((response.body.plans as Array<{ voiceMinutes: boolean }>).every((plan) => plan.voiceMinutes === false)).toBe(true);
    expect(response.body.topUp).toEqual(PLAN_CATALOG.topUp);
  });

  it("returns the plan catalog with no auth header", async () => {
    const response = await request(createApp())
      .get("/api/v1/plans")
      .expect(200);

    expect(response.body).toEqual(PLAN_CATALOG);
  });

  // The route is public and CDN-cacheable, so a field added to the catalog is published by
  // default. Pinning the keys turns that into a decision: staff-only numbers such as model list
  // prices and the spend flag belong in MODEL_SPEND_ESTIMATE, which this route never serves.
  it("publishes exactly the public catalog fields, at the top level and on every plan", async () => {
    const response = await request(createApp())
      .get("/api/v1/plans")
      .expect(200);

    expect(Object.keys(response.body).sort()).toEqual([
      "autoTopUp",
      "conversationGraceShare",
      "countsAs",
      "currency",
      "defaultPlanId",
      "managedModels",
      "onboardingTurnsPerWorkspace",
      "plans",
      "repliesPerConversation",
      "selfServeCeilingPlanId",
      "taxBehavior",
      "topUp",
      "voiceMinutes",
    ]);
    for (const plan of response.body.plans as Record<string, unknown>[]) {
      expect(Object.keys(plan).sort()).toEqual([
        "annualPriceCents",
        "dailyNotificationEmails",
        "documents",
        "fastestRecrawlCadence",
        "id",
        "interval",
        "models",
        "monthlyConversations",
        "monthlyIndexedBytes",
        "name",
        "priceCents",
        "storedBytes",
        "stripe",
        "support",
        "topUps",
        "voiceMinutes",
      ]);
    }
  });

  it("publishes the voice-minute pack and which plans sell it", async () => {
    const response = await request(createApp()).get("/api/v1/plans").expect(200);

    expect(response.body.voiceMinutes).toEqual({ packMinutes: 250, packPriceCents: 5000, stripeLookupKey: "voice_minutes_250" });
    expect(Object.fromEntries((response.body.plans as Array<{ id: string; voiceMinutes: boolean }>).map((plan) => [plan.id, plan.voiceMinutes])))
      .toEqual({ comet: false, satellite: true, planet: true });
  });

  it("sets a short public cache header", async () => {
    const response = await request(createApp())
      .get("/api/v1/plans")
      .expect(200);

    expect(response.headers["cache-control"]).toBe("public, max-age=300");
  });
});
