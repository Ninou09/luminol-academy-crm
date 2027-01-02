import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// Only freshly generated synthetic staff and dry-run recovery mail.
// All data stays in a disposable local database.
test(
  "assistant history follows current authorization and assignment boundaries",
  { timeout: 60000 },
  async (t) => {
    const directory = await mkdtemp(join(tmpdir(), "crm-assistant-history-"));
    const database = join(directory, "fixture.sqlite");
    const password = randomBytes(24).toString("base64url");
    const adminEmail = "assistant-owner@example.test";
    const child = spawn(process.execPath, ["server/index.mjs"], {
      cwd: new URL("..", import.meta.url),
      env: {
        PATH: process.env.PATH || "",
        NODE_ENV: "test",
        VERCEL: "0",
        CRM_DB: database,
        SEED_SAMPLE_DATA: "0",
        ADMIN_EMAIL: adminEmail,
        ADMIN_PASSWORD: password,
        PORT: "0",
        MAIL_DRY_RUN: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const exited = once(child, "exit");
    child.stderr.resume();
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
      await rm(directory, { recursive: true, force: true });
    });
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
    async function login(email, pass = password, expected = 200) {
      const result = await request("/api/login", {
        body: { email, password: pass },
      });
      assert.equal(result.status, expected);
      return expected === 200
        ? result.headers.get("set-cookie").split(";")[0]
        : null;
    }
    const admin = await login(adminEmail);
    async function write(path, body, method = "POST") {
      const result = await request(path, { body, method, cookie: admin });
      assert.equal(result.status, 200, path);
      return result.data;
    }

    async function staff(label, role) {
      const email = `history-${label}@example.test`;
      const { id } = await write("/api/users", {
        name: `Synthetic ${label}`,
        email,
        role,
        password,
      });
      return { id, email };
    }

    const manager = await staff("manager", "manager");
    const teacher = await staff("teacher", "instructor");
    const other = await staff("other", "instructor");
    const managerCookie = await login(manager.email);
    const teacherCookie = await login(teacher.email);
    const person = (
      await write("/api/contacts", {
        name: "Synthetic History Marker",
        email: "history-client@example.test",
        phone: "",
        language: "English",
        consent: false,
      })
    ).id;
    const due = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    await write("/api/charges", {
      contact_id: person,
      label: "Synthetic private tuition",
      amount: 123456,
      discount: 0,
      currency: "DZD",
      due_date: due,
    });
    const ask = async (cookie, message) => {
      const r = await request("/api/assistant", { cookie, body: { message } });
      assert.equal(r.status, 200);
      return r.data;
    };
    const history = async (cookie) => {
      const r = await request("/api/assistant", { cookie });
      assert.equal(r.status, 200);
      return r.data;
    };
    const checks = [];
    const check = (label, condition) => checks.push([label, condition]);
    const old = await ask(managerCookie, "Who has not paid?");
    assert.match(old.text, /Synthetic History Marker/);
    const before = await history(managerCookie);
    assert.ok(before.messages.some((x) => x.content === old.text));
    await write(
      `/api/users/${manager.id}/access`,
      { rights: { finance: false } },
      "PATCH",
    );
    const revoked = await history(managerCookie);
    check(
      "finance revocation hides prior transcript",
      revoked.messages.length === 0,
    );
    check(
      "finance revocation reports previous history boundary",
      revoked.historyRestricted === true,
    );
    const denied = await ask(managerCookie, "Who has not paid?");
    assert.match(denied.text, /accès/);
    const current = await history(managerCookie);
    check(
      "new permitted transcript only",
      current.messages.length === 2 &&
        !current.messages.some((x) => x.content === old.text),
    );
    await write(
      `/api/users/${manager.id}/access`,
      { rights: { finance: true } },
      "PATCH",
    );
    check(
      "restoring permission does not revive prior scope",
      (await history(managerCookie)).messages.length === 0,
    );
    const onceMore = await ask(managerCookie, "Who has not paid?");
    assert.match(onceMore.text, /Synthetic History Marker/);
    await write(
      `/api/users/${manager.id}/role`,
      { role: "admissions" },
      "PATCH",
    );
    assert.equal(
      (await request("/api/assistant", { cookie: managerCookie })).status,
      401,
    );
    const receptionCookie = await login(manager.email);
    check(
      "role change hides former transcript",
      (await history(receptionCookie)).messages.length === 0,
    );

    const starts = new Date(Date.now() + 86400000 * 2).toISOString();
    const ends = new Date(Date.parse(starts) + 3600000).toISOString();
    const appointment = (
      await write("/api/appointments", {
        kind: "Psychology consultation",
        title: "Synthetic assignment",
        contact_id: person,
        staff_id: teacher.id,
        starts_at: starts,
        ends_at: ends,
        status: "Scheduled",
      })
    ).id;
    const proposed = await ask(
      teacherCookie,
      "Create a task for Synthetic History Marker",
    );
    assert.equal(proposed.actions[0].contact_id, person);
    check(
      "assigned client assistant history visible",
      (await history(teacherCookie)).messages.length === 2,
    );
    await write(
      `/api/appointments/${appointment}`,
      { staff_id: other.id },
      "PATCH",
    );
    check(
      "assignment removal hides prior transcript",
      (await history(teacherCookie)).messages.length === 0,
    );
    await write(
      `/api/appointments/${appointment}`,
      { staff_id: teacher.id },
      "PATCH",
    );
    check(
      "restoring an assignment does not revive prior transcript",
      (await history(teacherCookie)).messages.length === 0,
    );
    // Adding new assignments should not reset an authorized conversation.
    await ask(teacherCookie, "My appointments today");
    const { id: programme } = await write("/api/programs", {
      name: "History scope synthetic group programme",
      category: "Languages",
      description: "",
      duration: "1 month",
      price: 0,
      currency: "DZD",
    });
    async function cohort(label, instructor_id) {
      return (
        await write("/api/cohorts", {
          name: "Synthetic " + label,
          program_id: programme,
          instructor_id,
          capacity: 10,
          start_date: "2026-01-01",
          end_date: "2027-12-31",
        })
      ).id;
    }
    const group = await cohort("group A", teacher.id);
    const groupB = await cohort("group B", other.id);
    const opportunity = await write("/api/opportunities", {
      contact_id: person,
      program_id: programme,
      owner_id: 1,
      source: "Manual",
      service_type: "Course",
    });
    const student = await write("/api/enroll", {
      opportunity_id: opportunity.id,
      cohort_id: group,
      waitlist: false,
    });
    check(
      "new assignment preserves current transcript",
      (await history(teacherCookie)).messages.length === 2,
    );
    await write(`/api/cohorts/${group}`, { instructor_id: other.id }, "PATCH");
    check(
      "cohort reassignment archives current transcript",
      (await history(teacherCookie)).messages.length === 0,
    );
    await write(
      `/api/cohorts/${group}`,
      { instructor_id: teacher.id },
      "PATCH",
    );
    check(
      "cohort regrant does not revive prior transcript",
      (await history(teacherCookie)).messages.length === 0,
    );
    await ask(teacherCookie, "My appointments today");
    await write(
      `/api/enrollments/${student.id}`,
      { cohort_id: groupB },
      "PATCH",
    );
    check(
      "enrollment move archives current transcript",
      (await history(teacherCookie)).messages.length === 0,
    );
    const db = new DatabaseSync(database);
    try {
      const rows = db
        .prepare("SELECT COUNT(*) n FROM assistant_messages WHERE user_id=?")
        .get(manager.id).n;
      check("archived transcript remains stored", rows === 6);
      db.prepare(
        "INSERT INTO assistant_messages(user_id,role,content,meta,created_at) VALUES(?,?,?,?,?)",
      ).run(
        manager.id,
        "assistant",
        "Unknown legacy scope marker",
        "{}",
        new Date().toISOString(),
      );
    } finally {
      db.close();
    }
    const legacy = await history(receptionCookie);
    check(
      "legacy unknown scope is not exposed",
      !legacy.messages.some((x) => x.content === "Unknown legacy scope marker"),
    );
    assert.deepEqual(
      checks.filter(([, ok]) => !ok).map(([label]) => label),
      [],
    );
  },
);
