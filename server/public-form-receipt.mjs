import { createHash } from "node:crypto";
import { one, run, insert } from "./db.mjs";

const uuidV4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const salted = (key, value) => sha256(key + "\0" + JSON.stringify(value));
const TTL_MS = 60 * 60 * 1000;
const fail = (message, code) => {
  throw Object.assign(new Error(message), { status: 409, extra: { code } });
};
const str = (v, max = 1000) =>
  String(v ?? "")
    .trim()
    .slice(0, max);

export function publicFormRequestIdentity(rawKey, slug, body) {
  if (typeof rawKey !== "string" || !uuidV4.test(rawKey)) return null;
  const key = rawKey.toLowerCase();
  const answers =
    body.answers &&
    typeof body.answers === "object" &&
    !Array.isArray(body.answers)
      ? body.answers
      : {};
  // Stable across JSON key order. Preserve trimmed values used by the intake.
  const entries = Object.keys(answers)
    .sort()
    .map((k) => [k, str(answers[k])]);
  const lang = body.lang === "ar" || body.lang === "en" ? body.lang : "fr";
  return {
    key,
    keyHash: sha256(key),
    requestHash: salted(key, [
      slug,
      entries,
      body.consent === true,
      lang,
      str(body.utm, 100),
    ]),
    lang,
  };
}
function receiptFingerprint(key, form, contact, opportunity) {
  return salted(key, [
    form.id,
    form.created_at,
    contact.id,
    contact.created_at,
    opportunity.id,
    opportunity.contact_id,
    opportunity.created_at,
    opportunity.source,
  ]);
}
/** Called from the same transaction that creates the enquiry. */
export function readPublicFormReceipt(identity, time) {
  run("DELETE FROM public_form_receipts WHERE expires_at<=?", time);
  const prev = one(
    "SELECT * FROM public_form_receipts WHERE key_hash=?",
    identity.keyHash,
  );
  if (!prev) return null;
  if (prev.request_hash !== identity.requestHash)
    fail("This enquiry request key was already used.", "FORM_KEY_CONFLICT");
  const form =
    prev.form_id === null
      ? null
      : one("SELECT id,created_at FROM forms WHERE id=?", prev.form_id);
  const contact =
    prev.contact_id === null
      ? null
      : one("SELECT id,created_at FROM contacts WHERE id=?", prev.contact_id);
  const opportunity =
    prev.opportunity_id === null
      ? null
      : one(
          "SELECT id,contact_id,created_at,source FROM opportunities WHERE id=?",
          prev.opportunity_id,
        );
  if (
    !form ||
    !contact ||
    !opportunity ||
    opportunity.contact_id !== contact.id ||
    receiptFingerprint(identity.key, form, contact, opportunity) !==
      prev.receipt_hash
  )
    fail(
      "The original enquiry is no longer available. Please contact the academy.",
      "FORM_RECEIPT_UNAVAILABLE",
    );
  return { contact_id: contact.id, opportunity_id: opportunity.id };
}
export function storePublicFormReceipt(
  identity,
  form,
  contact,
  opportunityId,
  time,
) {
  const opportunity = one(
    "SELECT id,contact_id,created_at,source FROM opportunities WHERE id=?",
    opportunityId,
  );
  insert("public_form_receipts", {
    key_hash: identity.keyHash,
    request_hash: identity.requestHash,
    receipt_hash: receiptFingerprint(identity.key, form, contact, opportunity),
    form_id: form.id,
    contact_id: contact.id,
    opportunity_id: opportunityId,
    expires_at: time + TTL_MS,
  });
}
