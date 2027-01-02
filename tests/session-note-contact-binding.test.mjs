import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { randomBytes, randomUUID } from "node:crypto";

test(
  "an appointment with a private note cannot be reassigned to a different contact",
  { timeout: 30000 },
  async () => {
    const email = "synthetic-binding-owner@example.test",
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
      let cookie = "";
      async function req(
        path,
        body,
        method = body === undefined ? "GET" : "POST",
      ) {
        const r = await fetch(base + "/api" + path, {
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
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        if (path === "/login")
          cookie = r.headers.get("set-cookie")?.split(";")[0];
        return { status: r.status, data: await r.json() };
      }
      const post = async (path, body) => {
        const r = await req(path, body);
        assert.equal(r.status, 200, path);
        return r.data;
      };
      await post("/login", { email, password });
      const first = await post("/contacts", {
        name: "Synthetic original contact",
        email: "binding-a@example.test",
        language: "English",
      });
      const second = await post("/contacts", {
        name: "Synthetic second contact",
        email: "binding-b@example.test",
        language: "English",
      });
      const time = Date.now() + 86400000;
      async function appointment(hour) {
        return post("/appointments", {
          kind: "Psychology consultation",
          title: "Synthetic consultation",
          contact_id: first.id,
          staff_id: 1,
          starts_at: new Date(time + hour * 3600000).toISOString(),
          ends_at: new Date(time + (hour + 0.5) * 3600000).toISOString(),
          status: "Scheduled",
        });
      }
      const recorded = await appointment(0),
        notRecorded = await appointment(1);
      await post("/appointments/" + recorded.id + "/note", {
        text: "Synthetic original-contact note",
        contact_id: first.id,
      });
      for (const contact_id of [second.id, null]) {
        const rejected = await req(
          "/appointments/" + recorded.id,
          { contact_id },
          "PATCH",
        );
        assert.equal(
          rejected.status,
          409,
          "note cannot follow a changed/cleared contact",
        );
      }
      assert.equal(
        (
          await req(
            "/appointments/" + recorded.id,
            { title: "Synthetic corrected title" },
            "PATCH",
          )
        ).status,
        200,
      );
      assert.equal(
        (
          await req(
            "/appointments/" + notRecorded.id,
            { contact_id: second.id },
            "PATCH",
          )
        ).status,
        200,
      );
      const newNote = "/appointments/" + notRecorded.id + "/note";
      assert.equal(
        (
          await req(newNote, {
            text: "Synthetic stale note",
            contact_id: first.id,
          })
        ).status,
        409,
      );
      assert.equal(
        (await req(newNote, { text: "Synthetic missing client binding" }))
          .status,
        409,
      );
      assert.equal(
        (
          await req(newNote, {
            text: "Synthetic current-contact note",
            contact_id: second.id,
          })
        ).status,
        200,
      );
      const state = (await req("/state")).data;
      assert.equal(
        state.appointments.find((a) => a.id === recorded.id).contact_id,
        first.id,
      );
      assert.equal(
        state.appointments.find((a) => a.id === notRecorded.id).contact_id,
        second.id,
      );
      assert.equal(
        state.sessionNotes.find((n) => n.appointment_id === recorded.id).text,
        "Synthetic original-contact note",
      );
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill();
        await once(child, "exit");
      }
    }
  },
);
