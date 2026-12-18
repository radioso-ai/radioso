import { Router, type Response } from "express";
import { z } from "zod";

import type { AppDependencies } from "../../server/types.js";
import { createRateLimitMiddleware } from "../middleware/rateLimit.js";
import { readRequestSource } from "../middleware/requestSource.js";

type Dependencies = Pick<AppDependencies, "abuseControlService" | "auditService" | "noticeReceipts">;

const tokenSchema = z.string().min(1).max(4096);

const escapeHtml = (value: string): string => value
  .replace(/&/gu, "&amp;")
  .replace(/</gu, "&lt;")
  .replace(/>/gu, "&gt;")
  .replace(/"/gu, "&quot;");

// The page names no workspace, agent, address or sender, and has no links.
const page = (message: string, form?: { token: string; label: string }): string => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Radioso test notice</title></head><body><main><h1>${message}</h1>${form
    ? `<form method="post" action="notice-receipts"><input type="hidden" name="token" value="${escapeHtml(form.token)}"><button type="submit">${form.label}</button></form>`
    : ""}</main></body></html>`;

const GONE = "This link is no longer active.";

/** The headers every receipt response carries: nothing is cached, framed, indexed or leaked by referrer. */
const harden = (res: Response): void => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Robots-Tag", "noindex");
  res.setHeader("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'");
};

const send = (res: Response, status: number, html: string): void => {
  harden(res);
  res.status(status).type("html").send(html);
};

/**
 * The public page a test copy's link opens. Following the link only shows a button, so a mail
 * scanner or a link preview records nothing; the person's own press of it does. Every token that
 * does not name a sent test copy, whatever is wrong with it, gets one identical answer, so the page
 * tells no one which ids exist. It logs only the result, never the URL or the token.
 */
export const createNoticeReceiptRoutes = (dependencies: Dependencies): Router => {
  const router = Router();
  const rateLimit = createRateLimitMiddleware({
    service: dependencies.abuseControlService,
    auditService: dependencies.auditService,
    scope: "notice_receipt.public",
    limit: 60,
    windowMs: 60 * 60 * 1000,
    blockMs: 60 * 1000,
    resolveSubjectKey: (req, res) => readRequestSource(req, res).digest,
  });

  router.get("/notice-receipts", rateLimit, (req, res, next) => {
    try {
      const token = tokenSchema.safeParse(req.query.token);
      if (!token.success || !dependencies.noticeReceipts.isValid(token.data)) {
        send(res, 410, page(GONE));
        return;
      }
      send(res, 200, page("Did this test notice reach you?", { token: token.data, label: "Yes, I got it" }));
    } catch (error) {
      next(error);
    }
  });

  router.post("/notice-receipts", rateLimit, async (req, res, next) => {
    try {
      const body: unknown = req.body;
      const token = tokenSchema.safeParse(body && typeof body === "object" ? (body as Record<string, unknown>).token : undefined);
      const result = token.success ? await dependencies.noticeReceipts.confirm(token.data) : "invalid";
      switch (result) {
        case "recorded":
        case "repeat":
          send(res, 200, page("Thanks. Radioso recorded that this notice reached you."));
          return;
        case "not_ready":
          send(res, 409, page("Try again in a minute."));
          return;
        case "invalid":
          send(res, 410, page(GONE));
          return;
      }
    } catch (error) {
      next(error);
    }
  });

  return router;
};
