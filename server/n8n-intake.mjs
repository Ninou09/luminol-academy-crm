import { createHash, timingSafeEqual } from "node:crypto";
import { db, all, one, run, insert, transaction, audit, now } from "./db.mjs";

function requireValue(ok, message, status = 400) {
  if (!ok) throw Object.assign(new Error(message), { status });
}
function field(value, label, max, required = false) {
  requireValue(
    value == null || typeof value === "string",
    `${label} must be text.`,
  );
  const result = (value || "").trim();
  requireValue(
    result.length <= max && (!required || result.length),
    `Check ${label}.`,
  );
  return result;
}
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export function normalizePhone(value) {
  let phone = field(value, "Phone", 40)
    .replace(/[٠-٩]/g, (c) => String(c.charCodeAt(0) - 1632))
    .replace(/[۰-۹]/g, (c) => String(c.charCodeAt(0) - 1776))
    .replace(/[\s().\-\u200e\u200f]/g, "");
  if (phone.startsWith("00")) phone = "+" + phone.slice(2);
  if (/^0[567]\d{8}$/.test(phone)) phone = "+213" + phone.slice(1);
  if (/^213[567]\d{8}$/.test(phone)) phone = "+" + phone;
  requireValue(
    !phone || /^\+[1-9]\d{7,14}$/.test(phone),
    "Use an international phone number.",
  );
  return phone;
}
export function n8nConnection() {
  return {
    configured:
      typeof process.env.N8N_INTAKE_TOKEN === "string" &&
      process.env.N8N_INTAKE_TOKEN.length >= 32 &&
      process.env.N8N_INTAKE_TOKEN.length <= 256,
    lastReceivedAt: one(
      "SELECT MAX(received_at) AS value FROM incoming_inquiries",
    ).value,
    pending: one(
      "SELECT COUNT(*) AS value FROM incoming_inquiries WHERE status='Pending'",
    ).value,
  };
}
// Read-only local review workload. Only pending inquiries count, independently
// from delivery or transport state. Existing task writes store canonical UTC
// instants; unexpected historical timestamps are a reconciliation case.
export function inquiryReviewQueue(checkedAt) {
  if (
    typeof checkedAt !== "string" ||
    !Number.isFinite(Date.parse(checkedAt)) ||
    new Date(checkedAt).toISOString() !== checkedAt
  )
    throw new Error("Invalid inquiry review snapshot time.");
  return one(
    `WITH queue AS (
       SELECT CASE
         WHEN t.id IS NULL OR t.status IS NOT 'Open' OR t.due_at IS NULL
           OR strftime('%Y-%m-%dT%H:%M:%fZ',t.due_at) IS NOT t.due_at THEN 'reconcile'
         WHEN t.due_at <= ? THEN 'due'
         ELSE 'scheduled'
       END AS bucket
       FROM incoming_inquiries i LEFT JOIN tasks t ON t.id=i.task_id
       WHERE i.status='Pending'
     )
     SELECT COUNT(*) AS pending,
       COUNT(CASE WHEN bucket='due' THEN 1 END) AS due,
       COUNT(CASE WHEN bucket='scheduled' THEN 1 END) AS scheduled,
       COUNT(CASE WHEN bucket='reconcile' THEN 1 END) AS needsReconciliation
     FROM queue`,
    checkedAt,
  );
}
function authenticate(req) {
  const expected = process.env.N8N_INTAKE_TOKEN || "";
  requireValue(
    expected.length >= 32 && expected.length <= 256,
    expected.length
      ? "The N8N_INTAKE_TOKEN server setting must contain 32-256 characters."
      : "The N8N_INTAKE_TOKEN server setting is missing.",
    503,
  );
  const header = req.headers.authorization || "";
  requireValue(
    typeof header === "string" && /^Bearer .{32,256}$/.test(header),
    "Invalid integration credential.",
    401,
  );
  const hash = (s) => createHash("sha256").update(s).digest();
  requireValue(
    timingSafeEqual(hash(header.slice(7)), hash(expected)),
    "Invalid integration credential.",
    401,
  );
}
function payload(body) {
  requireValue(
    body && typeof body === "object" && !Array.isArray(body),
    "An inquiry object is required.",
  );
  requireValue(
    Buffer.byteLength(JSON.stringify(body)) <= 8192,
    "Inquiry payload is too large.",
    413,
  );
  const email = field(body.email, "Email", 254).toLowerCase();
  requireValue(
    !email || emailPattern.test(email),
    "Enter a valid email address.",
  );
  const phone = normalizePhone(body.phone);
  requireValue(email || phone, "An email or phone number is required.");
  requireValue(
    typeof body.consent === "boolean",
    "Consent must be true or false.",
  );
  const submitted = field(body.submitted_at, "Submission time", 40, true);
  requireValue(
    /T/.test(submitted) && Number.isFinite(Date.parse(submitted)),
    "A valid submission time is required.",
  );
  return {
    external_id: field(body.external_id, "External ID", 150, true),
    name: field(body.name, "Name", 100, true),
    email,
    phone,
    language: body.language === "العربية" ? "العربية" : "English",
    consent: body.consent ? 1 : 0,
    service_type: field(body.service_type, "Service", 80),
    course_interest: field(body.course_interest, "Course interest", 180),
    source: field(body.source || "n8n", "Source", 100, true),
    campaign: field(body.campaign, "Campaign", 100),
    submitted_at: new Date(submitted).toISOString(),
  };
}
const v2Fields = new Set([
  "contract_version",
  "external_id",
  "name",
  "email",
  "phone",
  "language",
  "consent",
  "consent_scope",
  "preferred_contact",
  "service_type",
  "course_interest",
  "source",
  "campaign",
  "submitted_at",
  "programme_slug",
  "waitlist_role",
  "delivery_preference",
]);
function v2Payload(body) {
  requireValue(
    body && typeof body === "object" && !Array.isArray(body),
    "An inquiry object is required.",
  );
  requireValue(
    Buffer.byteLength(JSON.stringify(body)) <= 8192,
    "Inquiry payload is too large.",
    413,
  );
  requireValue(
    Object.keys(body).every((key) => v2Fields.has(key)),
    "Unsupported v2 inquiry field.",
  );
  for (const key of [
    "external_id",
    "name",
    "email",
    "phone",
    "language",
    "consent_scope",
    "preferred_contact",
    "service_type",
    "course_interest",
    "source",
    "campaign",
    "submitted_at",
  ]) {
    requireValue(typeof body[key] === "string", `Check ${key}.`);
  }
  requireValue(body.contract_version === 2, "Unsupported intake contract.");
  requireValue(
    body.consent === true && body.consent_scope === "ENQUIRY_REPLY_ONLY",
    "Reply-only enquiry consent is required.",
  );
  requireValue(
    ["العربية", "English", "Français"].includes(body.language),
    "Unsupported inquiry language.",
  );
  requireValue(
    ["website", "website-waitlist"].includes(body.source) &&
      body.campaign === "",
    "Unsupported source or campaign.",
  );
  requireValue(
    ["EMAIL", "PHONE", "WHATSAPP"].includes(body.preferred_contact),
    "Choose a preferred reply method.",
  );
  const email = field(body.email, "Email", 254).toLowerCase();
  const phone = field(body.phone, "Phone", 40);
  requireValue(
    !email || emailPattern.test(email),
    "Enter a valid email address.",
  );
  requireValue(
    !phone || /^\+[1-9]\d{7,14}$/.test(phone),
    "Use a canonical international phone number.",
  );
  requireValue(
    body.preferred_contact === "EMAIL" ? !!email : !!phone,
    "A valid preferred contact is required.",
  );
  const waitlist = body.source === "website-waitlist";
  requireValue(
    waitlist || (body.preferred_contact === "EMAIL" ? !phone : !email),
    "Only the selected contact channel may be supplied for an ordinary enquiry.",
  );
  const optional = (key, valid) => {
    if (!Object.hasOwn(body, key)) return "";
    requireValue(
      typeof body[key] === "string" && valid(body[key]),
      `Check ${key}.`,
    );
    return body[key];
  };
  const programmeSlug = optional(
    "programme_slug",
    (value) => value.length <= 96 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value),
  );
  const waitlistRole = optional("waitlist_role", (value) =>
    ["PSYCHOLOGIST", "PRACTITIONER"].includes(value),
  );
  const deliveryPreference = optional("delivery_preference", (value) =>
    ["IN_PERSON", "ONLINE", "FLEXIBLE", "NOT_SURE"].includes(value),
  );
  requireValue(
    !waitlist || (programmeSlug && waitlistRole && deliveryPreference && phone),
    "Waitlist needs an explicit role, format, programme and phone.",
  );
  requireValue(
    waitlist || !waitlistRole,
    "Waitlist role requires a waitlist enquiry.",
  );
  const submitted = field(body.submitted_at, "Submission time", 40, true);
  requireValue(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z$/.test(submitted) &&
      Number.isFinite(Date.parse(submitted)),
    "A valid UTC submission time is required.",
  );
  const submittedAt = new Date(submitted).toISOString();
  requireValue(
    submittedAt.slice(0, 16) === submitted.slice(0, 16) &&
      (submitted.length === 17 ||
        submittedAt.slice(0, 19) === submitted.slice(0, 19)),
    "A valid UTC submission time is required.",
  );
  return {
    contract_version: 2,
    external_id: field(body.external_id, "External ID", 150, true),
    name: field(body.name, "Name", 100, true),
    email,
    phone,
    language: body.language,
    consent: 1,
    consent_scope: body.consent_scope,
    preferred_contact: body.preferred_contact,
    service_type: field(body.service_type, "Service", 80, true),
    course_interest: field(body.course_interest, "Course interest", 180),
    source: body.source,
    campaign: "",
    submitted_at: submittedAt,
    programme_slug: programmeSlug,
    waitlist_role: waitlistRole,
    delivery_preference: deliveryPreference,
  };
}

