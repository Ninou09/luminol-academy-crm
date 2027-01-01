import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { randomBytes, randomUUID } from "node:crypto";

// Independent in-memory CRM with fictional people, courses and credentials.
// It never reads an existing workspace or inherits integration configuration.
test(
  "explicit staff denials are enforced at mutation boundaries",
  { timeout: 60000 },
  async (t) => {
    const password = randomBytes(24).toString("base64url");
    const ownerEmail = "security-owner@example.test";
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
      {
        body,
        method = body === undefined ? "GET" : "POST",
        cookie,
        key = randomUUID(),
      } = {},
    ) {
      const res = await fetch(origin + path, {
        method,
        headers: {
          ...(cookie ? { cookie } : {}),
          ...(body === undefined
            ? {}
            : {
                "content-type": "application/json",
                "idempotency-key": key,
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
    async function staff(role) {
      const email = `security-${role}@example.test`;
      const { id } = await write("/api/users", {
        name: `Synthetic ${role}`,
        email,
        role,
        password,
      });
      return { id, cookie: await login(email) };
    }
    const manager = await staff("manager"),
      teacher = await staff("instructor"),
      desk = await staff("admissions");
    const { id: person } = await write("/api/contacts", {
      name: "Synthetic learner",
      email: "security-learner@example.test",
      phone: "",
      language: "English",
      consent: false,
    });
    const chargeData = {
      contact_id: person,
      label: "Synthetic tuition",
      amount: 1000,
      currency: "DZD",
      due_date: "2027-03-01",
    };
    const key = randomUUID();
    const prior = await request("/api/charges", {
      body: chargeData,
      cookie: manager.cookie,
      key,
    });
    assert.equal(prior.status, 200);
    const charge = prior.data.id;
    const { id: payment } = await write("/api/payments", {
      charge_id: charge,
      amount: 200,
      method: "Cash",
    });
    const { id: task } = await write(
      "/api/tasks",
      { title: "Synthetic teacher task", due_at: "2027-01-03T10:00:00Z" },
      teacher.cookie,
    );
    const { id: deskTask } = await write(
      "/api/tasks",
      { title: "Synthetic desk task", due_at: "2027-01-03T10:00:00Z" },
      desk.cookie,
    );
    await write(
      `/api/users/${manager.id}/access`,
      { rights: { finance: false } },
      admin,
      "PATCH",
    );
    await write(
      `/api/users/${desk.id}/access`,
      { rights: { finance: false, delete: false } },
      admin,
      "PATCH",
    );
    await write(
      `/api/users/${teacher.id}/access`,
      { rights: { delete: false } },
      admin,
      "PATCH",
    );
    await t.test(
      "explicit finance deny blocks direct and cached mutation responses",
      async () => {
        assert.equal(
          (await state(manager.cookie)).permissions.editFinance,
          false,
        );
        assert.equal((await state(desk.cookie)).permissions.editFinance, false);
        const attempts = [
          ["/api/charges", chargeData, "POST", key],
          ["/api/charges", chargeData, "POST"],
          [
            `/api/charges/${charge}/split`,
            { dates: ["2027-03-01", "2027-04-01"] },
            "POST",
          ],
          [
            "/api/payments",
            { charge_id: charge, amount: 100, method: "Cash" },
            "POST",
          ],
          [
            "/api/refunds",
            { payment_id: payment, amount: 50, reason: "Synthetic refund" },
            "POST",
          ],
          [`/api/charges/${charge}`, { label: "Synthetic changed" }, "PATCH"],
          [`/api/charges/${charge}`, {}, "DELETE"],
          [`/api/payments/${payment}`, {}, "DELETE"],
          [`/api/charges/${charge}/checkout`, {}, "POST"],
          [`/api/charges/${charge}/invoice`, {}, "POST"],
          ["/api/expenses", {}, "POST"],
          ["/api/expenses/123", {}, "DELETE"],
          ["/api/goals", {}, "POST"],
          ["/api/subscriptions", {}, "POST"],
          ["/api/subscriptions/123", {}, "PATCH"],
          ["/api/subscriptions/bill", {}, "POST"],
          ["/api/promo-codes", {}, "POST"],
          ["/api/promo-codes/123", {}, "PATCH"],
          ["/api/promo-codes/apply", {}, "POST"],
          ["/api/gift-cards", {}, "POST"],
          ["/api/gift-cards/redeem", {}, "POST"],
          ["/api/stock", {}, "POST"],
          ["/api/stock/123", {}, "PATCH"],
          ["/api/stock/123/sell", {}, "POST"],
        ];
        const outcomes = [];
        for (const [path, body, method, key] of attempts) {
          const r = await request(path, {
            body,
            method,
            key,
            cookie: manager.cookie,
          });
          if (r.status !== 403) outcomes.push([path, method, r.status]);
        }
        assert.deepEqual(outcomes, []);
        assert.equal(
          (
            await request("/api/charges", {
              body: chargeData,
              cookie: desk.cookie,
            })
          ).status,
          403,
        );
        const s = await state(admin);
        assert.equal(s.charges.length, 1);
        assert.equal(s.payments.length, 1);
        assert.equal(s.refunds.length, 0);
        assert.equal(s.charges[0].label, chargeData.label);
      },
    );
    await t.test(
      "a teacher cannot log a payment reminder and consent does not bypass record binding",
      async () => {
        const r = await request("/api/reminders", {
          body: { kind: "payment", ref_id: charge },
          cookie: teacher.cookie,
        });
        assert.equal(r.status, 403);
        const r2 = await request("/api/reminders", {
          body: { kind: "payment", ref_id: charge },
          cookie: desk.cookie,
        });
        assert.equal(r2.status, 403);
        const { id: other } = await write("/api/contacts", {
          name: "Synthetic other",
          email: "other-security@example.test",
          phone: "",
          language: "English",
          consent: false,
        });
        const mismatch = await request("/api/whatsapp/send", {
          body: {
            contact_id: other,
            kind: "payment",
            ref_id: charge,
            text: "Synthetic no-send",
          },
          cookie: admin,
        });
        assert.equal(mismatch.status, 403);
        assert.equal((await state(admin)).reminders.length, 0);
        const legitimate = await write("/api/reminders", {
          kind: "payment",
          ref_id: charge,
        });
        assert.ok(legitimate.id);
      },
    );
    await t.test(
      "explicit delete deny blocks own tasks while default allows scoped delete",
      async () => {
        assert.equal(
          (await state(teacher.cookie)).permissions.canDelete,
          false,
        );
        assert.equal(
          (
            await request(`/api/tasks/${task}`, {
              method: "DELETE",
              body: {},
              cookie: teacher.cookie,
            })
          ).status,
          403,
        );
        assert.equal(
          (
            await request(`/api/tasks/${deskTask}`, {
              method: "DELETE",
              body: {},
              cookie: desk.cookie,
            })
          ).status,
          403,
        );
        assert.ok(
          (await state(teacher.cookie)).tasks.some((t) => t.id === task),
        );
        await write(
          `/api/users/${teacher.id}/access`,
          { rights: {} },
          admin,
          "PATCH",
        );
        assert.equal(
          (
            await request(`/api/tasks/${task}`, {
              method: "DELETE",
              body: {},
              cookie: teacher.cookie,
            })
          ).status,
          200,
        );
        assert.ok(
          !(await state(teacher.cookie)).tasks.some((t) => t.id === task),
        );
      },
    );
    await t.test(
      "paid enrollment and package mutations honor deny while free enrollment stays available",
      async () => {
        const setup = async (price, label) => {
          const { id: program } = await write("/api/programs", {
            name: `Synthetic ${label}`,
            category: "Languages",
            description: "",
            duration: "1 month",
            price,
            currency: "DZD",
          });
          const { id: cohort } = await write("/api/cohorts", {
            program_id: program,
            name: `Synthetic ${label} group`,
            instructor_id: teacher.id,
            capacity: 10,
            start_date: "2027-01-03",
            end_date: "2027-02-01",
          });
          const { id: opportunity } = await write("/api/opportunities", {
            contact_id: person,
            program_id: program,
            owner_id: 1,
            source: "Manual",
            service_type: "Course",
          });
          return {
            opportunity_id: opportunity,
            cohort_id: cohort,
            waitlist: false,
          };
        };
        const paid = await setup(1000, "paid"),
          free = await setup(0, "free");
        const old = await state(admin);
        assert.equal(
          (await request("/api/enroll", { body: paid, cookie: desk.cookie }))
            .status,
          403,
        );
        const afterDenied = await state(admin);
        assert.equal(afterDenied.enrollments.length, old.enrollments.length);
        assert.equal(afterDenied.charges.length, old.charges.length);
        const enrolled = await write("/api/enroll", free, desk.cookie);
        assert.ok(enrolled.id);
        const deniedPackage = await request("/api/packages", {
          body: {
            contact_id: person,
            title: "Synthetic paid package",
            sessions_total: 2,
            price: 1000,
            currency: "DZD",
          },
          cookie: desk.cookie,
        });
        assert.equal(deniedPackage.status, 403);
        const promote = await request(
          `/api/enrollments/${enrolled.id}/promote`,
          {
            body: { cohort_id: paid.cohort_id, charge: true },
            cookie: desk.cookie,
          },
        );
        assert.equal(promote.status, 403);
        const verified = await state(admin);
        assert.equal(verified.charges.length, old.charges.length);
        assert.equal(
          verified.enrollments.find((e) => e.id === enrolled.id).status,
          "Active",
        );
      },
    );
    await t.test(
      "restoring default finance rights restores legitimate access",
      async () => {
        await write(
          `/api/users/${manager.id}/access`,
          { rights: {} },
          admin,
          "PATCH",
        );
        assert.equal(
          (await state(manager.cookie)).permissions.editFinance,
          true,
        );
        assert.equal(
          (
            await request("/api/charges", {
              body: { ...chargeData, label: "Synthetic restored" },
              cookie: manager.cookie,
            })
          ).status,
          200,
        );
      },
    );
  },
);
