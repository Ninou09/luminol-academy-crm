import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
process.env.VERCEL = "1";
const { withDatabase } = await import("../server/db.mjs");
const { installPortalEnquiryStatus } =
  await import("../server/portal-enquiry-status.mjs");
const external = "website:enquiry:portal-" + "a".repeat(64);
const token = "s".repeat(64);
process.env.PORTAL_ENQUIRY_STATUS_TOKEN = token;
process.env.N8N_INTAKE_TOKEN = "i".repeat(64);
const sqlite = new DatabaseSync(":memory:");
sqlite.exec(
  "CREATE TABLE incoming_inquiries(id INTEGER PRIMARY KEY, external_id TEXT UNIQUE, source TEXT, consent INTEGER, status TEXT, name TEXT, email TEXT, contract_version INTEGER, consent_scope TEXT)",
);
const insert = sqlite.prepare(
  "INSERT INTO incoming_inquiries VALUES(?,?,?,?,?,?,?,?,?)",
);
insert.run(
  1,
  external,
  "website",
  1,
  "Pending",
  "Synthetic",
  "person@example.test",
  2,
  "ENQUIRY_REPLY_ONLY",
);
insert.run(
  2,
  "website:enquiry:portal-" + "b".repeat(64),
  "website",
  0,
  "Converted",
  "Other",
  "other@example.test",
  2,
  "ENQUIRY_REPLY_ONLY",
);
insert.run(
  3,
  "website:enquiry:portal-" + "c".repeat(64),
  "n8n",
  1,
  "Pending",
  "Other",
  "other@example.test",
  2,
  "ENQUIRY_REPLY_ONLY",
);
insert.run(
  4,
  "website:enquiry:portal-" + "d".repeat(64),
  "website",
  1,
  "Pending",
  "Legacy",
  "legacy@example.test",
  1,
  "",
);
let handler;
installPortalEnquiryStatus({
  post(path, callback) {
    assert.equal(path, "/api/integrations/portal/enquiry-status");
    handler = callback;
  },
});
const good = { contract_version: 1, external_id: external, intake_id: "1" };
function invoke(body = good, bearer = token) {
  let payload, failure;
  withDatabase(sqlite, () =>
    handler(
      { body, headers: { authorization: "Bearer " + bearer } },
      {
        set(name, value) {
          assert.equal(name, "Cache-Control");
          assert.equal(value, "no-store");
        },
        json(data) {
          payload = data;
        },
      },
      (e) => {
        failure = e;
      },
    ),
  );
  return { payload, status: failure?.status ?? 200 };
}
test("reads exact consented website receipt and no PII", () => {
  assert.deepEqual(invoke(), {
    payload: { ...good, status: "NEW" },
    status: 200,
  });
  sqlite
    .prepare("UPDATE incoming_inquiries SET status=? WHERE id=1")
    .run("Converted");
  assert.equal(invoke().payload.status, "IN_REVIEW");
  sqlite
    .prepare("UPDATE incoming_inquiries SET status=? WHERE id=1")
    .run("Dismissed");
  assert.equal(invoke().payload.status, "CLOSED");
  assert.equal(
    sqlite.prepare("SELECT COUNT(*) n FROM incoming_inquiries").get().n,
    4,
  );
});
test("rejects incorrect credentials and intake credential", () => {
  assert.equal(invoke(good, "x".repeat(64)).status, 401);
  assert.equal(invoke(good, process.env.N8N_INTAKE_TOKEN).status, 401);
  process.env.PORTAL_ENQUIRY_STATUS_TOKEN = process.env.N8N_INTAKE_TOKEN;
  assert.equal(invoke(good, process.env.N8N_INTAKE_TOKEN).status, 503);
  process.env.PORTAL_ENQUIRY_STATUS_TOKEN = token;
});
test("unknown, inconsistent, nonconsented or unrelated source receipts fail", () => {
  for (const body of [
    { ...good, intake_id: "2" },
    {
      ...good,
      external_id: "website:enquiry:portal-" + "b".repeat(64),
      intake_id: "2",
    },
    {
      ...good,
      external_id: "website:enquiry:portal-" + "c".repeat(64),
      intake_id: "3",
    },
    {
      ...good,
      external_id: "website:enquiry:portal-" + "d".repeat(64),
      intake_id: "4",
    },
  ])
    assert.equal(invoke(body).status, 404);
});
test("rejects malformed or expansive requests", () => {
  for (const body of [
    { ...good, intake_id: 1 },
    { ...good, contract_version: 2 },
    { ...good, other: "value" },
    { ...good, intake_id: "9007199254740992" },
    null,
  ])
    assert.equal(invoke(body).status, 400);
});
