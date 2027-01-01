import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { randomBytes, randomUUID } from "node:crypto";

async function fixture(t) {
  const email = "synthetic-intake-owner@example.test",
    password = randomBytes(24).toString("base64url");
  const child = spawn(process.execPath, ["server/index.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: {
      PATH: process.env.PATH || "",
      NODE_ENV: "test",
      CRM_DB: ":memory:",
      VERCEL: "0",
      SEED_SAMPLE_DATA: "0",
      ADMIN_EMAIL: email,
      ADMIN_PASSWORD: password,
      PORT: "0",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = once(child, "exit");
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill();
      await exited;
    }
  });
  child.stderr.resume();
  const lines = createInterface({ input: child.stdout });
  const origin = await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("fixture startup timeout")),
      15000,
    );
    lines.on("line", (line) => {
      const m = line.match(
        /^Luminol Academy CRM: (http:\/\/127\.0\.0\.1:\d+)$/,
      );
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    child.once("exit", () => {
      clearTimeout(timer);
      reject(new Error("fixture exited"));
    });
  });
  let cookie;
  async function request(
    path,
    body,
    header = {},
    method = "POST",
    staff = true,
  ) {
    const res = await fetch(origin + "/api" + path, {
      method: body === undefined ? "GET" : method,
      headers: {
        ...(staff && cookie ? { cookie } : {}),
        ...(body === undefined
          ? {}
          : {
              "content-type": "application/json",
              "idempotency-key": randomUUID(),
            }),
        ...header,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    return {
      status: res.status,
      data: await res.json(),
      cookie: res.headers.get("set-cookie")?.split(";")[0],
    };
  }
  const login = await request("/login", { email, password });
  assert.equal(login.status, 200);
  cookie = login.cookie;

  const state = () => request("/state");
  const field = (entity, kind = "text", options = []) =>
    request("/custom-fields", {
      entity,
      kind,
      options,
      label: "Synthetic " + entity + " " + kind,
    });
  const contact = (name, email, phone) =>
    request("/contacts", { name, email, phone, consent: true });
  const val = (field_id, record_id, value) =>
    request("/custom-values", { field_id, record_id, value }, {}, "PUT");
  const form = (field_id, type = "text") =>
    request("/forms", {
      title: "Synthetic mapped form",
      consent_text: "Reply only",
      fields: [
        { key: "n", label: "Name", map: "name", type: "text", required: true },
        {
          key: "p",
          label: "Phone",
          map: "phone",
          type: "phone",
          required: true,
        },
        { key: "e", label: "Email", map: "email", type: "email" },
        {
          key: "v",
          label: "Submitted answer",
          map: "custom:" + field_id,
          type,
        },
      ],
    });
  const send = (slug, answers) =>
    request(
      "/public/forms/" + slug,
      {
        answers,
        elapsed_ms: 9000,
        consent: true,
      },
      {},
      "POST",
      false,
    );
  return {
    state,
    field,
    contact,
    val,
    form,
    send,
    deleteField: (id) => request("/custom-fields/" + id, {}, {}, "DELETE"),
  };
}
test(
  "a public enquiry cannot overwrite a staff-maintained customer custom field",
  { timeout: 30000 },
  async (t) => {
    const f = await fixture(t);
    const c = await f.contact(
      "Synthetic Existing",
      "synthetic-existing@example.test",
      "0555123001",
    );
    assert.equal(c.status, 200);
    const id = c.data.id;
    const field = await f.field("contact");
    assert.equal(field.status, 200);
    assert.equal(
      (await f.val(field.data.id, id, "Staff verified")).status,
      200,
    );
    const form = await f.form(field.data.id);
    assert.equal(form.status, 200);
    const reply = await f.send(form.data.slug, {
      n: "Synthetic Existing",
      p: "0555123001",
      e: "synthetic-existing@example.test",
      v: "Unverified answer",
    });
    assert.equal(reply.status, 200);
    const s = (await f.state()).data;
    assert.equal(
      s.customValues.find(
        (v) => v.field_id === field.data.id && v.record_id === id,
      ).value,
      "Staff verified",
    );
    assert.ok(
      s.opportunities.some(
        (o) => o.contact_id === id && o.notes.includes("Unverified answer"),
      ),
    );
    const fresh = await f.send(form.data.slug, {
      n: "Synthetic New",
      p: "0555123002",
      e: "synthetic-new@example.test",
      v: "New answer",
    });
    assert.equal(fresh.status, 200);
    const next = (await f.state()).data;
    const newContact = next.contacts.find(
      (c) => c.email === "synthetic-new@example.test",
    );
    assert.ok(newContact);
    assert.equal(
      next.customValues.find(
        (v) => v.field_id === field.data.id && v.record_id === newContact.id,
      ).value,
      "New answer",
    );
  },
);
test(
  "public forms accept only contact custom-field mappings and keep invalid answers in enquiry notes",
  { timeout: 30000 },
  async (t) => {
    const f = await fixture(t);
    for (const entity of ["opportunity", "cohort"]) {
      const field = await f.field(entity);
      assert.equal(field.status, 200);
      assert.equal((await f.form(field.data.id)).status, 400);
    }
    assert.equal((await f.form(999999)).status, 400);
    const field = await f.field("contact", "number");
    assert.equal(field.status, 200);
    const form = await f.form(field.data.id, "text");
    assert.equal(form.status, 200);
    const reply = await f.send(form.data.slug, {
      n: "Synthetic Invalid",
      p: "0555123003",
      e: "synthetic-invalid@example.test",
      v: "not a number",
    });
    assert.equal(reply.status, 200);
    const s = (await f.state()).data;
    const c = s.contacts.find(
      (c) => c.email === "synthetic-invalid@example.test",
    );
    assert.ok(c);
    assert.equal(
      s.customValues.find(
        (v) => v.field_id === field.data.id && v.record_id === c.id,
      ),
      undefined,
    );
    assert.ok(
      s.opportunities.some(
        (o) => o.contact_id === c.id && o.notes.includes("not a number"),
      ),
    );
  },
);

test(
  "valid new-contact mappings preserve typed values; deleted mapping stays in notes",
  { timeout: 30000 },
  async (t) => {
    const f = await fixture(t);
    const cases = [
      ["date", [], "2026-02-28", "2026-02-28"],
      ["list", ["A", "B"], "B", "B"],
      ["yesno", [], "Oui", "1"],
      ["date", [], "2026-02-30", null],
      ["text", [], "Deleted mapping answer", null],
    ];
    for (const [i, [kind, options, answer, expected]] of cases.entries()) {
      const field = await f.field("contact", kind, options);
      assert.equal(field.status, 200);
      const form = await f.form(field.data.id);
      assert.equal(form.status, 200);
      if (i === 4)
        assert.equal((await f.deleteField(field.data.id)).status, 200);
      const email = "synthetic-type-" + i + "@example.test";
      const reply = await f.send(form.data.slug, {
        n: "Synthetic " + i,
        p: "055513400" + i,
        e: email,
        v: answer,
      });
      assert.equal(reply.status, 200);
      const s = (await f.state()).data;
      const c = s.contacts.find((c) => c.email === email);
      assert.ok(c);
      const saved = s.customValues.find(
        (v) => v.field_id === field.data.id && v.record_id === c.id,
      );
      assert.equal(saved?.value ?? null, expected);
      assert.ok(
        s.opportunities.some(
          (o) => o.contact_id === c.id && o.notes.includes(answer),
        ),
      );
    }
  },
);
