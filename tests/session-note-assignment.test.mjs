import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { randomBytes, randomUUID } from "node:crypto";

test(
  "only the assigned clinical-capable author can create or change a private session note",
  { timeout: 30000 },
  async () => {
    const email = "synthetic-note-owner@example.test",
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
    child.stderr.resume();
    try {
      const lines = createInterface({ input: child.stdout });
      const base = await new Promise((ok, fail) => {
        const timer = setTimeout(
          () => fail(new Error("Fixture startup timeout")),
          10000,
        );
        lines.on("line", (l) => {
          const m = l.match(
            /^Luminol Academy CRM: (http:\/\/127\.0\.0\.1:\d+)$/,
          );
          if (m) {
            clearTimeout(timer);
            ok(m[1]);
          }
        });
        child.once("exit", () => {
          clearTimeout(timer);
          fail(new Error("Fixture exited"));
        });
      });
      async function req(path, body, cookie) {
        const r = await fetch(base + "/api" + path, {
          method: body === undefined ? "GET" : "POST",
          headers: {
            ...(cookie ? { cookie } : {}),
            ...(body === undefined
              ? {}
              : {
                  "content-type": "application/json",
                  "idempotency-key": randomUUID(),
                }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        return {
          status: r.status,
          data: await r.json(),
          cookie: r.headers.get("set-cookie")?.split(";")[0],
        };
      }
      const login = async (email) => {
        const r = await req("/login", { email, password });
        assert.equal(r.status, 200);
        return r.cookie;
      };
      const admin = await login(email);
      const post = async (path, body, cookie = admin) => {
        const r = await req(path, body, cookie);
        assert.equal(r.status, 200, path);
        return r.data;
      };
      const make = async (label, role) => {
        const mail = label + "@example.test";
        const { id } = await post("/users", {
          name: "Synthetic " + label,
          email: mail,
          role,
          password,
        });
        return { id, cookie: await login(mail) };
      };
      const desk = await make("note-reception", "admissions"),
        manager = await make("note-manager", "manager"),
        assigned = await make("note-specialist", "instructor"),
        other = await make("note-other", "instructor");
      const { id: person } = await post("/contacts", {
        name: "Synthetic note contact",
        email: "note-client@example.test",
        language: "English",
      });
      const time = Date.now() + 86400000;
      const appointment = async (staff, hour) =>
        post("/appointments", {
          kind: "Psychology consultation",
          title: "Synthetic consultation",
          contact_id: person,
          staff_id: staff,
          starts_at: new Date(time + hour * 3600000).toISOString(),
          ends_at: new Date(time + (hour + 0.5) * 3600000).toISOString(),
          status: "Scheduled",
        });
      const target = await appointment(assigned.id, 0);
      const note = "/appointments/" + target.id + "/note";
      const bad = { text: "SYNTHETIC nonclinical author marker" };
      assert.equal(
        (await req(note, bad, desk.cookie)).status,
        403,
        "reception cannot preempt assigned specialist",
      );
      assert.equal((await req(note, bad, manager.cookie)).status, 403);
      assert.equal((await req(note, bad, admin)).status, 403);
      assert.equal((await req(note, bad, other.cookie)).status, 403);
      await post(
        note,
        { text: "Synthetic assigned author note", contact_id: person },
        assigned.cookie,
      );
      await post(
        note,
        { text: "Synthetic assigned author revised", contact_id: person },
        assigned.cookie,
      );
      for (const cookie of [desk.cookie, manager.cookie, admin, other.cookie]) {
        assert.equal((await req(note, bad, cookie)).status, 403);
        const state = await req("/state", undefined, cookie);
        assert.ok(
          !JSON.stringify(state.data.sessionNotes).includes(
            "Synthetic assigned author revised",
          ),
        );
      }
      const state = await req("/state", undefined, assigned.cookie);
      assert.equal(
        state.data.sessionNotes.find((n) => n.appointment_id === target.id)
          .text,
        "Synthetic assigned author revised",
      );
      const own = await appointment(1, 2);
      await post("/appointments/" + own.id + "/note", {
        text: "Synthetic owner assigned note",
        contact_id: person,
      });
      const receptionAppointment = await appointment(desk.id, 3);
      assert.equal(
        (
          await req(
            "/appointments/" + receptionAppointment.id + "/note",
            bad,
            desk.cookie,
          )
        ).status,
        403,
        "operational assignment is not clinical authorisation",
      );
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill();
        await once(child, "exit");
      }
    }
  },
);
