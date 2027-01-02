import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { randomBytes, randomUUID } from "node:crypto";

// Independent in-memory CRM with fictional people, courses and credentials.
// It never reads an existing workspace or inherits integration configuration.
test(
  "contact segments never compare unrelated entity record IDs",
  { timeout: 60000 },
  async (t) => {
    const password = randomBytes(24).toString("base64url");
    const ownerEmail = "segment-owner@example.test";
    const child = spawn(process.execPath, ["server/index.mjs"], {
      cwd: new URL("..", import.meta.url),
      env: {
        PATH: process.env.PATH || "",
        NODE_ENV: "test",
        CRM_DB: ":memory:",
        VERCEL: "0",
        SEED_SAMPLE_DATA: "0",
        ADMIN_EMAIL: ownerEmail,
        ADMIN_PASSWORD: password,
        PORT: "0",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const exited = once(child, "exit");
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGTERM");
        const kill = setTimeout(() => child.kill("SIGKILL"), 2000);
        try {
          await exited;
        } finally {
          clearTimeout(kill);
        }
      }
    });
    child.stderr.resume();
    const lines = createInterface({ input: child.stdout });
    const origin = await new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error("Fixture startup timeout")),
        15000,
      );
      lines.on("line", (line) => {
        const match = line.match(
          /^Luminol Academy CRM: (http:\/\/127\.0\.0\.1:\d+)$/,
        );
        if (match) {
          clearTimeout(timeout);
          resolve(match[1]);
        }
      });
      child.once("error", (error) => {
        clearTimeout(timeout);
        reject(error);
      });
      child.once("exit", () => {
        clearTimeout(timeout);
        reject(new Error("Fixture exited before ready"));
      });
    });
    async function request(
      path,
      { body, method = body === undefined ? "GET" : "POST", cookie } = {},
    ) {
      const res = await fetch(origin + path, {
        method,
        headers: {
          ...(cookie ? { cookie } : {}),
          ...(body === undefined
            ? {}
            : {
                "content-type": "application/json",
                "idempotency-key": randomUUID(),
              }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
      return {
        status: res.status,
        data: await res.json(),
        headers: res.headers,
      };
    }
    async function login(email) {
      const result = await request("/api/login", { body: { email, password } });
      assert.equal(result.status, 200);
      return result.headers.get("set-cookie").split(";")[0];
    }
    const admin = await login(ownerEmail);
    async function write(path, body, cookie = admin, method = "POST") {
      const result = await request(path, { body, cookie, method });
      assert.equal(result.status, 200, path);
      return result.data;
    }
    async function state(cookie) {
      const result = await request("/api/state", { cookie });
      assert.equal(result.status, 200);
      return result.data;
    }

    const { id: staff } = await write("/api/users", {
      name: "Synthetic teacher",
      email: "segment-teacher@example.test",
      role: "instructor",
      password,
    });
    const { id: reception } = await write("/api/users", {
      name: "Synthetic reception",
      email: "segment-reception@example.test",
      role: "admissions",
      password,
    });
    assert.ok(reception);
    const desk = await login("segment-reception@example.test");
    const { id: programme } = await write("/api/programs", {
      name: "Synthetic programme",
      category: "Languages",
      description: "",
      duration: "1 month",
      price: 0,
      currency: "DZD",
    });
    const { id: cohort } = await write("/api/cohorts", {
      name: "Synthetic cohort",
      program_id: programme,
      instructor_id: staff,
      capacity: 10,
      start_date: "2026-01-01",
      end_date: "2027-12-31",
    });
    async function contact(label) {
      return (
        await write("/api/contacts", {
          name: "Synthetic " + label,
          email: label + "@example.test",
          phone: "",
          language: "English",
          consent: false,
        })
      ).id;
    }
    const a = await contact("first");
    const b = await contact("second");
    const { id: opportunity } = await write("/api/opportunities", {
      contact_id: b,
      program_id: programme,
      owner_id: 1,
      source: "Manual",
      service_type: "Course",
    });
    assert.equal(cohort, a, "clean fixture has a cross-entity ID collision");
    assert.equal(
      opportunity,
      a,
      "request ID collides with an unrelated contact",
    );
    const fixtures = [];
    for (const [entity, record_id, value] of [
      ["contact", a, "contact-only-value"],
      ["cohort", cohort, "cohort-only-value"],
      ["opportunity", opportunity, "opportunity-only-value"],
    ]) {
      const { id: field_id } = await write("/api/custom-fields", {
        entity,
        label: "Synthetic " + entity,
        kind: "text",
      });
      await write(
        "/api/custom-values",
        { field_id, record_id, value },
        admin,
        "PUT",
      );
      fixtures.push({ entity, field_id, value });
    }
    const results = [];
    async function check(label, actual, expected) {
      results.push([
        label,
        JSON.stringify(actual) === JSON.stringify(expected),
      ]);
    }
    for (const fixture of fixtures) {
      const filters = { fields: { [fixture.field_id]: fixture.value } };
      const expected = fixture.entity === "contact" ? [a] : [];
      for (const [role, cookie] of [
        ["owner", admin],
        ["reception", desk],
      ]) {
        const preview = await write(
          "/api/segments/preview",
          { filters },
          cookie,
        );
        await check(
          role + " preview " + fixture.entity,
          preview.contact_ids,
          expected,
        );
      }
      const saved = await write("/api/segments", {
        name: "Synthetic " + fixture.entity,
        filters,
      });
      await check(
        "saved count " + fixture.entity,
        saved.count,
        expected.length,
      );
      const snapshot = await state(admin);
      await check(
        "saved membership " + fixture.entity,
        snapshot.segments.find((x) => x.id === saved.id).contact_ids,
        expected,
      );
    }
    const invalid = await write(
      "/api/segments/preview",
      { filters: { fields: { 999999: "missing" } } },
      desk,
    );
    await check("nonexistent field", invalid.contact_ids, []);
    const combined = await write(
      "/api/segments/preview",
      {
        filters: {
          fields: {
            [fixtures[0].field_id]: fixtures[0].value,
            [fixtures[1].field_id]: fixtures[1].value,
          },
        },
      },
      desk,
    );
    await check(
      "mixed contact and noncontact criteria",
      combined.contact_ids,
      [],
    );
    assert.deepEqual(
      results.filter(([, ok]) => !ok).map(([label]) => label),
      [],
    );
  },
);
