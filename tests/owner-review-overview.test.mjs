import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

test("owner reconciliation overview renders local counts and honest evidence boundaries in all three languages", async (t) => {
  // Load the actual TSX with the existing Vite test dependency. Middleware mode
  // has no listener and uses only fictional render props; no CRM data or network.
  const vite = await createServer({
    root: fileURLToPath(new URL("../", import.meta.url)),
    configFile: false,
    appType: "custom",
    logLevel: "silent",
    server: { middlewareMode: true, hmr: false, watch: null },
  });
  t.after(() => vite.close());
  const { OwnerReviewOverview, OwnerPaymentReviewButton } = await vite.ssrLoadModule(
    "/src/student-registrations.tsx",
  );
  const { AppContext } = await vite.ssrLoadModule("/src/context.tsx");
  const { arabic } = await vite.ssrLoadModule("/src/i18n.ts");
  const { french } = await vite.ssrLoadModule("/src/french.ts");
  const registry = {
    pending: 101,
    registration_counts: {
      received: 104,
      reviewed_unassociated: 1,
      associated: 1,
      association_removed: 1,
    },
    records: [],
  };
  const allowed = {
    ownerRegistry: true,
    admin: true,
    admissions: true,
    editFinance: true,
    attendance: true,
  };
  function render(
    locale,
    permissions = allowed,
    snapshot = registry,
    pending = { pending: 7 },
  ) {
    const dictionary = locale === "ar" ? arabic : locale === "fr" ? french : {};
    return renderToStaticMarkup(
      createElement(
        AppContext.Provider,
        {
          value: {
            t: (key) => dictionary[key] || key,
            go: () => assert.fail("SSR cannot navigate"),
            data: {
              permissions,
              n8n: pending,
              payments: [{ amount: 987654 }],
              enrollments: [{ id: 987654 }],
              attendance: [{ id: 987654 }],
            },
          },
        },
        createElement(OwnerReviewOverview, { registry: snapshot }),
      ),
    );
  }
  for (const [
    locale,
    title,
    unavailable,
    payment,
    access,
    attendance,
    inquiry,
  ] of [
    [
      "en",
      "Owner reconciliation overview",
      "Unavailable",
      "Payment evidence",
      "Portal course access",
      "Verified Zoom attendance",
      "Pending CRM inquiries",
    ],
    [
      "fr",
      "Vue de suivi du propriétaire",
      "Indisponible",
      "Justificatifs de paiement",
      "Accès aux formations du portail",
      "Présence Zoom vérifiée",
      "Demandes CRM en attente",
    ],
    [
      "ar",
      "لوحة متابعة المالك",
      "غير متاح",
      "إثبات الدفع",
      "صلاحية دخول دورات البوابة",
      "حضور Zoom الموثّق",
      "طلبات الاستفسار المعلقة في نظام الإدارة",
    ],
  ]) {
    const html = render(locale);
    for (const label of [title, payment, access, attendance, inquiry]) {
      assert.ok(html.includes(label), locale + ": " + label);
    }
    assert.ok(html.includes("<bdi>104</bdi>"));
    assert.ok(html.includes("<bdi>101</bdi>"));
    assert.ok(html.includes("<bdi>7</bdi>"));
    assert.equal(
      html.split("<strong>" + unavailable + "</strong>").length - 1,
      3,
    );
    assert.ok(
      !html.includes("987654"),
      "historical CRM rows are not presented as verified evidence",
    );
    if (locale !== "en")
      assert.ok(!html.includes("Owner reconciliation overview"));
    assert.equal(render(locale, { ...allowed, ownerRegistry: false }), "");
    const missing = render(locale, allowed, null, null);
    assert.ok(
      !missing.includes("<bdi>0</bdi>"),
      "missing evidence is not zero",
    );
    assert.equal(
      missing.split("<strong>" + unavailable + "</strong>").length - 1,
      9,
    );
  }
  const record = {
    learner_id: "c" + "a".repeat(24),
    reviewed_at: "2026-12-27T12:30:00.000Z",
    association: { contact_reference: "crm-contact-" + "a".repeat(32), contact_id: 7 },
  };
  function paymentReviewButton(locale, permissions = { ...allowed, finance: true }, current = record) {
    const dictionary = locale === "ar" ? arabic : locale === "fr" ? french : {};
    return renderToStaticMarkup(createElement(AppContext.Provider, {
      value: { t: (key) => dictionary[key] || key, data: { permissions, contacts: [] }, profile: () => assert.fail("SSR cannot open a contact") },
    }, createElement(OwnerPaymentReviewButton, { record: current })));
  }
  for (const [locale, label] of [["en", "Review local payments"], ["fr", "Examiner les paiements locaux"], ["ar", "مراجعة المدفوعات المحلية"]]) {
    assert.ok(paymentReviewButton(locale).includes(label));
    assert.equal(paymentReviewButton(locale, { ...allowed, finance: false }), "");
    assert.equal(paymentReviewButton(locale, { ...allowed, finance: true, ownerRegistry: false }), "");
    assert.equal(paymentReviewButton(locale, { ...allowed, finance: true }, { ...record, association: { ...record.association, contact_id: null } }), "");
  }
  const restricted = render("en", {
    ...allowed,
    admissions: false,
    editFinance: false,
    attendance: false,
  });
  assert.ok(!restricted.includes(">Admissions</button>"));
  assert.ok(!restricted.includes(">Payments</button>"));
  assert.ok(!restricted.includes(">Attendance</button>"));
  assert.ok(restricted.includes(">Programs &amp; Cohorts</button>"));
});
