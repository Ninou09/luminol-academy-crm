import assert from "node:assert/strict";
import { test } from "node:test";
process.env.CRM_DB = ":memory:";
process.env.VERCEL = "0";
process.env.SEED_SAMPLE_DATA = "0";
process.env.ADMIN_EMAIL = "isolated@example.test";
process.env.ADMIN_PASSWORD = "only-for-isolated-tests-not-real";
process.env.N8N_INTAKE_TOKEN = "i".repeat(64);
process.env.PORTAL_ENQUIRY_STATUS_TOKEN = "s".repeat(64);
const { one } = await import("../server/db.mjs");
const { installN8nIntake, installN8nReview } =
  await import("../server/n8n-intake.mjs");
const { installPortalEnquiryStatus } =
  await import("../server/portal-enquiry-status.mjs");
const routes = new Map();
const app = {
  post(path, handler) {
    routes.set(path, handler);
  },
};
installN8nIntake(app);
installN8nReview(app);
installPortalEnquiryStatus(app);
const intake = "/api/integrations/n8n/inquiries";
const status = "/api/integrations/portal/enquiry-status";
const id = "website:enquiry:portal-" + "1".repeat(64);
const payload = {
  contract_version: 2,
  external_id: id,
  name: "Synthetic learner",
  email: "roundtrip@example.test",
  phone: "",
  language: "Français",
  consent: true,
  consent_scope: "ENQUIRY_REPLY_ONLY",
  preferred_contact: "EMAIL",
  service_type: "Psychology course",
  course_interest: "Synthetic programme",
  source: "website",
  campaign: "",
  submitted_at: "2026-12-27T00:00:00.000Z",
  programme_slug: "synthetic",
};
function request(path, body, token, params = {}) {
  let response;
  routes.get(path)(
    {
      body,
      params,
      user: { id: 1, role: "admin" },
      headers: { authorization: "Bearer " + token },
    },
    {
      set() {},
      json(data) {
        response = { status: 200, data };
      },
    },
    (error) => {
      response = { status: error.status ?? 500, data: null };
    },
  );
  return response;
}
test("a real v2 intake receipt is used by the private status API through staff dismissal", () => {
  const a = request(intake, payload, process.env.N8N_INTAKE_TOKEN);
  assert.equal(a.status, 200);
  const b = request(intake, payload, process.env.N8N_INTAKE_TOKEN);
  assert.equal(b.data.replayed, true);
  assert.equal(a.data.intake_id, b.data.intake_id);
  const lookup = {
    contract_version: 1,
    external_id: id,
    intake_id: String(a.data.intake_id),
  };
  assert.equal(
    request(status, lookup, process.env.PORTAL_ENQUIRY_STATUS_TOKEN).data
      .status,
    "NEW",
  );
  assert.equal(
    request(status, lookup, process.env.N8N_INTAKE_TOKEN).status,
    401,
  );
  const dismissal = request(
    intake + "/:id/dismiss",
    {},
    process.env.N8N_INTAKE_TOKEN,
    { id: String(a.data.intake_id) },
  );
  assert.equal(dismissal.status, 200);
  assert.equal(
    request(status, lookup, process.env.PORTAL_ENQUIRY_STATUS_TOKEN).data
      .status,
    "CLOSED",
  );
  assert.equal(
    one(
      "SELECT COUNT(*) AS count FROM incoming_inquiries WHERE external_id=?",
      id,
    ).count,
    1,
  );
});
