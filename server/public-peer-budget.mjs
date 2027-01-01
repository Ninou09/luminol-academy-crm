import { createHash } from "node:crypto";
import { one, run, transaction, isHosted } from "./db.mjs";
import { requestPeer } from "./request-peer.mjs";

const limits = Object.freeze({ form: 5, bot: 41 });
const windowMs = 10 * 60 * 1000;

// Keep the prior rolling thresholds, but share them through the workspace
// database across processes and hosted instances. No raw address is stored;
// a hash is pseudonymous metadata, not anonymous data.
export function consumePublicPeerBudget(req, scope) {
  if (!Object.hasOwn(limits, scope)) throw new Error("Unknown public budget.");
  const peer = createHash("sha256")
    .update(scope + "\0" + requestPeer(req, isHosted))
    .digest("hex");
  const time = Date.now();
  return transaction(() => {
    run(
      "DELETE FROM public_peer_budget WHERE attempted_at<=?",
      time - windowMs,
    );
    const used = one(
      "SELECT COUNT(*) AS n FROM public_peer_budget WHERE scope=? AND peer_hash=?",
      scope,
      peer,
    ).n;
    if (used >= limits[scope]) return false;
    run(
      "INSERT INTO public_peer_budget(scope,peer_hash,attempted_at) VALUES (?,?,?)",
      scope,
      peer,
      time,
    );
    return true;
  });
}
