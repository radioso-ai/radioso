import { describe, expect, it } from "vitest";

import { getEnv } from "../../src/app/config/env.js";

const baseEnv = {
  NODE_ENV: "test",
  PORT: "8080",
  DATABASE_URL: "postgres://test:test@localhost:5432/test",
  SESSION_COOKIE_SECRET: "0123456789abcdef0123456789abcdef",
};

describe("answer coverage shadow assessor environment", () => {
  it("leaves the extra coverage call off unless a deployment turns it on", () => {
    expect(getEnv(baseEnv).ANSWER_COVERAGE_SHADOW_ASSESSOR_ENABLED).toBe(false);
    expect(getEnv({ ...baseEnv, ANSWER_COVERAGE_SHADOW_ASSESSOR_ENABLED: "true" }).ANSWER_COVERAGE_SHADOW_ASSESSOR_ENABLED).toBe(true);
  });
});
