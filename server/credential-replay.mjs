// A credential may be returned on its initial authorized issuance, never
// copied into a durable idempotency response or exposed by replay. Ordinary
// business mutations keep their normal idempotent receipts.
const issuancePaths = new Set([
  "/api/account/2fa/setup",
  "/api/api-keys",
  "/api/webhooks",
  "/api/contacts/:id/portal-link",
  "/api/feedback",
  "/api/contacts/:id/intake-link",
]);
export const issuedCredentialReceipt = Object.freeze({
  credentialAlreadyIssued: true,
});
export const credentialReplayMessage =
  "This credential was already issued. For security, it cannot be shown again. Review or regenerate it in the appropriate settings.";
export function isCredentialIssuance(request) {
  const path = request.route?.path;
  return (
    request.method === "POST" &&
    (issuancePaths.has(path) ||
      (path === "/api/me/calendar-feed" && !request.body?.off))
  );
}
export function containsCredentialResponse(result) {
  return (
    !!result &&
    typeof result === "object" &&
    (result.credentialAlreadyIssued === true ||
      typeof result.token === "string" ||
      typeof result.secret === "string" ||
      (typeof result.uri === "string" && result.uri.startsWith("otpauth://")) ||
      (typeof result.key === "string" && result.key.startsWith("lum_")) ||
      (typeof result.path === "string" &&
        result.path.startsWith("/api/public/calendar/")))
  );
}