function intakePayload(body) {
  if (body && Object.hasOwn(body, "contract_version")) {
    if (body.contract_version === 2) return v2Payload(body);
    requireValue(body.contract_version === 1, "Unsupported intake contract.");
  }
  // Existing clients may include old integration metadata. Preserve their
  // canonical bytes and receipt shape, but never silently downgrade v2 fields.
  requireValue(
    !body ||
      ![
        "consent_scope",
        "preferred_contact",
        "programme_slug",
        "waitlist_role",
        "delivery_preference",
      ].some((key) => Object.hasOwn(body, key)),
    "Use intake contract v2 for these fields.",
  );
  return payload(body);
}

function intakeReceipt(values, fields) {
  return values.contract_version === 2
    ? { contract_version: 2, ...fields }
    : fields;
}

function intakeOwner() {
  const configured = process.env.N8N_INTAKE_OWNER_ID;
  const owner = configured
    ? one(
        "SELECT id FROM users WHERE id=? AND role IN ('admin','admissions') AND active=1",
        Number(configured),
      )
    : one(
        "SELECT id FROM users WHERE role='admin' AND active=1 ORDER BY id LIMIT 1",
      );
  requireValue(
    owner,
    "Choose an administrator or admissions owner for n8n intake.",
    503,
  );
  return owner.id;
}

