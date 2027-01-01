import { DatabaseSync } from "node:sqlite";

// Only call on an isolated recovery copy, never the active workspace. The
// business records remain intact; old short-lived access credentials do not.
export function scrubBackupCredentials(copyPath) {
  const copy = new DatabaseSync(copyPath);
  try {
    copy.exec(`
      PRAGMA journal_mode=DELETE;
      PRAGMA secure_delete=ON;
      BEGIN IMMEDIATE;
      DELETE FROM auth_sessions;
      DELETE FROM password_resets;
      DELETE FROM bot_sessions;
      COMMIT;
    `);
  } finally {
    copy.close();
  }
}
