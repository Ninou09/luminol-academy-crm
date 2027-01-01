-- Persistent, account-scoped budget for privileged backup reauthentication.
CREATE TABLE backup_step_up_attempts (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  attempts INTEGER NOT NULL,
  window_start INTEGER NOT NULL
);
