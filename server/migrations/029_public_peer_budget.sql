-- Short-lived rolling admission budgets, shared by durable snapshots.
CREATE TABLE public_peer_budget (
  id INTEGER PRIMARY KEY,
  scope TEXT NOT NULL CHECK(scope IN ('form','bot')),
  peer_hash TEXT NOT NULL CHECK(length(peer_hash)=64),
  attempted_at INTEGER NOT NULL
);
CREATE INDEX public_peer_budget_cutoff ON public_peer_budget(attempted_at);
CREATE INDEX public_peer_budget_lookup ON public_peer_budget(scope,peer_hash,attempted_at);