/** Service credentials authorize only this intake endpoint, never browser APIs. */
export function installN8nIntake(app) {
  app.post("/api/integrations/n8n/inquiries", (req, res, next) => {
    try {
      authenticate(req);
      const values = intakePayload(req.body);
      const fingerprint = createHash("sha256")
        .update(JSON.stringify(values))
        .digest("hex");
      const result = transaction(() => {
        const previous = one(
          "SELECT * FROM incoming_inquiries WHERE external_id=?",
          values.external_id,
        );
        if (previous) {
          requireValue(
            previous.contract_version === (values.contract_version ?? 1) &&
              previous.fingerprint === fingerprint,
            "This source inquiry already exists with different data. Review it in the CRM.",
            409,
          );
          if (values.contract_version === 2)
            requireValue(
              Number.isInteger(previous.task_id) && previous.task_id > 0,
              "The original review task is no longer available. Review the existing inquiry.",
              409,
            );
          return intakeReceipt(values, {
            ok: true,
            external_id: previous.external_id,
            intake_id: previous.id,
            task_id: previous.task_id,
            replayed: true,
          });
        }
        const owner = intakeOwner();
        const id = insert("incoming_inquiries", {
          ...values,
          fingerprint,
          received_at: now(),
          owner_id: owner,
        });
        const task = insert("tasks", {
          contact_id: null,
          owner_id: owner,
          title: `Review incoming n8n inquiry #${id}`,
          due_at: new Date(Date.now() + 86400000).toISOString(),
          priority: "Normal",
          status: "Open",
          created_at: now(),
          version: 1,
        });
        run("UPDATE incoming_inquiries SET task_id=? WHERE id=?", task, id);
        insert("automation_runs", {
          event_key: `n8n-intake:${id}`,
          rule: "n8n inquiry → review task",
          status: "Success",
          detail: `Incoming inquiry #${id} captured for admissions review.`,
          created_at: now(),
        });
        audit(
          owner,
          null,
          `Incoming n8n inquiry #${id} captured for review.`,
          "admissions",
          "internal",
        );
        return intakeReceipt(values, {
          ok: true,
          external_id: values.external_id,
          intake_id: id,
          task_id: task,
          replayed: false,
        });
      });
      res.json(result);
    } catch (error) {
      next(error);
    }
  });
}

