import { test } from "node:test";
import assert from "node:assert/strict";
import {
  integrationStatusLabel,
  statusCountLabel,
  validSystemStatus,
} from "../src/system-status.ts";

const snapshot = () => ({
  time: "2026-12-31T12:00:00Z",
  hosted: false,
  databaseBytes: 1234,
  lastBackup: "",
  lastFlowRun: "",
  integrationCheck: "configuration-only",
  integrations: {
    blob: false,
    cron: true,
    whatsapp: false,
    mail: true,
    chargily: false,
    ai: true,
    push: false,
  },
  counts: { contacts: 0 },
  migrations: [],
  errors: [],
  inquiryReviewQueue: { pending: 0 },
});
test("status snapshot accepts the explicit configuration-only contract", () => {
  assert.equal(validSystemStatus(snapshot()), true);
  assert.equal(
    validSystemStatus({
      ...snapshot(),
      lastBackup: "2026-12-30",
      errors: [
        {
          id: 1,
          created_at: "2026-12-31T12:00:00Z",
          reference: "01234567-abcd-4abc-8abc-0123456789ab",
        },
      ],
    }),
    true,
  );
});
test("malformed or obsolete status snapshots fail closed", () => {
  for (const payload of [
    null,
    [],
    { status: "ok" },
    { ...snapshot(), integrationCheck: undefined },
    { ...snapshot(), integrations: { blob: true } },
    { ...snapshot(), time: "not a time" },
    { ...snapshot(), lastBackup: "unknown" },
    { ...snapshot(), counts: { contacts: -1 } },
    {
      ...snapshot(),
      errors: [
        {
          id: 1,
          created_at: "2026-12-31T12:00:00Z",
          reference: "synthetic-token",
        },
      ],
    },
    { ...snapshot(), inquiryReviewQueue: [] },
  ]) {
    assert.equal(validSystemStatus(payload), false);
  }
});
test("configured is not connected, and local storage is not a cloud backup", () => {
  assert.equal(integrationStatusLabel(true), "configured, not verified");
  assert.equal(integrationStatusLabel(false), "not set up");
  assert.equal(
    integrationStatusLabel(true, true),
    "Not applicable (local database)",
  );
  assert.equal(
    integrationStatusLabel(false, true),
    "Not applicable (local database)",
  );
});

test("known database counts use readable labels instead of internal keys", () => {
  assert.equal(statusCountLabel("contacts"), "Clients");
  assert.equal(statusCountLabel("users"), "Staff");
  assert.equal(statusCountLabel("__proto__"), null);
  assert.equal(statusCountLabel("private_internal_key"), null);
});
