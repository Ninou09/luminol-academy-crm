import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { randomBytes, randomUUID } from "node:crypto";

// Independent ephemeral database. No inherited provider credentials.
test(
  "public booking replay is one durable request even with two available staff members",
  { timeout: 60000 },
  async (t) => {
    const password = randomBytes(24).toString("base64url");
    const ownerEmail = "booking-owner@example.test";
    const child = spawn(process.execPath, ["server/index.mjs"], {
      cwd: new URL("..", import.meta.url),
      env: {
        PATH: process.env.PATH || "",
        NODE_ENV: "test",
        VERCEL: "0",
        CRM_DB: ":memory:",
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
    const ids = [];
    const ranges = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
      weekday,
      start_min: 9 * 60,
      end_min: 17 * 60,
    }));
    for (const name of ["Synthetic staff one", "Synthetic staff two"]) {
      const staff = await request("/users", {
        body: { name, role: "instructor" },
      });
      assert.equal(staff.status, 200);
      ids.push(staff.json.id);
      assert.equal(
        (
          await request(`/users/${staff.json.id}/hours`, {
            body: { ranges, public_title: "Synthetic instructor" },
          })
        ).status,
        200,
      );
    }
    const service = await request("/booking/services", {
      body: {
        name: "Synthetic consultation",
        kind: "Psychology consultation",
        duration_min: 60,
        staff_ids: ids,
      },
    });
    assert.equal(service.status, 200);
    assert.equal(
      (
        await request("/booking/settings", {
          method: "PATCH",
          body: {
            booking_enabled: true,
            booking_intro: "Synthetic booking",
            booking_notice_hours: 0,
          },
        })
      ).status,
      200,
    );
    const day = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const booking = {
      service_id: service.json.id,
      day,
      time: "09:00",
      name: "Synthetic client",
      phone: "0550 77 88 99",
      email: "booking-fixture@example.test",
      consent: true,
      lang: "fr",
    };
    const key = randomUUID();
    const a = await request("/public/booking", {
      body: booking,
      key,
      staff: false,
    });
    assert.equal(a.status, 200);
    assert.equal(a.json.ok, true);
    const b = await request("/public/booking", {
      body: booking,
      key,
      staff: false,
    });
    // Previously this took the second available staff member and made two records.
    assert.equal(b.status, 200);
    assert.deepEqual(b.json, a.json);
    const conflict = await request("/public/booking", {
      body: { ...booking, time: "11:00" },
      key,
      staff: false,
    });
    assert.equal(conflict.status, 409);
    assert.equal(conflict.json.code, "BOOKING_KEY_CONFLICT");
    const simultaneous = await Promise.all([
      request("/public/booking", { body: booking, key, staff: false }),
      request("/public/booking", { body: booking, key, staff: false }),
    ]);
    for (const r of simultaneous) {
      assert.equal(r.status, 200);
      assert.deepEqual(r.json, a.json);
    }
    const state = (await request("/state")).json;
    assert.equal(
      state.appointments.filter((x) => x.source === "booking").length,
      1,
    );
    assert.equal(
      state.tasks.filter((x) => x.title === "Confirm online booking").length,
      1,
    );
    assert.equal(
      state.contacts.filter((x) => x.email === booking.email).length,
      1,
    );
    // Missing or malformed keys cannot create an unprotected public booking.
    assert.equal(
      (
        await request("/public/booking", {
          body: { ...booking, time: "12:00" },
          key: null,
          staff: false,
        })
      ).status,
      400,
    );
    const other = await request("/public/booking", {
      body: {
        ...booking,
        name: "Synthetic other",
        phone: "0660 22 33 44",
        email: "second@example.test",
      },
      staff: false,
    });
    assert.equal(other.status, 200);
    assert.notEqual(other.json.id, a.json.id);
    // Deletion must not free a request key for accidental duplicate creation.
    assert.equal(
      (
        await request(`/appointments/${a.json.id}`, {
          method: "DELETE",
          body: {},
        })
      ).status,
      200,
    );
    const deletedReplay = await request("/public/booking", {
      body: booking,
      key,
      staff: false,
    });
    assert.equal(deletedReplay.status, 409);
    assert.equal(deletedReplay.json.code, "BOOKING_RECEIPT_UNAVAILABLE");
    const after = (await request("/state")).json;
    assert.equal(
      after.appointments.filter((x) => x.source === "booking").length,
      1,
    );
    assert.equal(
      after.appointments.find((x) => x.source === "booking").id,
      other.json.id,
    );
  },
);