export function incomingInquiries(user) {
  return ["admin", "admissions", "manager"].includes(user.role)
    ? all(
        "SELECT * FROM incoming_inquiries WHERE status='Pending' ORDER BY received_at DESC",
      ).map(({ fingerprint, review_fingerprint, ...row }) => {
        if (row.contract_version !== 2 || user.role === "manager") return row;
        const { emailMatch, phoneMatches } = matchingContacts(
          row.email,
          row.phone,
        );
        return {
          ...row,
          candidate_contact_ids: [
            ...new Set(
              [emailMatch, ...phoneMatches]
                .filter(Boolean)
                .map((contact) => contact.id),
            ),
          ],
        };
      })
    : [];
}

/** Map free-form source wording onto the CRM's request types. */
export function guessServiceType(text = "") {
  const v = String(text).toLowerCase();
  if (/consult|استشار|séance|therap|علاج/.test(v))
    return "Psychology consultation";
  if (/psych|نفس/.test(v)) return "Psychology course";
  if (/lang|english|french|anglais|français|إنجليز|فرنس|لغ/.test(v))
    return "Language course";
  if (/train|formation|تدريب|تكوين/.test(v)) return "Training";
  return v ? "Course" : "Other";
}
function matchProgram(text) {
  const v = String(text || "")
    .trim()
    .toLowerCase();
  if (!v) return null;
  return (
    all("SELECT * FROM programs").find((p) => p.name.toLowerCase() === v) ||
    null
  );
}

function matchingContacts(email, phone) {
  const emailMatch = email
    ? one("SELECT * FROM contacts WHERE email=? COLLATE NOCASE", email)
    : null;
  const phoneMatches = phone
    ? all("SELECT * FROM contacts WHERE phone<>''").filter((contact) => {
        try {
          return normalizePhone(contact.phone) === phone;
        } catch {
          return false;
        }
      })
    : [];
  return { emailMatch, phoneMatches };
}

function v2ReviewAssignment(incoming, options) {
  requireValue(
    options.email == null ||
      field(options.email, "Email", 254).toLowerCase() === incoming.email,
    "Do not replace an enquiry's submitted reply address in this review.",
  );
  const numberOrNull = (value, label) => {
    if (value == null || value === "") return null;
    requireValue(
      typeof value === "number" ||
        (typeof value === "string" && /^\d+$/.test(value)),
      `Choose a valid ${label}.`,
    );
    const id = Number(value);
    requireValue(
      Number.isSafeInteger(id) && id > 0,
      `Choose a valid ${label}.`,
    );
    return id;
  };
  return {
    program: numberOrNull(options.program_id, "programme"),
    owner: numberOrNull(options.owner_id ?? incoming.owner_id, "advisor"),
    contact: numberOrNull(options.contact_id, "contact"),
    email: incoming.email,
    serviceType:
      field(options.service_type, "Request type", 80) || incoming.service_type,
    interest:
      field(options.interest, "Interest", 180) ||
      incoming.course_interest ||
      incoming.service_type,
  };
}
const v2ReviewFingerprint = (assignment) =>
  createHash("sha256").update(JSON.stringify(assignment)).digest("hex");

/**
 * Turn one incoming lead into a contact + inquiry. A program is optional:
 * consultations and courses that are not in the catalogue keep their
 * free-text interest. Must run inside a transaction.
 */
