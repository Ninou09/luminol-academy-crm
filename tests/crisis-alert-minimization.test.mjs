import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { randomBytes } from "node:crypto";

// A fresh in-memory fixture, with transport intercepted before any SDK code.
process.env.VERCEL = "1";
process.env.SEED_SAMPLE_DATA = "0";
process.env.ADMIN_EMAIL = "synthetic-owner@example.test";
process.env.ADMIN_PASSWORD = randomBytes(24).toString("base64url");
process.env.WHATSAPP_TOKEN = "synthetic-not-a-real-token";
process.env.WHATSAPP_PHONE_ID = "synthetic";
process.env.WHATSAPP_API_URL = "http://127.0.0.1:1";
process.env.WHATSAPP_TEMPLATE = "";
process.env.ANTHROPIC_API_KEY = "";
const { withDatabase, initializeDatabase, insert, run, now, one } =
  await import("../server/db.mjs");
const { handleIncoming } = await import("../server/smart.mjs");

test("urgent specialist alert contains no private name or message content", async (t) => {
  const database = new DatabaseSync(":memory:");
  t.after(() => database.close());
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    calls.push({ url: String(url), data: JSON.parse(init.body) });
    return new Response("{}", { status: 200 });
  });
  await withDatabase(database, async () => {
    initializeDatabase();
    const name = "SYNTHETIC PRIVATE PERSON";
    const message = "violence SYNTHETIC PRIVATE MESSAGE XYZZY";
    const contactId = insert("contacts", {
      name,
      email: "synthetic-visitor@example.test",
      phone: "+213000000002",
      language: "French",
      consent: 0,
      guardian: "",
      notes: "",
      created_at: now(),
    });
    insert("conversations", {
      contact_id: contactId,
      status: "Open",
      assignee_id: null,
      updated_at: now(),
    });
    run(
      "UPDATE settings SET crisis_alert_phone=?,bot_mode='off' WHERE id=1",
      "+213000000003",
    );
    const result = await handleIncoming(contactId, message, null);
    assert.equal(result.intent, "urgent");
    assert.equal(result.sent, false); // client bot is off; alert still reaches the simulated specialist.
    assert.equal(
      one("SELECT urgent FROM conversations WHERE contact_id=?", contactId)
        .urgent,
      1,
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "http://127.0.0.1:1/synthetic/messages");
    assert.equal(calls[0].data.to, "213000000003");
    const text = calls[0].data.text.body;
    assert.match(text, /URGENT.*CRM/);
    assert.equal(text.includes(name), false);
    assert.equal(text.includes(message), false);
  });
});
