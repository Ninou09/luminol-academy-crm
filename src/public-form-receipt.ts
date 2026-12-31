export const FORM_RETRY_WINDOW_MS = 50 * 60 * 1000;
export const FORM_MIN_ELAPSED_MS = 2500;
export const FORM_UNCERTAIN =
  "We could not confirm your enquiry. Retry the same request here, or contact the academy before sending another one.";
export const FORM_EXPIRED =
  "We could not confirm your enquiry. Please contact the academy before sending another one.";
export const FORM_CONFLICT =
  "We could not verify this enquiry. Please contact the academy.";
export const FORM_UNAVAILABLE =
  "The original enquiry is no longer available. Please contact the academy.";
export const FORM_PREVIEW = "Preview only. No enquiry will be sent.";
export const FORM_WAIT = "Please wait a moment before sending your enquiry.";
export const FORM_RETRY = "Retry the same enquiry";
export function hasSavedEnquiryReceipt(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const r = value as Record<string, unknown>;
  const positive = (v: unknown) =>
    typeof v === "number" && Number.isSafeInteger(v) && v > 0;
  return r.ok === true && positive(r.contact_id) && positive(r.opportunity_id);
}
