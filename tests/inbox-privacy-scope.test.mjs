import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { createHmac, randomBytes, randomUUID } from "node:crypto";

test(
  "inbox urgency, assignments and previews respect exact contact scope",
  { timeout: 60000 },
  async (t) => {
    // In-memory CRM, signed loopback webhook, no outbound credentials.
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
    async function login(address) {
      cookie = undefined;
      const result = await request("/login", { email: address, password });
      assert.equal(result.status, 200);
      return result.headers.get("set-cookie").split(";")[0];
    }
    const admin = await login(email);
    const teacher = await login("sarah@luminol.demo");
    const outsider = await login("lina@luminol.demo");
    cookie = admin;
    const state = await request("/state");
    const staffId = state.data.users.find(
      (u) => u.email === "sarah@luminol.demo",
    ).id;
    const outsiderId = state.data.users.find(
      (u) => u.email === "lina@luminol.demo",
    ).id;
    const phone = "213000000001";
    const name = "Synthetic confidential visitor";
    const marker = "SYNTHETIC confidential violence marker XYZZY";
    const made = await request("/contacts", {
      name,
      email: "synthetic-inbox@example.test",
      phone: "+" + phone,
      language: "French",
      consent: false,
    });
    assert.equal(made.status, 200);
    const contactId = made.data.id;
    const start = new Date(Date.now() + 2 * 86400000);
    start.setUTCHours(10, 0, 0, 0);
    const assigned = await request("/appointments", {
      kind: "Consultation",
      title: "Synthetic staff assignment",
      contact_id: contactId,
      staff_id: staffId,
      starts_at: start.toISOString(),
      ends_at: new Date(start.getTime() + 3600000).toISOString(),
      location: "Synthetic room",
      allow_overlap: true,
    });
    assert.equal(assigned.status, 200);
    // Reject an assignee who cannot access this contact. Status must not change.
    const invalidAssignment = await request(
      `/conversations/${contactId}`,
      { status: "Resolved", assignee_id: outsiderId },
      "PATCH",
    );
    const afterInvalid = await request(`/messages/${contactId}`);
    const validAssignment = await request(
      `/conversations/${contactId}`,
      { status: "Open", assignee_id: staffId },
      "PATCH",
    );
    assert.equal(validAssignment.status, 200);
    const webhookBody = JSON.stringify({
      entry: [
        {
          changes: [
            {
              value: {
                contacts: [{ wa_id: phone, profile: { name } }],
                messages: [
                  {
                    id: "wamid.synthetic-inbox",
                    from: phone,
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
    cookie = teacher;
    const teacherState = await request("/state");
    const teacherNotes = teacherState.data.notifications.filter(
      (n) =>
        n.contact_id === contactId && ["message", "urgent"].includes(n.kind),
    );
    assert.ok(teacherNotes.some((n) => n.kind === "urgent"));
    const authorized = await request(`/messages/${contactId}`);
    assert.equal(authorized.status, 200);
    assert.ok(authorized.data.messages.some((m) => m.body === marker));
    assert.equal(authorized.data.conversation.urgent, 1);
    cookie = outsider;
    const outsideThread = await request(`/messages/${contactId}`);
    const blocked = await request(
      `/conversations/${contactId}/suggestion`,
      { clear_urgent: true },
      "PATCH",
    );
    cookie = admin;
    const after = await request(`/messages/${contactId}`);
    const ownerState = await request("/state");
    assert.ok(
      ownerState.data.notifications.some(
        (n) => n.contact_id === contactId && n.kind === "urgent",
      ),
    );
    cookie = teacher;
    const done = await request(
      `/conversations/${contactId}/suggestion`,
      { clear_urgent: true },
      "PATCH",
    );
    assert.equal(done.status, 200);
    const handled = await request(`/messages/${contactId}`);
    assert.equal(handled.data.conversation.urgent, 0);
    // Later assignment must not resurrect a previously out-of-scope urgent alert.
    cookie = admin;
    const later = await request("/appointments", {
      kind: "Consultation",
      title: "Synthetic later assignment",
      contact_id: contactId,
      staff_id: outsiderId,
      starts_at: start.toISOString(),
      ends_at: new Date(start.getTime() + 3600000).toISOString(),
      location: "Synthetic room 2",
      allow_overlap: true,
    });
    assert.equal(later.status, 200);
    cookie = outsider;
    const newlyScoped = await request("/state");
    assert.deepEqual(
      {
        outsideThread: outsideThread.status,
        unauthorizedClear: blocked.status,
        urgentAfterUnauthorizedClear: after.data.conversation.urgent,
        invalidAssignment: invalidAssignment.status,
        statusAfterInvalidAssignment: afterInvalid.data.conversation.status,
        assigneeAfterInvalidAssignment:
          afterInvalid.data.conversation.assignee_id,
        teacherPreviewsPrivate: teacherNotes.every(
          (n) => !n.text.includes(marker) && !n.text.includes(name),
        ),
        ownerPreviewsPrivate: ownerState.data.notifications
          .filter(
            (n) =>
              n.contact_id === contactId &&
              ["message", "urgent"].includes(n.kind),
          )
          .every((n) => !n.text.includes(marker) && !n.text.includes(name)),
        noOldUrgentForNewAssignee: newlyScoped.data.notifications.every(
          (n) => n.contact_id !== contactId || n.kind !== "urgent",
        ),
      },
      {
        outsideThread: 403,
        unauthorizedClear: 403,
        urgentAfterUnauthorizedClear: 1,
        invalidAssignment: 403,
        statusAfterInvalidAssignment: "New",
        assigneeAfterInvalidAssignment: null,
        teacherPreviewsPrivate: true,
        ownerPreviewsPrivate: true,
        noOldUrgentForNewAssignee: true,
      },
    );
  },
);
