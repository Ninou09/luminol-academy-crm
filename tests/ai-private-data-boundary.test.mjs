import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { createServer } from "node:http";
import { createHmac, randomBytes, randomUUID } from "node:crypto";

test(
  "CRM never sends private records, staff questions or receipts to external AI",
  { timeout: 60000 },
  async (t) => {
    // Only an in-memory CRM and a loopback mock provider; no actual API key,
    // company data, client data, or external provider traffic.
    let calls = 0;
    const mock = createServer((req, res) => {
      calls++;
      req.resume();
      res.writeHead(400, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          type: "error",
          error: { type: "invalid_request_error", message: "synthetic mock" },
        }),
      );
    });
    mock.listen(0, "127.0.0.1");
    await once(mock, "listening");
    t.after(() => new Promise((resolve) => mock.close(resolve)));
    const password = randomBytes(24).toString("base64url");
    const email = "admin@luminol.demo";
    const webhookSecret = randomBytes(24).toString("base64url");
    const child = spawn(process.execPath, ["server/index.mjs"], {
      cwd: new URL("..", import.meta.url),
      env: {
        PATH: process.env.PATH || "",
        NODE_ENV: "test",
        CRM_DB: ":memory:",
        VERCEL: "0",
        SEED_SAMPLE_DATA: "1",
        ADMIN_EMAIL: email,
        ADMIN_PASSWORD: password,
        PORT: "0",
        WHATSAPP_APP_SECRET: webhookSecret,
        ANTHROPIC_API_KEY: "synthetic-local-only-not-a-real-key",
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${mock.address().port}`,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const exit = once(child, "exit");
    t.after(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill();
        await exit;
      }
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
    async function request(
      path,
      body,
      method = body === undefined ? "GET" : "POST",
    ) {
      const response = await fetch(origin + "/api" + path, {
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
        signal: AbortSignal.timeout(10000),
      });
      return {
        status: response.status,
        data: await response.json(),
        headers: response.headers,
      };
    }
    const login = await request("/login", { email, password });
    assert.equal(login.status, 200);
    cookie = login.headers.get("set-cookie").split(";")[0];
    const state = await request("/state");
    assert.equal(state.status, 200);
    const contactId = state.data.contacts[0].id;
    const enable = await request(
      "/settings/smart",
      { ai_enabled: true },
      "PATCH",
    );
    const assistant = await request("/assistant", {
      message: "Comment créer un scénario automatique ?",
    });
    const responses = [];
    for (const [path, body] of [
      ["/ai/summary", { contact_id: contactId }],
      ["/ai/draft", { contact_id: contactId, goal: "SYNTHETIC-only" }],
      ["/ai/next", {}],
      ["/ai/ask", { question: "SYNTHETIC question" }],
      ["/ai/receipt", { image: "data:image/png;base64,U1lOVEhFVElD" }],
    ])
      responses.push((await request(path, body)).status);
    // Unknown inbound text used to fall through to a model-generated draft.
    // Only the signed loopback webhook is configured; there is no WhatsApp
    // access token, phone ID or other outbound integration credential.
    const sender = "213000000000";
    const marker = "SYNTHETIC UNKNOWN XYZZY QQQZZZ";
    const webhookBody = JSON.stringify({
      entry: [
        {
          changes: [
            {
              value: {
                contacts: [
                  {
                    wa_id: sender,
                    profile: { name: "Synthetic webhook visitor" },
                  },
                ],
                messages: [
                  {
                    id: "wamid.synthetic-ai-privacy",
                    from: sender,
                    type: "text",
                    text: { body: marker },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const received = await fetch(
      origin + "/api/integrations/whatsapp/webhook",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-hub-signature-256":
            "sha256=" +
            createHmac("sha256", webhookSecret)
              .update(webhookBody)
              .digest("hex"),
        },
        body: webhookBody,
        signal: AbortSignal.timeout(10000),
      },
    );
    assert.equal(received.status, 200);
    const afterWebhook = await request("/state");
    const incoming = afterWebhook.data.contacts.find(
      (c) => c.name === "Synthetic webhook visitor",
    );
    assert.ok(incoming);
    const thread = await request(`/messages/${incoming.id}`);
    assert.ok(
      thread.data.messages.some(
        (m) => m.body === marker && m.direction === "in",
      ),
    );
    assert.ok(thread.data.messages.every((m) => m.direction !== "out"));
    assert.equal(
      calls,
      0,
      "provider must not receive private CRM calls even with a configured key",
    );
    assert.equal(state.data.integrations.ai, false);
    assert.equal(state.data.aiUsage.configured, false);
    assert.ok([400, 403, 409].includes(enable.status));
    assert.equal(assistant.status, 200);
    assert.equal(assistant.data.engine, "local");
    assert.match(assistant.data.text, /Scénarios/);
    assert.deepEqual(responses, [503, 503, 503, 503, 503]);
  },
);
