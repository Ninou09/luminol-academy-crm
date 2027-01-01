import { isIP } from "node:net";

function address(value) {
  if (typeof value !== "string") return null;
  const ip = value.trim().toLowerCase();
  if (!isIP(ip)) return null;
  const mapped = ip.startsWith("::ffff:") && isIP(ip.slice(7)) === 4;
  return mapped ? ip.slice(7) : ip;
}

/** A direct/standalone server does not have a trusted forwarding proxy.
 * Only the Vercel runtime supplies the documented platform IP headers.
 * Reject malformed or multi-valued headers instead of creating arbitrary keys.
 */
export function requestPeer(req, hosted) {
  if (hosted) {
    const platform =
      address(req.headers?.["x-vercel-forwarded-for"]) ??
      address(req.headers?.["x-real-ip"]);
    if (platform) return platform;
  }
  return address(req.socket?.remoteAddress) ?? "unknown";
}
