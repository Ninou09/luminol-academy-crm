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
  const { LocalPaymentReviewDetails, OwnerPaymentReviewGuidance } = await vite.ssrLoadModule("/src/payment-review-details.tsx");
  const { InquiryReviewQueueStatus } = await vite.ssrLoadModule("/src/admin-tools.tsx");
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
  const checkedAt = "2026-12-28T13:00:00.000Z";
  function queueStatus(locale, admin = true, queue = { pending: 8, due: 3, scheduled: 4, needsReconciliation: 1 }, at = checkedAt) {
    const dictionary = locale === "ar" ? arabic : locale === "fr" ? french : {};
    return renderToStaticMarkup(createElement(AppContext.Provider, {
      value: { t: (key) => dictionary[key] || key, data: { permissions: { admin } }, date: () => "28 Dec 2026", time: () => "13:00" },
    }, createElement(InquiryReviewQueueStatus, { queue, checkedAt: at })));
  }
  for (const [locale, title, due, scheduled, reconcile, checked, unavailable] of [
    ["en", "CRM inquiry review queue", "Review task due now or overdue", "Review task scheduled for later", "Missing, closed or invalid review task", "Snapshot checked at", "Unavailable"],
    ["fr", "Demandes CRM à examiner", "Tâche de revue à échéance ou en retard", "Tâche de revue planifiée ultérieurement", "Tâche de revue manquante, close ou non valide", "État vérifié le", "Indisponible"],
    ["ar", "طلبات نظام الإدارة بانتظار المراجعة", "مهمة مراجعة حان موعدها أو متأخرة", "مهمة مراجعة مجدولة لوقت لاحق", "مهمة مراجعة مفقودة أو مغلقة أو غير صالحة", "وقت التحقق من الحالة", "غير متاح"],
  ]) {
    const html = queueStatus(locale);
    for (const text of [title, due, scheduled, reconcile, checked, "13:00", "<bdi>8</bdi>", "<bdi>3</bdi>", "<bdi>4</bdi>", "<bdi>1</bdi>"])
      assert.ok(html.includes(text), locale + ": " + text);
    assert.equal(queueStatus(locale, false), "");
    const missing = queueStatus(locale, true, null, "");
    assert.equal(missing.split("<strong>" + unavailable + "</strong>").length - 1, 4);
    assert.ok(!missing.includes("<bdi>0</bdi>"));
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
  const accounting = {
    charges: [{ id: 11, contact_id: 7, enrollment_id: 21 }, { id: 12, contact_id: 8, enrollment_id: 22 }],
    enrollments: [{ id: 21, contact_id: 7, cohort_id: 31 }, { id: 22, contact_id: 8, cohort_id: 32 }],
    cohorts: [{ id: 31, program_id: 41, name: "Exact cohort" }, { id: 32, program_id: 42, name: "Unrelated cohort" }],
    programs: [{ id: 41, name: "Exact programme" }, { id: 42, name: "Unrelated programme" }],
    payments: [{ id: 51, charge_id: 11, contact_id: 7 }, { id: 52, charge_id: 12, contact_id: 8 }],
  };
  function localDetails(locale, permissions = { ...allowed, finance: true }, snapshot = accounting) {
    const dictionary = locale === "ar" ? arabic : locale === "fr" ? french : {};
    return renderToStaticMarkup(createElement(AppContext.Provider, {
      value: { t: (key) => dictionary[key] || key, data: { permissions, ...snapshot } },
    }, createElement(OwnerPaymentReviewGuidance), createElement(LocalPaymentReviewDetails, { contactId: 7, chargeId: 11 })));
  }
  for (const [locale, title, unlinked, ambiguous] of [
    ["en", "Local accounting references only", "No enrollment is linked to this charge.", "Exact local enrollment link cannot be established."],
    ["fr", "Références comptables locales uniquement", "Aucune inscription n’est liée à cette charge.", "Impossible d’établir le lien exact avec une inscription locale."],
    ["ar", "مراجع محاسبية محلية فقط", "لا يوجد تسجيل مرتبط بهذا المستحق.", "تعذّر تحديد رابط التسجيل المحلي بدقة."],
  ]) {
    const html = localDetails(locale);
    assert.ok(html.includes(title));
    const unavailable = locale === "ar" ? "حالة الدفع المتحقّق منها بشكل مستقل غير متاحة." : locale === "fr" ? "Le statut de paiement vérifié de manière indépendante n’est pas disponible." : "Independently verified paid status is unavailable.";
    assert.ok(html.includes(unavailable));
    for (const id of [11,21,31,41,51]) assert.ok(html.includes(`#${id}`));
    assert.ok(!html.includes("Unrelated"));
    assert.ok(!html.includes("#52"));
    assert.equal(localDetails(locale,{...allowed,finance:false}),"");
    assert.equal(localDetails(locale,{...allowed,finance:true,ownerRegistry:false}),"");
    const noEnrollment = localDetails(locale,undefined,{...accounting,charges:[{...accounting.charges[0],enrollment_id:null}]});
    assert.ok(noEnrollment.includes(unlinked));
    assert.ok(!noEnrollment.includes("#21"));
    const broken = localDetails(locale,undefined,{...accounting,enrollments:[]});
    assert.ok(broken.includes(ambiguous));
    assert.ok(!broken.includes("#21"));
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
