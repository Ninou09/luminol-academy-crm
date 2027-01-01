import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test(
  "public booking and bot do not publish internal rates or payment details",
  { timeout: 60000 },
  async (t) => {
    const folder = await mkdtemp(join(tmpdir(), "crm-public-price-"));
    const database = join(folder, "synthetic.sqlite");
    const password = randomBytes(24).toString("base64url");
    const email = "price-owner@example.test";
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
    const stateBefore = await (await request("/state")).json();
    const staff = await request("/users", {
      name: "Synthetic specialist",
      role: "instructor",
      email: "synthetic-specialist@example.test",
      password,
    });
    assert.equal(staff.status, 200);
    const staffId = (await staff.json()).id;
    await request(`/users/${staffId}/hours`, {
      ranges: [{ weekday: 1, start_min: 540, end_min: 720 }],
      public_title: "Synthetic specialist",
    });
    const amount = "987654 DZD";
    const service = await request("/booking/services", {
      name: "Synthetic public service",
      kind: "Consultation",
      duration_min: 60,
      description: `Confidential tariff ${amount}`,
      staff_ids: [staffId],
    });
    assert.equal(service.status, 200);
    const serviceId = (await service.json()).id;
    const patch = await fetch(origin + "/api/booking/settings", {
      method: "PATCH",
      headers: {
        cookie,
        "content-type": "application/json",
        "idempotency-key": randomUUID(),
      },
      body: JSON.stringify({
        booking_enabled: true,
        booking_intro: `Confidential tariff ${amount}`,
        booking_notice_hours: 0,
      }),
    });
    assert.equal(patch.status, 200);
    for (const article of [
      {
        question: "Quel est le tarif SYNTHETICZZPRICE ?",
        answer: `Tarif ${amount}`,
        answer_ar: "سعر ١٢٣٤٥٦ دج",
        keywords: "syntheticzzprice,tarif,prix,price,cost,سعر",
      },
      {
        question: "SYNTHETICZZHIDDEN horaires",
        answer: `Horaire et tarif ${amount}`,
        answer_ar: "سعر ١٢٣٤٥٦ دج",
        keywords: "syntheticzzhidden",
      },
      {
        question: "SYNTHETICZZLIBRARY",
        answer: "Open from 09:00 to 17:00.",
        answer_ar: "",
        keywords: "syntheticzzlibrary",
      },
      {
        question: `Public rate ${amount}`,
        answer: `Rate ${amount}`,
        answer_ar: "",
        keywords: "syntheticzzrate",
      },
    ]) {
      const result = await request("/kb", article);
      assert.equal(result.status, 200);
    }
    const publicRequest = async (path, body) => {
      const response = await fetch(origin + "/api/public" + path, {
        method: body === undefined ? "GET" : "POST",
        headers:
          body === undefined ? {} : { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(10000),
      });
      assert.equal(response.status, 200);
      return response.json();
    };
    const publicBooking = await publicRequest("/booking");
    assert.equal(publicBooking.enabled, true);
    assert.ok(
      publicBooking.services.some(
        (s) => s.id === serviceId && s.name === "Synthetic public service",
      ),
    );
    const priceReplies = [];
    for (const [lang, message] of [
      ["fr", "Tarif SYNTHETICZZPRICE"],
      ["en", "What is the price of SYNTHETICZZPRICE appointment?"],
      ["ar", "كم سعر SYNTHETICZZPRICE"],
    ])
      priceReplies.push(await publicRequest("/bot", { lang, message }));
    const fuzzy = await publicRequest("/bot", {
      lang: "fr",
      message: "SYNTHETICZZHIDDEN",
    });
    const safe = await publicRequest("/bot", {
      lang: "en",
      message: "SYNTHETICZZLIBRARY",
    });
    const info = await publicRequest("/bot/info");
    const internal = await (await request("/state")).json();
    assert.ok(
      internal.bookingServices.some(
        (s) => s.id === serviceId && s.description.includes(amount),
      ),
    );
    assert.ok(internal.kb.some((a) => a.answer.includes(amount)));
    const publicString = JSON.stringify({
      publicBooking,
      priceReplies,
      fuzzy,
      info,
    });
    assert.deepEqual(
      {
        noAmount:
          !publicString.includes("987654") && !publicString.includes("١٢٣٤٥٦"),
        priceIntent: priceReplies.map((r) => r.intent),
        translated: priceReplies.map((r, i) =>
          [/tarif/i, /price|quote/i, /السعر|التكلفة|الأسعار/][i].test(r.reply),
        ),
        safeFaq: safe.reply,
        noDefaultBank: !stateBefore.settings.legal_rib,
        noDefaultCrisisNumber: !stateBefore.settings.crisis_alert_phone,
      },
      {
        noAmount: true,
        priceIntent: ["price", "price", "price"],
        translated: [true, true, true],
        safeFaq: "Open from 09:00 to 17:00.",
        noDefaultBank: true,
        noDefaultCrisisNumber: true,
      },
    );
  },
);
