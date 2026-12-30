import { createHash, timingSafeEqual } from "node:crypto";
import { one } from "./db.mjs";

function requireValue(ok, message, status = 400) {
  if (!ok) throw Object.assign(new Error(message), { status });
}

/** Dedicated read-only credential: exact website receipt lookup, never list
 * customer records and never infer identity by email, phone or contact match.
 */
export function installPortalEnquiryStatus(app) {
  app.post("/api/integrations/portal/enquiry-status", (req, res, next) => {
    try {
      res.set("Cache-Control", "no-store");
      const expected = process.env.PORTAL_ENQUIRY_STATUS_TOKEN || "";
      requireValue(
        /^[!-~]{32,256}$/.test(expected) &&
          expected !== process.env.N8N_INTAKE_TOKEN,
        "Integration unavailable.",
        503,
      );
      const header = req.headers.authorization || "";
      const hash = (value) => createHash("sha256").update(value).digest();
      requireValue(
        typeof header === "string" &&
          /^Bearer [!-~]{32,256}$/.test(header) &&
          timingSafeEqual(hash(header.slice(7)), hash(expected)),
        "Invalid integration credential.",
        401,
      );
      const body = req.body;
      requireValue(
        body &&
          typeof body === "object" &&
          !Array.isArray(body) &&
          Buffer.byteLength(JSON.stringify(body)) <= 2048 &&
          Object.keys(body).length === 3 &&
          body.contract_version === 1 &&
          typeof body.external_id === "string" &&
          /^website:enquiry:portal-[a-f0-9]{64}$/.test(body.external_id) &&
          typeof body.intake_id === "string" &&
          /^[1-9][0-9]{0,15}$/.test(body.intake_id) &&
          Number.isSafeInteger(Number(body.intake_id)),
        "Invalid receipt.",
        400,
      );
      const row = one(
        "SELECT status FROM incoming_inquiries WHERE external_id=? AND id=? AND source='website' AND consent=1 AND contract_version=2 AND consent_scope='ENQUIRY_REPLY_ONLY'",
        body.external_id,
        Number(body.intake_id),
      );
      const status =
        row?.status === "Pending"
          ? "NEW"
          : row?.status === "Converted"
            ? "IN_REVIEW"
            : row?.status === "Dismissed"
              ? "CLOSED"
              : null;
      requireValue(status, "Receipt not found.", 404);
      res.json({
        contract_version: 1,
        external_id: body.external_id,
        intake_id: body.intake_id,
        status,
      });
    } catch (error) {
      next(error);
    }
  });
}
