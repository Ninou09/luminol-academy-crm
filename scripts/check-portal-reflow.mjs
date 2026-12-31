// Run after npm run build with Playwright available (CRM_PLAYWRIGHT_MODULE may point to a local installation).
import { pathToFileURL } from "node:url";
const { chromium } = await import(
  process.env.CRM_PLAYWRIGHT_MODULE
    ? pathToFileURL(process.env.CRM_PLAYWRIGHT_MODULE).href
    : "playwright"
);
import { readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { resolve, extname, relative, isAbsolute, sep } from "node:path";
const root = resolve(process.env.CRM_FIXTURE_DIST || "dist");
const server = createServer(async (req, res) => {
  try {
    const n = new URL(req.url, "http://127.0.0.1").pathname,
      p = resolve(
        root,
        "." + (n.startsWith("/portal/") || n === "/" ? "/index.html" : n),
      );
    const rel = relative(root, p);
    if (!rel || isAbsolute(rel) || rel === ".." || rel.startsWith(".." + sep)) {
      res.writeHead(404).end();
      return;
    }
    const file = await readFile(p);
    res
      .writeHead(200, {
        "Content-Type":
          {
            ".html": "text/html",
            ".js": "text/javascript",
            ".css": "text/css",
            ".woff2": "font/woff2",
            ".png": "image/png",
            ".svg": "image/svg+xml",
            ".webp": "image/webp",
          }[extname(p)] || "application/octet-stream",
      })
      .end(file);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = "http://127.0.0.1:" + server.address().port;
const browser = await chromium.launch({
  executablePath: process.env.CRM_CHROMIUM_PATH || undefined,
  args: ["--disable-dev-shm-usage"],
});
const results = [];
const base = {
  academy: "Synthetic academy",
  name: "Synthetic learner",
  level: "B1",
  payOnline: false,
  appointments: [],
  groups: [],
  packages: [],
  grades: [],
  certificates: [],
  charges: [],
};
const valid = {
  ...base,
  appointments: [
    {
      id: 1,
      title: "Synthetic consultation",
      starts_at: "2026-01-01T10:00:00Z",
      staff: null,
      location: "",
      meeting_url: "https://example.test/meeting",
      status: "Scheduled",
    },
  ],
  groups: [
    {
      id: 2,
      cohort: "Synthetic cohort",
      program: "Synthetic programme",
      materials: [
        { title: "Synthetic material", url: "https://example.test/material" },
      ],
      sessions: [
        {
          title: "Synthetic class",
          starts_at: "2026-01-01T10:00:00Z",
          room: "",
        },
      ],
      attendance: { present: null, late: null, absent: null, excused: null },
    },
  ],
  packages: [{ title: "Synthetic pack", sessions_total: 4, used: 1 }],
  grades: [
    {
      title: "Synthetic exam",
      cohort: "Synthetic cohort",
      score: 3.5,
      max_score: 5,
      taken_on: "2026-01-01",
    },
  ],
  certificates: [
    {
      code: "ABCDEF012345",
      program: "Synthetic programme",
      cohort: "Synthetic cohort",
      level: "",
    },
  ],
};

const sizes = [
  [320, 400],
  [390, 320],
  [640, 400],
  [768, 500],
  [1280, 720],
];
const long = {
  en: "AdvancedProfessionalPsychologyStudyMaterials",
  fr: "PsychologieProfessionnelleDéveloppementPersonnel",
  ar: "التكوينالمهنيفيعلمالنفسوالتطويرالشخصي",
};
try {
  for (const lang of ["en", "fr", "ar"])
    for (const mode of ["ordinary", "long"]) {
      const title = long[lang].repeat(3) + "-2026.pdf";
      const fixture =
        mode === "ordinary"
          ? valid
          : {
              ...valid,
              name: long[lang],
              academy: long[lang].repeat(2),
              appointments: [
                {
                  ...valid.appointments[0],
                  title,
                  staff: "Synthetic specialist",
                  location: "Synthetic training room",
                },
              ],
              groups: [
                {
                  ...valid.groups[0],
                  cohort: long[lang].repeat(2),
                  program: title,
                  materials: [{ title, url: "https://example.test/material" }],
                  sessions: [
                    {
                      title,
                      starts_at: "2026-01-01T10:00:00Z",
                      room: "Synthetic room",
                    },
                  ],
                  attendance: { present: 5, late: 1, absent: 0, excused: 1 },
                },
              ],
              packages: [{ title, sessions_total: 4, used: 1 }],
              grades: [{ ...valid.grades[0], title }],
              certificates: [
                { ...valid.certificates[0], program: title, cohort: title },
              ],
            };
      const page = await browser.newPage({
          viewport: { width: 320, height: 400 },
          reducedMotion: "reduce",
        }),
        errors = [],
        external = [],
        layouts = [];
      let writes = 0,
        reads = 0;
      await page.addInitScript(
        (lang) => localStorage.setItem("luminol-language", lang),
        lang,
      );
      page.on("pageerror", (e) => errors.push(e.message));
      await page.route("**/*", async (r) => {
        const url = new URL(r.request().url());
        if (url.origin !== origin) {
          external.push(url.origin);
          return r.abort();
        }
        if (url.pathname.startsWith("/api/")) {
          if (r.request().method() !== "GET") {
            writes++;
            return r.fulfill({ status: 403, json: {} });
          }
          if (url.pathname === "/api/portal/synthetic") {
            reads++;
            return r.fulfill({ json: fixture });
          }
          return r.fulfill({ status: 404, json: {} });
        }
        return r.continue();
      });
      try {
        await page.goto(origin + "/portal/synthetic");
        await page.locator(".portal").waitFor({ timeout: 5000 });
        for (const [width, height] of sizes) {
          await page.setViewportSize({ width, height });
          await page.waitForTimeout(100);
          layouts.push(
            await page.evaluate(() => {
              const portal = document.querySelector(".portal");
              const rect = portal.getBoundingClientRect();
              const list = [
                ...portal.querySelectorAll("h1,h2,.portal-row, .portal-row>*"),
              ].map((e) => {
                const a = e.getBoundingClientRect();
                return {
                  selector: e.tagName,
                  text: e.textContent.slice(0, 40),
                  width: Math.round(a.width),
                  left: Math.round(a.left),
                  right: Math.round(a.right),
                  overflow: e.scrollWidth > e.clientWidth + 1,
                };
              });
              return {
                width: innerWidth,
                height: innerHeight,
                documentWidth: document.documentElement.scrollWidth,
                portalWidth: Math.round(rect.width),
                offscreen: list
                  .filter(
                    (x) =>
                      x.left < -1 || x.right > innerWidth + 1 || x.overflow,
                  )
                  .slice(0, 12),
                targets: [...portal.querySelectorAll("a.button")].map((a) => ({
                  h: Math.round(a.getBoundingClientRect().height),
                  w: Math.round(a.getBoundingClientRect().width),
                })),
              };
            }),
          );
        }
        const ok =
          layouts.every(
            (x) =>
              x.documentWidth <= x.width + 1 &&
              x.offscreen.length === 0 &&
              x.targets.length >= 3 &&
              x.targets.every((t) => t.h >= 44 && t.w >= 44),
          ) &&
          errors.length === 0 &&
          external.length === 0 &&
          reads > 0 &&
          writes === 0;
        results.push({
          lang,
          mode,
          reads,
          writes,
          errors,
          external,
          layouts,
          pass: ok,
        });
        console.log(JSON.stringify(results.at(-1)));
      } catch (e) {
        results.push({
          lang,
          mode,
          error: e.message,
          errors,
          external,
          reads,
          writes,
          layouts,
          pass: false,
        });
        console.log(JSON.stringify(results.at(-1)));
      } finally {
        await page.close();
      }
    }
} finally {
  await browser.close();
  await new Promise((r) => server.close(r));
}
if (process.env.CRM_REFLOW_REPORT)
  await writeFile(
    process.env.CRM_REFLOW_REPORT,
    JSON.stringify(results, null, 2),
  );
if (results.some((r) => !r.pass)) process.exitCode = 1;
