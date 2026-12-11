import { Router } from "express";

import type { TopUpPackSales } from "./topUpPacks.js";

/**
 * Serves the Radioso Cloud plan catalog as this stack sells it (`TopUpPackSales.catalog`: no
 * voice-minute pack where the stack runs no voice call on Radioso's account). Public and
 * unauthenticated on purpose: the website pricing page and unauthenticated signup flows read it
 * before an account exists. Staff-only numbers (`MODEL_SPEND_ESTIMATE`) are a separate export and
 * never pass through here.
 */
export const createPlansRoutes = (sales: Pick<TopUpPackSales, "catalog">): Router => {
  const router = Router();

  router.get("/", (_req, res) => {
    res.setHeader("Cache-Control", "public, max-age=300");
    res.status(200).json(sales.catalog);
  });

  return router;
};
