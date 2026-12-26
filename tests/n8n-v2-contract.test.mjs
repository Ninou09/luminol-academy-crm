import test, { before } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

// Run actual intake/review route handlers with an isolated SQLite database.
// No HTTP listener, external service, production credentials or network.
process.env.CRM_DB = ":memory:";
process.env.VERCEL = "0";
process.env.SEED_SAMPLE_DATA = "0";
process.env.ADMIN_EMAIL = "isolated@example.test";
process.env.ADMIN_PASSWORD = "only-for-local-tests-not-a-real-password";
process.env.N8N_INTAKE_TOKEN = "isolated-crm-v2-contract-test-token";
process.env.N8N_INTAKE_OWNER_ID = "1";
const { initializeDatabase, one, run, insert, transaction } =
  await import("../server/db.mjs");
const { installN8nIntake, installN8nReview, incomingInquiries } =
  await import("../server/n8n-intake.mjs");
const { importWorkbook } = await import("../server/workbook-import.mjs");

const routes = new Map();
const app = {
  post(path, handler) {
    routes.set(path, handler);
  },
};
const intake = "/api/integrations/n8n/inquiries";
const review = intake + "/:id/convert";
const bulk = intake + "/import-all";
const admin = { id: 1, role: "admin" };
const manager = { id: 2, role: "manager" };
before(() => {
  initializeDatabase();
  installN8nIntake(app);
  installN8nReview(app);
});
function request(path, body, { id, user = admin, authorized = true } = {}) {
  let response;
  const req = {
    body,
    user,
    params: { id },
    headers: {
      authorization: authorized
        ? "Bearer " + process.env.N8N_INTAKE_TOKEN
        : "Bearer invalid",
    },
  };
  routes.get(path)(
    req,
    {
      json(value) {
        response = { status: 200, json: value };
      },
    },
    (error) => {
      response = { status: error.status || 500, error: error.message };
    },
  );
  assert.ok(response, "route must complete");
  return response;
}
const v2 = (id, patch = {}) => ({
  contract_version: 2,
  external_id: "website:enquiry:" + id,
  name: "Synthetic " + id,
  email: id + "@example.test",
  phone: "",
  language: "Français",
  consent: true,
  consent_scope: "ENQUIRY_REPLY_ONLY",
  preferred_contact: "EMAIL",
  service_type: "Training",
  course_interest: "Synthetic course",
  source: "website",
  campaign: "",
  submitted_at: "2026-12-25T10:00:00.000Z",
  programme_slug: "synthetic-course",
  ...patch,
});
const legacy = (id, patch = {}) => ({
  external_id: "legacy:" + id,
  name: "Legacy " + id,
  email: id + "@example.test",
  phone: "",
  language: "English",
  consent: true,
  service_type: "training",
  course_interest: "",
  source: "n8n",
  campaign: "local-legacy",
  submitted_at: "2026-10-15T13:00:00.000Z",
  ...patch,
});
const count = (table) => one(`SELECT count(*) n FROM ${table}`).n;
const lookup = (externalId) =>
  one("SELECT * FROM incoming_inquiries WHERE external_id=?", externalId);
function createContact(name, email, phone, consent = 0) {
  return transaction(() =>
    insert("contacts", {
      name,
      email,
      phone,
      consent,
      language: "English",
      guardian: "",
      created_at: "2026-12-25T08:00:00Z",
    }),
  );
}
function assignment(row, extra = {}) {
  return { owner_id: 1, version: row.version, program_id: null, ...extra };
}

