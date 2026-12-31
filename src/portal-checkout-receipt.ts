/** A checkout link is not proof of payment. Navigate only after receiving an
 * explicit checkout identifier and an absolute HTTPS link without credentials. */
export function portalCheckoutUrl(value: unknown): string | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { id, url } = value as Record<string, unknown>;
  if (typeof id !== "string" || !id.trim() || typeof url !== "string")
    return null;
  try {
    const link = new URL(url);
    if (
      link.protocol === "https:" &&
      link.hostname &&
      !link.username &&
      !link.password
    )
      return link.href;
  } catch {
    // Invalid receipt; do not navigate.
  }
  return null;
}
