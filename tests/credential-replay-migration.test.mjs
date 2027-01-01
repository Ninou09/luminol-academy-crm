import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";

test("sealing historic credentials retains ordinary idempotent receipts and keys", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(
    "CREATE TABLE idempotency(key TEXT NOT NULL,user_id INTEGER NOT NULL,fingerprint TEXT NOT NULL,response TEXT NOT NULL,PRIMARY KEY(key,user_id))",
  );
  const values = [
    { token: "synthetic-link" },
    { secret: "synthetic-secret" },
    { uri: "otpauth://totp/synthetic" },
    { key: "lum_synthetic" },
    { path: "/api/public/calendar/synthetic.ics" },
    { id: 7, amount: 12345 },
    { ok: true, path: "/safe/ordinary" },
    { key: "business-record-key" },
  ];
  for (const [i, value] of values.entries())
    db.prepare("INSERT INTO idempotency VALUES (?,1,?,?)").run(
      `synthetic-${i}`,
      `fingerprint-${i}`,
      JSON.stringify(value),
    );
  db.prepare(
    "INSERT INTO idempotency VALUES ('malformed',1,'fingerprint-malformed','not-json')",
  ).run();
  const migration = readFileSync(
    new URL(
      "../server/migrations/025_seal_credential_replays.sql",
      import.meta.url,
    ),
    "utf8",
  );
  db.exec("BEGIN IMMEDIATE");
  db.exec(migration);
  db.exec("COMMIT");
  const rows = db
    .prepare("SELECT key,fingerprint,response FROM idempotency ORDER BY key")
    .all();
  assert.equal(rows.length, values.length + 1);
  for (let i = 0; i < values.length; i++) {
    const row = rows.find((x) => x.key === `synthetic-${i}`);
    assert.equal(row.fingerprint, `fingerprint-${i}`);
    assert.deepEqual(
      JSON.parse(row.response),
      i < 5 ? { credentialAlreadyIssued: true } : values[i],
    );
  }
  assert.equal(rows.find((x) => x.key === "malformed").response, "not-json");
  db.exec(migration);
  assert.deepEqual(
    db
      .prepare("SELECT key,fingerprint,response FROM idempotency ORDER BY key")
      .all(),
    rows,
  );
});
