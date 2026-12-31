import { randomUUID } from "node:crypto";

const referencePattern =
  /^crm_internal_error:([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i;

// A route template is defined by source code, unlike req.path which can
// contain a password reset, portal or intake token. Never log the exception,
// headers, query, body, or a dynamic URL to the administrator-facing log.
export function internalErrorDetails(req) {
  const requestId = randomUUID();
  const template = req.route?.path;
  const path =
    typeof template === "string" &&
    /^\/api\/[a-zA-Z0-9_/:.-]{1,160}$/.test(template)
      ? template
      : "/api";
  return { requestId, path, message: `crm_internal_error:${requestId}` };
}

// Historical rows contain arbitrary paths and driver/provider exceptions.
// Keep them in storage for the existing retention process, but never expose
// their raw content via the operational dashboard.
export function safeErrorSummary(row) {
  return {
    id: row.id,
    created_at: row.created_at,
    reference: referencePattern.exec(row.message)?.[1] ?? null,
  };
}
