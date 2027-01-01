-- Account-level sign-in budget, independent of booking and peer rate limits.
CREATE TABLE staff_login_budget (
  account_hash TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL CHECK(attempts BETWEEN 1 AND 21),
  window_start INTEGER NOT NULL
);
CREATE INDEX staff_login_budget_window ON staff_login_budget(window_start);