export function convertIncoming(user, incoming, options = {}) {
  const v2 = incoming.contract_version === 2;
  const assignment = v2 ? v2ReviewAssignment(incoming, options) : null;
  const programId = v2
    ? assignment.program
    : Number(options.program_id) || null;
  const program = programId
    ? one("SELECT * FROM programs WHERE id=?", programId)
    : v2
      ? null
      : matchProgram(incoming.course_interest);
  requireValue(!programId || program, "Program not found.", 404);
  const owner = one(
    "SELECT * FROM users WHERE id=? AND role IN ('admin','admissions') AND active=1",
    v2 ? assignment.owner : Number(options.owner_id || incoming.owner_id),
  );
  requireValue(owner, "Choose an admissions advisor.");
  const email = field(
    options.email ?? incoming.email,
    "Email",
    254,
  ).toLowerCase();
  requireValue(
    !email || emailPattern.test(email),
    "Enter a valid email address.",
  );
  const serviceType = v2
    ? assignment.serviceType
    : field(options.service_type, "Request type", 80) ||
      guessServiceType(`${incoming.service_type} ${incoming.course_interest}`);
  const interest = v2
    ? assignment.interest
    : field(options.interest, "Interest", 180) ||
      incoming.course_interest ||
      program?.name ||
      "";
  const { emailMatch, phoneMatches } = matchingContacts(email, incoming.phone);
  requireValue(
    phoneMatches.length <= 1,
    "Several contacts match this phone. Resolve duplicates before importing.",
    409,
  );
  const phoneMatch = phoneMatches[0];
  requireValue(
    !emailMatch || !phoneMatch || emailMatch.id === phoneMatch.id,
    "Email and phone match different contacts. Review the duplicate records.",
    409,
  );
  let contact = emailMatch || phoneMatch;
  if (v2) {
    // Candidate matching is advisory. Admission staff must explicitly confirm
    // the single match; never silently link a client's records by phone/email.
    requireValue(
      contact ? assignment.contact === contact.id : assignment.contact === null,
      contact
        ? "Confirm the matching contact explicitly before accepting this enquiry."
        : "The selected contact does not match this enquiry. Refresh and review.",
      409,
    );
  }
  if (!contact) {
    requireValue(
      email || incoming.phone,
      "An email or phone number is required.",
    );
    const id = insert("contacts", {
      name: incoming.name,
      email,
      phone: incoming.phone,
      language: incoming.language,
      consent: v2 ? 0 : incoming.consent,
      guardian: "",
      created_at: now(),
    });
    contact = one("SELECT * FROM contacts WHERE id=?", id);
  }
  let opportunity = v2
    ? null
    : one(
        `SELECT * FROM opportunities WHERE contact_id=? AND stage NOT IN ('Lost','Nurture')
     AND ${program ? "program_id=?" : "program_id IS NULL AND interest=?"} ORDER BY id DESC LIMIT 1`,
        contact.id,
        program ? program.id : interest,
      );
  if (!opportunity) {
    const id = insert("opportunities", {
      contact_id: contact.id,
      program_id: program?.id ?? null,
      owner_id: owner.id,
      service_type: serviceType,
      interest,
      stage: "New inquiry",
      source: incoming.source,
      campaign: incoming.campaign,
      tags: "n8n",
      expected_date: "",
      created_at: now(),
      stage_at: now(),
      version: 1,
    });
    opportunity = one("SELECT * FROM opportunities WHERE id=?", id);
  }
  const reviewFingerprint = v2
    ? v2ReviewFingerprint(assignment)
    : createHash("sha256")
        .update(
          JSON.stringify({
            program: program?.id ?? null,
            owner: owner.id,
            email,
          }),
        )
        .digest("hex");
  run(
    "UPDATE incoming_inquiries SET opportunity_id=?,review_fingerprint=?,status='Converted',version=version+1 WHERE id=?",
    opportunity.id,
    reviewFingerprint,
    incoming.id,
  );
  if (incoming.task_id)
    run(
      "UPDATE tasks SET status='Done',version=version+1 WHERE id=?",
      incoming.task_id,
    );
  const existingTask = one(
    "SELECT id FROM tasks WHERE contact_id=? AND status='Open' LIMIT 1",
    contact.id,
  );
  if (v2 || (!existingTask && opportunity.stage !== "Enrolled"))
    insert("tasks", {
      contact_id: contact.id,
      owner_id: opportunity.owner_id,
      title: v2
        ? `Reply to enquiry #${incoming.id} (${incoming.preferred_contact}; enquiry only)`
        : contact.consent
          ? "Make first contact"
          : "Review communication consent",
      due_at: new Date(Date.now() + 86400000).toISOString(),
      priority: "Normal",
      status: "Open",
      created_at: now(),
      version: 1,
    });
  audit(
    user.id,
    contact.id,
    `Incoming lead #${incoming.id} added to admissions (${program?.name || interest || serviceType}).`,
    "admissions",
  );
  return { reviewFingerprint, opportunity, contact };
}

