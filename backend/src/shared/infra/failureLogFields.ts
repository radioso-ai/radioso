import { failureFieldsOf } from "../observability/errorClass.js";
import { classifyDatabaseConnectionFailure } from "./databaseConnectionFailure.js";
import { pgErrorMeta } from "./kysely/sqlHelpers.js";

// A SQLSTATE ("57P01") or a socket errno ("ECONNRESET"); anything else could carry text and is dropped.
const ERROR_CODE_SHAPE = /^[A-Z0-9_]{2,32}$/;

/**
 * What a failure was, for a log line: its class, the bounded connection-failure reason when the
 * database connection was the problem, and the SQLSTATE or errno it carries. Never the message.
 * The shared error serializer keeps only a class and a code, and pg's connection errors carry
 * neither, so a periodic loop that logs a caught error adds these fields to name the cause.
 */
export const failureCauseOf = (error: unknown): Record<string, string | number> => {
  const connection = classifyDatabaseConnectionFailure(error);
  const code = pgErrorMeta(error).code;
  return {
    ...failureFieldsOf(error),
    ...(connection ? { reason: connection.kind === "unavailable" ? connection.reason : "pool_exhausted" } : {}),
    ...(code && ERROR_CODE_SHAPE.test(code) ? { sqlstate: code } : {}),
  };
};
