import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { randomBytes, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test(
  "document upload rejects mismatched bytes, unsafe filenames and malformed encoding",
  { timeout: 60000 },
  async (t) => {
    const folder = await mkdtemp(join(tmpdir(), "crm-document-boundary-"));
    const database = join(folder, "synthetic.sqlite");
    const password = randomBytes(24).toString("base64url");
    const email = "document-owner@example.test";
    const child = spawn(process.execPath, ["server/index.mjs"], {
      cwd: new URL("..", import.meta.url),
      env: {
        PATH: process.env.PATH || "",
        NODE_ENV: "test",
        CRM_DB: database,
        VERCEL: "0",
        SEED_SAMPLE_DATA: "0",
        ADMIN_EMAIL: email,
        ADMIN_PASSWORD: password,
        PORT: "0",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const exited = once(child, "exit");
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill();
        await exited;
      }
      await rm(folder, { recursive: true, force: true });
    });
    child.stderr.resume();
    const lines = createInterface({ input: child.stdout });
    const origin = await new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("fixture startup timeout")),
        15000,
      );
      lines.on("line", (line) => {
        const match = line.match(
          /^Luminol Academy CRM: (http:\/\/127\.0\.0\.1:\d+)$/,
        );
        if (match) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      });
      child.once("exit", () => {
        clearTimeout(timer);
        reject(new Error("fixture exited"));
      });
    });
    let cookie;
    async function request(path, body) {
      const response = await fetch(origin + "/api" + path, {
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
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(10000),
      });
      return response;
    }
    const login = await request("/login", { email, password });
    assert.equal(login.status, 200);
    cookie = login.headers.get("set-cookie").split(";")[0];
    const contact = await request("/contacts", {
      name: "Synthetic document contact",
      email: "synthetic-contact@example.test",
      language: "English",
    });
    assert.equal(contact.status, 200);
    const contactId = (await contact.json()).id;
    const plain = Buffer.from(
      "Synthetic document — français, العربية.",
      "utf8",
    );
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0uQAAAAASUVORK5CYII=",
      "base64",
    );
    const jpeg = Buffer.from(
      "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD3+iiigD//2Q==",
      "base64",
    );
    const pdf = Buffer.from(
      "%PDF-1.4\n% synthetic signature fixture, not a medical document\n%%EOF",
      "utf8",
    );
    const cases = [
      {
        name: "foreign.html",
        mime: "text/plain",
        base64: plain.toString("base64"),
      },
      {
        name: "../unsafe.pdf",
        mime: "application/pdf",
        base64: pdf.toString("base64"),
      },
      {
        name: "mismatch.pdf",
        mime: "application/pdf",
        base64: plain.toString("base64"),
      },
      {
        name: "mismatch.png",
        mime: "image/png",
        base64: plain.toString("base64"),
      },
      {
        name: "mismatch.jpg",
        mime: "image/jpeg",
        base64: plain.toString("base64"),
      },
      {
        name: "invalid.txt",
        mime: "text/plain",
        base64: Buffer.from([255, 0, 254]).toString("base64"),
      },
      { name: "encoded.txt", mime: "text/plain", base64: "aGk" },
      {
        name: "unsafe:name.txt",
        mime: "text/plain",
        base64: plain.toString("base64"),
      },
      {
        name: "reversed\u202e.txt",
        mime: "text/plain",
        base64: plain.toString("base64"),
      },
    ];
    const invalid = [];
    for (const entry of cases)
      invalid.push(
        (await request("/documents", { contact_id: contactId, ...entry }))
          .status,
      );
    const allowed = [];
    for (const [name, mime, bytes] of [
      ["École — وثيقة.txt", "text/plain", plain],
      ["Synthetic.png", "image/png", png],
      ["Synthetic.jpeg", "image/jpeg", jpeg],
      ["Synthetic.pdf", "application/pdf", pdf],
    ]) {
      const response = await request("/documents", {
        contact_id: contactId,
        name,
        mime,
        base64: bytes.toString("base64"),
      });
      assert.equal(response.status, 200, name);
      const saved = await response.json();
      const downloaded = await request(`/documents/${saved.id}`);
      assert.equal(downloaded.status, 200);
      assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), bytes);
      assert.match(
        downloaded.headers.get("content-disposition"),
        /^attachment;/,
      );
      assert.equal(downloaded.headers.get("x-content-type-options"), "nosniff");
      assert.equal(downloaded.headers.get("cache-control"), "no-store");
      allowed.push(saved.id);
    }
    // Previously stored malformed files stay recoverable by authorized staff,
    // but must never be suggested for execution with their old active extension.
    const db = new DatabaseSync(database);
    let legacyId;
    try {
      legacyId = Number(
        db
          .prepare(
            "INSERT INTO documents (contact_id,name,mime,bytes,size,user_id,created_at) VALUES (?,?,?,?,?,1,?)",
          )
          .run(
            contactId,
            "legacy.html",
            "image/png",
            plain,
            plain.length,
            new Date().toISOString(),
          ).lastInsertRowid,
      );
    } finally {
      db.close();
    }
    const legacy = await request(`/documents/${legacyId}`);
    assert.equal(legacy.status, 200);
    assert.deepEqual(Buffer.from(await legacy.arrayBuffer()), plain);
    const state = await (await request("/state")).json();
    assert.deepEqual(
      {
        invalid,
        legacyContentType: legacy.headers.get("content-type"),
        legacySafeAttachment: /\.bin(?:"|$)/.test(
          legacy.headers.get("content-disposition"),
        ),
        persisted: state.documents.filter((d) => d.contact_id === contactId)
          .length,
      },
      {
        invalid: [400, 400, 400, 400, 400, 400, 400, 400, 400],
        legacyContentType: "application/octet-stream",
        legacySafeAttachment: true,
        persisted: 5,
      },
    );
  },
);
