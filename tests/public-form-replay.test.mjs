import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { randomBytes, randomUUID } from "node:crypto";

// Independent ephemeral database. No inherited provider credentials.
test(
  "public enquiry replay retains exactly one saved request and truthful receipt",
  { timeout: 60000 },
  async (t) => {
    const password = randomBytes(24).toString("base64url");
    const ownerEmail = "form-owner@example.test";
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
    const create = await request("/forms", {
      body: {
        title: "Synthetic enquiry",
        service: "Other",
        consent_text: "Synthetic consent",
        fields: [
          {
            key: "n",
            label: "Name",
            type: "text",
            required: true,
            map: "name",
          },
          {
            key: "p",
            label: "Phone",
            type: "phone",
            required: true,
            map: "phone",
          },
          { key: "e", label: "Email", type: "email", map: "email" },
          { key: "q", label: "Question", type: "textarea" },
        ],
      },
    });
    assert.equal(create.status, 200);
    const route = `/public/forms/${create.json.slug}`;
    const body = {
      answers: {
        n: "Synthetic enquiry client",
        p: "0550778899",
        e: "form-fixture@example.test",
        q: "Synthetic question",
      },
      consent: true,
      website: "",
      elapsed_ms: 9000,
      lang: "fr",
      utm: "fixture",
    };
    const key = randomUUID();
    await t.test(
      "same-key retries and concurrency save one request",
      async () => {
        const a = await request(route, { body, key, staff: false });
        assert.equal(a.status, 200);
        assert.equal(a.json.ok, true);
        assert.ok(
          Number.isSafeInteger(a.json.opportunity_id) &&
            a.json.opportunity_id > 0,
        );
        assert.ok(
          Number.isSafeInteger(a.json.contact_id) && a.json.contact_id > 0,
        );
        for (const b of await Promise.all(
          Array.from({ length: 6 }, () =>
            request(route, { body, key, staff: false }),
          ),
        )) {
          assert.equal(b.status, 200);
          assert.deepEqual(b.json, a.json);
        }
        const reordered = await request(route, {
          body: {
            ...body,
            answers: {
              q: body.answers.q,
              e: body.answers.e,
              p: body.answers.p,
              n: "  " + body.answers.n + "  ",
            },
          },
          key,
          staff: false,
        });
        assert.deepEqual(reordered.json, a.json);
        const otherForm = await request(route + "-other", {
          body,
          key,
          staff: false,
        });
        assert.equal(otherForm.status, 409);
        assert.equal(otherForm.json.code, "FORM_KEY_CONFLICT");
        const mismatch = await request(route, {
          body: {
            ...body,
            answers: { ...body.answers, q: "Changed question" },
          },
          key,
          staff: false,
        });
        assert.equal(mismatch.status, 409);
        assert.equal(mismatch.json.code, "FORM_KEY_CONFLICT");
        const state = (await request("/state")).json;
        const c = state.contacts.filter((x) => x.email === body.answers.e);
        assert.equal(c.length, 1);
        assert.equal(
          state.opportunities.filter((x) => x.contact_id === c[0].id).length,
          1,
        );
        assert.equal(
          state.tasks.filter(
            (x) => x.contact_id === c[0].id && x.title === "Make first contact",
          ).length,
          1,
        );
        assert.equal(
          state.forms.find((x) => x.id === create.json.id).submissions,
          1,
        );
      },
    );
    await t.test(
      "explicit preview cannot save a contact, task or inquiry",
      async () => {
        const r = await request(route + "?preview=1", {
          body: {
            ...body,
            answers: {
              ...body.answers,
              n: "Synthetic preview",
              p: "0660223344",
              e: "preview-fixture@example.test",
            },
          },
          staff: false,
        });
        assert.equal(r.status, 400);
        assert.equal(r.json.code, "FORM_PREVIEW_ONLY");
        const state = (await request("/state")).json;
        assert.equal(
          state.contacts.filter(
            (x) => x.email === "preview-fixture@example.test",
          ).length,
          0,
        );
      },
    );
    await t.test(
      "missing key and spam never manufacture a saved receipt",
      async () => {
        const r = await request(route, { body, key: null, staff: false });
        assert.equal(r.status, 400);
        for (const extra of [
          { website: "synthetic-bot" },
          { elapsed_ms: 100 },
        ]) {
          const bot = await request(route, {
            body: { ...body, ...extra },
            staff: false,
          });
          assert.equal(bot.status, 200);
          assert.deepEqual(bot.json, { ok: true });
        }
      },
    );
    await t.test(
      "new deliberate request uses a different key and deletion tombstone prevents resurrection",
      async () => {
        const otherKey = randomUUID();
        const otherBody = {
          ...body,
          answers: {
            n: "Synthetic other",
            p: "0660223344",
            e: "second-form@example.test",
            q: "Different enquiry",
          },
        };
        const other = await request(route, {
          body: otherBody,
          key: otherKey,
          staff: false,
        });
        assert.equal(other.status, 200);
        assert.ok(other.json.opportunity_id > 0);
        assert.equal(
          (
            await request(`/opportunities/${other.json.opportunity_id}`, {
              method: "DELETE",
              body: {},
            })
          ).status,
          200,
        );
        const unavailable = await request(route, {
          body: otherBody,
          key: otherKey,
          staff: false,
        });
        assert.equal(unavailable.status, 409);
        assert.equal(unavailable.json.code, "FORM_RECEIPT_UNAVAILABLE");

        assert.equal(
          (
            await request(`/forms/${create.json.id}`, {
              method: "DELETE",
              body: {},
            })
          ).status,
          200,
        );
        const deleted = await request(route, { body, key, staff: false });
        assert.equal(deleted.status, 409);
        assert.equal(deleted.json.code, "FORM_RECEIPT_UNAVAILABLE");
        assert.equal(
          (await request("/state")).json.contacts.filter(
            (x) => x.email === body.answers.e,
          ).length,
          1,
        );
      },
    );
  },
);