/** Called after normal session authentication. Intake tokens cannot approve leads. */
export function installN8nReview(app) {
  const guard = (req) => {
    requireValue(
      ["admin", "admissions"].includes(req.user.role),
      "Admissions access is required.",
      403,
    );
    requireValue(
      req.body && typeof req.body === "object" && !Array.isArray(req.body),
      "An assignment is required.",
    );
  };
  app.post("/api/integrations/n8n/inquiries/import-all", (req, res, next) => {
    try {
      guard(req);
      const result = transaction(() => {
        let imported = 0;
        const skipped = [];
        for (const incoming of all(
          "SELECT * FROM incoming_inquiries WHERE status='Pending' ORDER BY id",
        )) {
          // V2 consent and possible client matches require deliberate review.
          if (incoming.contract_version === 2) {
            skipped.push({
              id: incoming.id,
              name: incoming.name,
              error: "Website v2 enquiries require individual review.",
            });
            continue;
          }
          // Each lead is isolated so one duplicate does not block the rest.
          db.exec("SAVEPOINT lead");
          try {
            convertIncoming(req.user, incoming, {
              owner_id: req.body.owner_id || req.user.id,
            });
            db.exec("RELEASE lead");
            imported++;
          } catch (error) {
            db.exec("ROLLBACK TO lead");
            db.exec("RELEASE lead");
            skipped.push({
              id: incoming.id,
              name: incoming.name,
              error: error.message,
            });
          }
        }
        return { ok: true, imported, skipped };
      });
      res.json(result);
    } catch (error) {
      next(error);
    }
  });
  app.post("/api/integrations/n8n/inquiries/:id/dismiss", (req, res, next) => {
    try {
      guard(req);
      const result = transaction(() => {
        const incoming = one(
          "SELECT * FROM incoming_inquiries WHERE id=?",
          Number(req.params.id),
        );
        requireValue(incoming, "Incoming inquiry not found.", 404);
        requireValue(
          incoming.status === "Pending",
          "Only waiting leads can be dismissed.",
          409,
        );
        run(
          "UPDATE incoming_inquiries SET status='Dismissed',version=version+1 WHERE id=?",
          incoming.id,
        );
        if (incoming.task_id)
          run(
            "UPDATE tasks SET status='Done',version=version+1 WHERE id=?",
            incoming.task_id,
          );
        audit(
          req.user.id,
          null,
          `Incoming lead #${incoming.id} dismissed.`,
          "admissions",
          "internal",
        );
        return { ok: true };
      });
      res.json(result);
    } catch (error) {
      next(error);
    }
  });
  app.post("/api/integrations/n8n/inquiries/:id/convert", (req, res, next) => {
    try {
      guard(req);
      const result = transaction(() => {
        const incoming = one(
          "SELECT * FROM incoming_inquiries WHERE id=?",
          Number(req.params.id),
        );
        requireValue(incoming, "Incoming inquiry not found.", 404);
        if (incoming.status === "Converted") {
          const previous = one(
            "SELECT * FROM opportunities WHERE id=?",
            incoming.opportunity_id,
          );
          const email = field(
            req.body.email ?? incoming.email,
            "Email",
            254,
          ).toLowerCase();
          const fingerprint =
            incoming.contract_version === 2
              ? v2ReviewFingerprint(v2ReviewAssignment(incoming, req.body))
              : createHash("sha256")
                  .update(
                    JSON.stringify({
                      program: Number(req.body.program_id) || null,
                      owner: Number(req.body.owner_id),
                      email,
                    }),
                  )
                  .digest("hex");
          requireValue(
            previous && incoming.review_fingerprint === fingerprint,
            "This inquiry was already reviewed with a different assignment.",
            409,
          );
          return {
            ok: true,
            id: previous.id,
            contact_id: previous.contact_id,
            replayed: true,
          };
        }
        requireValue(
          incoming.status === "Pending",
          "This lead was dismissed.",
          409,
        );
        requireValue(
          req.body.version === incoming.version,
          "This inquiry changed. Refresh before reviewing it.",
          409,
        );
        const { opportunity, contact } = convertIncoming(
          req.user,
          incoming,
          req.body,
        );
        return {
          ok: true,
          id: opportunity.id,
          contact_id: contact.id,
          replayed: false,
        };
      });
      res.json(result);
    } catch (error) {
      next(error);
    }
  });
}

