// Real browser previews from a freshly seeded local-only CRM. No new dependencies.
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const checkOnly = process.argv.includes("--fixture-check");
assert(existsSync("dist/index.html"), "Build CRM first");
const output = "test-results/synthetic-previews";
if (!checkOnly)
  assert(!existsSync(output), "Remove stale capture output first");
const temp = await mkdtemp(join(tmpdir(), "crm-synthetic-preview-"));
const env = { PATH: process.env.PATH, HOME: temp, TMPDIR: temp };
const email = "admin@luminol.demo";
const password = `${randomBytes(24).toString("hex")}!aA9`;
const registrationToken = randomBytes(32).toString("hex");
const children = [];
let socket;

function start(command, args, extraEnv = {}) {
  const child = spawn(command, args, {
    env: { ...env, ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.push(child);
  child.log = "";
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (chunk) => {
      child.log += chunk;
    });
  child.on("error", (error) => {
    child.failure = error;
  });
  return child;
}
async function waitFor(fn, description, child) {
  for (let count = 0; count < 120; count++) {
    if (child?.failure || (child && child.exitCode !== null))
      throw new Error(`${description}: process exited`);
    const result = await fn();
    if (result) return result;
    await sleep(250);
  }
  throw new Error(`Timed out: ${description}`);
}
let id = 0;
const pending = new Map();
function cdp(method, params = {}) {
  return new Promise((resolve, reject) => {
    const key = ++id;
    const timeout = setTimeout(() => {
      pending.delete(key);
      reject(new Error(`CDP timeout: ${method}`));
    }, 15000);
    pending.set(key, (message) => {
      clearTimeout(timeout);
      if (message.error) reject(new Error(`CDP error: ${method}`));
      else resolve(message.result);
    });
    socket.send(JSON.stringify({ id: key, method, params }));
  });
}
async function evaluate(expression) {
  const result = await cdp("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  // Navigation can temporarily destroy an execution context; retry readiness checks.
  if (result.exceptionDetails) return null;
  return result.result.value;
}
async function dashboardReady(base, lang) {
  try {
    return await evaluate(
      `location.origin === ${JSON.stringify(base)} && document.documentElement.lang === ${JSON.stringify(lang)} && !!document.querySelector('.main-shell .page-heading') && !!document.querySelector('.nav-item.active')`,
    );
  } catch {
    return false;
  }
}
async function capture(file, lang, width, height, mobile, base) {
  await cdp("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile,
  });
  await cdp("Emulation.setTouchEmulationEnabled", { enabled: mobile });
  assert(
    await evaluate(
      `localStorage.setItem('luminol-language', ${JSON.stringify(lang)}); true`,
    ),
  );
  await cdp("Page.navigate", { url: base });
  await waitFor(
    () => dashboardReady(base, lang),
    "ready authenticated dashboard",
  );
  assert(
    await evaluate(
      `(async () => { await document.fonts.ready; await Promise.all([...document.images].map(img => img.decode().catch(() => {}))); await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); return true; })()`,
    ),
  );
  const rendered = await evaluate(
    `({ width: innerWidth, height: innerHeight, dir: document.documentElement.dir, title: document.querySelector('.page-heading')?.textContent, fixture: !!document.querySelector('.user-block') })`,
  );
  assert.equal(rendered.width, width);
  assert.equal(rendered.height, height);
  assert.equal(rendered.dir, lang === "ar" ? "rtl" : "ltr");
  assert(rendered.title && rendered.fixture, "Dashboard UI missing");
  assert(
    await evaluate("!document.querySelector('[data-dialog]')"),
    "Unexpected dialog covers dashboard",
  );
  const { data } = await cdp("Page.captureScreenshot", {
    format: "png",
    fromSurface: true,
    captureBeyondViewport: false,
  });
  const image = Buffer.from(data, "base64");
  assert.equal(image.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  assert.equal(image.readUInt32BE(16), width);
  assert.equal(image.readUInt32BE(20), height);
  await writeFile(join(output, file), image);
  console.log(
    `SYNTHETIC fixture: ${file}, ${width}x${height}, ${lang}/${rendered.dir}`,
  );
}

try {
  if (!checkOnly)
    console.log(
      execFileSync("google-chrome", ["--version"], {
        env,
        encoding: "utf8",
      }).trim(),
    );
  // Whitelist the environment: no inherited tokens or provider keys.
  const server = start(process.execPath, ["server/index.mjs"], {
    PORT: "0",
    CRM_DB: join(temp, "fresh-fixture.sqlite"),
    SEED_SAMPLE_DATA: "1",
    ADMIN_PASSWORD: password,
    MAIL_DRY_RUN: "1",
    CRM_OWNER_USER_ID: "1",
    PORTAL_REGISTRATION_TOKEN: registrationToken,
  });
  const base = await waitFor(
    () => server.log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0],
    "loopback fixture startup",
    server,
  );
  const login = await fetch(`${base}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(login.status, 200, "Fixture login failed");
  const cookie = login.headers.get("set-cookie")?.split(";")[0];
  assert(cookie?.startsWith("luminol_session="), "Fixture session missing");
  const stateResponse = await fetch(`${base}/api/state`, {
    headers: { Cookie: cookie },
  });
  assert.equal(stateResponse.status, 200);
  const state = await stateResponse.json();
  assert.equal(state.user.email, email);
  assert.equal(state.permissions.ownerRegistry, true);
  assert(
    state.contacts.length > 0 &&
      state.contacts.every((record) => record.email.endsWith("@example.test")),
    "Only reserved-domain synthetic records may render",
  );
  console.log(
    `Fixture verified: ${state.contacts.length} synthetic contacts; no provider credentials inherited`,
  );
  if (!checkOnly) {
    const learner = "c" + "a".repeat(24);
    const registration = await fetch(
      `${base}/api/integrations/portal/registrations`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${registrationToken}`,
        },
        body: JSON.stringify({
          contract_version: 1,
          external_id: `website:registration:${learner}`,
          learner_id: learner,
          event: "VERIFIED_STUDENT_REGISTERED",
          verified_at: "2026-12-27T12:30:00.000Z",
          scope: "ACCOUNT_ADMINISTRATION_ONLY",
        }),
      },
    );
    assert.equal(
      registration.status,
      200,
      "Synthetic registration fixture failed",
    );
    // Seed fictional cards to test narrow Settings layouts, not an external workflow.
    for (const [path, body] of [
      [
        "flows",
        {
          name: "Mobile fixture scenario",
          trigger: "appointment_done",
          delay_minutes: 60,
          conditions: {},
          actions: [{ type: "task", title: "Synthetic only" }],
        },
      ],
      [
        "forms",
        {
          title: "Mobile fixture form",
          title_ar: "استمارة اختبار",
          service: "Language course",
          consent_text: "Synthetic fixture",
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
          ],
        },
      ],
    ]) {
      const created = await fetch(`${base}/api/${path}`, {
        method: "POST",
        headers: {
          Cookie: cookie,
          "Content-Type": "application/json",
          "Idempotency-Key": randomBytes(16).toString("hex"),
        },
        body: JSON.stringify(body),
      });
      assert.equal(created.status, 200, `Synthetic ${path} fixture failed`);
    }
    // Fresh profile, no account, browser debugging bound to loopback. Off-origin network disabled.
    const chrome = start("google-chrome", [
      "--headless",
      "--disable-background-networking",
      "--disable-sync",
      "--disable-extensions",
      "--no-first-run",
      "--no-default-browser-check",
      "--proxy-server=http://127.0.0.1:9",
      "--remote-debugging-address=127.0.0.1",
      "--remote-debugging-port=0",
      `--user-data-dir=${join(temp, "chrome-profile")}`,
      "about:blank",
    ]);
    const port = await waitFor(
      async () => {
        const portFile = join(temp, "chrome-profile", "DevToolsActivePort");
        if (!existsSync(portFile)) return null;
        return (await readFile(portFile, "utf8")).split("\n")[0];
      },
      "Chrome debugging endpoint",
      chrome,
    );
    assert(/^\d+$/.test(port));
    const tabs = await (
      await fetch(`http://127.0.0.1:${port}/json/list`)
    ).json();
    const tab = tabs.find(
      (item) => item.type === "page" && item.url === "about:blank",
    );
    assert(
      tab && new URL(tab.webSocketDebuggerUrl).hostname === "127.0.0.1",
      "Expected isolated loopback browser tab",
    );
    socket = new WebSocket(tab.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, { once: true });
      socket.addEventListener("error", reject, { once: true });
    });
    socket.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (pending.has(message.id)) {
        const done = pending.get(message.id);
        pending.delete(message.id);
        done(message);
      }
    });
    await cdp("Page.enable");
    await cdp("Network.enable");
    const result = await cdp("Network.setCookie", {
      name: "luminol_session",
      value: cookie.slice("luminol_session=".length),
      url: base,
      path: "/",
      httpOnly: true,
    });
    assert.equal(result.success, true);
    await cdp("Page.navigate", { url: base });
    await waitFor(() => dashboardReady(base, "fr"), "dashboard first render");
    // Dismiss the actual first-run tour through its normal UI so the captures
    // document the dashboard rather than its blurred background.
    assert(
      await evaluate(
        `(() => { const close = document.querySelector('[data-dialog] .dialog-heading button'); if (!close) return false; close.click(); return true; })()`,
      ),
    );
    await waitFor(async () => {
      const checked = await fetch(`${base}/api/state`, {
        headers: { Cookie: cookie },
      });
      return checked.ok && (await checked.json()).tourDone === true;
    }, "synthetic tour completion");
    await mkdir(output, { recursive: true });
    await capture("preview-desktop.png", "en", 1425, 990, false, base);
    await capture("preview-arabic-mobile.png", "ar", 375, 812, true, base);

    // Long RTL page titles must yield to the fixed navigation controls on
    // the narrowest supported phone; only the table may scroll horizontally.
    await cdp("Emulation.setDeviceMetricsOverride", {
      width: 320,
      height: 812,
      deviceScaleFactor: 1,
      mobile: true,
    });
    assert(
      await evaluate(`(() => {
      const menu = document.querySelector('.mobile-menu');
      if (!menu) return false;
      menu.click();
      return true;
    })()`),
    );
    await waitFor(
      () => evaluate("!!document.querySelector('.sidebar.is-open')"),
      "open mobile navigation",
    );
    await waitFor(
      () =>
        evaluate(
          "document.activeElement?.classList.contains('sidebar-close') && document.querySelector('.sidebar')?.getAttribute('aria-modal') === 'true' && document.querySelector('.mobile-menu')?.getAttribute('aria-expanded') === 'true'",
        ),
      "mobile drawer focus and semantics",
    );
    await cdp("Input.dispatchKeyEvent", {
      type: "rawKeyDown",
      key: "Escape",
      code: "Escape",
      windowsVirtualKeyCode: 27,
    });
    await cdp("Input.dispatchKeyEvent", {
      type: "keyUp",
      key: "Escape",
      code: "Escape",
      windowsVirtualKeyCode: 27,
    });
    await waitFor(
      () =>
        evaluate(
          "!document.querySelector('.sidebar.is-open') && document.activeElement?.classList.contains('mobile-menu') && document.querySelector('.mobile-menu')?.getAttribute('aria-expanded') === 'false'",
        ),
      "Escape restores menu focus",
    );
    await evaluate("document.querySelector('.mobile-menu').click(); true");
    await waitFor(
      () => evaluate("!!document.querySelector('.sidebar.is-open')"),
      "reopen mobile navigation",
    );
    assert(
      await evaluate(`(() => {
      const clients = [...document.querySelectorAll('.sidebar nav .nav-item')]
        .find(button => button.textContent.includes('العملاء والطلاب'));
      if (!clients) return false;
      clients.click();
      return true;
    })()`),
    );
    await waitFor(
      () =>
        evaluate(
          `!!document.querySelector('.sidebar nav .nav-item[aria-current="page"]')?.textContent.includes('العملاء والطلاب') && !!document.querySelector('main .table-scroll')`,
        ),
      "Arabic clients page",
    );
    await evaluate(
      `(async () => { await document.fonts.ready; await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))); return true; })()`,
    );
    const narrow = await evaluate(`(() => {
      const root = document.documentElement;
      const controls = [...document.querySelectorAll('.topbar .mobile-menu, .topbar-actions button')]
        .filter(button => button.getClientRects().length > 0);
      return {
        viewport: root.clientWidth,
        scrollWidth: root.scrollWidth,
        withinViewport: controls.every(button => {
          const box = button.getBoundingClientRect();
          return box.left >= -1 && box.right <= root.clientWidth + 1;
        }),
        controls: controls.length,
      };
    })()`);
    assert.equal(narrow.viewport, 320);
    assert.equal(
      narrow.scrollWidth,
      narrow.viewport,
      "RTL client page must not scroll horizontally",
    );
    assert(
      narrow.controls >= 6 && narrow.withinViewport,
      "Mobile topbar controls must remain on screen",
    );
    assert(
      await evaluate(
        "document.querySelector('main .table-scroll')?.tabIndex === 0 && document.querySelector('main .table-scroll')?.getAttribute('role') === 'region'",
      ),
      "Client table must be a keyboard-focusable scrolling region",
    );
    assert(
      await evaluate(
        `(() => {const title=document.querySelector('.topbar .breadcrumbs'), search=document.querySelector('.topbar .search-trigger');return getComputedStyle(title).display==='none' && search.getBoundingClientRect().width>=44 && search.getBoundingClientRect().height>=44;})()`,
      ),
      "320px duplicate title removed and search touch target enlarged",
    );
    const narrowCapture = await cdp("Page.captureScreenshot", {
      format: "png",
      fromSurface: true,
      captureBeyondViewport: false,
    });
    const narrowImage = Buffer.from(narrowCapture.data, "base64");
    assert.equal(narrowImage.readUInt32BE(16), 320);
    assert.equal(narrowImage.readUInt32BE(20), 812);
    await writeFile(
      join(output, "preview-arabic-clients-320.png"),
      narrowImage,
    );
    console.log(
      "SYNTHETIC fixture: RTL clients page 320px, all header controls visible",
    );
    await evaluate("document.querySelector('.mobile-menu').click(); true");
    await waitFor(
      () => evaluate("!!document.querySelector('.sidebar.is-open')"),
      "open registry navigation",
    );
    assert(
      await evaluate(`(() => {
      const entry = [...document.querySelectorAll('.sidebar nav .nav-item')]
        .find(button => button.textContent.includes('تسجيلات الطلبة'));
      if (!entry) return false;
      entry.click();
      return true;
    })()`),
    );
    await waitFor(
      () =>
        evaluate(
          "!!document.querySelector('main [role=region].table-scroll tbody tr')",
        ),
      "synthetic registry row",
    );
    const registryWidth = await evaluate(`(() => {
      const root = document.documentElement;
      const table = document.querySelector('main [role=region].table-scroll');
      const rect = table.getBoundingClientRect();
      return {viewport: root.clientWidth, document: root.scrollWidth,
        client: table.clientWidth, scroll: table.scrollWidth, focusable: table.tabIndex === 0,
        withinViewport: rect.left >= -1 && rect.right <= root.clientWidth + 1};
    })()`);
    assert.equal(
      registryWidth.document,
      registryWidth.viewport,
      "Registry must not overflow the page",
    );
    assert(
      registryWidth.scroll > registryWidth.client &&
        registryWidth.focusable &&
        registryWidth.withinViewport,
      "Registry table must scroll within its keyboard-accessible region",
    );
    console.log(
      "SYNTHETIC fixture: RTL registration table scrolls within 320px viewport",
    );
    assert(
      await evaluate(
        `(() => {const grid=document.querySelector('.registration-count-grid'); if(!grid)return false;const cards=[...grid.children].map(c=>c.getBoundingClientRect());return cards.length===5&&Math.abs(cards[0].top-cards[1].top)<2&&cards[2].top>cards[0].bottom&&cards.every(r=>r.left>=0&&r.right<=innerWidth);})()`,
      ),
      "Five registration counters occupy three compact mobile rows without clipping",
    );
    const registryCapture = await cdp("Page.captureScreenshot", {
      format: "png",
      fromSurface: true,
      captureBeyondViewport: false,
    });
    await writeFile(
      join(output, "preview-arabic-registrations-320.png"),
      Buffer.from(registryCapture.data, "base64"),
    );
    await evaluate("document.querySelector('.mobile-menu').click(); true");
    await waitFor(
      () => evaluate("!!document.querySelector('.sidebar.is-open')"),
      "open settings navigation",
    );
    assert(
      await evaluate(
        `(() => {const entry=[...document.querySelectorAll('.sidebar-scroll > .nav-item')].find(button=>button.textContent.includes('الإعدادات'));if(!entry)return false;entry.click();return true;})()`,
      ),
    );
    await waitFor(
      () => evaluate("!!document.querySelector('main [role=tablist]')"),
      "settings tabs",
    );
    for (const [label, selector] of [
      ["السيناريوهات", ".flow-list .flow-card"],
      ["الاستمارات", ".form-cards .form-card"],
    ]) {
      assert(
        await evaluate(
          `(() => {const tab=[...document.querySelectorAll('main [role=tab]')].find(b=>b.textContent.trim()===${JSON.stringify(label)});if(!tab)return false;tab.click();return true;})()`,
        ),
      );
      await waitFor(
        () => evaluate(`!!document.querySelector(${JSON.stringify(selector)})`),
        "synthetic settings card",
      );
      assert(
        await evaluate(
          `(() => {const root=document.documentElement;const rect=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return root.scrollWidth===root.clientWidth&&rect.left>=-1&&rect.right<=root.clientWidth+1;})()`,
        ),
        `Settings cards fit 320px (${label})`,
      );
    }
    // A repeated explicit My account shortcut must select that tab even when the
    // previous navigation filter is already My account. This is especially
    // important on mobile, where the direct link closes the navigation drawer.
    for (let attempt = 0; attempt < 2; attempt++) {
      await evaluate("document.querySelector('.mobile-menu').click(); true");
      await waitFor(
        () => evaluate("!!document.querySelector('.sidebar.is-open')"),
        "open account navigation",
      );
      assert(
        await evaluate(
          "document.querySelector('.sidebar .user-link').click(); true",
        ),
      );
      await waitFor(
        () =>
          evaluate(
            `([...document.querySelectorAll('main [role=tab]')].find(b=>b.textContent.trim()==='حسابي')?.getAttribute('aria-selected'))==='true'`,
          ),
        `explicit account tab attempt ${attempt + 1}`,
      );
      assert(
        await evaluate(
          `(() => {const tab=[...document.querySelectorAll('main [role=tab]')].find(b=>b.textContent.trim()==='الفريق والصلاحيات');if(!tab)return false;tab.click();return true;})()`,
        ),
      );
      await waitFor(
        () =>
          evaluate(
            `([...document.querySelectorAll('main [role=tab]')].find(b=>b.textContent.trim()==='الفريق والصلاحيات')?.getAttribute('aria-selected'))==='true'`,
          ),
        "alternate settings tab",
      );
    }
    console.log(
      "SYNTHETIC fixture: repeated account shortcut selects its Settings tab",
    );
    // Restore the original Forms scenario for the viewport checks below.
    assert(
      await evaluate(
        `(() => {const tab=[...document.querySelectorAll('main [role=tab]')].find(b=>b.textContent.trim()==='الاستمارات');if(!tab)return false;tab.click();return true;})()`,
      ),
    );
    await waitFor(
      () => evaluate("!!document.querySelector('.form-cards .form-card')"),
      "restore original forms scenario",
    );
    for (const [width, height] of [
      [360, 800],
      [430, 932],
      [768, 1024],
      [820, 430],
      [1024, 768],
      [1280, 720],
      [1920, 1080],
    ]) {
      await cdp("Emulation.setDeviceMetricsOverride", {
        width,
        height,
        deviceScaleFactor: 1,
        mobile: width <= 1024,
      });
      await waitFor(
        () => evaluate(`innerWidth===${width}&&innerHeight===${height}`),
        `viewport ${width}x${height}`,
      );
      await evaluate(
        `(async()=>{await Promise.race([new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))),new Promise(r=>setTimeout(r,350))]);return true;})()`,
      );
      assert(
        await evaluate(
          `(() => {const root=document.documentElement; const visible=[...document.querySelectorAll('.topbar button')].filter(e=>e.getClientRects().length);return root.scrollWidth===root.clientWidth&&visible.every(e=>{const r=e.getBoundingClientRect();return r.left>=-1&&r.right<=root.clientWidth+1;});})()`,
        ),
        `Settings/root/header fit ${width}x${height}`,
      );
    }
    console.log(
      "SYNTHETIC fixture: phone, tablet portrait/landscape, intermediate and desktop widths",
    );
    // The full finance action group previously overflowed at tablet and laptop widths.
    for (const [language, paymentsLabel] of [
      ["ar", "المدفوعات"],
      ["en", "Payments"],
    ]) {
      await cdp("Emulation.setDeviceMetricsOverride", {
        width: 1920,
        height: 1080,
        deviceScaleFactor: 1,
        mobile: false,
      });
      assert(
        await evaluate(
          `(() => {const button=[...document.querySelectorAll('.language-picker button')].find(e=>e.getAttribute('aria-label')?.toLowerCase().includes(${JSON.stringify(language)}) || e.textContent.trim()===${JSON.stringify(language === "ar" ? "ع" : "EN")}); if(!button)return false;button.click();return true;})()`,
        ),
      );
      await waitFor(
        () =>
          evaluate(
            `document.documentElement.lang === ${JSON.stringify(language)}`,
          ),
        `finance language ${language}`,
      );
      assert(
        await evaluate(
          `(() => {const button=[...document.querySelectorAll('.sidebar nav .nav-item')].find(e=>e.textContent.trim().includes(${JSON.stringify(paymentsLabel)}));if(!button)return false;button.click();return true;})()`,
        ),
      );
      await waitFor(
        () => evaluate("!!document.querySelector('main .finance-summary')"),
        `finance view ${language}`,
      );
      for (const [width, height] of [
        [768, 1024],
        [820, 430],
        [1024, 768],
        [1280, 800],
      ]) {
        await cdp("Emulation.setDeviceMetricsOverride", {
          width,
          height,
          deviceScaleFactor: 1,
          mobile: width <= 1024,
        });
        await waitFor(
          () => evaluate(`innerWidth===${width}&&innerHeight===${height}`),
          `finance viewport ${width}`,
        );
        assert(
          await evaluate(
            `(() => {const root=document.documentElement;const actions=[...document.querySelectorAll('main .heading-actions .button')];return actions.length>=4&&root.scrollWidth===root.clientWidth&&actions.every(e=>{const r=e.getBoundingClientRect();return r.left>=-1&&r.right<=root.clientWidth+1;});})()`,
          ),
          `Finance action group fits ${language} ${width}x${height}`,
        );
      }
    }
  }
} finally {
  if (socket) socket.close();
  for (const child of children.reverse()) {
    if (child.exitCode === null && !child.failure) {
      const exited = new Promise((resolve) => child.once("exit", resolve));
      child.kill("SIGTERM");
      await Promise.race([exited, sleep(3000)]);
      if (child.exitCode === null) child.kill("SIGKILL");
    }
  }
  await rm(temp, { recursive: true, force: true });
}
