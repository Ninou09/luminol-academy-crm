# Owner access synthetic outbox rehearsal

This is an isolated SQLite persistence rehearsal for the v1 contract in
[PORTAL_OWNER_ACCESS_DECISIONS.md](PORTAL_OWNER_ACCESS_DECISIONS.md).
It does not activate a production grant, registration, payment, integration,
or sender. The current CRM registry and contact association remain unchanged;
the missing immutable real course/cohort/enrollment mapping and independent
payment authority described in the previous phases are still release gates.

## Separate disabled-by-default repository

- `server/synthetic-owner-access-outbox.mjs` exposes
  `createSyntheticOwnerAccessOutbox(db, { enableSyntheticFixtures: true })`.
  Omit the explicit Boolean capability and it refuses before reading or
  modifying the supplied database. It never imports the CRM database or reads
  an environment flag, connection string, credentials, or network.
- `server/synthetic-migrations/001-owner-access-outbox.sql` is an additive
  migration for a **dedicated disposable synthetic-fixture database only**.
  This separate directory is outside `server/db.mjs`'s application migration
  scanner and the repository is not imported by runtime routes. The repository
  refuses unrelated or incompatible schemas before initialization; it accepts
  an empty caller-supplied SQLite connection or its exact dedicated schema and
  validates the synthetic metadata and schema on each operation.
- Supply only the previous phase's fictional owner/association/mapping/request
  and hypothetical independent payment-evidence fixtures. No caller history is
  accepted; history is read from the database under the same write lock.
  Role/account checks are simulations, not a way to authenticate a real owner.

## Atomicity, identity and receipts

`enqueue` runs under `BEGIN IMMEDIATE`. The established pure constructor checks
the explicit simulated owner's confirmation, exact immutable binding, decision,
separate hypothetical payment evidence, complete audit, IDs, replay, and
contiguous enrollment version. New acceptance writes two independent tables:

1. `synthetic_owner_access_audit`: append-only audit with the complete local
   synthetic decision, binding and (when paid) proof fixture, command ID,
   unique decision/evidence references, enrollment sequence, canonical local
   JSON and its SHA-256 digest.
2. `synthetic_owner_access_outbox`: exact v1 wire JSON, its SHA-256 digest,
   stable local receipt ID derived from the durable command ID, enqueue time
   from the fixture, and immutable `NOT_SENT` delivery state.

Mutual foreign keys (the audit-to-outbox reference is initially deferred)
prevent committing one without the other; SQL uniqueness, append triggers and
fixed wire binding prevent version gaps, duplicate decision/evidence IDs,
enrollment remapping, timestamp regression and post-revocation changes. Foreign
keys and recursive triggers must remain enabled. No UPDATE or DELETE is
supported on the history or outbox; no transport attempt/delivery state exists.

If a write is interrupted before commit, neither row nor receipt is recorded.
If interrupted after commit, a retry of the exact request returns the original
receipt, never another outbox row. A conflicting replay or new command following
a terminal revoke is rejected. A version-one revoke can cancel an admission
before its first grant. A historical receipt can still be read after a later
revoke, but never recreates or schedules the previous grant.

A local `fixture-enqueued` or `fixture-replayed` result exposes only the
receipt (scope, opaque receipt/command ID, canonical payload and audit hashes,
fixture enqueue timestamp, delivery state), not the executable payload.
`getReceipt(commandId)` verifies ledger/outbox pairing, canonical JSON/hash
agreement, exact wire projection and structural consistency of the complete
synthetic history before returning that receipt. The fixture-only
`verifyFixtureAcknowledgment(expectedCommandId, acknowledgment)` compares a
separately selected command ID against the exact Portal synthetic ACK schema:

```json
{
  "kind": "ACCEPT",
  "contract_version": 1,
  "scope": "ACCOUNT_ADMINISTRATION_ONLY",
  "command_id": "crm:access-decision:00000000-0000-4000-8000-000000000001",
  "payload_sha256": "80ba1e34688ee68ad6daae0fdc58626d02b87bf26662ebadac63571292636e76",
  "liveApplyEligible": false
}
```

This digest is for the fictional canonical `GRANT_FREE` command in the test
fixture, not a signature. Only `ACCEPT` or `REPLAY`, exact v1 shape, scope,
expected ID and stored canonical payload digest can match. Unknown, changed,
malformed or unexpected live acknowledgments are review results, not successes;
corrupted persisted history fails integrity checks. An exact older ACK can
still match its immutable receipt after a revoke, with no executable command.
Both matching and rejected comparisons are read-only: the local durable receipt
remains `NOT_SENT`, and no delivery or access is inferred. Plain fixture hashes
are restricted to the opaque strict access-command shape, not private links or
sensitive data. The repository still has no sender, no authenticated remote
receipt, and no method to mark a command delivered.

Every result and receipt has `liveDispatchEligible: false` and
`liveAccessGranted: false`. Local hashes detect inconsistent stored artifacts;
they are not signatures or authenticated transport proof and cannot protect
against an administrator who rewrites a whole database coherently. A local
receipt proves only local synthetic persistence. It is not proof of receipt
by the Portal or evidence of live-owner approval.

## Verification

Run the related dependency-free Node 24 fixture groups:

```sh
node --test tests/synthetic-owner-access-outbox.test.mjs tests/synthetic-owner-access-decision.test.mjs tests/synthetic-paid-allocation.test.mjs
```

The outbox groups exercise default denial and unrelated-database refusal,
restart persistence, duplicate replay with byte digests, exact binding and
financial proof conflicts, terminal revoke, interrupted dual writes, immutable
SQL and mutual foreign keys, schema/hash corruption, and two simultaneous
independent SQLite writers for the same command. All database records are
invented fixtures in memory or temporary files; no current CRM records are read.

## Still required before a live integration

A separately approved real authority model and immutable CRM↔Portal mapping,
independently proven and fresh financial records, transactional owner-only
server workflow, data handling/retention and credential approvals, narrowly
scoped authenticated sender/receiver, verified exact remote receipt/replay
semantics, retry/cancellation/outbox retention policy, and isolated end-to-end
rehearsal. This local schema must not be copied to production or used to
manufacture an approval or a paid receipt. Zoom publication, actual attendance
and Top Coins remain separate release gates. Deployment remains disabled.
