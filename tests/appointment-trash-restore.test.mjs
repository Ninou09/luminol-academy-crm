import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";

async function runFixture(t) {
  const folder = await mkdtemp(join(tmpdir(), "crm-trash-appointment-"));
  // Whitelist the environment: the fixture never inherits real provider keys.
  const email = "restore-owner@example.test";
  const password = "SyntheticOwnerPassword!2026";
  const server = spawn(process.execPath, ["server/index.mjs"], {
    env: {
      PATH: process.env.PATH,
      PORT: "0",
      CRM_DB: join(folder, "fixture.sqlite"),
      ADMIN_EMAIL: email,
      ADMIN_PASSWORD: password,
      MAIL_DRY_RUN: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  server.stderr.on("data", (chunk) => {
    stderr += String(chunk);
  });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      const exited = once(server, "exit");
      server.kill();
      await exited;
    }
    await rm(folder, { recursive: true, force: true });
  });
  const base = await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("CRM startup timed out: " + stderr)),
      15000,
    );
    server.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`CRM exited (${code}): ${stderr}`));
    });
    let output = "";
    server.stdout.on("data", (chunk) => {
      output += String(chunk);
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (match) {
        clearTimeout(timer);
        resolve(match[0]);
      }
    });
  });
  let cookie;
  async function request(
    path,
    body,
    method = body === undefined ? "GET" : "POST",
  ) {
    const res = await fetch(base + "/api" + path, {
      method,
      headers: {
        ...(cookie ? { Cookie: cookie } : {}),
        ...(body === undefined
          ? {}
          : {
              "Content-Type": "application/json",
              "Idempotency-Key": crypto.randomUUID(),
            }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    cookie = res.headers.get("set-cookie")?.split(";")[0] || cookie;
    return { status: res.status, body: await res.json() };
  }
  async function ok(path, body, method) {
    const response = await request(path, body, method);
    assert.equal(response.status, 200, JSON.stringify(response.body));
    return response.body;
  }
  await ok("/login", { email, password });
  return { request, ok };
}

for (const deleteContact of [false, true]) {
  test(`trash restore preserves contact binding when an appointment ID is reused (${deleteContact ? "contact deletion" : "appointment deletion"})`, async (t) => {
    const { request, ok } = await runFixture(t);
    const first = await ok("/contacts", {
      name: "Synthetic first client",
      email: "first@example.test",
    });
    const second = await ok("/contacts", {
      name: "Synthetic second client",
      email: "second@example.test",
    });
    const slot = {
      kind: "Psychology consultation",
      staff_id: 1,
      starts_at: "2027-03-01T09:00:00.000Z",
      ends_at: "2027-03-01T10:00:00.000Z",
      allow_overlap: true,
    };
    const original = await ok("/appointments", {
      ...slot,
      contact_id: first.id,
      title: "Synthetic original appointment",
    });
    const note = "Synthetic private note for the first client only";
    await ok(`/appointments/${original.id}/note`, { text: note, contact_id: first.id });
    await ok(
      deleteContact ? `/contacts/${first.id}` : `/appointments/${original.id}`,
      {},
      "DELETE",
    );
    let state = await ok("/state");
    const kind = deleteContact ? "contacts" : "appointments";
    const entry = state.trash.find((row) => row.kind === kind);
    assert.ok(entry);
    assert.equal(state.sessionNotes.length, 0);

    const replacement = await ok("/appointments", {
      ...slot,
      contact_id: second.id,
      title: "Synthetic replacement appointment",
    });
    // SQLite INTEGER PRIMARY KEY can reuse the deleted highest ID; demonstrate
    // this using only normal CRM requests, not manual database changes.
    assert.equal(replacement.id, original.id);
    const refused = await request(`/trash/${entry.id}/restore`, {});
    state = await ok("/state");
    const noteContact = state.sessionNotes.map(
      (row) =>
        state.appointments.find(
          (appointment) => appointment.id === row.appointment_id,
        )?.contact_id,
    );
    assert.deepEqual(
      noteContact,
      [],
      "No note may bind to the replacement appointment's client",
    );
    assert.equal(refused.status, 409, JSON.stringify(refused.body));
    assert.match(refused.body.error, /appointment.*number/i);
    state = await ok("/state");
    assert.ok(state.trash.some((row) => row.id === entry.id));
    assert.equal(state.appointments.length, 1);
    assert.equal(state.appointments[0].contact_id, second.id);
    assert.equal(
      state.appointments[0].title,
      "Synthetic replacement appointment",
    );
    assert.equal(state.sessionNotes.length, 0);
    if (deleteContact)
      assert.ok(!state.contacts.some((row) => row.id === first.id));

    // When the conflicting ID is free, restore the original record and confirm
    // that the note belongs to its original appointment and client.
    await ok(`/appointments/${replacement.id}`, {}, "DELETE");
    await ok(`/trash/${entry.id}/restore`, {});
    state = await ok("/state");
    assert.ok(!state.trash.some((row) => row.id === entry.id));
    assert.ok(state.contacts.some((row) => row.id === first.id));
    assert.equal(state.appointments.length, 1);
    assert.equal(state.appointments[0].id, original.id);
    assert.equal(state.appointments[0].contact_id, first.id);
    assert.equal(state.sessionNotes.length, 1);
    assert.equal(state.sessionNotes[0].appointment_id, original.id);
    assert.equal(state.sessionNotes[0].text, note);
  });
}
