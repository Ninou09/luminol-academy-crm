import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import { request as httpsRequest } from "node:https";

// Conservative public-unicast policy for hosted webhooks. See the IANA IPv4
// and IPv6 special-purpose registries. It is not a statement of actual routing
// reachability, and does not replace an approved destination or network ACL.
const blockedV4 = new BlockList();
for (const [prefix, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
])
  blockedV4.addSubnet(prefix, bits, "ipv4");
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
const blockedV6 = new BlockList();
for (const [prefix, bits] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3ffe::", 16],
  ["3fff::", 20],
])
  blockedV6.addSubnet(prefix, bits, "ipv6");

export function isPublicWebhookAddress(address) {
  if (typeof address !== "string" || address.includes("%")) return false;
  const family = isIP(address);
  return family === 4
    ? !blockedV4.check(address, "ipv4")
    : family === 6 &&
        globalV6.check(address, "ipv6") &&
        !blockedV6.check(address, "ipv6");
}
function hostnameOf(url) {
  return url.hostname.replace(/^\[|\]$/g, "");
}
function hostedDestination(value) {
  const text = String(value);
  if (!/^https:\/\//i.test(text) || /[\s\\]/.test(text))
    throw new Error("Invalid hosted webhook destination");
  const url = new URL(text);
  const host = hostnameOf(url);
  if (
    url.protocol !== "https:" ||
    !host ||
    url.username ||
    url.password ||
    url.hash ||
    (isIP(host) && !isPublicWebhookAddress(host))
  )
    throw new Error("Invalid hosted webhook destination");
  return url;
}
export function hostedWebhookEndpointAllowed(value) {
  try {
    hostedDestination(value);
    return true;
  } catch {
    return false;
  }
}
function withSignal(promise, signal) {
  return new Promise((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener("abort", abort);
      reject(signal.reason);
    };
    if (signal.aborted) {
      promise.catch(() => {});
      abort();
      return;
    }
    signal.addEventListener("abort", abort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}
export async function resolveHostedWebhook(
  value,
  { lookup = dnsLookup, signal = AbortSignal.timeout(4000) } = {},
) {
  const destination = hostedDestination(value);
  const hostname = hostnameOf(destination);
  const literal = isIP(hostname);
  if (signal.aborted) throw signal.reason;
  const answers = literal
    ? [{ address: hostname, family: literal }]
    : await withSignal(
        Promise.resolve().then(() =>
          lookup(hostname, { all: true, verbatim: true }),
        ),
        signal,
      );
  // Refuse the entire answer set if any address is private, special-purpose,
  // malformed or inconsistent. A second DNS resolution must never be used.
  if (
    !Array.isArray(answers) ||
    !answers.length ||
    answers.some(
      (answer) =>
        !answer ||
        typeof answer.address !== "string" ||
        isIP(answer.address) !== answer.family ||
        !isPublicWebhookAddress(answer.address),
    )
  )
    throw new Error("Hosted webhook resolution is not permitted");
  // Prefer IPv4 when both families are public; IPv6-only receivers still work.
  // Pin a single validated answer, never retry another address after delivery.
  const selected = answers.find(({ family }) => family === 4) ?? answers[0];
  return {
    destination,
    hostname,
    address: selected.address,
    family: selected.family,
  };
}

/** Deliver only to the single validated address while preserving the original
 * URL's Host header and TLS verification. The Node HTTPS client does not follow
 * redirects; no proxy or second lookup is needed. */
export async function postHostedWebhook(
  value,
  { headers, body },
  {
    lookup = dnsLookup,
    request = httpsRequest,
    signal = AbortSignal.timeout(4000),
  } = {},
) {
  const target = await resolveHostedWebhook(value, { lookup, signal });
  if (signal.aborted) throw signal.reason;
  const pinnedLookup = (hostname, options, callback) => {
    if (hostname.toLowerCase() !== target.hostname.toLowerCase())
      return callback(new Error("Unexpected webhook hostname"));
    return typeof options === "object" && options.all
      ? callback(null, [{ address: target.address, family: target.family }])
      : callback(null, target.address, target.family);
  };
  return new Promise((resolve, reject) => {
    const req = request(
      target.destination,
      {
        method: "POST",
        headers: { ...headers, "Content-Length": Buffer.byteLength(body) },
        signal,
        agent: false,
        family: target.family,
        autoSelectFamily: false,
        lookup: pinnedLookup,
      },
      (res) => {
        const status = res.statusCode;
        // Only status is needed. Never buffer or follow an arbitrary response body.
        res.on("error", () => {});
        res.destroy();
        if (!Number.isInteger(status) || (status >= 300 && status < 400))
          return reject(new Error("Unexpected webhook response"));
        resolve(String(status));
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}
