import { createHash } from "node:crypto";
import { one, insert, run, transaction, audit, now } from "./db.mjs";
import { normalizePhone } from "./n8n-intake.mjs";

const hash = (value) => createHash("sha256").update(value).digest("hex");
const fail = (message, status = 400) => {
  throw Object.assign(new Error(message), { status });
};
const unavailable =
  "This chat session is no longer available. Start a new conversation or contact the academy.";
const conflict =
  "A callback request is already recorded for this conversation. Contact the academy.";
const ttl = 60 * 60 * 1000;

export function isPublicChatSessionCurrent(session, time = Date.now()) {
  if (!session) return false;
  const age = time - Date.parse(session.created_at);
  return Number.isFinite(age) && age >= 0 && age < ttl;
}

/** Record only reply-contact details as a pending v2 inquiry. A phone number
 * is not identity proof; the existing manual review workflow must decide
 * whether a candidate contact is the same person. Never store transcripts. */
export function queuePublicChatCallback(session, body, lang) {
  if (body.consent !== true)
    fail("Please agree to be contacted about this request.");
  if (
    typeof body.name !== "string" ||
    !body.name.trim() ||
    body.name.trim().length > 100
  )
    fail("Enter a valid name.");
  const name = body.name.trim();
  const phone = normalizePhone(body.phone);
  if (!phone) fail("Enter a valid phone number.");
  if (!isPublicChatSessionCurrent(session)) fail(unavailable, 409);
  const language =
    lang === "ar" ? "العربية" : lang === "en" ? "English" : "Français";
  const fingerprint = hash(
    JSON.stringify({
      name,
      phone,
      language,
      consent_scope: "ENQUIRY_REPLY_ONLY",
    }),
  );
  const externalId = "website-chat:" + hash(session.token);
  return transaction(() => {
    const current = one(
      "SELECT * FROM bot_sessions WHERE id=? AND token=?",
      session.id,
      session.token,
    );
    if (!isPublicChatSessionCurrent(current)) fail(unavailable, 409);
    // Old sessions may already have written a direct CRM contact under the
    // legacy workflow. Never create a second request for those sessions.
    if (current.contact_id != null) fail(conflict, 409);
    const previous = one(
      "SELECT id, fingerprint, task_id FROM incoming_inquiries WHERE external_id=?",
      externalId,
    );
    if (previous) {
      if (
        previous.fingerprint !== fingerprint ||
        !Number.isSafeInteger(previous.task_id) ||
        previous.task_id <= 0 ||
        !one("SELECT id FROM tasks WHERE id=?", previous.task_id)
      )
        fail(conflict, 409);
      return { intake_id: previous.id, task_id: previous.task_id };
    }
    const advisor =
      one(
        "SELECT id FROM users WHERE role='admissions' AND active=1 ORDER BY id LIMIT 1",
      ) ||
      one(
        "SELECT id FROM users WHERE role='admin' AND active=1 ORDER BY id LIMIT 1",
      );
    if (!advisor) fail("Callback requests are temporarily unavailable.", 503);
    const at = now();
    const intakeId = insert("incoming_inquiries", {
      external_id: externalId,
      fingerprint,
      name,
      email: "",
      phone,
      language,
      consent: 1,
      contract_version: 2,
      consent_scope: "ENQUIRY_REPLY_ONLY",
      preferred_contact: "PHONE",
      service_type: "Other",
      course_interest: "Website chat callback",
      source: "website",
      campaign: "",
      submitted_at: at,
      received_at: at,
      owner_id: advisor.id,
    });
    const taskId = insert("tasks", {
      contact_id: null,
      owner_id: advisor.id,
      title: "Rappeler (chat du site)",
      due_at: at,
      priority: "High",
      status: "Open",
      created_at: at,
      version: 1,
    });
    run("UPDATE incoming_inquiries SET task_id=? WHERE id=?", taskId, intakeId);
    audit(
      advisor.id,
      null,
      `Website chat callback #${intakeId} received for review.`,
      "admissions",
      "internal",
    );
    return { intake_id: intakeId, task_id: taskId };
  });
}
