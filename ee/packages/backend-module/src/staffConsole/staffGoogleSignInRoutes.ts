import { randomBytes } from "node:crypto";

import { Router, type ErrorRequestHandler, type Request, type RequestHandler, type Response } from "express";

import {
  GoogleOAuthError,
  buildGoogleAuthorizationUrl,
  resolveGoogleIdentity,
  type GoogleOAuthConfig,
} from "../googleLogin/googleOAuthClient.js";
import { HttpError } from "../shared/httpError.js";
import type { StaffAuthResult, StaffAuthService } from "./staffAuthService.js";
import type { StaffSecurityEvents } from "./staffSecurityEvents.js";

const STATE_COOKIE = "radioso_staff_google_state";
const STATE_TTL_MS = 10 * 60 * 1000;
const SIGNED_IN_REDIRECT = "/operator/organizations";
const ACCOUNT_REFUSED_REDIRECT = "/operator/login?error=google_account_refused";
const SIGN_IN_FAILED_REDIRECT = "/operator/login?error=google_sign_in_failed";
const SIGN_IN_ERROR_LOG_EVENT = "staff_console.google_sign_in_error";

interface StaffGoogleSignInRouterOptions {
  /** Null when Workspace sign-in is off or incomplete: both routes then answer 404. */
  oauth: GoogleOAuthConfig | null;
  workspaceDomain: string | null;
  authService: Pick<StaffAuthService, "loginWithGoogle">;
  events: Pick<StaffSecurityEvents, "signIn">;
  createEntryRateLimit: (scope: string) => RequestHandler;
  setSessionCookie: (res: Response, session: StaffAuthResult) => void;
  logger: { warn?(entry: unknown, message?: string): void };
  fetchImpl?: typeof fetch;
}

export const createStaffGoogleSignInRouter = (options: StaffGoogleSignInRouterOptions): Router => {
  const router = Router();
  const { oauth, workspaceDomain, authService, events } = options;

  const stateCookieOptions = {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
  } as const;

  const requireConfigured: RequestHandler = (_req, _res, next) => {
    next(oauth && workspaceDomain ? undefined : new HttpError(404, "not_found", "Google sign-in is not enabled."));
  };

  router.get("/start", requireConfigured, options.createEntryRateLimit("ee.staff_console.google.start"), (_req, res) => {
    const state = randomBytes(32).toString("hex");
    res.cookie(STATE_COOKIE, state, { ...stateCookieOptions, maxAge: STATE_TTL_MS });
    res.redirect(buildGoogleAuthorizationUrl({
      config: oauth!,
      state,
      hostedDomain: workspaceDomain!,
    }));
  });

  /** Where the browser goes next. A step that throws instead lands on the sign-in page by `redirectOnError`. */
  const completeCallback = async (req: Request, res: Response): Promise<string> => {
    const expectedState: unknown = req.cookies?.[STATE_COOKIE];
    res.clearCookie(STATE_COOKIE, stateCookieOptions);

    const refuse = async (reason: "provider_error" | "invalid_state" | "oauth_exchange_failed"): Promise<string> => {
      await events.signIn({ method: "google", outcome: "failure", reason });
      return SIGN_IN_FAILED_REDIRECT;
    };

    const { code, state, error } = req.query;
    if (typeof error === "string" && error.length > 0) {
      return refuse("provider_error");
    }
    if (typeof code !== "string" || typeof state !== "string" || typeof expectedState !== "string" || expectedState !== state) {
      return refuse("invalid_state");
    }

    let identity: Awaited<ReturnType<typeof resolveGoogleIdentity>>;
    try {
      identity = await resolveGoogleIdentity({ config: oauth!, code, fetchImpl: options.fetchImpl });
    } catch (caught) {
      options.logger.warn?.(
        {
          event: SIGN_IN_ERROR_LOG_EVENT,
          step: "exchange",
          code: caught instanceof GoogleOAuthError ? caught.code : "unexpected",
        },
        "Staff Google sign-in could not complete the exchange with Google",
      );
      return refuse("oauth_exchange_failed");
    }

    let session: StaffAuthResult;
    try {
      session = await authService.loginWithGoogle(identity, workspaceDomain!);
    } catch (caught) {
      // `loginWithGoogle` records its own refusals, and those are an answer about this account.
      // Anything else is a broken step, which `redirectOnError` reports.
      if (caught instanceof HttpError) {
        return ACCOUNT_REFUSED_REDIRECT;
      }
      throw caught;
    }
    options.setSessionCookie(res, session);
    return SIGNED_IN_REDIRECT;
  };

  router.get("/callback", requireConfigured, options.createEntryRateLimit("ee.staff_console.google.callback"), async (req, res, next) => {
    try {
      res.redirect(await completeCallback(req, res));
    } catch (caught) {
      next(caught);
    }
  });

  /** Names the failure's class, never the error itself: a database error's `detail` repeats the values it was given. */
  const reportBrokenStep = (route: string, caught: unknown): void => {
    const errorCode = (caught as { code?: unknown } | null)?.code;
    try {
      options.logger.warn?.(
        {
          event: SIGN_IN_ERROR_LOG_EVENT,
          route,
          errorName: caught instanceof Error ? caught.name : typeof caught,
          ...(typeof errorCode === "string" ? { errorCode } : {}),
        },
        "Staff Google sign-in did not complete",
      );
    } catch {
      // A logger that cannot write must not keep the browser from its redirect.
    }
  };

  // Both routes are browser navigations, so whatever stops one has to land where a person can act
  // on it. A limit's answer is expected; anything else is a broken step worth a line. With sign-in
  // off, the routes do not exist and their 404 stays an API answer.
  const redirectOnError: ErrorRequestHandler = (error, req, res, next) => {
    if (!oauth || !workspaceDomain) {
      next(error);
      return;
    }
    const { statusCode } = error as { statusCode?: number };
    if (statusCode !== 429 && statusCode !== 503) {
      reportBrokenStep(req.path, error);
    }
    res.redirect(SIGN_IN_FAILED_REDIRECT);
  };
  router.use(redirectOnError);

  return router;
};
