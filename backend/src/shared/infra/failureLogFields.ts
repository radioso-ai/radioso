import { failureFieldsOf } from "../observability/errorClass.js";
import { isErrorCode } from "../observability/logging/logSafeValues.js";
import { connectionFailureReasonOf } from "./databaseConnectionFailure.js";
import { pgErrorMeta } from "./kysely/sqlHelpers.js";

interface FailureCauseOptions {
  /**
   * The line also carries the error as `err`, whose serializer already emits its `code`, so the
   * SQLSTATE or errno is not repeated here.
   */
  alongsideErr?: boolean;
}

/**
 * What a failure was, for a log line: its class, the bounded connection-failure reason when the
 * database connection was the problem, and the SQLSTATE or errno it carries. Never the message.
 * The shared error serializer keeps only a class and a code, and pg's connection errors carry
 * neither, so a loop that logs a caught error adds these fields to name the cause. It runs inside
 * `.catch` handlers, so it never throws: a failure to read the error yields no fields.
 */
export const failureCauseOf = (error: unknown, options: FailureCauseOptions = {}): Record<string, string | number> => {
  try {
    const reason = connectionFailureReasonOf(error);
    const code = pgErrorMeta(error).code;
    return {
      ...failureFieldsOf(error),
      ...(reason ? { reason } : {}),
      ...(!options.alongsideErr && isErrorCode(code) ? { sqlState: code } : {}),
    };
  } catch {
    return {};
  }
};
