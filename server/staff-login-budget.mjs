import { createHash } from "node:crypto";
import { one, run, transaction, insert, now } from "./db.mjs";

const windowMs = 10 * 60000;
const maxAttempts = 20;

/** Never store the entered address in the transient account budget. */
export function reserveStaffLogin(address, time = Date.now()) {
  const key = createHash("sha256").update(address).digest("hex");
  return transaction(() => {
    run(
      "DELETE FROM staff_login_budget WHERE window_start<=?",
      time - windowMs,
    );
    // Once exhausted, don't keep increasing the counter or extend its window.
    const row = one(
      `INSERT INTO staff_login_budget(account_hash,attempts,window_start) VALUES (?,1,?)
       ON CONFLICT(account_hash) DO UPDATE SET attempts=attempts+1
       WHERE staff_login_budget.attempts<=?
       RETURNING attempts,window_start`,
      key,
      time,
      maxAttempts,
    );
    const permitted = !!row && row.attempts <= maxAttempts;
    return { key, permitted };
  });
}

export function clearStaffLogin(key) {
  if (key) run("DELETE FROM staff_login_budget WHERE account_hash=?", key);
}

/** Apply the existing journal size policy even when all attempts fail. */
export function recordStaffSignIn(userId, address, success, device) {
  transaction(() => {
    insert("login_events", {
      user_id: userId,
      email: address,
      success: success ? 1 : 0,
      device,
      created_at: now(),
    });
    run(
      "DELETE FROM login_events WHERE id NOT IN (SELECT id FROM login_events ORDER BY id DESC LIMIT 2000)",
    );
  });
}
