import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { randomBytes, randomUUID } from "node:crypto";

test(
  "clinical intake answers are visible to their author, not in ordinary admin workspace state",
  { timeout: 30000 },
  async () => {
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
      async function req(
        path,
        body,
        cookie,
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
        return { id, email: mail, cookie: await login(mail) };
      };
      const specialist = await make("intake-assigned", "instructor"),
        desk = await make("intake-reception", "admissions"),
        manager = await make("intake-manager", "manager");
      const { id: person } = await post("/contacts", {
        name: "Synthetic intake client",
        email: "intake-client@example.test",
        language: "English",
      });
      const time = Date.now() + 86400000;
      const appointment = await post("/appointments", {
        kind: "Psychology consultation",
        title: "Synthetic consultation",
        contact_id: person,
        staff_id: specialist.id,
        starts_at: new Date(time).toISOString(),
        ends_at: new Date(time + 1800000).toISOString(),
        status: "Scheduled",
      });
      const marker = "SYNTHETIC specialist answer";
      for (const cookie of [desk.cookie, manager.cookie]) {
        assert.equal(
          (
            await req(
              "/contacts/" + person + "/intake",
              {
                answers: {
                  Question:
                    "Synthetic operational user must not create clinical file",
                },
              },
              cookie,
            )
          ).status,
          403,
        );
      }
      await post(
        "/contacts/" + person + "/intake",
        { answers: { Question: marker } },
        specialist.cookie,
      );
      const own = await req("/state", undefined, specialist.cookie);
      assert.equal(
        own.data.intake.find((x) => x.contact_id === person).answers.Question,
        marker,
      );
      for (const cookie of [desk.cookie, manager.cookie, admin]) {
        const state = await req("/state", undefined, cookie);
        assert.ok(
          !JSON.stringify(state.data).includes(marker),
          "ordinary state must not contain another author's clinical answer",
        );
        assert.equal(
          state.data.intake.some(
            (x) => x.contact_id === person && x.user_id === specialist.id,
          ),
          false,
        );
      }
      const owner = await req("/state", undefined, admin);
      const receipt = owner.data.intakeReceipts.find(
        (x) => x.contact_id === person && x.user_id === specialist.id,
      );
      assert.ok(receipt);
      assert.deepEqual(Object.keys(receipt).sort(), [
        "contact_id",
        "created_at",
        "id",
        "updated_at",
        "user_id",
      ]);
      assert.deepEqual(
        (await req("/state", undefined, desk.cookie)).data.intakeReceipts,
        [],
      );
      await post("/contacts/" + person + "/intake", {
        answers: { Question: "Synthetic owner's own intake" },
      });
      const updated = await req("/state", undefined, admin);
      assert.equal(
        updated.data.intake.find((x) => x.contact_id === person).answers
          .Question,
        "Synthetic owner's own intake",
      );
      await post(
        "/appointments/" + appointment.id + "/note",
        { text: "Synthetic former clinician note", contact_id: person },
        specialist.cookie,
      );
      assert.equal(
        (
          await req(
            "/users/" + specialist.id + "/role",
            { role: "admissions" },
            admin,
            "PATCH",
          )
        ).status,
        200,
      );
      const downgraded = await login(specialist.email);
      const afterRole = (await req("/state", undefined, downgraded)).data;
      assert.deepEqual(afterRole.intake, []);
      assert.deepEqual(afterRole.sessionNotes, []);
      assert.equal(
        (
          await req(
            "/contacts/" + person + "/intake",
            { answers: { Question: "Synthetic former clinical role" } },
            downgraded,
          )
        ).status,
        403,
      );
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill();
        await once(child, "exit");
      }
    }
  },
);
