import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";

// Synthetic records and process only; no real contact data or provider keys.
test("exported contact text cannot begin with spreadsheet formula markers, including full-width variants", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "crm-csv-fixture-"));
  const email = "csv-owner@example.invalid";
  const password = "SyntheticCsvOnlyPassword!2026";
  const server = spawn(process.execPath, ["server/index.mjs"], {
    env: {
      PATH: process.env.PATH,
      PORT: "0",
      CRM_DB: join(folder, "fixture.sqlite"),
      ADMIN_EMAIL: email,
      ADMIN_PASSWORD: password,
      MAIL_DRY_RUN: "1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  server.stderr.on("data", (chunk) => {
    stderr += String(chunk);
  });
  t.after(async () => {
    if (server.exitCode === null && server.signalCode === null) {
      const exited = once(server, "exit");
      server.kill();
      await exited;
    }
    await rm(folder, { recursive: true, force: true });
  });
  const base = await new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("CRM startup timed out: " + stderr)),
      15000,
    );
    server.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`CRM exited (${code}): ${stderr}`));
    });
    let output = "";
    server.stdout.on("data", (chunk) => {
      output += String(chunk);
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (match) {
        clearTimeout(timer);
        resolve(match[0]);
      }
    });
  });
  let cookie;
  const request = (path, body) =>
    fetch(`${base}/api${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        ...(cookie ? { Cookie: cookie } : {}),
        ...(body === undefined
          ? {}
          : {
              "Content-Type": "application/json",
              "Idempotency-Key": crypto.randomUUID(),
            }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const login = await request("/login", { email, password });
  assert.equal(login.status, 200);
  cookie = login.headers.get("set-cookie").split(";")[0];
  const samples = [
    "=1+2",
    "＝1+2",
    "＋12",
    "－3",
    "＠fixture",
    'Synthetic, "quoted"; name',
  ];
  for (const [index, name] of samples.entries()) {
    const response = await request("/contacts", {
      name,
      email: `csv-fixture-${index}@example.invalid`,
      language: "French",
    });
    assert.equal(response.status, 200);
  }
  const response = await request("/export/contacts");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type"), /text\/csv/);
  assert.match(
    response.headers.get("content-disposition"),
    /luminol-contacts\.csv/,
  );
  const csv = await response.text();
  for (const name of samples.slice(0, -1))
    assert.ok(csv.includes(`"'${name}"`), `unsafe test cell: ${name}`);
  assert.ok(csv.includes('"Synthetic, ""quoted""; name"'));
  for (const name of samples.slice(0, -1))
    assert.ok(!csv.includes(`"${name}"`));
});