test("migration preserves pre-existing legacy intake and marks contract v1", () => {
  const isolated = new DatabaseSync(":memory:");
  isolated.exec(`CREATE TABLE incoming_inquiries (id INTEGER PRIMARY KEY,
    external_id TEXT, fingerprint TEXT, submitted_at TEXT);
    INSERT INTO incoming_inquiries VALUES (1,'legacy:existing','old-hash','old-time');`);
  isolated.exec(
    readFileSync(
      new URL(
        "../server/migrations/019_website_intake_v2.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const row = isolated.prepare("SELECT * FROM incoming_inquiries").get();
  assert.equal(row.contract_version, 1);
  assert.equal(row.fingerprint, "old-hash");
  assert.equal(row.external_id, "legacy:existing");
  assert.equal(row.consent_scope, "");
  isolated.close();
});

test("legacy v1 receipt and old fingerprint stay unchanged, even after upgrading", () => {
  const input = legacy("old");
  const oldCanonical = {
    external_id: input.external_id,
    name: input.name,
    email: input.email,
    phone: input.phone,
    language: input.language,
    consent: 1,
    service_type: input.service_type,
    course_interest: input.course_interest,
    source: input.source,
    campaign: input.campaign,
    submitted_at: input.submitted_at,
  };
  const existing = transaction(() => {
    const id = insert("incoming_inquiries", {
      ...oldCanonical,
      fingerprint: createHash("sha256")
        .update(JSON.stringify(oldCanonical))
        .digest("hex"),
      owner_id: 1,
      received_at: input.submitted_at,
    });
    const task = insert("tasks", {
      contact_id: null,
      owner_id: 1,
      title: "Existing legacy review",
      due_at: input.submitted_at,
      status: "Open",
      created_at: input.submitted_at,
    });
    run("UPDATE incoming_inquiries SET task_id=? WHERE id=?", task, id);
    return { id, task };
  });
  // Replay the receipt already persisted by the pre-upgrade receiver.
  const first = request(intake, input);
  assert.equal(first.status, 200);
  assert.equal(first.json.intake_id, existing.id);
  assert.equal(first.json.task_id, existing.task);
  assert.equal(first.json.replayed, true);
  assert.equal(first.json.contract_version, undefined);
  const added = request(
    intake,
    legacy("fresh-v1", { notes: "must not be retained" }),
  );
  assert.equal(added.status, 200);
  assert.equal(added.json.contract_version, undefined);
  assert.equal(lookup("legacy:fresh-v1").notes, undefined);
  assert.deepEqual(request(intake, legacy("fresh-v1")).json, {
    ...added.json,
    replayed: true,
  });
});

test("v2 persists French, selected contact and waitlist fields, creating one review task", () => {
  const before = [count("contacts"), count("opportunities"), count("tasks")];
  const body = v2("waitlist", {
    source: "website-waitlist",
    preferred_contact: "WHATSAPP",
    phone: "+213555123987",
    waitlist_role: "PRACTITIONER",
    delivery_preference: "ONLINE",
  });
  const result = request(intake, body);
  assert.equal(result.status, 200);
  assert.deepEqual(Object.keys(result.json).sort(), [
    "contract_version",
    "external_id",
    "intake_id",
    "ok",
    "replayed",
    "task_id",
  ]);
  assert.equal(result.json.contract_version, 2);
  assert.equal(result.json.external_id, body.external_id);
  assert.ok(
    Number.isInteger(result.json.intake_id) && result.json.intake_id > 0,
  );
  assert.ok(Number.isInteger(result.json.task_id) && result.json.task_id > 0);
  assert.deepEqual(request(intake, body).json, {
    ...result.json,
    replayed: true,
  });
  const row = lookup(body.external_id);
  for (const field of [
    "language",
    "consent_scope",
    "preferred_contact",
    "programme_slug",
    "waitlist_role",
    "delivery_preference",
  ]) {
    assert.equal(row[field], body[field], field);
  }
  assert.deepEqual(
    [count("contacts"), count("opportunities"), count("tasks")],
    [before[0], before[1], before[2] + 1],
  );
  for (const changes of [
    { waitlist_role: "PSYCHOLOGIST" },
    { delivery_preference: "IN_PERSON" },
    { language: "English" },
    { programme_slug: "changed-programme" },
  ]) {
    assert.equal(request(intake, { ...body, ...changes }).status, 409);
  }
  assert.equal(
    request(intake, legacy("collision", { external_id: body.external_id }))
      .status,
    409,
  );
  assert.equal(
    request(intake, v2("collision", { external_id: "legacy:fresh-v1" })).status,
    409,
  );
});

test("strict v2 validation and authorization fail closed without side effects", () => {
  const before = [count("incoming_inquiries"), count("tasks")];
  const cases = [
    { contract_version: 3 },
    { consent: false },
    { consent_scope: "MARKETING" },
    { language: "French" },
    { preferred_contact: "WHATSAPP" },
    { preferred_contact: "EMAIL", phone: "+213555123456" },
    { source: "email" },
    { campaign: "ads" },
    { notes: "unexpected" },
    { submitted_at: "2026-02-30T00:00:00Z" },
    { preferred_contact: "PHONE", phone: "0555123456", email: "" },
    { programme_slug: "Invalid slug" },
    { course_interest: undefined },
    {
      source: "website-waitlist",
      phone: "+213555123456",
      waitlist_role: "PSYCHOLOGIST",
    },
    { waitlist_role: "PSYCHOLOGIST" },
    { contract_version: 1 },
  ];
  for (const [index, extra] of cases.entries()) {
    // JSON round-trip matches the body object actually received by Express.
    const body = JSON.parse(JSON.stringify(v2("invalid-" + index, extra)));
    assert.equal(request(intake, body).status, 400, JSON.stringify(extra));
  }
  assert.equal(
    request(intake, v2("no-auth"), { authorized: false }).status,
    401,
  );
  assert.deepEqual([count("incoming_inquiries"), count("tasks")], before);
});

test("v2 intake supports Arabic and English with the declared reply channel", () => {
  for (const [language, preferred_contact] of [
    ["العربية", "PHONE"],
    ["English", "EMAIL"],
  ]) {
    const body = v2("language-" + preferred_contact, {
      language,
      preferred_contact,
      ...(preferred_contact === "PHONE"
        ? { email: "", phone: "+213555722333" }
        : {}),
    });
    assert.equal(request(intake, body).status, 200);
    assert.equal(lookup(body.external_id).language, language);
  }
});

test("new v2 conversion records enquiry-only follow-up, not general marketing consent", () => {
  const body = v2("convert-new");
  assert.equal(request(intake, body).status, 200);
  const row = lookup(body.external_id);
  const old = [
    count("contacts"),
    count("opportunities"),
    count("campaign_recipients"),
  ];
  assert.equal(
    request(review, assignment(row, { email: "changed@example.test" }), {
      id: row.id,
    }).status,
    400,
  );
  const first = request(review, assignment(row), { id: row.id });
  assert.equal(first.status, 200, first.error);
  const contact = one(
    "SELECT * FROM contacts WHERE id=?",
    first.json.contact_id,
  );
  assert.equal(contact.consent, 0);
  assert.equal(contact.language, "Français");
  assert.equal(contact.email, body.email);
  assert.equal(lookup(body.external_id).consent_scope, "ENQUIRY_REPLY_ONLY");
  assert.equal(
    one("SELECT status FROM tasks WHERE id=?", row.task_id).status,
    "Done",
  );
  assert.match(
    one(
      "SELECT title FROM tasks WHERE contact_id=? AND status='Open'",
      contact.id,
    ).title,
    /enquiry only/,
  );
  assert.deepEqual(
    [count("contacts"), count("opportunities"), count("campaign_recipients")],
    [old[0] + 1, old[1] + 1, old[2]],
  );
  assert.deepEqual(request(review, assignment(row), { id: row.id }).json, {
    ...first.json,
    replayed: true,
  });
  assert.equal(
    request(review, assignment(row, { contact_id: contact.id }), { id: row.id })
      .status,
    409,
  );
});

test("existing client match requires explicit staff selection and preserves identity/consent", () => {
  const contactId = createContact(
    "Original client",
    "existing@example.test",
    "+213555999888",
    1,
  );
  const body = v2("duplicate", {
    email: "existing@example.test",
    name: "Different submitted name",
  });
  assert.equal(request(intake, body).status, 200);
  const row = lookup(body.external_id);
  const candidate = incomingInquiries(admin).find((item) => item.id === row.id);
  assert.deepEqual(candidate.candidate_contact_ids, [contactId]);
  assert.equal(
    incomingInquiries(manager).find((item) => item.id === row.id)
      .candidate_contact_ids,
    undefined,
  );
  const snapshot = one("SELECT * FROM contacts WHERE id=?", contactId);
  const before = [count("contacts"), count("opportunities")];
  assert.equal(request(review, assignment(row), { id: row.id }).status, 409);
  assert.equal(
    request(review, assignment(row, { contact_id: contactId + 9999 }), {
      id: row.id,
    }).status,
    409,
  );
  assert.equal(
    request(review, assignment(row, { contact_id: contactId }), {
      id: row.id,
      user: manager,
    }).status,
    403,
  );
  assert.deepEqual([count("contacts"), count("opportunities")], before);
  const accepted = request(review, assignment(row, { contact_id: contactId }), {
    id: row.id,
  });
  assert.equal(accepted.status, 200, accepted.error);
  assert.equal(accepted.json.contact_id, contactId);
  assert.deepEqual(
    one("SELECT * FROM contacts WHERE id=?", contactId),
    snapshot,
  );
  assert.deepEqual(
    request(review, assignment(row, { contact_id: contactId }), { id: row.id })
      .json,
    { ...accepted.json, replayed: true },
  );
});

test("ambiguous matches and bulk operations cannot link v2 enquiries", () => {
  const first = createContact(
    "Email match",
    "ambiguous@example.test",
    "+213555444111",
  );
  const other = createContact(
    "Phone match",
    "other@example.test",
    "+213555444222",
  );
  const body = v2("ambiguous", {
    source: "website-waitlist",
    email: "ambiguous@example.test",
    phone: "+213555444222",
    preferred_contact: "PHONE",
    delivery_preference: "FLEXIBLE",
    waitlist_role: "PSYCHOLOGIST",
  });
  assert.equal(request(intake, body).status, 200);
  const row = lookup(body.external_id);
  const ids = incomingInquiries(admin).find(
    (item) => item.id === row.id,
  ).candidate_contact_ids;
  assert.deepEqual(new Set(ids), new Set([first, other]));
  assert.equal(
    request(review, assignment(row, { contact_id: first }), { id: row.id })
      .status,
    409,
  );
  assert.equal(
    request(review, assignment(row, { contact_id: other }), { id: row.id })
      .status,
    409,
  );
  const bulkResult = request(bulk, {});
  assert.equal(bulkResult.status, 200);
  assert.ok(bulkResult.json.skipped.some((item) => item.id === row.id));
  assert.equal(lookup(body.external_id).status, "Pending");
  assert.equal(
    one("SELECT opportunity_id FROM incoming_inquiries WHERE id=?", row.id)
      .opportunity_id,
    null,
  );
});

test("legacy workbook reconciliation cannot resolve v2 enquiries by matching phone", () => {
  const phone = "+213555812345";
  const body = v2("workbook", { preferred_contact: "PHONE", phone, email: "" });
  const result = request(intake, body);
  assert.equal(result.status, 200);
  assert.equal(
    request(intake, legacy("workbook", { phone, email: "" })).status,
    200,
  );
  transaction(() =>
    importWorkbook(
      {
        Contacts: [
          {
            contact_id: "synthetic-workbook",
            full_name: "Synthetic imported",
            phone,
            email: "",
          },
        ],
      },
      admin.id,
    ),
  );
  assert.equal(lookup(body.external_id).status, "Pending");
  assert.equal(lookup(body.external_id).opportunity_id, null);
  assert.equal(lookup("legacy:workbook").status, "Converted");
});

test("v2 retries do not acknowledge an intake whose original review task is missing", () => {
  const body = v2("missing-task");
  const receipt = request(intake, body);
  assert.equal(receipt.status, 200);
  run(
    "UPDATE incoming_inquiries SET task_id=NULL WHERE id=?",
    receipt.json.intake_id,
  );
  const old = [count("incoming_inquiries"), count("tasks")];
  assert.equal(request(intake, body).status, 409);
  assert.deepEqual([count("incoming_inquiries"), count("tasks")], old);
});
