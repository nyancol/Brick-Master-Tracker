import type { Logger } from "pino";
import type { ApiToken } from "./apiAuth.js";

declare global {
  namespace Express {
    interface Request {
      /**
       * Request-scoped logger (set by the correlation middleware in app.ts).
       * Carries trace_id/span_id bindings when telemetry is active, which
       * links log records to their traces in the observability backend.
       */
      log: Logger;
      /**
       * Verified Pocket ID API (resource-server) token, set by
       * `requireReadApi` / `requireWriteApi` when the request authenticated via Bearer instead
       * of a session cookie. Absent for session-authenticated requests.
       */
      apiToken?: ApiToken;
    }
  }
}
