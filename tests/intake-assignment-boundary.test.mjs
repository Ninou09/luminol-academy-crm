import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Independent ephemeral database. No inherited provider credentials.
test(
  "public sensitive questionnaire cannot fall back to an unrelated administrator",
  { timeout: 60000 },
  async (t) => {
    const password = randomBytes(24).toString("base64url");
    const ownerEmail = "intake-owner@example.test";
    const dir = mkdtempSync(join(tmpdir(), "intake-assignment-test-"));
    const databasePath = join(dir, "synthetic.sqlite");
    const child = spawn(process.execPath, ["server/index.mjs"], {
      cwd: new URL("..", import.meta.url),
      env: {
        PATH: process.env.PATH || "",
        NODE_ENV: "test",
        VERCEL: "0",
        CRM_DB: databasePath,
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
      rmSync(dir, { recursive: true, force: true });
    });
    child.stderr.resume();
    const lines = createInterface({ input: child.stdout });
    const base = await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(Error("Fixture startup timeout")),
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
      child.once("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      child.once("exit", () => {
        clearTimeout(timer);
        reject(Error("Fixture exited before ready"));
      });
    });
    let cookie = "";
    async function request(
      path,
      {
        body,
        method = body === undefined ? "GET" : "POST",
        key = randomUUID(),
        staff = true,
      } = {},
    ) {
      const res = await fetch(base + "/api" + path, {
        method,
        headers: {
          ...(staff && cookie ? { cookie } : {}),
          ...(body === undefined
            ? {}
            : {
                "content-type": "application/json",
                ...(key ? { "idempotency-key": key } : {}),
              }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(6000),
      });
      return {
        status: res.status,
        json: await res.json(),
        cookie: res.headers.get("set-cookie")?.split(";")[0],
      };
    }
    const login = await request("/login", {
      body: { email: ownerEmail, password },
      staff: false,
    });
    assert.equal(login.status, 200);
    cookie = login.cookie;
    const c = await request("/contacts", {
      body: {
        name: "Synthetic intake client",
        phone: "0550550101",
        email: "intake-fixture@example.test",
      },
    });
    assert.equal(c.status, 200);
    const contactId = c.json.id;
    assert.equal(
      (await request(`/contacts/${contactId}/intake-link`, { body: {} }))
        .status,
      409,
    );
    const specialist = await request("/users", {
      body: { name: "Synthetic assigned specialist", role: "instructor" },
    });
    assert.equal(specialist.status, 200);
    const start = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      end = new Date(Date.parse(start) + 60 * 60 * 1000).toISOString();
    const appointment = await request("/appointments", {
      body: {
        title: "Synthetic consultation",
        kind: "Psychology consultation",
        contact_id: contactId,
        staff_id: specialist.json.id,
        starts_at: start,
        ends_at: end,
        status: "Scheduled",
      },
    });
    assert.equal(appointment.status, 200);
    assert.equal(
      (
        await request("/settings/intake", {
          method: "PATCH",
          body: { questions: ["Synthetic question only"] },
        })
      ).status,
      200,
    );
    const link = await request(`/contacts/${contactId}/intake-link`, {
      body: {},
    });
    assert.equal(link.status, 200);
    const url = `/public/intake/${link.json.token}`;
    const open = await request(url, { staff: false });
    assert.equal(open.status, 200);
    assert.deepEqual(open.json.questions, ["Synthetic question only"]);
    // Existing legacy token has no assignment fields after the additive
    // migration. It must not be retroactively assigned to this specialist.
    const legacy = randomBytes(18).toString("base64url");
    const fixtureDb = new DatabaseSync(databasePath);
    try {
      fixtureDb
        .prepare(
          "INSERT INTO intake_links(contact_id,token_hash,created_at) VALUES (?,?,?)",
        )
        .run(
          contactId,
          createHash("sha256").update(legacy).digest("hex"),
          new Date().toISOString(),
        );
    } finally {
      fixtureDb.close();
    }
    const legacyUrl = `/public/intake/${legacy}`;
    const legacyOpen = await request(legacyUrl, { staff: false });
    assert.equal(legacyOpen.status, 409);
    assert.equal(legacyOpen.json.name, undefined);
    assert.equal(legacyOpen.json.questions, undefined);
    assert.equal(
      (
        await request(legacyUrl, {
          body: {
            answers: { "Synthetic question only": "SYNTHETIC TEST MARKER" },
          },
          staff: false,
        })
      ).status,
      409,
    );

    assert.equal(
      (
        await request(`/appointments/${appointment.json.id}`, {
          method: "PATCH",
          body: { status: "Cancelled" },
        })
      ).status,
      200,
    );
    const invalid = await request(url, { staff: false });
    assert.equal(invalid.status, 409);
    assert.equal(invalid.json.name, undefined);
    assert.equal(invalid.json.questions, undefined);
    const result = await request(url, {
      body: {
        answers: {
          "Synthetic question only": "SYNTHETIC NON-PERSONAL TEST MARKER",
        },
      },
      staff: false,
    });
    const state = (await request("/state")).json;
    const received = state.intake.filter((x) => x.contact_id === contactId);
    const syntheticAdmin = state.users.find((x) => x.email === ownerEmail);
    assert.equal(
      result.status,
      409,
      `canceled assignment; saved questionnaire count=${received.length}, assigned to admin=${received.some((x) => x.user_id === syntheticAdmin?.id)}`,
    );
    assert.equal(
      state.intake.filter((x) => x.contact_id === contactId).length,
      0,
    );
    assert.equal(
      state.tasks.filter(
        (x) =>
          x.contact_id === contactId &&
          x.title.includes("Questionnaire rempli"),
      ).length,
      0,
    );
    // Restoring a cancelled appointment cannot resurrect an old token.
    const appointmentPath = `/appointments/${appointment.json.id}`;
    assert.equal(
      (
        await request(appointmentPath, {
          method: "PATCH",
          body: { status: "Scheduled" },
        })
      ).status,
      200,
    );
    assert.equal((await request(url, { staff: false })).status, 409);
    const second = await request(`/contacts/${contactId}/intake-link`, {
      body: {},
    });
    assert.equal(second.status, 200);
    const secondUrl = `/public/intake/${second.json.token}`;
    const newStaff = await request("/users", {
      body: { name: "Synthetic replacement specialist", role: "instructor" },
    });
    assert.equal(newStaff.status, 200);
    assert.equal(
      (
        await request(appointmentPath, {
          method: "PATCH",
          body: { staff_id: newStaff.json.id },
        })
      ).status,
      200,
    );
    assert.equal((await request(secondUrl, { staff: false })).status, 409);
    const body = {
      answers: { "Synthetic question only": "SYNTHETIC TEST MARKER" },
    };
    assert.equal(
      (await request(secondUrl, { body, staff: false })).status,
      409,
    );
    // New link is explicitly bound to new specialist; other earlier appointment
    // inserted after issuance cannot take over the recipient.
    const fresh = await request(`/contacts/${contactId}/intake-link`, {
      body: {},
    });
    assert.equal(fresh.status, 200);
    const freshUrl = `/public/intake/${fresh.json.token}`;
    const earlierStart = new Date(
      Date.now() + 6 * 60 * 60 * 1000,
    ).toISOString();
    const earlier = await request("/appointments", {
      body: {
        title: "Synthetic earlier consultation",
        kind: "Consultation",
        contact_id: contactId,
        staff_id: specialist.json.id,
        starts_at: earlierStart,
        ends_at: new Date(
          Date.parse(earlierStart) + 60 * 60 * 1000,
        ).toISOString(),
        status: "Scheduled",
      },
    });
    assert.equal(earlier.status, 200);
    const submissions = await Promise.all([
      request(freshUrl, { body, staff: false }),
      request(freshUrl, { body, staff: false }),
    ]);
    assert.deepEqual(submissions.map((x) => x.status).sort(), [200, 409]);
    assert.deepEqual(submissions.find((x) => x.status === 200).json, {
      ok: true,
    });
    assert.deepEqual((await request(freshUrl, { staff: false })).json, {
      answered: true,
    });
    const final = (await request("/state")).json;
    assert.equal(
      final.intake.filter((x) => x.contact_id === contactId).length,
      1,
    );
    assert.equal(
      final.intake.find((x) => x.contact_id === contactId).user_id,
      newStaff.json.id,
    );
    assert.equal(
      final.tasks.filter(
        (x) =>
          x.contact_id === contactId &&
          x.title.includes("Questionnaire rempli"),
      ).length,
      1,
    );
    // Link for earlier still-active specialist is invalidated on appointment deletion.
    const next = await request(`/contacts/${contactId}/intake-link`, {
      body: {},
    });
    assert.equal(next.status, 200);
    const nextUrl = `/public/intake/${next.json.token}`;
    assert.equal(
      (
        await request(`/appointments/${earlier.json.id}`, {
          method: "DELETE",
          body: {},
        })
      ).status,
      200,
    );
    assert.equal((await request(nextUrl, { staff: false })).status, 409);
    // Deactivation permanently revokes a token, even after reactivation.
    const deactivated = await request(`/contacts/${contactId}/intake-link`, {
      body: {},
    });
    assert.equal(deactivated.status, 200);
    const deactivateDb = new DatabaseSync(databasePath);
    try {
      deactivateDb
        .prepare("UPDATE users SET active=0 WHERE id=?")
        .run(newStaff.json.id);
      deactivateDb
        .prepare("UPDATE users SET active=1 WHERE id=?")
        .run(newStaff.json.id);
    } finally {
      deactivateDb.close();
    }
    assert.equal(
      (
        await request(`/public/intake/${deactivated.json.token}`, {
          staff: false,
        })
      ).status,
      409,
    );
    // A valid bound link expires independently of a distant future consultation.
    const expiry = await request(`/contacts/${contactId}/intake-link`, {
      body: {},
    });
    assert.equal(expiry.status, 200);
    const expiryDb = new DatabaseSync(databasePath);
    try {
      expiryDb
        .prepare("UPDATE intake_links SET created_at=? WHERE token_hash=?")
        .run(
          new Date(Date.now() - 8 * 86400000).toISOString(),
          createHash("sha256").update(expiry.json.token).digest("hex"),
        );
    } finally {
      expiryDb.close();
    }
    assert.equal(
      (await request(`/public/intake/${expiry.json.token}`, { staff: false }))
        .status,
      409,
    );
    // Merging two records must not retarget a link issued to the removed card.
    const mergeSource = await request("/contacts", {
      body: {
        name: "Synthetic merge source",
        phone: "0550550102",
        email: "intake-merge@example.test",
      },
    });
    assert.equal(mergeSource.status, 200);
    const mergeAppointment = await request("/appointments", {
      body: {
        title: "Synthetic merge consultation",
        kind: "Consultation",
        contact_id: mergeSource.json.id,
        staff_id: newStaff.json.id,
        starts_at: new Date(Date.parse(start) + 86400000).toISOString(),
        ends_at: new Date(Date.parse(end) + 86400000).toISOString(),
        status: "Scheduled",
      },
    });
    assert.equal(mergeAppointment.status, 200);
    const mergeLink = await request(
      `/contacts/${mergeSource.json.id}/intake-link`,
      { body: {} },
    );
    assert.equal(mergeLink.status, 200);
    assert.equal(
      (
        await request(`/contacts/${contactId}/merge`, {
          body: { from_id: mergeSource.json.id },
        })
      ).status,
      200,
    );
    assert.equal(
      (
        await request(`/public/intake/${mergeLink.json.token}`, {
          staff: false,
        })
      ).status,
      409,
    );
    // A once-issued bearer link must not prevent a client deletion or become
    // usable after a contact is restored from the trash.
    const current = await request(`/contacts/${contactId}/intake-link`, {
      body: {},
    });
    assert.equal(current.status, 200);
    const currentUrl = `/public/intake/${current.json.token}`;
    const deleted = await request(`/contacts/${contactId}`, {
      method: "DELETE",
      body: {},
    });
    assert.equal(
      deleted.status,
      200,
      "intake link cannot block contact deletion",
    );
    assert.equal((await request(currentUrl, { staff: false })).status, 404);
    assert.equal((await request(legacyUrl, { staff: false })).status, 404);
  },
);
