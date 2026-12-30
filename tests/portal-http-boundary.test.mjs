import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { randomBytes } from "node:crypto";

test(
  "website v2 intake and status work through the actual CRM HTTP authorization boundary",
  { timeout: 30000 },
  async (t) => {
    // A fresh in-memory CRM and test-only credentials. Do not inherit provider
    // secrets, hosted mode, or any production database configuration.
    const password = randomBytes(24).toString("base64url");
    const intakeToken = randomBytes(32).toString("hex");
    const statusToken = randomBytes(32).toString("hex");
    const child = spawn(process.execPath, ["server/index.mjs"], {
      cwd: new URL("..", import.meta.url),
      env: {
        PATH: process.env.PATH || "",
        NODE_ENV: "test",
        CRM_DB: ":memory:",
        VERCEL: "0",
        SEED_SAMPLE_DATA: "0",
        ADMIN_EMAIL: "http-fixture@example.test",
        ADMIN_PASSWORD: password,
        N8N_INTAKE_TOKEN: intakeToken,
        PORTAL_ENQUIRY_STATUS_TOKEN: statusToken,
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
        () => reject(new Error("Isolated CRM did not start")),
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
        reject(new Error("Isolated CRM exited before ready"));
      });
    });
    const post = async (path, body, headers = {}) => {
      const res = await fetch(origin + path, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
      return {
        status: res.status,
        data: await res.json(),
        headers: res.headers,
      };
    };
    const intake = "/api/integrations/n8n/inquiries";
    const status = "/api/integrations/portal/enquiry-status";
    const asIntake = { authorization: "Bearer " + intakeToken };
    const asStatus = { authorization: "Bearer " + statusToken };
    const body = {
      contract_version: 2,
      external_id: "website:enquiry:portal-" + "c".repeat(64),
      name: "Synthetic learner",
      email: "http-learner@example.test",
      phone: "",
      language: "Français",
      consent: true,
      consent_scope: "ENQUIRY_REPLY_ONLY",
      preferred_contact: "EMAIL",
      service_type: "Psychology course",
      course_interest: "Techniques de thérapie cognitivo-comportementale",
      source: "website",
      campaign: "",
      submitted_at: "2026-12-27T00:00:00.000Z",
      programme_slug: "cbt-techniques-course",
    };
    assert.equal((await post(intake, body)).status, 401);
    assert.equal((await post(intake, body, asStatus)).status, 401);
    const a = await post(intake, body, asIntake);
    assert.equal(a.status, 200);
    assert.equal(a.data.contract_version, 2);
    assert.equal(a.data.external_id, body.external_id);
    const replay = await post(intake, body, asIntake);
    assert.equal(replay.status, 200);
    assert.equal(replay.data.replayed, true);
    assert.equal(replay.data.intake_id, a.data.intake_id);
    assert.equal(replay.data.task_id, a.data.task_id);
    assert.equal(
      (
        await post(
          intake,
          { ...body, name: "Different synthetic learner" },
          asIntake,
        )
      ).status,
      409,
    );
    const lookup = {
      contract_version: 1,
      external_id: body.external_id,
      intake_id: String(a.data.intake_id),
    };
    assert.equal((await post(status, lookup, asIntake)).status, 401);
    assert.equal(
      (
        await post(
          status,
          { ...lookup, intake_id: String(a.data.intake_id + 1) },
          asStatus,
        )
      ).status,
      404,
    );
    const pending = await post(status, lookup, asStatus);
    assert.equal(pending.status, 200);
    assert.equal(pending.headers.get("cache-control"), "no-store");
    assert.deepEqual(pending.data, { ...lookup, status: "NEW" });
    const dismiss = intake + "/" + a.data.intake_id + "/dismiss";
    assert.equal((await post(dismiss, {}, asIntake)).status, 401);
    assert.equal((await post(dismiss, {}, asStatus)).status, 401);
    const login = await post("/api/login", {
      email: "http-fixture@example.test",
      password,
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie?.startsWith("luminol_session="));
    assert.equal(
      (
        await post(
          dismiss,
          {},
          { cookie, origin: "https://unrelated.example.test" },
        )
      ).status,
      403,
    );
    assert.equal((await post(dismiss, {}, { cookie, origin })).status, 200);
    const closed = await post(status, lookup, asStatus);
    assert.deepEqual(closed.data, { ...lookup, status: "CLOSED" });
    assert.equal(
      (await post(intake, body, asIntake)).data.intake_id,
      a.data.intake_id,
    );
    assert.equal(
      (await post("/api/logout", {}, { cookie, origin })).status,
      200,
    );
    assert.equal((await post(dismiss, {}, { cookie, origin })).status, 401);
  },
);
