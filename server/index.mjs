import express from "express";
import {
  canAccessAppointment,
  scopedAppointmentSnapshot,
} from "./appointment-scope.mjs";
import { installPortalEnquiryStatus } from "./portal-enquiry-status.mjs";
import {
  installPortalRegistrations,
  installOwnerRegistrationRoutes,
  isRegistryOwner,
  protectRegistryOwner,
  protectRegistryOwnerRole,
  protectRegistryBackupOrReset,
  protectAssociatedContactDelete,
  prepareContactMerge,
} from "./portal-registration-registry.mjs";
import { createHash, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  installPublicIntegrations,
  createCheckout,
  chargilyConfigured,
  whatsappConfigured,
  sendWhatsApp,
  dueMessages,
  runDailyMessages,
  waitlistTasks,
  fillTemplate,
  originOf,
  newToken,
  tokenHash,
  installWhatsAppWebhook,
  installIntakeLinks,
  runRules,
  ruleSettings,
  ruleCatalog,
  slotFreed,
  weeklyReport,
  sendWeeklyReport,
} from "./integrations.mjs";
import {
  installPasswordRecovery,
  newTotpSecret,
  verifyTotp,
  mailConfigured,
} from "./security.mjs";
import {
  installPublicBooking,
  withinHours,
  parts as zonedParts,
} from "./booking.mjs";
import {
  installN8nIntake,
  installN8nReview,
  incomingInquiries,
  n8nConnection,
} from "./n8n-intake.mjs";
import {
  db,
  hashPassword,
  all,
  one,
  run,
  insert,
  transaction,
  audit,
  now,
  verifyPassword,
  stages,
  chargeRows,
  isHosted,
} from "./db.mjs";
import { importWorkbook } from "./workbook-import.mjs";
import {
  installPlatform,
  installPlatformPublic,
  platformState,
  pumpEvents,
  tick,
  remember,
  logMessage,
} from "./platform.mjs";
import { installAi, aiConfigured } from "./ai.mjs";
import {
  installSmart,
  installPublicBot,
  analyseFeedback,
  monthTokens,
} from "./smart.mjs";
import { predictions, trainAll, trainIfOld } from "./ml.mjs";
import { applyOwnerData, packageOffers } from "./owner-data.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
try {
  applyOwnerData();
} catch (e) {
  console.error("Owner data:", e?.message);
}
const app = express();
app.disable("x-powered-by");
app.use(
  express.json({
    limit: "6mb",
    // Kept for webhook signatures (Chargily).
    verify: (req, res, buf) => {
      req.rawBody = buf;
    },
  }),
);
app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "same-origin");
  // Public forms may be embedded on the academy website.
  if (!req.path.startsWith("/f/") && !req.path.startsWith("/chat"))
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
  if (req.path.startsWith("/api")) res.setHeader("Cache-Control", "no-store");
  if (!isHosted && !["127.0.0.1", "localhost", "[::1]"].includes(req.hostname))
    return res
      .status(403)
      .json({ error: "This workspace only accepts local connections." });
  // The key-based API uses no cookie, so other sites may call it.
  if (
    !["GET", "HEAD", "OPTIONS"].includes(req.method) &&
    !req.path.startsWith("/api/v1/") &&
    req.headers.origin &&
    req.headers.origin !==
      `${isHosted ? "https" : "http"}://${req.headers.host}`
  )
    return res
      .status(403)
      .json({ error: "Cross-origin writes are not allowed." });
  next();
});
class ApiError extends Error {
  constructor(status, message, extra = {}) {
    super(message);
    this.status = status;
    this.extra = extra;
  }
}
function must(ok, message, status = 400, extra = {}) {
  if (!ok) throw new ApiError(status, message, extra);
}
function text(v, name, max = 500, required = true) {
  must(typeof v === "string", `${name} must be text.`);
  const s = v.trim();
  must(
    (!required || s.length > 0) && s.length <= max,
    `${name} is required and must be at most ${max} characters.`,
  );
  return s;
}
function integer(v, name, min = 1, max = 10000000000) {
  must(
    Number.isSafeInteger(Number(v)) && Number(v) >= min && Number(v) <= max,
    `${name} must be between ${min} and ${max}.`,
  );
  return Number(v);
}
function date(v, name) {
  must(
    typeof v === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(v) &&
      !isNaN(Date.parse(v)) &&
      new Date(v).toISOString().slice(0, 10) === v,
    `${name} must be a valid date.`,
  );
  return v;
}
function instant(v, name) {
  must(
    typeof v === "string" && /T/.test(v) && !isNaN(Date.parse(v)),
    `${name} must be a valid time.`,
  );
  return new Date(v).toISOString();
}
const rightOf = (u, k) => (u.rights || {})[k];
const canFinance = (u) =>
  rightOf(u, "finance") === false
    ? false
    : ["admin", "finance", "manager"].includes(u.role) ||
      rightOf(u, "finance") === true;
// Payments and receipts: director, administrator and secretary.
const canTakePayments = (u) =>
  rightOf(u, "finance") === false
    ? false
    : ["admin", "finance", "manager", "admissions"].includes(u.role) ||
      rightOf(u, "finance") === true;
const canAdmissions = (u) =>
  ["admin", "admissions", "manager"].includes(u.role);
const canAcademic = (u) =>
  ["admin", "academic", "instructor", "manager"].includes(u.role);
const permissions = (u) => ({
  admissions: canAdmissions(u),
  finance: canFinance(u),
  academic: canAcademic(u),
  editAdmissions: ["admin", "admissions", "manager"].includes(u.role),
  editAcademic: ["admin", "academic", "manager"].includes(u.role),
  editFinance: canTakePayments(u),
  expenses: ["admin", "finance", "manager"].includes(u.role),
  attendance: ["admin", "academic", "instructor", "manager"].includes(u.role),
  admin: u.role === "admin",
  ownerRegistry: isRegistryOwner(u),
  write: true,
  canDelete: rightOf(u, "delete") !== false,
  canExport: rightOf(u, "export") !== false,
  seePhones: rightOf(u, "phones") !== false,
  // The secretary never sees prices, amounts or balances.
  seeMoney: u.role !== "admissions",
  role: roleKind(u.role),
});
/** The four sign-ins shown in the interface. */
function roleKind(role) {
  return role === "admin" || role === "finance"
    ? "director"
    : role === "manager" || role === "academic"
      ? "administrator"
      : role === "admissions"
        ? "secretary"
        : "teacher";
}
function allow(req, roles) {
  const r = req.user.role;
  // The administrator may do what the secretary, the academic coordinator and
  // the accountant may do; settings, roles, imports and backups stay with the
  // director ("admin"-only routes).
  const ok =
    roles.includes(r) ||
    (r === "manager" &&
      roles.some((x) => ["admissions", "academic", "finance"].includes(x)));
  must(ok, "Your role does not have access to this action.", 403);
}
function cohortAccess(u, id) {
  const c = one("SELECT * FROM cohorts WHERE id=?", integer(id, "Cohort"));
  must(c, "Cohort not found.", 404);
  must(
    u.role !== "instructor" || c.instructor_id === u.id,
    "This cohort is not assigned to you.",
    403,
  );
  return c;
}
function appointmentAccess(u, id) {
  const a = found("appointments", id, "Appointment");
  must(
    canAccessAppointment(u, a),
    "This appointment is not assigned to you.",
    403,
  );
  return a;
}
function contactAccess(u, id) {
  const c = one("SELECT * FROM contacts WHERE id=?", integer(id, "Contact"));
  must(c, "Contact not found.", 404);
  if (u.role === "instructor")
    must(
      one(
        `SELECT e.id FROM enrollments e JOIN cohorts c ON c.id=e.cohort_id WHERE e.contact_id=? AND c.instructor_id=?
         UNION SELECT a.id FROM appointments a WHERE a.contact_id=? AND a.staff_id=?`,
        c.id,
        u.id,
        c.id,
        u.id,
      ),
      "This student is not assigned to you.",
      403,
    );
  return c;
}
function owner(id) {
  const u = one(
    "SELECT id,role FROM users WHERE id=? AND active=1",
    integer(id, "Owner"),
  );
  must(
    u &&
      ["admin", "admissions", "academic", "instructor", "finance"].includes(
        u.role,
      ),
    "Choose an active staff member.",
  );
  return u.id;
}
function program(id) {
  const p = one("SELECT * FROM programs WHERE id=?", integer(id, "Program"));
  must(p, "Program not found.", 404);
  return p;
}
function mutate(req, fn) {
  const key = req.headers["idempotency-key"];
  must(
    typeof key === "string" && key.length >= 8 && key.length < 150,
    "An idempotency key is required.",
  );
  const fingerprint = createHash("sha256")
    .update(req.method + req.path + JSON.stringify(req.body))
    .digest("hex");
  return transaction(() => {
    const previous = one(
      "SELECT * FROM idempotency WHERE key=? AND user_id=?",
      key,
      req.user.id,
    );
    if (previous) {
      must(
        previous.fingerprint === fingerprint,
        "This request key was already used for another operation.",
        409,
      );
      return JSON.parse(previous.response);
    }
    const result = fn() ?? { ok: true };
    insert("idempotency", {
      key,
      user_id: req.user.id,
      fingerprint,
      response: JSON.stringify(result),
    });
    return result;
  });
}
const write = (path, roles, fn, method = "post") =>
  app[method](path, async (req, res, next) => {
    try {
      allow(req, roles);
      const result = mutate(req, () => fn(req));
      await pumpEvents();
      res.json(result);
    } catch (e) {
      next(e);
    }
  });
installN8nIntake(app);
installPortalEnquiryStatus(app);
installPortalRegistrations(app);
installPublicBooking(app);
installPasswordRecovery(app, { isHosted });
installPublicIntegrations(app, { isHosted });
installWhatsAppWebhook(app);
installIntakeLinks(app);
installPlatformPublic(app);
installPublicBot(app);
app.get("/api/public/certificate/:code", (req, res, next) => {
  try {
    const c = one(
      `SELECT c.code, c.issued_at, e.completed_at, e.level, co.name student, h.name cohort, p.name program, p.duration
       FROM certificates c JOIN enrollments e ON e.id=c.enrollment_id JOIN contacts co ON co.id=e.contact_id
       JOIN cohorts h ON h.id=e.cohort_id JOIN programs p ON p.id=h.program_id WHERE c.code=?`,
      String(req.params.code || "")
        .toUpperCase()
        .slice(0, 20),
    );
    res.json(
      c
        ? {
            valid: true,
            ...c,
            academy: one("SELECT academy FROM settings").academy,
          }
        : { valid: false },
    );
  } catch (e) {
    next(e);
  }
});
app.post("/api/login", (req, res) => {
  const ip = isHosted
    ? req.headers["x-real-ip"] || req.socket.remoteAddress || "unknown"
    : req.socket.remoteAddress;
  const key = createHash("sha256").update(String(ip)).digest("hex");
  const time = Date.now();
  run("DELETE FROM login_attempts WHERE window_start < ?", time - 600000);
  run(
    "INSERT INTO login_attempts(ip_hash,attempts,window_start) VALUES (?,1,?) ON CONFLICT(ip_hash) DO UPDATE SET attempts=attempts+1",
    key,
    time,
  );
  if (
    one("SELECT attempts FROM login_attempts WHERE ip_hash=?", key).attempts >
    40
  )
    return res
      .status(429)
      .json({ error: "Too many attempts. Try again in ten minutes." });
  const { email, password } = req.body || {};
  const u =
    typeof email === "string"
      ? one(
          "SELECT * FROM users WHERE email=? AND active=1",
          email.trim().toLowerCase(),
        )
      : null;
  const device = String(req.headers["user-agent"] || "").slice(0, 200);
  if (
    !u ||
    typeof password !== "string" ||
    password.length > 200 ||
    !verifyPassword(password, u.password_hash)
  ) {
    if (typeof email === "string")
      insert("login_events", {
        user_id: u?.id ?? null,
        email: email.trim().toLowerCase().slice(0, 254),
        success: 0,
        device,
        created_at: now(),
      });
    return res.status(401).json({ error: "Email or password is incorrect." });
  }
  if (u.totp_enabled) {
    if (!req.body.code)
      return res.status(401).json({
        error: "Enter the 6-digit code from your authenticator app.",
        need_code: true,
      });
    if (!verifyTotp(u.totp_secret, req.body.code))
      return res
        .status(401)
        .json({ error: "The code is not correct.", need_code: true });
  }
  run("DELETE FROM login_attempts WHERE ip_hash=?", key);
  insert("login_events", {
    user_id: u.id,
    email: u.email,
    success: 1,
    device,
    created_at: now(),
  });
  run(
    "DELETE FROM login_events WHERE id NOT IN (SELECT id FROM login_events ORDER BY id DESC LIMIT 2000)",
  );
  const token = randomBytes(32).toString("hex");
  run("DELETE FROM auth_sessions WHERE expires<?", Date.now());
  insert("auth_sessions", {
    token: createHash("sha256").update(token).digest("hex"),
    user_id: u.id,
    expires: Date.now() + 12 * 3600000,
  });
  res.cookie("luminol_session", token, {
    httpOnly: true,
    secure: isHosted,
    sameSite: "strict",
    maxAge: 12 * 3600000,
    path: "/",
  });
  res.json({ ok: true });
});
app.use("/api", (req, res, next) => {
  const token = (req.headers.cookie || "")
    .split(";")
    .map((x) => x.trim())
    .find((x) => x.startsWith("luminol_session="))
    ?.slice(16);
  const sessionHash = token
    ? createHash("sha256").update(token).digest("hex")
    : null;
  const session = sessionHash
    ? one(
        "SELECT u.id,u.name,u.email,u.role,u.rights FROM auth_sessions a JOIN users u ON u.id=a.user_id WHERE a.token=? AND a.expires>? AND u.active=1",
        sessionHash,
        Date.now(),
      )
    : null;
  if (!session)
    return res.status(401).json({ error: "Please sign in to your workspace." });
  try {
    session.rights = JSON.parse(session.rights || "{}");
  } catch {
    session.rights = {};
  }
  req.user = session;
  req.authSessionHash = sessionHash;
  next();
});
installOwnerRegistrationRoutes(app, { canFinance });
app.post("/api/logout", (req, res) => {
  const token = (req.headers.cookie || "")
    .split(";")
    .map((x) => x.trim())
    .find((x) => x.startsWith("luminol_session="))
    ?.slice(16);
  if (token)
    run(
      "DELETE FROM auth_sessions WHERE token=?",
      createHash("sha256").update(token).digest("hex"),
    );
  res.clearCookie("luminol_session", { path: "/" });
  res.json({ ok: true });
});

function packageRows() {
  return all(
    `SELECT p.*, (SELECT COUNT(*) FROM appointments a WHERE a.package_id=p.id AND a.status IN ('Done','No-show')) used,
      (SELECT COUNT(*) FROM appointments a WHERE a.package_id=p.id AND a.status='Scheduled') booked
     FROM packages p ORDER BY p.id DESC`,
  );
}
// The secretary works with clients and bookings, never with money: every
// price, amount and balance is removed from what her browser receives.
const moneyKey =
  /^(price|amount|balance|paid|discount|refunded|outstanding|revenue|referral_amount|.*_price|.*_amount|.*_balance|.*_paid)$/;
function hideMoney(value) {
  if (Array.isArray(value)) return value.map(hideMoney);
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value))
      out[k] = moneyKey.test(k) && typeof v === "number" ? 0 : hideMoney(v);
    return out;
  }
  return value;
}
const secretary = (u) => u.role === "admissions";
function state(u) {
  const s = fullState(u);
  if (!secretary(u)) return s;
  return hideMoney({
    ...s,
    charges: s.charges.map((c) => ({ ...c, open: c.balance > 0 })),
    payments: [],
    refunds: [],
    checkouts: [],
    goals: [],
    expenses: [],
    predictions: null,
  });
}
function fullState(u) {
  run(
    "DELETE FROM trash WHERE deleted_at < ?",
    new Date(Date.now() - 30 * 86400000).toISOString(),
  );
  const instructor = u.role === "instructor";
  const contacts = instructor
    ? all(
        // A teacher sees the students of her groups and the clients booked
        // with her (consultations booked by the secretary, for example).
        `SELECT DISTINCT c.* FROM contacts c WHERE c.id IN (
           SELECT e.contact_id FROM enrollments e JOIN cohorts h ON h.id=e.cohort_id WHERE h.instructor_id=?
           UNION SELECT a.contact_id FROM appointments a WHERE a.staff_id=? AND a.contact_id IS NOT NULL)`,
        u.id,
        u.id,
      )
    : all("SELECT * FROM contacts");
  if (rightOf(u, "phones") === false)
    for (const c of contacts) {
      c.phone = c.phone ? "••••••" : "";
      c.email = c.email ? "••••••" : "";
    }
  const ids = new Set(contacts.map((c) => c.id));
  const cohorts = instructor
    ? all("SELECT * FROM cohorts WHERE instructor_id=?", u.id)
    : all("SELECT * FROM cohorts");
  const cohortIds = new Set(cohorts.map((c) => c.id));
  const enrollments = all("SELECT * FROM enrollments").filter((e) =>
    cohortIds.has(e.cohort_id),
  );
  const enrollmentIds = new Set(enrollments.map((e) => e.id));
  const activities = all(
    "SELECT a.*,u.name user_name FROM activities a JOIN users u ON u.id=a.user_id ORDER BY a.id DESC",
  ).filter(
    (a) =>
      (!instructor || ids.has(a.contact_id)) &&
      (a.visibility !== "finance" || canFinance(u)) &&
      (a.visibility !== "private" || a.user_id === u.id) &&
      (a.visibility !== "internal" || canAdmissions(u)),
  );
  const charges = canTakePayments(u) ? chargeRows() : [];
  const payments = canTakePayments(u)
    ? all(
        "SELECT p.*,ch.contact_id,ch.currency FROM payments p JOIN charges ch ON ch.id=p.charge_id",
      )
    : [];
  const attendance = all(
    "SELECT a.*,s.starts_at,s.cohort_id FROM attendance a JOIN sessions s ON s.id=a.session_id",
  ).filter((a) => cohortIds.has(a.cohort_id));
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: one("SELECT timezone FROM settings WHERE id=1").timezone,
  }).format(new Date());
  const resolutions = all("SELECT * FROM flag_resolutions");
  const flags = [];
  for (const c of contacts) {
    const absences = attendance.filter(
      (a) => a.contact_id === c.id && a.status === "Absent",
    );
    if (absences.length >= 2) {
      const fingerprint = absences.map((a) => a.id).join(",");
      if (
        !resolutions.some(
          (r) =>
            r.contact_id === c.id &&
            r.kind === "attendance" &&
            r.fingerprint === fingerprint,
        )
      )
        flags.push({
          contact_id: c.id,
          kind: "attendance",
          text: `${absences.length} recorded absences`,
          fingerprint,
        });
    }
    const overdue = charges.filter(
      (ch) => ch.contact_id === c.id && ch.balance > 0 && ch.due_date < today,
    );
    if (overdue.length) {
      const fingerprint = overdue
        .map((ch) => `${ch.id}:${ch.balance}`)
        .join(",");
      if (
        !resolutions.some(
          (r) =>
            r.contact_id === c.id &&
            r.kind === "payment" &&
            r.fingerprint === fingerprint,
        )
      )
        flags.push({
          contact_id: c.id,
          kind: "payment",
          text: `${overdue.length} overdue installment(s)`,
          fingerprint,
        });
    }
  }
  return {
    user: u,
    permissions: permissions(u),
    settings: one("SELECT * FROM settings"),
    stages,
    contacts,
    cohorts,
    programs: all("SELECT * FROM programs").filter(
      (p) => !instructor || cohorts.some((c) => c.program_id === p.id),
    ),
    users: all(
      "SELECT id,name,email,role,active,phone,public_title,pay_mode,pay_rate,totp_enabled FROM users",
    ).filter((s) => !instructor || s.id === u.id),
    opportunities: canAdmissions(u) ? all("SELECT * FROM opportunities") : [],
    incoming: incomingInquiries(u),
    n8n: canAdmissions(u) ? n8nConnection() : undefined,
    enrollments,
    waitlists: all("SELECT * FROM waitlists").filter((w) =>
      cohortIds.has(w.cohort_id),
    ),
    sessions: all("SELECT * FROM sessions ORDER BY starts_at").filter((s) =>
      cohortIds.has(s.cohort_id),
    ),
    ...scopedAppointmentSnapshot(
      u,
      new Date(Date.now() - 14 * 86400000).toISOString(),
    ),
    serviceTypes,
    packages: packageRows().filter((p) => ids.has(p.contact_id)),
    templates: all("SELECT * FROM message_templates ORDER BY sort, id"),
    intake: all(
      "SELECT * FROM intake_forms WHERE user_id=? OR ?",
      u.id,
      u.role === "admin" ? 1 : 0,
    )
      .filter((x) => ids.has(x.contact_id))
      .map((x) => ({ ...x, answers: JSON.parse(x.answers) })),
    placements: all(
      "SELECT * FROM placement_results ORDER BY taken_on DESC",
    ).filter((x) => ids.has(x.contact_id)),
    grades: all("SELECT * FROM grades ORDER BY taken_on, id").filter((g) =>
      enrollmentIds.has(g.enrollment_id),
    ),
    certificates: all("SELECT * FROM certificates").filter((c) =>
      enrollmentIds.has(c.enrollment_id),
    ),
    mailConfigured: mailConfigured(),
    integrations: {
      chargily: chargilyConfigured(),
      whatsapp: whatsappConfigured(),
      chargilyMode: process.env.CHARGILY_MODE === "live" ? "live" : "test",
      ai: aiConfigured(),
      cron: !!process.env.CRON_SECRET,
    },
    expenses: canFinance(u)
      ? all("SELECT * FROM expenses ORDER BY spent_on DESC, id DESC")
      : [],
    feedback: all(
      "SELECT id,contact_id,about,staff_id,rating,comment,sent_at,answered_at FROM feedback ORDER BY id DESC",
    ).filter((f) => ids.has(f.contact_id)),
    campaigns: canAdmissions(u)
      ? all("SELECT * FROM campaigns ORDER BY id DESC").map((c) => ({
          ...c,
          filters: JSON.parse(c.filters),
          recipients: all(
            "SELECT contact_id,status,sent_at FROM campaign_recipients WHERE campaign_id=?",
            c.id,
          ),
        }))
      : [],
    checkouts: canFinance(u)
      ? all("SELECT * FROM checkouts ORDER BY created_at DESC LIMIT 200")
      : [],
    portalLinks: all("SELECT id FROM contacts WHERE portal_token_hash<>''").map(
      (r) => r.id,
    ),
    staffHours: all(
      "SELECT * FROM staff_hours ORDER BY user_id, weekday, start_min",
    ),
    timeOff: all(
      "SELECT * FROM time_off WHERE end_date >= ? ORDER BY start_date",
      today,
    ),
    bookingServices: all(
      "SELECT * FROM booking_services ORDER BY sort, id",
    ).map((x) => ({
      ...x,
      staff_ids: all(
        "SELECT user_id FROM booking_service_staff WHERE service_id=?",
        x.id,
      ).map((r) => r.user_id),
    })),
    trash:
      u.role === "admin"
        ? all(
            "SELECT t.id,t.kind,t.label,t.deleted_at,u.name user_name FROM trash t JOIN users u ON u.id=t.user_id ORDER BY t.id DESC LIMIT 200",
          )
        : [],
    attendance,
    tasks: all(
      "SELECT t.*,i.id intake_id FROM tasks t LEFT JOIN incoming_inquiries i ON i.task_id=t.id ORDER BY t.due_at",
    ).filter(
      (t) => u.role === "admin" || u.role === "manager" || t.owner_id === u.id,
    ),
    charges,
    payments,
    refunds: canTakePayments(u) ? all("SELECT * FROM refunds") : [],
    activities,
    documents: all(
      "SELECT id,contact_id,name,mime,size,user_id,created_at FROM documents",
    ).filter((d) => ids.has(d.contact_id)),
    drafts: canAdmissions(u) ? all("SELECT * FROM drafts") : [],
    automationRules: u.role === "admin" ? ruleSettings() : {},
    automationCatalog: u.role === "admin" ? ruleCatalog : [],
    automations:
      u.role === "admin"
        ? all("SELECT * FROM automation_runs ORDER BY id DESC LIMIT 100")
        : [],
    appointmentWaitlist: canAdmissions(u)
      ? all(
          "SELECT * FROM appointment_waitlist WHERE status IN ('Waiting','Offered') ORDER BY created_at",
        )
      : [],
    goals: canFinance(u) ? all("SELECT * FROM goals") : [],
    stock: canTakePayments(u)
      ? all("SELECT * FROM stock_items ORDER BY name")
      : [],
    materials: all("SELECT * FROM cohort_materials ORDER BY id DESC").filter(
      (m) => cohorts.some((c) => c.id === m.cohort_id),
    ),
    loginEvents:
      u.role === "admin"
        ? all(
            "SELECT l.*, u.name FROM login_events l LEFT JOIN users u ON u.id=l.user_id ORDER BY l.id DESC LIMIT 300",
          )
        : [],
    savedViews: all("SELECT * FROM saved_views WHERE user_id=?", u.id).map(
      (v) => ({ ...v, filters: JSON.parse(v.filters) }),
    ),
    flags,
    ...platformState(u, ids, permissions(u)),
    predictions: ["admin", "finance"].includes(u.role)
      ? predictions(ids)
      : null,
    kb: ["admin", "manager", "admissions"].includes(u.role)
      ? all("SELECT * FROM kb_articles ORDER BY id")
      : [],
    feedbackAnalysis: analyseFeedback(
      all(
        "SELECT contact_id, rating, comment FROM feedback WHERE answered_at IS NOT NULL",
      ).filter((f) => ids.has(f.contact_id)),
    ),
    aiUsage:
      u.role === "admin"
        ? { month: monthTokens(), configured: !!process.env.ANTHROPIC_API_KEY }
        : undefined,
    tourDone: !!one("SELECT tour_done FROM users WHERE id=?", u.id)?.tour_done,
    users_rights:
      u.role === "admin"
        ? all("SELECT id, rights, branch_id FROM users").map((r) => ({
            ...r,
            rights: JSON.parse(r.rights || "{}"),
          }))
        : [],
    demo: false,
    hosted: isHosted,
    maxDocumentMb: isHosted ? 3 : 4,
    today,
  };
}
installN8nReview(app);
app.get("/api/state", async (req, res, next) => {
  try {
    await tick();
    try {
      transaction(() => trainIfOld());
    } catch (e) {
      console.error("Predictions:", e?.message);
    }
    await pumpEvents();
    res.json(state(req.user));
  } catch (e) {
    next(e);
  }
});
app.get("/api/contacts/:id", (req, res, next) => {
  try {
    contactAccess(req.user, req.params.id);
    const s = state(req.user);
    const id = Number(req.params.id);
    res.json({
      contact: s.contacts.find((c) => c.id === id),
      activities: s.activities.filter((a) => a.contact_id === id),
      charges: s.charges.filter((c) => c.contact_id === id),
      enrollments: s.enrollments.filter((e) => e.contact_id === id),
    });
  } catch (e) {
    next(e);
  }
});
app.get("/api/export/:kind", (req, res, next) => {
  try {
    must(
      rightOf(req.user, "export") !== false,
      "Your access does not include exports.",
      403,
    );
    const s = state(req.user);
    must(
      ["contacts", "opportunities", "charges", "enrollments"].includes(
        req.params.kind,
      ),
      "Unknown export.",
      404,
    );
    if (req.params.kind === "charges")
      must(canFinance(req.user), "Financial exports are restricted.", 403);
    if (req.params.kind === "opportunities")
      must(canAdmissions(req.user), "Admissions exports are restricted.", 403);
    const rows = s[req.params.kind];
    const keys = Object.keys(rows[0] || {});
    const quote = (x) =>
      '"' +
      String(x ?? "")
        .replace(/^[=+@-]/, "'$&")
        .replaceAll('"', '""') +
      '"';
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="luminol-${req.params.kind}.csv"`,
    );
    res
      .type("text/csv")
      .send(
        "\uFEFF" +
          [
            keys.map(quote).join(","),
            ...rows.map((r) => keys.map((k) => quote(r[k])).join(",")),
          ].join("\r\n"),
      );
  } catch (e) {
    next(e);
  }
});

const serviceTypes = [
  "Psychology consultation",
  "Psychology course",
  "Language course",
  "Training",
  "Course",
  "Other",
];
/** A program is optional; free-text interest is kept and linked when it matches. */
function interestAndProgram(b, fallback = {}) {
  const interest = text(
    b.interest ?? fallback.interest ?? "",
    "Interest",
    180,
    false,
  );
  let p = null;
  if (b.program_id) p = program(b.program_id);
  else if (b.program_id === undefined && fallback.program_id)
    p = program(fallback.program_id);
  else if (interest)
    p =
      all("SELECT * FROM programs").find(
        (x) => x.name.toLowerCase() === interest.toLowerCase(),
      ) || null;
  const serviceType = text(
    b.service_type ?? fallback.service_type ?? "Course",
    "Request type",
    80,
  );
  must(p || interest, "Write what the client is asking about.");
  return { p, interest: interest || p?.name || "", serviceType };
}
function contactFields(b, existing = {}) {
  const name = text(b.name ?? existing.name, "Name", 100);
  const email = text(
    b.email ?? existing.email ?? "",
    "Email",
    254,
    false,
  ).toLowerCase();
  must(
    !email || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email),
    "Enter a valid email address.",
  );
  const phone = text(b.phone ?? existing.phone ?? "", "Phone", 40, false);
  must(email || phone, "Enter a phone number or an email.");
  return { name, email, phone };
}
function findDuplicate(email, phone, exceptId = 0) {
  const normal = phone.replace(/\D/g, "");
  return all("SELECT * FROM contacts WHERE id<>?", exceptId).find(
    (c) =>
      (email && c.email.toLowerCase() === email) ||
      (normal.length >= 7 && c.phone.replace(/\D/g, "") === normal),
  );
}
write("/api/opportunities", ["admin", "admissions"], (req) => {
  const b = req.body;
  const { p, interest, serviceType } = interestAndProgram(b);
  const advisor = owner(b.owner_id);
  must(
    ["admin", "admissions"].includes(
      one("SELECT role FROM users WHERE id=?", advisor).role,
    ),
    "Choose an admissions advisor.",
  );
  let contact;
  if (b.contact_id) contact = contactAccess(req.user, b.contact_id);
  else {
    const { name, email, phone } = contactFields(b);
    const duplicate = findDuplicate(email, phone);
    must(
      !duplicate,
      "This person already exists. Reuse their contact to create a new opportunity.",
      409,
      { duplicate },
    );
    const id = insert("contacts", {
      name,
      email,
      phone,
      language: text(b.language || "English", "Language", 40),
      consent: b.consent ? 1 : 0,
      guardian: "",
      notes: text(b.contact_notes || "", "Notes", 4000, false),
      created_at: now(),
    });
    contact = one("SELECT * FROM contacts WHERE id=?", id);
  }
  const id = insert("opportunities", {
    contact_id: contact.id,
    program_id: p?.id ?? null,
    owner_id: advisor,
    service_type: serviceType,
    interest,
    stage: "New inquiry",
    source: text(b.source || "Website", "Source", 100),
    campaign: text(b.campaign || "", "Campaign", 100, false),
    tags: text(b.tags || "", "Tags", 100, false),
    notes: text(b.notes || "", "Notes", 4000, false),
    expected_date: b.expected_date
      ? date(b.expected_date, "Expected date")
      : "",
    created_at: now(),
    stage_at: now(),
    version: 1,
  });
  insert("tasks", {
    contact_id: contact.id,
    owner_id: advisor,
    title: "Make first contact",
    due_at: now(),
    priority: "High",
    status: "Open",
    created_at: now(),
    version: 1,
  });
  insert("automation_runs", {
    event_key: `inquiry:${id}`,
    rule: "New inquiry → advisor task",
    status: "Success",
    detail: `First-contact task created for ${contact.name}.`,
    created_at: now(),
  });
  audit(
    req.user.id,
    contact.id,
    `New request: ${serviceType} · ${p?.name || interest}.`,
    "admissions",
  );
  return { id, contact_id: contact.id };
});
write(
  "/api/opportunities/:id",
  ["admin", "admissions"],
  (req) => {
    const o = one(
      "SELECT * FROM opportunities WHERE id=?",
      integer(req.params.id, "Opportunity"),
    );
    if (o) remember("opportunities", o.id, req.user.id, "Request edited");
    must(o, "Opportunity not found.", 404);
    must(
      req.body.version === o.version,
      "This inquiry changed in another session. Refresh and try again.",
      409,
    );
    const stage = req.body.stage || o.stage;
    must(stages.includes(stage), "Choose a valid stage.");
    must(
      stage !== "Enrolled" || o.stage === "Enrolled",
      "Use Enroll in cohort to confirm an enrollment.",
    );
    must(
      o.stage !== "Enrolled" || stage === "Enrolled",
      "An enrolled opportunity cannot be moved backwards. Manage its enrollment instead.",
    );
    const reason = text(
      req.body.reason ?? o.reason ?? "",
      "Reason",
      500,
      false,
    );
    must(
      !["Lost", "Nurture"].includes(stage) || reason,
      "Please add a reason for this outcome.",
    );
    const assigned = req.body.owner_id ? owner(req.body.owner_id) : o.owner_id;
    must(
      ["admin", "admissions"].includes(
        one("SELECT role FROM users WHERE id=?", assigned).role,
      ),
      "Choose an admissions advisor.",
    );
    const b = req.body;
    const details =
      "interest" in b || "program_id" in b || "service_type" in b
        ? interestAndProgram({ ...b, program_id: b.program_id || null }, o)
        : null;
    run(
      "UPDATE opportunities SET stage=?,owner_id=?,reason=?,stage_at=?,program_id=?,interest=?,service_type=?,source=?,notes=?,expected_date=?,version=version+1 WHERE id=?",
      stage,
      assigned,
      reason,
      stage !== o.stage ? now() : o.stage_at,
      details ? (details.p?.id ?? null) : o.program_id,
      details ? details.interest : o.interest,
      details ? details.serviceType : o.service_type,
      b.source != null ? text(b.source, "Source", 100) : o.source,
      b.notes != null ? text(b.notes, "Notes", 4000, false) : o.notes,
      b.expected_date
        ? date(b.expected_date, "Expected date")
        : b.expected_date === ""
          ? ""
          : o.expected_date,
      o.id,
    );
    audit(
      req.user.id,
      o.contact_id,
      stage !== o.stage
        ? `Stage changed: ${o.stage} → ${stage}.`
        : details
          ? "Request details updated."
          : "Advisor assignment updated.",
      "admissions",
    );
    return { id: o.id };
  },
  "patch",
);
write("/api/opportunities/bulk/assign", ["admin", "admissions"], (req) => {
  const ids = req.body.ids;
  must(
    Array.isArray(ids) && ids.length > 0 && ids.length <= 100,
    "Choose up to 100 inquiries.",
  );
  const assigned = owner(req.body.owner_id);
  must(
    ["admin", "admissions"].includes(
      one("SELECT role FROM users WHERE id=?", assigned).role,
    ),
    "Choose an admissions advisor.",
  );
  for (const id of ids) {
    const o = one(
      "SELECT * FROM opportunities WHERE id=?",
      integer(id, "Opportunity"),
    );
    must(o, "Opportunity not found.", 404);
    run(
      "UPDATE opportunities SET owner_id=?,version=version+1 WHERE id=?",
      assigned,
      id,
    );
    audit(req.user.id, o.contact_id, "Advisor assigned in bulk.", "admissions");
  }
  return { ok: true };
});
write("/api/enroll", ["admin", "admissions", "academic"], (req) => {
  const o = one(
    "SELECT * FROM opportunities WHERE id=?",
    integer(req.body.opportunity_id, "Opportunity"),
  );
  must(o, "Opportunity not found.", 404);
  must(o.stage !== "Enrolled", "This opportunity is already enrolled.", 409);
  if (req.body.version != null)
    must(
      req.body.version === o.version,
      "This inquiry has changed. Refresh before enrolling.",
      409,
    );
  const c = cohortAccess(req.user, req.body.cohort_id);
  must(
    !o.program_id || c.program_id === o.program_id,
    "Choose a cohort for the same program.",
  );
  must(
    !one(
      "SELECT id FROM enrollments WHERE contact_id=? AND cohort_id=? AND status=?",
      o.contact_id,
      c.id,
      "Active",
    ),
    "This student is already enrolled in the cohort.",
    409,
  );
  const used = one(
    "SELECT COUNT(*) n FROM enrollments WHERE cohort_id=? AND status=?",
    c.id,
    "Active",
  ).n;
  if (used >= c.capacity) {
    must(
      req.body.waitlist,
      "This cohort is full. Add the student to the waitlist or choose another cohort.",
      409,
      { full: true },
    );
    run(
      "INSERT OR IGNORE INTO waitlists(contact_id,cohort_id,opportunity_id,created_at) VALUES (?,?,?,?)",
      o.contact_id,
      c.id,
      o.id,
      now(),
    );
    audit(
      req.user.id,
      o.contact_id,
      `Added to the waitlist for ${c.name}.`,
      "enrollment",
    );
    return { waitlisted: true };
  }
  const id = insert("enrollments", {
    contact_id: o.contact_id,
    cohort_id: c.id,
    opportunity_id: o.id,
    status: "Active",
    created_at: now(),
  });
  run(
    "DELETE FROM waitlists WHERE contact_id=? AND cohort_id=?",
    o.contact_id,
    c.id,
  );
  run(
    "UPDATE opportunities SET stage='Enrolled',program_id=?,stage_at=?,version=version+1 WHERE id=?",
    c.program_id,
    now(),
    o.id,
  );
  const p = program(c.program_id);
  if (p.price > 0)
    insert("charges", {
      contact_id: o.contact_id,
      enrollment_id: id,
      label: `${p.name} · Tuition`,
      amount: p.price,
      currency: p.currency,
      due_date: req.body.due_date
        ? date(req.body.due_date, "Due date")
        : now().slice(0, 10),
      created_at: now(),
    });
  insert("tasks", {
    contact_id: o.contact_id,
    owner_id: o.owner_id,
    title: "Welcome student and share cohort details",
    due_at: now(),
    priority: "Normal",
    status: "Open",
    created_at: now(),
    version: 1,
  });
  insert("automation_runs", {
    event_key: `enrollment:${id}`,
    rule: "Enrollment → onboarding task",
    status: "Success",
    detail: `Onboarding task created for enrollment ${id}.`,
    created_at: now(),
  });
  audit(req.user.id, o.contact_id, `Enrolled in ${c.name}.`, "enrollment");
  return { id };
});
write(
  "/api/enrollments/:id",
  ["admin", "academic"],
  (req) => {
    const e = one(
      "SELECT * FROM enrollments WHERE id=?",
      integer(req.params.id, "Enrollment"),
    );
    must(e, "Enrollment not found.", 404);
    must(e.status === "Active", "Only active enrollments can be changed.", 409);
    if (req.body.status === "Completed") {
      run(
        "UPDATE enrollments SET status='Completed', completed_at=?, level=? WHERE id=?",
        now(),
        text(req.body.level || e.level || "", "Level", 40, false),
        e.id,
      );
      audit(
        req.user.id,
        e.contact_id,
        "Enrollment marked completed.",
        "enrollment",
      );
      waitlistTasks();
      return { ok: true };
    }
    const previous = cohortAccess(req.user, e.cohort_id);
    const target = cohortAccess(req.user, req.body.cohort_id);
    must(
      target.program_id === previous.program_id && target.id !== previous.id,
      "Choose a different cohort in the same program.",
    );
    must(
      one(
        "SELECT COUNT(*) n FROM enrollments WHERE cohort_id=? AND status='Active'",
        target.id,
      ).n < target.capacity,
      "Target cohort is full.",
      409,
    );
    must(
      !one(
        "SELECT id FROM enrollments WHERE contact_id=? AND cohort_id=? AND status='Active'",
        e.contact_id,
        target.id,
      ),
      "Student is already enrolled there.",
      409,
    );
    run("UPDATE enrollments SET status='Transferred' WHERE id=?", e.id);
    waitlistTasks();
    const id = insert("enrollments", {
      contact_id: e.contact_id,
      cohort_id: target.id,
      status: "Active",
      created_at: now(),
    });
    audit(
      req.user.id,
      e.contact_id,
      `Transferred from ${previous.name} to ${target.name}. Previous enrollment and charges retained.`,
      "enrollment",
    );
    return { id };
  },
  "patch",
);
write(
  "/api/tasks",
  ["admin", "admissions", "academic", "instructor", "finance"],
  (req) => {
    const b = req.body;
    if (b.contact_id) contactAccess(req.user, b.contact_id);
    const assigned =
      req.user.role === "admin"
        ? owner(b.owner_id || req.user.id)
        : req.user.id;
    const id = insert("tasks", {
      contact_id: b.contact_id ? Number(b.contact_id) : null,
      owner_id: assigned,
      title: text(b.title, "Task", 200),
      due_at: instant(b.due_at, "Due time"),
      priority: b.priority === "High" ? "High" : "Normal",
      status: "Open",
      created_at: now(),
      version: 1,
    });
    audit(
      req.user.id,
      b.contact_id ? Number(b.contact_id) : null,
      `Follow-up scheduled: ${b.title}.`,
      "task",
      req.user.role === "finance" ? "finance" : "general",
    );
    return { id };
  },
);
write(
  "/api/tasks/:id",
  ["admin", "admissions", "academic", "instructor", "finance"],
  (req) => {
    const t = one(
      "SELECT * FROM tasks WHERE id=?",
      integer(req.params.id, "Task"),
    );
    must(t, "Task not found.", 404);
    must(
      req.user.role === "admin" || t.owner_id === req.user.id,
      "Only the owner can update this task.",
      403,
    );
    must(
      req.body.version === t.version,
      "This task has changed. Refresh and try again.",
      409,
    );
    must(["Open", "Done"].includes(req.body.status), "Choose a valid status.");
    run(
      "UPDATE tasks SET status=?,version=version+1 WHERE id=?",
      req.body.status,
      t.id,
    );
    audit(
      req.user.id,
      t.contact_id,
      `Task ${req.body.status === "Done" ? "completed" : "reopened"}: ${t.title}.`,
      "task",
      req.user.role === "finance" ? "finance" : "general",
    );
    return { ok: true };
  },
  "patch",
);
write("/api/tasks/bulk", ["admin", "admissions"], (req) => {
  const b = req.body;
  must(
    Array.isArray(b.opportunity_ids) &&
      b.opportunity_ids.length > 0 &&
      b.opportunity_ids.length <= 100,
    "Choose up to 100 inquiries.",
  );
  const title = text(b.title, "Task", 200),
    due = instant(b.due_at, "Due time"),
    assigned =
      req.user.role === "admin"
        ? owner(b.owner_id || req.user.id)
        : req.user.id;
  const contacts = new Set(
    b.opportunity_ids.map((id) => {
      const o = one(
        "SELECT contact_id FROM opportunities WHERE id=?",
        integer(id, "Opportunity"),
      );
      must(o, "Opportunity not found.", 404);
      return o.contact_id;
    }),
  );
  const ids = [];
  for (const contact of contacts) {
    ids.push(
      insert("tasks", {
        contact_id: contact,
        owner_id: assigned,
        title,
        due_at: due,
        priority: b.priority === "High" ? "High" : "Normal",
        status: "Open",
        created_at: now(),
        version: 1,
      }),
    );
    audit(req.user.id, contact, `Follow-up scheduled: ${title}.`, "task");
  }
  return { ids };
});
write(
  "/api/notes",
  ["admin", "admissions", "academic", "instructor", "finance"],
  (req) => {
    const c = contactAccess(req.user, req.body.contact_id);
    const visibility = req.body.visibility || "general";
    must(
      ["general", "internal", "finance", "private"].includes(visibility),
      "Invalid visibility.",
    );
    if (visibility === "internal")
      must(
        canAdmissions(req.user),
        "Admissions-only notes are restricted.",
        403,
      );
    if (visibility === "finance")
      must(canFinance(req.user), "Financial notes are restricted.", 403);
    audit(
      req.user.id,
      c.id,
      text(req.body.text, "Note", 4000),
      req.body.kind === "consultation" ? "consultation" : "note",
      visibility,
    );
    return { ok: true };
  },
);
write(
  "/api/contacts/:id",
  ["admin", "admissions", "academic"],
  (req) => {
    const c = contactAccess(req.user, req.params.id);
    const b = req.body;
    if (rightOf(req.user, "phones") === false) {
      b.phone = c.phone;
      b.email = c.email;
    }
    remember("contacts", c.id, req.user.id, "Client edited");
    const phone = text(b.phone ?? c.phone, "Phone", 40, false);
    const normalized = phone.replace(/\D/g, "");
    must(
      !normalized ||
        !all("SELECT id,phone FROM contacts WHERE id<>?", c.id).some(
          (x) => x.phone.replace(/\D/g, "") === normalized,
        ),
      "This phone number belongs to another contact.",
      409,
    );
    const email = text(
      b.email ?? c.email ?? "",
      "Email",
      254,
      false,
    ).toLowerCase();
    must(
      !email || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email),
      "Enter a valid email address.",
    );
    must(
      !email ||
        !one(
          "SELECT id FROM contacts WHERE email=? COLLATE NOCASE AND id<>?",
          email,
          c.id,
        ),
      "This email belongs to another contact.",
      409,
    );
    if (b.birth_date !== undefined)
      run(
        "UPDATE contacts SET birth_date=? WHERE id=?",
        b.birth_date ? date(b.birth_date, "Birth date") : "",
        c.id,
      );
    run(
      "UPDATE contacts SET company=?,company_nif=?,company_address=?,emergency_contact=?,level=?,name=?,email=?,notes=?,phone=?,language=?,consent=?,guardian=? WHERE id=?",
      text(b.company ?? c.company ?? "", "Company", 150, false),
      text(b.company_nif ?? c.company_nif ?? "", "Company NIF", 40, false),
      text(
        b.company_address ?? c.company_address ?? "",
        "Company address",
        300,
        false,
      ),
      text(
        b.emergency_contact ?? c.emergency_contact ?? "",
        "Emergency contact",
        200,
        false,
      ),
      text(b.level ?? c.level ?? "", "Level", 40, false),
      text(b.name ?? c.name, "Name", 100),
      email,
      text(b.notes ?? c.notes ?? "", "Notes", 4000, false),
      phone,
      text(b.language ?? c.language, "Language", 40),
      b.consent == null ? c.consent : b.consent ? 1 : 0,
      text(b.guardian ?? c.guardian, "Guardian or sponsor", 300, false),
      c.id,
    );
    audit(
      req.user.id,
      c.id,
      "Contact details and preferences updated.",
      "contact",
    );
    return { ok: true };
  },
  "patch",
);
write("/api/charges", ["admin", "finance", "admissions"], (req) => {
  const c = contactAccess(req.user, req.body.contact_id);
  const amount = integer(req.body.amount, "Amount");
  const discount = integer(req.body.discount || 0, "Discount", 0, amount - 1);
  const reason = text(
    req.body.discount_reason || "",
    "Discount reason",
    300,
    false,
  );
  must(!discount || reason, "A discount reason is required.");
  const currency = text(req.body.currency, "Currency", 3).toUpperCase();
  must(
    ["DZD", "EUR", "USD", "GBP"].includes(currency),
    "Unsupported currency.",
  );
  const id = insert("charges", {
    contact_id: c.id,
    enrollment_id: null,
    label: text(req.body.label, "Charge description", 200),
    amount,
    discount,
    discount_reason: reason,
    currency,
    due_date: date(req.body.due_date, "Due date"),
    created_at: now(),
  });
  audit(
    req.user.id,
    c.id,
    `Charge added: ${req.body.label}.`,
    "finance",
    "finance",
  );
  return { id };
});
write("/api/charges/:id/split", ["admin", "finance", "admissions"], (req) => {
  const ch = chargeRows().find((x) => x.id === Number(req.params.id));
  must(ch, "Charge not found.", 404);
  must(
    ch.paid === 0 && ch.discount === 0,
    "Only unpaid charges without discounts can be split.",
  );
  const dates = req.body.dates;
  must(
    Array.isArray(dates) && dates.length >= 2 && dates.length <= 12,
    "Choose between 2 and 12 installments.",
  );
  dates.forEach((d) => date(d, "Installment date"));
  must(ch.amount >= dates.length, "Charge too small to split.");
  const part = Math.floor(ch.amount / dates.length);
  run(
    "UPDATE charges SET amount=?,label=?,due_date=? WHERE id=?",
    part,
    `${ch.label} · 1/${dates.length}`,
    dates[0],
    ch.id,
  );
  for (let i = 1; i < dates.length; i++)
    insert("charges", {
      contact_id: ch.contact_id,
      enrollment_id: ch.enrollment_id,
      label: `${ch.label} · ${i + 1}/${dates.length}`,
      amount:
        i === dates.length - 1 ? ch.amount - part * (dates.length - 1) : part,
      currency: ch.currency,
      due_date: dates[i],
      created_at: now(),
    });
  audit(
    req.user.id,
    ch.contact_id,
    `Tuition split into ${dates.length} installments; total unchanged.`,
    "finance",
    "finance",
  );
  return { ok: true };
});
write("/api/payments", ["admin", "finance", "admissions"], (req) => {
  const amount = integer(req.body.amount, "Payment");
  // Any method can be typed (cash, CCP, BaridiMob, cheque…).
  const method = text(req.body.method, "Payment method", 60);
  let ch;
  if (!req.body.charge_id || req.body.charge_id === "new") {
    // A payment typed freely: who paid and for what, without a prior charge.
    const payer = text(req.body.payer, "Client", 100);
    const label = text(req.body.label, "What it is for", 200);
    const contact =
      one("SELECT id FROM contacts WHERE lower(name)=lower(?)", payer) ||
      (() => {
        const id = insert("contacts", {
          name: payer,
          email: "",
          phone: "",
          language: "العربية",
          consent: 0,
          guardian: "",
          notes: "",
          created_at: now(),
        });
        audit(req.user.id, id, "Client added with a payment.", "contact");
        return { id };
      })();
    const chargeId = insert("charges", {
      contact_id: contact.id,
      enrollment_id: null,
      label,
      amount,
      discount: 0,
      discount_reason: "",
      currency: one("SELECT currency FROM settings").currency,
      due_date: now().slice(0, 10),
      created_at: now(),
    });
    ch = chargeRows().find((x) => x.id === chargeId);
  } else {
    ch = chargeRows().find((x) => x.id === Number(req.body.charge_id));
    must(ch, "Charge not found.", 404);
  }
  must(amount <= ch.balance, "Payment exceeds the outstanding balance.", 409);
  const year = now().slice(0, 4);
  const id = insert("payments", {
    receipt_no: one(
      "SELECT MAX(COALESCE(MAX(receipt_no),0), COUNT(*))+1 n FROM payments WHERE substr(created_at,1,4)=?",
      year,
    ).n,
    charge_id: ch.id,
    amount,
    method,
    reference: text(req.body.reference || "", "Reference", 100, false),
    // A payment imported from a bank statement keeps the statement date.
    created_at:
      req.body.paid_on &&
      date(req.body.paid_on, "Payment date") <= now().slice(0, 10)
        ? `${req.body.paid_on}T12:00:00.000Z`
        : now(),
    user_id: req.user.id,
  });
  audit(
    req.user.id,
    ch.contact_id,
    `Manual payment recorded: ${(amount / 100).toFixed(2)} ${ch.currency}.`,
    "finance",
    "finance",
  );
  return { id };
});
write("/api/refunds", ["admin", "finance"], (req) => {
  const p = one(
    "SELECT p.*,c.contact_id,c.currency FROM payments p JOIN charges c ON c.id=p.charge_id WHERE p.id=?",
    integer(req.body.payment_id, "Payment"),
  );
  must(p, "Payment not found.", 404);
  const amount = integer(req.body.amount, "Refund");
  const refunded = one(
    "SELECT COALESCE(SUM(amount),0) n FROM refunds WHERE payment_id=?",
    p.id,
  ).n;
  must(
    amount <= p.amount - refunded,
    "Refund exceeds the refundable payment balance.",
    409,
  );
  const reason = text(req.body.reason, "Refund reason", 300);
  const id = insert("refunds", {
    payment_id: p.id,
    amount,
    reason,
    user_id: req.user.id,
    created_at: now(),
  });
  audit(
    req.user.id,
    p.contact_id,
    `Manual refund recorded: ${(amount / 100).toFixed(2)} ${p.currency}. ${reason}`,
    "finance",
    "finance",
  );
  return { id };
});
write("/api/programs", ["admin", "academic"], (req) => {
  const b = req.body;
  const currency = text(b.currency, "Currency", 3).toUpperCase();
  must(
    ["DZD", "EUR", "USD", "GBP"].includes(currency),
    "Unsupported currency.",
  );
  const id = insert("programs", {
    name: text(b.name, "Program name", 100),
    category: text(b.category, "Category", 60),
    description: text(b.description || "", "Description", 2000, false),
    duration: text(b.duration, "Duration", 60),
    price: integer(b.price, "Price", 0),
    currency,
    color: ["teal", "blue", "purple", "amber"].includes(b.color)
      ? b.color
      : "teal",
  });
  audit(req.user.id, null, `Program created: ${b.name}.`, "program");
  return { id };
});
/** Teacher by id, or by typed name (a teacher record is created if new). */
function teacher(b) {
  if (b.instructor_id) {
    const u = one(
      "SELECT id FROM users WHERE id=? AND active=1 AND role IN ('instructor','academic','admin')",
      integer(b.instructor_id, "Teacher"),
    );
    must(u, "Choose a teacher.");
    return u.id;
  }
  const name = text(b.instructor_name || "", "Teacher", 100, false);
  if (!name) return null;
  const existing = one(
    "SELECT id FROM users WHERE lower(name)=lower(?) AND active=1",
    name,
  );
  if (existing) return existing.id;
  return insert("users", {
    name,
    email: `teacher-${randomBytes(6).toString("hex")}@no-login.local`,
    role: "instructor",
    password_hash: hashPassword(randomBytes(32).toString("base64url")),
  });
}
function cohortFields(b, existing = {}) {
  const start = date(b.start_date ?? existing.start_date, "Start date"),
    end = date(b.end_date ?? existing.end_date, "End date");
  must(end >= start, "End date must follow start date.");
  return {
    name: text(b.name ?? existing.name, "Group name", 100),
    capacity: integer(b.capacity ?? existing.capacity, "Capacity", 1, 500),
    start_date: start,
    end_date: end,
    room: text(
      b.room ?? existing.room ?? "",
      "Room or meeting link",
      300,
      false,
    ),
  };
}
write("/api/cohorts", ["admin", "academic"], (req) => {
  const b = req.body;
  const p = program(b.program_id);
  const id = insert("cohorts", {
    ...cohortFields(b),
    program_id: p.id,
    instructor_id: teacher(b),
    status: "Active",
  });
  audit(req.user.id, null, `Cohort created: ${b.name}.`, "cohort");
  return { id };
});
write(
  "/api/programs/:id",
  ["admin", "academic"],
  (req) => {
    const p = program(req.params.id);
    const b = req.body;
    const currency = text(b.currency, "Currency", 3).toUpperCase();
    must(
      ["DZD", "EUR", "USD", "GBP"].includes(currency),
      "Unsupported currency.",
    );
    run(
      "UPDATE programs SET name=?,category=?,description=?,duration=?,price=?,currency=? WHERE id=?",
      text(b.name, "Program name", 100),
      text(b.category, "Category", 60),
      text(b.description || "", "Description", 2000, false),
      text(b.duration, "Duration", 60),
      integer(b.price, "Price", 0),
      currency,
      p.id,
    );
    audit(
      req.user.id,
      null,
      `Program updated: ${b.name}. Existing charges are unchanged.`,
      "program",
    );
    return { ok: true };
  },
  "patch",
);
write(
  "/api/users/:id/role",
  ["admin", "manager"],
  (req) => {
    const u = one(
      "SELECT * FROM users WHERE id=?",
      integer(req.params.id, "Staff member"),
    );
    must(u, "Staff member not found.", 404);
    const role = req.body.role;
    must(assignableRoles.includes(role), "Choose a valid staff role.");
    staffScope(req, u.role, role);
    protectRegistryOwner(req.user, u.id);
    protectRegistryOwnerRole(u.id, role);
    if (u.role === "admin" && role !== "admin")
      must(
        one("SELECT COUNT(*) n FROM users WHERE role='admin'").n > 1,
        "At least one administrator must remain.",
      );
    if (u.role === "instructor" && role !== "instructor")
      must(
        !one("SELECT id FROM cohorts WHERE instructor_id=?", u.id),
        "Reassign this instructor’s cohorts before changing their role.",
      );
    if (
      ["admissions", "admin"].includes(u.role) &&
      !["admissions", "admin"].includes(role)
    )
      must(
        !one("SELECT id FROM opportunities WHERE owner_id=?", u.id),
        "Reassign this advisor’s inquiries before changing their role.",
      );
    run("UPDATE users SET role=? WHERE id=?", role, u.id);
    run("DELETE FROM auth_sessions WHERE user_id=?", u.id);
    audit(
      req.user.id,
      null,
      `Staff role changed: ${u.name}, ${u.role} → ${role}. Existing sessions revoked.`,
      "security",
      "internal",
    );
    return { ok: true };
  },
  "patch",
);
write("/api/sessions", ["admin", "academic"], (req) => {
  const b = req.body;
  const c = cohortAccess(req.user, b.cohort_id);
  const start = instant(b.starts_at, "Start time"),
    end = instant(b.ends_at, "End time");
  must(end > start, "Session must end after it starts.");
  const count = integer(b.repeat || 1, "Repeat count", 1, 16);
  const room = text(b.room || c.room || "", "Room", 300, false);
  const title = text(b.title, "Session title", 120);
  const ids = [];
  for (let i = 0; i < count; i++) {
    const starts = new Date(Date.parse(start) + i * 7 * 86400000).toISOString(),
      ends = new Date(Date.parse(end) + i * 7 * 86400000).toISOString();
    const conflict = one(
      `SELECT s.id FROM sessions s JOIN cohorts c ON c.id=s.cohort_id WHERE s.status='Scheduled' AND s.starts_at<? AND s.ends_at>? AND ((s.room=? AND s.room<>'') OR c.instructor_id=? OR c.id=?)`,
      ends,
      starts,
      room,
      c.instructor_id,
      c.id,
    );
    must(
      !conflict,
      "Schedule conflict: the room, instructor, or cohort is already booked.",
      409,
    );
    ids.push(
      insert("sessions", {
        cohort_id: c.id,
        title,
        starts_at: starts,
        ends_at: ends,
        room,
        status: "Scheduled",
      }),
    );
  }
  audit(
    req.user.id,
    null,
    `${count} session(s) scheduled for ${c.name}.`,
    "session",
  );
  return { ids };
});
write("/api/sessions/:id/cancel", ["admin", "academic"], (req) => {
  const s = one(
    "SELECT * FROM sessions WHERE id=?",
    integer(req.params.id, "Session"),
  );
  must(s, "Session not found.", 404);
  must(
    !one("SELECT id FROM attendance WHERE session_id=?", s.id),
    "A session with attendance cannot be cancelled.",
  );
  run("UPDATE sessions SET status='Cancelled' WHERE id=?", s.id);
  audit(req.user.id, null, `Session cancelled: ${s.title}.`, "session");
  return { ok: true };
});
write("/api/attendance", ["admin", "academic", "instructor"], (req) => {
  const s = one(
    "SELECT * FROM sessions WHERE id=?",
    integer(req.body.session_id, "Session"),
  );
  must(s && s.status === "Scheduled", "Session not found or cancelled.", 404);
  cohortAccess(req.user, s.cohort_id);
  must(
    Date.parse(s.starts_at) <= Date.now(),
    "Attendance can be recorded once a session starts.",
  );
  const rows = req.body.records;
  must(
    Array.isArray(rows) && rows.length <= 500,
    "Attendance records are required.",
  );
  for (const r of rows) {
    must(
      ["Present", "Absent", "Late", "Excused"].includes(r.status),
      "Invalid attendance status.",
    );
    must(
      one(
        "SELECT id FROM enrollments WHERE contact_id=? AND cohort_id=? AND status='Active'",
        integer(r.contact_id, "Contact"),
        s.cohort_id,
      ),
      "Student is not active in this cohort.",
    );
    run(
      "INSERT INTO attendance(session_id,contact_id,status) VALUES (?,?,?) ON CONFLICT(session_id,contact_id) DO UPDATE SET status=excluded.status",
      s.id,
      r.contact_id,
      r.status,
    );
    audit(req.user.id, r.contact_id, `${r.status} · ${s.title}.`, "attendance");
  }
  return { ok: true };
});
write(
  "/api/flags/resolve",
  ["admin", "academic", "instructor", "finance"],
  (req) => {
    const c = contactAccess(req.user, req.body.contact_id);
    const flag = state(req.user).flags.find(
      (f) => f.contact_id === c.id && f.kind === req.body.kind,
    );
    must(flag, "This attention flag is no longer active.", 409);
    const reason = text(req.body.reason, "Resolution note", 500);
    run(
      "INSERT INTO flag_resolutions(contact_id,kind,fingerprint,reason,user_id,created_at) VALUES (?,?,?,?,?,?) ON CONFLICT(contact_id,kind) DO UPDATE SET fingerprint=excluded.fingerprint,reason=excluded.reason,user_id=excluded.user_id,created_at=excluded.created_at",
      c.id,
      flag.kind,
      flag.fingerprint,
      reason,
      req.user.id,
      now(),
    );
    audit(
      req.user.id,
      c.id,
      `Attention flag reviewed: ${reason}.`,
      "review",
      flag.kind === "payment" ? "finance" : "general",
    );
    return { ok: true };
  },
);
write("/api/drafts", ["admin", "admissions"], (req) => {
  const c = contactAccess(req.user, req.body.contact_id);
  must(
    c.consent,
    "Communication consent is required before preparing an outbound message.",
  );
  const channel = req.body.channel;
  must(["Email", "WhatsApp"].includes(channel), "Choose a channel.");
  const id = insert("drafts", {
    contact_id: c.id,
    channel,
    subject: text(req.body.subject, "Subject", 200),
    body: text(req.body.body, "Message", 5000),
    status: "Draft",
    user_id: req.user.id,
    created_at: now(),
  });
  audit(
    req.user.id,
    c.id,
    `${channel} draft prepared for review. Not sent.`,
    "communication",
  );
  return { id };
});
write("/api/integrations/:name/check", ["admin"], (req) => {
  if (req.params.name === "n8n") {
    const connection = n8nConnection();
    const message = connection.configured
      ? "Intake endpoint ready. This checks server configuration; verify delivery from the n8n workflow separately."
      : "Set N8N_INTAKE_TOKEN as a server-side secret of at least 32 characters, then connect the workflow credentials.";
    insert("automation_runs", {
      event_key: `check:${randomBytes(8).toString("hex")}`,
      rule: "n8n connection check",
      status: connection.configured ? "Success" : "Error",
      detail: message,
      created_at: now(),
    });
    return {
      ...connection,
      status: connection.configured ? "Ready to receive" : "Not configured",
      message,
    };
  }
  must(
    ["Email", "WhatsApp", "Forms", "Calendar", "Payments", "n8n"].includes(
      req.params.name,
    ),
    "Integration not found.",
    404,
  );
  insert("automation_runs", {
    event_key: `check:${randomBytes(8).toString("hex")}`,
    rule: `${req.params.name} connection check`,
    status: "Error",
    detail:
      "Not configured. Add a provider adapter and credentials before enabling delivery.",
    created_at: now(),
  });
  return {
    status: "Not configured",
    message:
      "No provider adapter or credentials configured. No external request was sent.",
  };
});
write("/api/automations/run", ["admin"], (req) => runRules(req.user.id));
write("/api/automations/rules", ["admin"], (req) => {
  const current = ruleSettings();
  for (const [k] of ruleCatalog)
    if (typeof req.body[k] === "boolean") current[k] = req.body[k];
  run(
    "INSERT INTO meta (key,value) VALUES ('automation_rules',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    JSON.stringify(current),
  );
  audit(req.user.id, null, "Automatic rules updated.", "settings");
  return { ok: true };
});
write("/api/saved-views", ["admin", "admissions", "manager"], (req) => {
  const name = text(req.body.name, "View name", 50);
  const filters = {
    query: String(req.body.filters?.query || "").slice(0, 100),
    stage: String(req.body.filters?.stage || ""),
    owner: String(req.body.filters?.owner || ""),
    source: String(req.body.filters?.source || ""),
  };
  return {
    id: insert("saved_views", {
      user_id: req.user.id,
      name,
      filters: JSON.stringify(filters),
    }),
  };
});
write("/api/settings", ["admin"], (req) => {
  const b = req.body;
  const currency = text(b.currency, "Currency", 3);
  must(
    ["DZD", "EUR", "USD", "GBP"].includes(currency),
    "Unsupported currency.",
  );
  const zone = text(b.timezone, "Time zone", 80);
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone }).format(new Date());
  } catch {
    throw new ApiError(400, "Enter a valid IANA time zone.");
  }
  run(
    "UPDATE settings SET academy=?,currency=?,timezone=?,language=?,idle_minutes=?,rooms=? WHERE id=1",
    text(b.academy, "Academy name", 80),
    currency,
    zone,
    ["ar", "fr"].includes(b.language) ? b.language : "en",
    b.idle_minutes == null
      ? one("SELECT idle_minutes FROM settings WHERE id=1").idle_minutes
      : integer(b.idle_minutes, "Automatic sign-out", 0, 480),
    b.rooms == null
      ? one("SELECT rooms FROM settings WHERE id=1").rooms
      : String(b.rooms)
          .split(/\n|,/)
          .map((x) => x.trim().slice(0, 60))
          .filter(Boolean)
          .slice(0, 40)
          .join("\n"),
  );
  audit(
    req.user.id,
    null,
    "Workspace settings updated. Existing financial records retain their original currency.",
    "settings",
  );
  return { ok: true };
});
write("/api/documents", ["admin", "admissions", "academic"], (req) => {
  const c = contactAccess(req.user, req.body.contact_id);
  const name = text(req.body.name, "Filename", 150);
  const mime = req.body.mime;
  must(
    ["application/pdf", "image/png", "image/jpeg", "text/plain"].includes(mime),
    "Use PDF, PNG, JPEG, or plain text.",
  );
  must(
    typeof req.body.base64 === "string" &&
      /^[A-Za-z0-9+/]*={0,2}$/.test(req.body.base64),
    "Invalid file encoding.",
  );
  const bytes = Buffer.from(req.body.base64, "base64");
  must(
    bytes.length > 0 && bytes.length <= (isHosted ? 3 : 4) * 1024 * 1024,
    `Files must be between 1 byte and ${isHosted ? 3 : 4} MB.`,
  );
  const id = insert("documents", {
    contact_id: c.id,
    name,
    mime,
    bytes,
    size: bytes.length,
    user_id: req.user.id,
    created_at: now(),
  });
  audit(req.user.id, c.id, `Document uploaded: ${name}.`, "document");
  return { id };
});
app.get("/api/documents/:id", (req, res, next) => {
  try {
    const d = one(
      "SELECT * FROM documents WHERE id=?",
      integer(req.params.id, "Document"),
    );
    must(d, "Document not found.", 404);
    contactAccess(req.user, d.contact_id);
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${d.name.replace(/[^\w. -]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(d.name)}`,
    );
    res.type(d.mime).send(Buffer.from(d.bytes));
  } catch (e) {
    next(e);
  }
});

// ---------------------------------------------------------------------------
// Everyday administration: edit, remove and add records directly in the CRM.
// ---------------------------------------------------------------------------
/**
 * Deletions go through drop(): the rows are copied into the trash first, so
 * an administrator can restore them for 30 days.
 */
let bin = null;
function encodeRow(row) {
  const out = {};
  for (const [k, v] of Object.entries(row))
    out[k] =
      v instanceof Uint8Array
        ? { __b64: Buffer.from(v).toString("base64") }
        : v;
  return out;
}
function drop(sql, ...params) {
  const m = sql.match(/^DELETE FROM (\w+)( WHERE .*)?$/s);
  must(m, "Invalid delete.", 500);
  const rows = all(`SELECT * FROM ${m[1]}${m[2] || ""}`, ...params);
  if (rows.length && bin) bin.push({ table: m[1], rows: rows.map(encodeRow) });
  return run(sql, ...params);
}
const del = (path, roles, fn) =>
  write(
    path,
    roles,
    (req) => {
      // The administrator does not delete records (except their own tasks,
      // notes and saved views, which list "manager" or every role).
      must(
        req.user.role !== "manager" ||
          roles.includes("manager") ||
          roles.includes("instructor"),
        "Only the director can delete this.",
        403,
      );
      must(
        rightOf(req.user, "delete") !== false || roles.includes("instructor"),
        "Your access does not include deleting.",
        403,
      );
      bin = [];
      try {
        const result = fn(req) ?? { ok: true };
        if (bin.length && !result.deactivated) {
          // The main record is deleted last; its rows describe the entry.
          const main = bin[bin.length - 1];
          const r = main.rows[0];
          const label =
            r.name || r.title || r.label || r.subject || r.text || `#${r.id}`;
          const extra = bin.reduce((n, x) => n + x.rows.length, 0) - 1;
          insert("trash", {
            kind: main.table,
            label: `${String(label).slice(0, 150)}${extra ? ` (+${extra})` : ""}`,
            payload: JSON.stringify(bin),
            user_id: req.user.id,
            deleted_at: now(),
          });
        }
        return result;
      } finally {
        bin = null;
      }
    },
    "delete",
  );
function found(table, id, label) {
  const row = one(`SELECT * FROM ${table} WHERE id=?`, integer(id, label));
  must(row, `${label} not found.`, 404);
  return row;
}
/** Remove a client and everything recorded about them (kept in the trash). */
function deleteContactRecords(contactId) {
  drop("DELETE FROM reminders WHERE contact_id=?", contactId);
  drop(
    "DELETE FROM session_notes WHERE appointment_id IN (SELECT id FROM appointments WHERE contact_id=?)",
    contactId,
  );
  drop("DELETE FROM intake_forms WHERE contact_id=?", contactId);
  drop("DELETE FROM placement_results WHERE contact_id=?", contactId);
  drop(
    "DELETE FROM grades WHERE enrollment_id IN (SELECT id FROM enrollments WHERE contact_id=?)",
    contactId,
  );
  drop(
    "DELETE FROM certificates WHERE enrollment_id IN (SELECT id FROM enrollments WHERE contact_id=?)",
    contactId,
  );
  drop("DELETE FROM appointments WHERE contact_id=?", contactId);
  drop("DELETE FROM packages WHERE contact_id=?", contactId);
  drop(
    "DELETE FROM refunds WHERE payment_id IN (SELECT p.id FROM payments p JOIN charges c ON c.id=p.charge_id WHERE c.contact_id=?)",
    contactId,
  );
  drop(
    "DELETE FROM payments WHERE charge_id IN (SELECT id FROM charges WHERE contact_id=?)",
    contactId,
  );
  drop("DELETE FROM attendance WHERE contact_id=?", contactId);
  drop("DELETE FROM waitlists WHERE contact_id=?", contactId);
  drop(
    "DELETE FROM checkouts WHERE charge_id IN (SELECT id FROM charges WHERE contact_id=?)",
    contactId,
  );
  drop("DELETE FROM feedback WHERE contact_id=?", contactId);
  drop("DELETE FROM campaign_recipients WHERE contact_id=?", contactId);
  drop("DELETE FROM charges WHERE contact_id=?", contactId);
  drop("DELETE FROM enrollments WHERE contact_id=?", contactId);
  run(
    "UPDATE incoming_inquiries SET opportunity_id=NULL WHERE opportunity_id IN (SELECT id FROM opportunities WHERE contact_id=?)",
    contactId,
  );
  drop("DELETE FROM opportunities WHERE contact_id=?", contactId);
  drop("DELETE FROM tasks WHERE contact_id=?", contactId);
  drop("DELETE FROM activities WHERE contact_id=?", contactId);
  drop("DELETE FROM documents WHERE contact_id=?", contactId);
  drop("DELETE FROM drafts WHERE contact_id=?", contactId);
  drop("DELETE FROM flag_resolutions WHERE contact_id=?", contactId);
  drop("DELETE FROM contacts WHERE id=?", contactId);
}

// Clients ------------------------------------------------------------------
write("/api/contacts", ["admin", "admissions", "academic"], (req) => {
  const b = req.body;
  const { name, email, phone } = contactFields(b);
  const duplicate = findDuplicate(email, phone);
  must(!duplicate, "This person already exists.", 409, { duplicate });
  const id = insert("contacts", {
    name,
    email,
    phone,
    language: text(b.language || "English", "Language", 40),
    consent: b.consent ? 1 : 0,
    guardian: text(b.guardian || "", "Guardian or sponsor", 300, false),
    notes: text(b.notes || "", "Notes", 4000, false),
    birth_date: b.birth_date ? date(b.birth_date, "Birth date") : "",
    created_at: now(),
  });
  audit(req.user.id, id, "Client added.", "contact");
  return { id };
});
del("/api/contacts/:id", ["admin"], (req) => {
  const c = contactAccess(req.user, req.params.id);
  protectAssociatedContactDelete(req.user, c.id);
  deleteContactRecords(c.id);
  audit(
    req.user.id,
    null,
    `Client deleted with all related records: ${c.name}.`,
    "security",
    "internal",
  );
  return { ok: true };
});

// Requests (opportunities) ------------------------------------------------
del("/api/opportunities/:id", ["admin", "admissions"], (req) => {
  const o = found("opportunities", req.params.id, "Request");
  run(
    "UPDATE enrollments SET opportunity_id=NULL WHERE opportunity_id=?",
    o.id,
  );
  run("UPDATE waitlists SET opportunity_id=NULL WHERE opportunity_id=?", o.id);
  run(
    "UPDATE incoming_inquiries SET opportunity_id=NULL WHERE opportunity_id=?",
    o.id,
  );
  drop("DELETE FROM opportunities WHERE id=?", o.id);
  audit(req.user.id, o.contact_id, "Request deleted.", "admissions");
  return { ok: true };
});

// Programs & groups -----------------------------------------------------------
del("/api/programs/:id", ["admin", "academic"], (req) => {
  const p = program(req.params.id);
  must(
    !one(
      "SELECT e.id FROM enrollments e JOIN cohorts c ON c.id=e.cohort_id WHERE c.program_id=?",
      p.id,
    ),
    "Students are enrolled in this program. Remove or move them first.",
    409,
  );
  drop(
    "DELETE FROM attendance WHERE session_id IN (SELECT s.id FROM sessions s JOIN cohorts c ON c.id=s.cohort_id WHERE c.program_id=?)",
    p.id,
  );
  drop(
    "DELETE FROM sessions WHERE cohort_id IN (SELECT id FROM cohorts WHERE program_id=?)",
    p.id,
  );
  drop(
    "DELETE FROM waitlists WHERE cohort_id IN (SELECT id FROM cohorts WHERE program_id=?)",
    p.id,
  );
  drop("DELETE FROM cohorts WHERE program_id=?", p.id);
  run(
    "UPDATE opportunities SET program_id=NULL, interest=CASE WHEN interest='' THEN ? ELSE interest END WHERE program_id=?",
    p.name,
    p.id,
  );
  drop("DELETE FROM programs WHERE id=?", p.id);
  audit(req.user.id, null, `Program deleted: ${p.name}.`, "program");
  return { ok: true };
});
write(
  "/api/cohorts/:id",
  ["admin", "academic"],
  (req) => {
    const c = found("cohorts", req.params.id, "Group");
    const b = req.body;
    const fields = cohortFields(b, c);
    const used = one(
      "SELECT COUNT(*) n FROM enrollments WHERE cohort_id=? AND status='Active'",
      c.id,
    ).n;
    must(
      fields.capacity >= used,
      `This group already has ${used} students. Capacity cannot be lower.`,
    );
    const p = b.program_id ? program(b.program_id) : program(c.program_id);
    must(
      p.id === c.program_id || !used,
      "Students are enrolled. The program of this group cannot change.",
    );
    run(
      "UPDATE cohorts SET name=?,capacity=?,start_date=?,end_date=?,room=?,program_id=?,instructor_id=?,status=? WHERE id=?",
      fields.name,
      fields.capacity,
      fields.start_date,
      fields.end_date,
      fields.room,
      p.id,
      "instructor_id" in b || "instructor_name" in b
        ? teacher(b)
        : c.instructor_id,
      ["Active", "Completed", "Planned"].includes(b.status)
        ? b.status
        : c.status,
      c.id,
    );
    audit(req.user.id, null, `Group updated: ${fields.name}.`, "cohort");
    waitlistTasks();
    return { ok: true };
  },
  "patch",
);
del("/api/cohorts/:id", ["admin", "academic"], (req) => {
  const c = found("cohorts", req.params.id, "Group");
  must(
    !one("SELECT id FROM enrollments WHERE cohort_id=?", c.id),
    "Students are enrolled in this group. Move or complete them first.",
    409,
  );
  drop(
    "DELETE FROM attendance WHERE session_id IN (SELECT id FROM sessions WHERE cohort_id=?)",
    c.id,
  );
  drop("DELETE FROM sessions WHERE cohort_id=?", c.id);
  drop("DELETE FROM waitlists WHERE cohort_id=?", c.id);
  drop("DELETE FROM cohorts WHERE id=?", c.id);
  audit(req.user.id, null, `Group deleted: ${c.name}.`, "cohort");
  return { ok: true };
});
del("/api/waitlists/:id", ["admin", "admissions", "academic"], (req) => {
  const w = found("waitlists", req.params.id, "Waitlist entry");
  drop("DELETE FROM waitlists WHERE id=?", w.id);
  audit(req.user.id, w.contact_id, "Removed from the waitlist.", "enrollment");
  return { ok: true };
});

// Class sessions ---------------------------------------------------------------
write(
  "/api/sessions/:id",
  ["admin", "academic"],
  (req) => {
    const s = found("sessions", req.params.id, "Session");
    const b = req.body;
    const start = instant(b.starts_at ?? s.starts_at, "Start time"),
      end = instant(b.ends_at ?? s.ends_at, "End time");
    must(end > start, "Session must end after it starts.");
    run(
      "UPDATE sessions SET title=?,starts_at=?,ends_at=?,room=? WHERE id=?",
      text(b.title ?? s.title, "Session title", 120),
      start,
      end,
      text(b.room ?? s.room ?? "", "Room", 300, false),
      s.id,
    );
    audit(
      req.user.id,
      null,
      `Session updated: ${b.title ?? s.title}.`,
      "session",
    );
    return { ok: true };
  },
  "patch",
);
del("/api/sessions/:id", ["admin", "academic"], (req) => {
  const s = found("sessions", req.params.id, "Session");
  drop("DELETE FROM attendance WHERE session_id=?", s.id);
  drop("DELETE FROM sessions WHERE id=?", s.id);
  audit(req.user.id, null, `Session deleted: ${s.title}.`, "session");
  return { ok: true };
});

// Calendar appointments (consultations, meetings, anything not tied to a group)
function appointmentFields(user, b, existing = {}) {
  const start = instant(b.starts_at ?? existing.starts_at, "Start time"),
    end = instant(b.ends_at ?? existing.ends_at, "End time");
  must(end > start, "The appointment must end after it starts.");
  const contactId =
    b.contact_id !== undefined ? b.contact_id : existing.contact_id;
  const staffId = b.staff_id !== undefined ? b.staff_id : existing.staff_id;
  const packageId =
    b.package_id !== undefined ? b.package_id : existing.package_id;
  const staff = staffId ? found("users", staffId, "Staff member") : null;
  must(
    canAccessAppointment(user, { staff_id: staff?.id ?? null }),
    "This appointment is not assigned to you.",
    403,
  );
  const contact = contactId ? contactAccess(user, contactId) : null;
  let pack = null;
  if (packageId) {
    pack = found("packages", packageId, "Package");
    must(
      contact && pack.contact_id === contact.id,
      "This package belongs to another client.",
    );
  }
  return {
    kind: text(b.kind ?? existing.kind ?? "Consultation", "Type", 60),
    title: text(b.title ?? existing.title, "Title", 150),
    contact_id: contact?.id ?? null,
    staff_id: staff?.id ?? null,
    package_id: pack?.id ?? null,
    starts_at: start,
    ends_at: end,
    location: text(b.location ?? existing.location ?? "", "Place", 300, false),
    notes: text(b.notes ?? existing.notes ?? "", "Notes", 4000, false),
    meeting_url: meetingUrl(b, existing),
    status: ["Pending", "Scheduled", "Done", "No-show", "Cancelled"].includes(
      b.status,
    )
      ? b.status
      : existing.status || "Scheduled",
  };
}
/** Online consultations get a free Jitsi Meet room (or a pasted Meet/Zoom link). */
function meetingUrl(b, existing) {
  if (
    b.meeting_url !== undefined &&
    b.meeting_url !== null &&
    b.meeting_url !== ""
  ) {
    const url = text(b.meeting_url, "Meeting link", 300);
    must(/^https:\/\//.test(url), "The meeting link must start with https://");
    return url;
  }
  if (b.online === true && !existing.meeting_url)
    return `https://meet.jit.si/Luminol-${randomBytes(8).toString("hex")}`;
  if (b.online === false) return "";
  return existing.meeting_url || "";
}
/** The same person cannot be booked twice at the same time (unless forced). */
function checkOverlap(user, values, ignoreId, force) {
  const title = (a) =>
    a && canAccessAppointment(user, a) ? a.title : "another appointment";
  if (force || values.status === "Cancelled") return;
  if (values.contact_id) {
    const busy = one(
      "SELECT a.title,a.staff_id FROM appointments a WHERE a.contact_id=? AND a.id<>? AND a.status<>'Cancelled' AND a.starts_at<? AND a.ends_at>?",
      values.contact_id,
      ignoreId || 0,
      values.ends_at,
      values.starts_at,
    );
    must(
      !busy,
      `This client already has “${title(busy)}” at that time. Choose another time or confirm.`,
      409,
      { overlap: true },
    );
  }
  const room = String(values.location || "").trim();
  if (
    room &&
    !/zoom|meet|jitsi|online|en ligne|whatsapp|téléphone|phone/i.test(room)
  ) {
    const taken = one(
      "SELECT a.title,a.staff_id FROM appointments a WHERE lower(a.location)=lower(?) AND a.id<>? AND a.status<>'Cancelled' AND a.starts_at<? AND a.ends_at>?",
      room,
      ignoreId || 0,
      values.ends_at,
      values.starts_at,
    );
    must(
      !taken,
      `The room “${room}” is already used by “${title(taken)}” at that time. Choose another room or confirm.`,
      409,
      { overlap: true },
    );
  }
  if (!values.staff_id) return;
  const clash = one(
    "SELECT a.title,a.staff_id FROM appointments a WHERE a.staff_id=? AND a.id<>? AND a.status<>'Cancelled' AND a.starts_at<? AND a.ends_at>?",
    values.staff_id,
    ignoreId || 0,
    values.ends_at,
    values.starts_at,
  );
  must(
    !clash,
    `This person already has “${title(clash)}” at that time. Choose another time or confirm the double booking.`,
    409,
    { overlap: true },
  );
  const hours = withinHours(values.staff_id, values.starts_at, values.ends_at);
  must(
    hours.ok,
    hours.reason === "time off"
      ? "This person is on leave that day. Confirm to book anyway."
      : "This time is outside this person's working hours. Confirm to book anyway.",
    409,
    { overlap: true, outside: true },
  );
}
const calendarRoles = ["admin", "admissions", "academic", "instructor"];
write("/api/appointments", calendarRoles, (req) => {
  const values = appointmentFields(req.user, req.body);
  const repeat = integer(req.body.repeat || 1, "Weekly repeats", 1, 26);
  const ids = [];
  for (let i = 0; i < repeat; i++) {
    const shift = i * 7 * 86400000;
    const v = {
      ...values,
      starts_at: new Date(Date.parse(values.starts_at) + shift).toISOString(),
      ends_at: new Date(Date.parse(values.ends_at) + shift).toISOString(),
    };
    checkOverlap(req.user, v, 0, req.body.allow_overlap);
    ids.push(insert("appointments", { ...v, created_at: now() }));
  }
  audit(
    req.user.id,
    values.contact_id,
    `${values.kind} scheduled: ${values.title}${repeat > 1 ? ` (${repeat} weeks)` : ""}.`,
    "appointment",
  );
  return { id: ids[0], ids };
});
write(
  "/api/appointments/:id",
  calendarRoles,
  (req) => {
    const a = appointmentAccess(req.user, req.params.id);
    const values = appointmentFields(req.user, req.body, a);
    remember("appointments", a.id, req.user.id, "Appointment edited");
    if (
      values.starts_at !== a.starts_at ||
      values.ends_at !== a.ends_at ||
      values.staff_id !== a.staff_id ||
      values.contact_id !== a.contact_id ||
      values.location !== a.location ||
      (values.status !== "Cancelled" && a.status === "Cancelled")
    )
      checkOverlap(req.user, values, a.id, req.body.allow_overlap);
    run(
      "UPDATE appointments SET kind=?,title=?,contact_id=?,staff_id=?,package_id=?,starts_at=?,ends_at=?,location=?,notes=?,meeting_url=?,status=? WHERE id=?",
      ...Object.values(values),
      a.id,
    );
    if (values.status === "Cancelled" && a.status !== "Cancelled")
      slotFreed({ ...a, ...values }, req.user.id);
    audit(
      req.user.id,
      values.contact_id,
      values.status !== a.status
        ? `${values.title}: ${values.status}.`
        : `${values.kind} updated: ${values.title}.`,
      "appointment",
    );
    return { ok: true };
  },
  "patch",
);
/** The client is in the waiting room (shown on the reception screen). */
write("/api/appointments/:id/checkin", calendarRoles, (req) => {
  const a = appointmentAccess(req.user, req.params.id);
  const arrived = req.body.arrived !== false;
  run(
    "UPDATE appointments SET checked_in_at=? WHERE id=?",
    arrived ? now() : "",
    a.id,
  );
  audit(
    req.user.id,
    a.contact_id,
    arrived ? `Arrived for ${a.title}.` : `Arrival cancelled: ${a.title}.`,
    "appointment",
  );
  return { ok: true };
});
del("/api/appointments/:id", calendarRoles, (req) => {
  const a = appointmentAccess(req.user, req.params.id);
  drop("DELETE FROM session_notes WHERE appointment_id=?", a.id);
  run("DELETE FROM reminders WHERE kind='appointment' AND ref_id=?", a.id);
  drop("DELETE FROM appointments WHERE id=?", a.id);
  audit(
    req.user.id,
    a.contact_id,
    `${a.kind} deleted: ${a.title}.`,
    "appointment",
  );
  return { ok: true };
});

// Tasks -------------------------------------------------------------------------
const taskRoles = ["admin", "admissions", "academic", "instructor", "finance"];
function ownTask(req) {
  const t = found("tasks", req.params.id, "Task");
  must(
    req.user.role === "admin" || t.owner_id === req.user.id,
    "Only the owner can change this task.",
    403,
  );
  return t;
}
write(
  "/api/tasks/:id/details",
  taskRoles,
  (req) => {
    const t = ownTask(req);
    const b = req.body;
    if (b.contact_id) contactAccess(req.user, b.contact_id);
    run(
      "UPDATE tasks SET title=?,due_at=?,priority=?,contact_id=?,owner_id=?,version=version+1 WHERE id=?",
      text(b.title ?? t.title, "Task", 200),
      b.due_at ? instant(b.due_at, "Due time") : t.due_at,
      b.priority === "High" ? "High" : "Normal",
      b.contact_id ? Number(b.contact_id) : null,
      req.user.role === "admin" && b.owner_id ? owner(b.owner_id) : t.owner_id,
      t.id,
    );
    return { ok: true };
  },
  "patch",
);
del("/api/tasks/:id", taskRoles, (req) => {
  const t = ownTask(req);
  run("UPDATE incoming_inquiries SET task_id=NULL WHERE task_id=?", t.id);
  drop("DELETE FROM tasks WHERE id=?", t.id);
  return { ok: true };
});

// Money -------------------------------------------------------------------------
write(
  "/api/charges/:id",
  ["admin", "finance", "admissions"],
  (req) => {
    const ch = chargeRows().find((x) => x.id === Number(req.params.id));
    must(ch, "Charge not found.", 404);
    const b = req.body;
    const amount = b.amount != null ? integer(b.amount, "Amount") : ch.amount;
    must(
      amount - ch.discount >= ch.paid,
      "The new amount is lower than what was already paid.",
    );
    must(ch.discount < amount, "The discount is larger than the amount.");
    run(
      "UPDATE charges SET label=?,due_date=?,amount=? WHERE id=?",
      text(b.label ?? ch.label, "Charge description", 200),
      date(b.due_date ?? ch.due_date, "Due date"),
      amount,
      ch.id,
    );
    audit(
      req.user.id,
      ch.contact_id,
      `Charge updated: ${b.label ?? ch.label}.`,
      "finance",
      "finance",
    );
    return { ok: true };
  },
  "patch",
);
del("/api/charges/:id", ["admin", "finance", "admissions"], (req) => {
  const ch = found("charges", req.params.id, "Charge");
  must(
    !one("SELECT id FROM payments WHERE charge_id=?", ch.id),
    "Payments are recorded on this charge. Delete the payments first.",
    409,
  );
  run("UPDATE packages SET charge_id=NULL WHERE charge_id=?", ch.id);
  drop("DELETE FROM checkouts WHERE charge_id=?", ch.id);
  drop("DELETE FROM charges WHERE id=?", ch.id);
  audit(
    req.user.id,
    ch.contact_id,
    `Charge deleted: ${ch.label}.`,
    "finance",
    "finance",
  );
  return { ok: true };
});
del("/api/payments/:id", ["admin", "finance", "admissions"], (req) => {
  const p = found("payments", req.params.id, "Payment");
  must(
    !one("SELECT id FROM refunds WHERE payment_id=?", p.id),
    "A refund is recorded on this payment and cannot be removed.",
    409,
  );
  const ch = one("SELECT * FROM charges WHERE id=?", p.charge_id);
  drop("DELETE FROM payments WHERE id=?", p.id);
  audit(
    req.user.id,
    ch.contact_id,
    `Payment entry removed: ${(p.amount / 100).toFixed(2)} ${ch.currency}.`,
    "finance",
    "finance",
  );
  return { ok: true };
});

// Notes, files, drafts, saved views -----------------------------------------
del("/api/activities/:id", taskRoles, (req) => {
  const a = found("activities", req.params.id, "Note");
  must(
    ["note", "consultation"].includes(a.kind),
    "Only notes can be deleted. History entries stay for traceability.",
    409,
  );
  must(
    req.user.role === "admin" || a.user_id === req.user.id,
    "Only the author can delete this note.",
    403,
  );
  drop("DELETE FROM activities WHERE id=?", a.id);
  return { ok: true };
});
del("/api/documents/:id", ["admin", "admissions", "academic"], (req) => {
  const d = found("documents", req.params.id, "Document");
  contactAccess(req.user, d.contact_id);
  drop("DELETE FROM documents WHERE id=?", d.id);
  audit(req.user.id, d.contact_id, `Document deleted: ${d.name}.`, "document");
  return { ok: true };
});
del("/api/drafts/:id", ["admin", "admissions"], (req) => {
  const d = found("drafts", req.params.id, "Draft");
  drop("DELETE FROM drafts WHERE id=?", d.id);
  return { ok: true };
});
del("/api/saved-views/:id", ["admin", "admissions", "manager"], (req) => {
  const v = found("saved_views", req.params.id, "Saved view");
  must(v.user_id === req.user.id, "This view belongs to someone else.", 403);
  drop("DELETE FROM saved_views WHERE id=?", v.id);
  return { ok: true };
});

// Staff -------------------------------------------------------------------------
// Director, Administrator, Secretary, Teacher / Specialist.
const assignableRoles = ["admin", "manager", "admissions", "instructor"];
const roles = [
  "admin",
  "admissions",
  "academic",
  "instructor",
  "finance",
  "manager",
];
function staffEmail(value, exceptId = 0) {
  const email = text(value || "", "Email", 254, false).toLowerCase();
  must(
    !email || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email),
    "Enter a valid email address.",
  );
  must(
    !email ||
      !one("SELECT id FROM users WHERE email=? AND id<>?", email, exceptId),
    "Another staff member already uses this email.",
    409,
  );
  return email;
}
/** The administrator manages only secretary and teacher accounts. */
const managerRoles = ["admissions", "instructor"];
function staffScope(req, ...roles) {
  if (req.user.role === "manager")
    must(
      roles.every((r) => managerRoles.includes(r)),
      "The administrator can manage only secretary and teacher accounts.",
      403,
    );
}
function strongPassword(value) {
  must(
    typeof value === "string" && value.length >= 10 && value.length <= 200,
    "The password needs at least 10 characters.",
  );
  return hashPassword(value);
}
write("/api/users", ["admin", "manager"], (req) => {
  const b = req.body;
  must(assignableRoles.includes(b.role), "Choose a valid staff role.");
  staffScope(req, b.role);
  const email =
    staffEmail(b.email) ||
    `staff-${randomBytes(6).toString("hex")}@no-login.local`;
  const id = insert("users", {
    name: text(b.name, "Name", 100),
    email,
    role: b.role,
    phone: text(b.phone || "", "Phone", 40, false),
    password_hash: b.password
      ? strongPassword(b.password)
      : hashPassword(randomBytes(32).toString("base64url")),
  });
  audit(
    req.user.id,
    null,
    `Staff member added: ${b.name}.`,
    "security",
    "internal",
  );
  return { id };
});
write(
  "/api/users/:id",
  ["admin", "manager"],
  (req) => {
    const u = found("users", req.params.id, "Staff member");
    staffScope(req, u.role);
    protectRegistryOwner(req.user, u.id);
    const b = req.body;
    const email =
      b.email != null ? staffEmail(b.email, u.id) || u.email : u.email;
    run(
      "UPDATE users SET name=?,email=?,phone=? WHERE id=?",
      text(b.name ?? u.name, "Name", 100),
      email,
      text(b.phone ?? u.phone ?? "", "Phone", 40, false),
      u.id,
    );
    if (b.active != null) {
      const active = b.active ? 1 : 0;
      if (!active) {
        must(u.id !== req.user.id, "You cannot deactivate your own account.");
        must(
          u.role !== "admin" ||
            one("SELECT COUNT(*) n FROM users WHERE role='admin' AND active=1")
              .n > 1,
          "At least one active administrator must remain.",
        );
      }
      // A staff account must start with fresh authentication after either
      // deactivation or reactivation, including older stored sessions/links.
      if (!active || active !== u.active) {
        run("DELETE FROM auth_sessions WHERE user_id=?", u.id);
        run("DELETE FROM password_resets WHERE user_id=?", u.id);
      }
      run("UPDATE users SET active=? WHERE id=?", active, u.id);
    }
    audit(
      req.user.id,
      null,
      `Staff details updated: ${u.name}.`,
      "security",
      "internal",
    );
    return { ok: true };
  },
  "patch",
);
write("/api/users/:id/password", ["admin", "manager"], (req) => {
  const u = found("users", req.params.id, "Staff member");
  staffScope(req, u.role);
  protectRegistryOwner(req.user, u.id);
  must(
    !u.email.endsWith("@no-login.local"),
    "Add a real email for this person first so they can sign in.",
  );
  run(
    "UPDATE users SET password_hash=? WHERE id=?",
    strongPassword(req.body.password),
    u.id,
  );
  run("DELETE FROM auth_sessions WHERE user_id=?", u.id);
  audit(
    req.user.id,
    null,
    `Password set for ${u.name}.`,
    "security",
    "internal",
  );
  return { ok: true };
});
del("/api/users/:id", ["admin"], (req) => {
  const u = found("users", req.params.id, "Staff member");
  protectRegistryOwner(req.user, u.id);
  must(u.id !== req.user.id, "You cannot delete your own account.");
  must(
    u.role !== "admin" ||
      one(
        "SELECT COUNT(*) n FROM users WHERE role='admin' AND active=1 AND id<>?",
        u.id,
      ).n > 0,
    "At least one active administrator must remain.",
  );
  run("DELETE FROM auth_sessions WHERE user_id=?", u.id);
  run("DELETE FROM password_resets WHERE user_id=?", u.id);
  run("DELETE FROM saved_views WHERE user_id=?", u.id);
  run("DELETE FROM idempotency WHERE user_id=?", u.id);
  run("UPDATE cohorts SET instructor_id=NULL WHERE instructor_id=?", u.id);
  run("UPDATE appointments SET staff_id=NULL WHERE staff_id=?", u.id);
  run("DELETE FROM booking_service_staff WHERE user_id=?", u.id);
  run("DELETE FROM staff_hours WHERE user_id=?", u.id);
  run("DELETE FROM time_off WHERE user_id=?", u.id);
  try {
    run("SAVEPOINT remove_user");
    run("DELETE FROM users WHERE id=?", u.id);
    run("RELEASE remove_user");
  } catch {
    // The person has history (payments, notes, requests…): keep it, block sign-in.
    run("ROLLBACK TO remove_user");
    run("RELEASE remove_user");
    run("UPDATE users SET active=0 WHERE id=?", u.id);
    audit(
      req.user.id,
      null,
      `Staff member deactivated (history kept): ${u.name}.`,
      "security",
      "internal",
    );
    return { ok: true, deactivated: true };
  }
  audit(
    req.user.id,
    null,
    `Staff member deleted: ${u.name}.`,
    "security",
    "internal",
  );
  return { ok: true, deleted: true };
});

// My account --------------------------------------------------------------------
write(
  "/api/account",
  ["admin", "admissions", "academic", "instructor", "finance", "manager"],
  (req) => {
    const u = one("SELECT * FROM users WHERE id=?", req.user.id);
    const b = req.body;
    must(
      typeof b.current_password === "string" &&
        verifyPassword(b.current_password, u.password_hash),
      "Your current password is incorrect.",
      403,
    );
    const email = b.email ? staffEmail(b.email, u.id) : u.email;
    run(
      "UPDATE users SET name=?,email=?,password_hash=? WHERE id=?",
      text(b.name ?? u.name, "Name", 100),
      email,
      b.new_password ? strongPassword(b.new_password) : u.password_hash,
      u.id,
    );
    audit(u.id, null, "Account details updated.", "security", "internal");
    return { ok: true };
  },
  "patch",
);

// Clean start: remove every sample record, keep leads that came from Google/n8n.
write("/api/admin/clean-start", ["admin"], (req) => {
  protectRegistryBackupOrReset(req.user);
  must(
    req.body.confirm === "DELETE",
    "Type DELETE to confirm that all sample data should be removed.",
  );
  const leads = cleanStart(req.user.id);
  return { ok: true, leads };
});

// Replace everything with the academy's own workbook (all sheets at once).
write("/api/admin/import-workbook", ["admin"], (req) => {
  // "merge" (default) only adds what is new; "replace" wipes everything first.
  const replace = req.body.mode === "replace";
  must(
    !replace || req.body.confirm === "IMPORT",
    "Type IMPORT to confirm that the current data should be replaced.",
  );
  const sheets = req.body.sheets;
  must(
    sheets && typeof sheets === "object" && Array.isArray(sheets.Contacts),
    "This file has no Contacts sheet.",
  );
  if (replace) {
    protectRegistryBackupOrReset(req.user);
    cleanStart(req.user.id);
    // The demo sign-in address becomes the academy's own.
    if (
      req.user.email === "admin@luminol.demo" &&
      !one("SELECT id FROM users WHERE email='admin@luminol.com'")
    )
      run("UPDATE users SET email='admin@luminol.com' WHERE id=?", req.user.id);
  }
  const counts = importWorkbook(sheets, req.user.id);
  audit(
    req.user.id,
    null,
    `Academy workbook ${replace ? "imported (replace)" : "merged"}: ${counts.contacts || 0} contacts, ${counts.programs || 0} programmes, ${counts.enrollments || 0} registrations.`,
    "system",
  );
  return { ok: true, counts };
});

function cleanStart(me) {
  for (const table of [
    "assistant_messages",
    "bot_sessions",
    "ai_usage",
    "messages",
    "conversations",
    "flow_runs",
    "contact_tags",
    "custom_values",
    "comments",
    "notifications",
    "subscriptions",
    "gift_cards",
    "record_versions",
    "user_prefs",
    "trash",
    "password_resets",
    "checkouts",
    "expenses",
    "feedback",
    "campaign_recipients",
    "campaigns",
    "session_notes",
    "intake_forms",
    "placement_results",
    "grades",
    "certificates",
    "reminders",
    "booking_service_staff",
    "staff_hours",
    "time_off",
    "appointments",
    "packages",
    "refunds",
    "payments",
    "charges",
    "attendance",
    "sessions",
    "waitlists",
    "enrollments",
    "flag_resolutions",
    "drafts",
    "documents",
    "activities",
    "saved_views",
    "automation_runs",
  ])
    run(`DELETE FROM ${table}`);
  // Real leads go back to the inbox so they can be imported again cleanly.
  run(
    "DELETE FROM incoming_inquiries WHERE external_id LIKE 'n8n-connection-check%' OR name LIKE '%Connection Sample%'",
  );
  run(
    "UPDATE incoming_inquiries SET opportunity_id=NULL, task_id=NULL, owner_id=?, status=CASE WHEN status='Converted' THEN 'Pending' ELSE status END, review_fingerprint='', version=version+1",
    me,
  );
  run("DELETE FROM tasks");
  run("DELETE FROM opportunities");
  run("DELETE FROM contacts");
  run("DELETE FROM cohorts");
  run("DELETE FROM programs");
  run("DELETE FROM auth_sessions WHERE user_id<>?", me);
  run("DELETE FROM idempotency WHERE user_id<>?", me);
  run("DELETE FROM booking_services");
  run("UPDATE settings SET booking_enabled=0 WHERE id=1");
  run("UPDATE flows SET created_by=?", me);
  run("UPDATE segments SET user_id=?", me);
  run("DELETE FROM users WHERE id<>?", me);
  run("UPDATE users SET role='admin', active=1 WHERE id=?", me);
  const leads = one(
    "SELECT COUNT(*) n FROM incoming_inquiries WHERE status='Pending'",
  ).n;
  audit(
    me,
    null,
    `Sample data removed. ${leads} lead(s) from the website/Google kept for import.`,
    "system",
  );
  return leads;
}

// ---------------------------------------------------------------------------
// Consultation packages, message templates, trash, backups and import.
// ---------------------------------------------------------------------------
const packageRoles = ["admin", "admissions", "academic", "finance"];
write("/api/packages", packageRoles, (req) => {
  const b = req.body;
  const c = contactAccess(req.user, b.contact_id);
  const title = text(b.title, "Package name", 120);
  const total = integer(b.sessions_total, "Number of sessions", 1, 200);
  let chargeId = null;
  // An academy offer carries its own price, even when sold by the secretary
  // (who never sees amounts).
  const price = b.price
    ? integer(b.price, "Price", 0)
    : (packageOffers.find((o) => o.title === b.title)?.price || 0) * 100;
  if (price > 0) {
    must(
      ["admin", "finance", "admissions"].includes(req.user.role),
      "Only finance can add a price.",
      403,
    );
    const currency = text(
      b.currency || one("SELECT currency FROM settings").currency,
      "Currency",
      3,
    ).toUpperCase();
    must(
      ["DZD", "EUR", "USD", "GBP"].includes(currency),
      "Unsupported currency.",
    );
    chargeId = insert("charges", {
      contact_id: c.id,
      enrollment_id: null,
      label: `${title} · ${total} sessions`,
      amount: price,
      currency,
      due_date: b.due_date ? date(b.due_date, "Due date") : now().slice(0, 10),
      created_at: now(),
    });
  }
  const id = insert("packages", {
    contact_id: c.id,
    title,
    sessions_total: total,
    charge_id: chargeId,
    status: "Active",
    created_at: now(),
  });
  audit(
    req.user.id,
    c.id,
    `Package started: ${title} (${total} sessions).`,
    "package",
  );
  return { id };
});
write(
  "/api/packages/:id",
  packageRoles,
  (req) => {
    const p = found("packages", req.params.id, "Package");
    contactAccess(req.user, p.contact_id);
    const b = req.body;
    run(
      "UPDATE packages SET plan=?, title=?, sessions_total=?, status=? WHERE id=?",
      text(b.plan ?? p.plan ?? "", "Plan", 4000, false),
      text(b.title ?? p.title, "Package name", 120),
      integer(
        b.sessions_total ?? p.sessions_total,
        "Number of sessions",
        1,
        200,
      ),
      ["Active", "Finished"].includes(b.status) ? b.status : p.status,
      p.id,
    );
    audit(
      req.user.id,
      p.contact_id,
      `Package updated: ${b.title ?? p.title}.`,
      "package",
    );
    return { ok: true };
  },
  "patch",
);
del("/api/packages/:id", packageRoles, (req) => {
  const p = found("packages", req.params.id, "Package");
  run("UPDATE appointments SET package_id=NULL WHERE package_id=?", p.id);
  drop("DELETE FROM packages WHERE id=?", p.id);
  return { ok: true };
});

// Message templates ---------------------------------------------------------
write("/api/templates", ["admin", "admissions"], (req) => {
  const id = insert("message_templates", {
    name: text(req.body.name, "Template name", 80),
    body: text(req.body.body, "Message", 2000),
    sort: 50,
  });
  return { id };
});
write(
  "/api/templates/:id",
  ["admin", "admissions"],
  (req) => {
    const t = found("message_templates", req.params.id, "Template");
    run(
      "UPDATE message_templates SET name=?, body=? WHERE id=?",
      text(req.body.name ?? t.name, "Template name", 80),
      text(req.body.body ?? t.body, "Message", 2000),
      t.id,
    );
    return { ok: true };
  },
  "patch",
);
del("/api/templates/:id", ["admin", "admissions"], (req) => {
  const t = found("message_templates", req.params.id, "Template");
  drop("DELETE FROM message_templates WHERE id=?", t.id);
  return { ok: true };
});

// Trash ---------------------------------------------------------------------
write("/api/trash/:id/restore", ["admin"], (req) => {
  const t = found("trash", req.params.id, "Deleted item");
  const groups = JSON.parse(t.payload);
  // Rows were deleted children-first, so parents are restored first.
  for (const { table, rows } of [...groups].reverse()) {
    for (const row of rows) {
      const values = {};
      for (const [k, v] of Object.entries(row))
        values[k] =
          v && typeof v === "object" && v.__b64
            ? Buffer.from(v.__b64, "base64")
            : v;
      if (
        values.user_id &&
        !one("SELECT id FROM users WHERE id=?", values.user_id)
      )
        values.user_id = req.user.id;
      if (
        values.owner_id &&
        !one("SELECT id FROM users WHERE id=?", values.owner_id)
      )
        values.owner_id = req.user.id;
      try {
        try {
          insert(table, values);
        } catch (error) {
          // History rows nothing points to get a fresh number if theirs was reused.
          const leaf = [
            "activities",
            "tasks",
            "documents",
            "drafts",
            "attendance",
            // Appointments are not leaves: session_notes refers to their ID.
            // Reusing a different ID could attach a restored note to another client.
            "flag_resolutions",
            "message_templates",
            "waitlists",
          ];
          if (!error.message.includes(`${table}.id`) || !leaf.includes(table))
            throw error;
          const { id, ...rest } = values;
          insert(table, rest);
        }
      } catch (error) {
        if (
          table === "appointments" &&
          error.message.includes("appointments.id")
        )
          throw new ApiError(
            409,
            "This item cannot be restored safely because another appointment uses its original number. It remains in the trash.",
          );
        throw new ApiError(
          409,
          /UNIQUE/.test(error.message)
            ? "This item cannot be restored because a record with the same email, phone or number now exists."
            : "This item cannot be restored because something it depends on was removed.",
        );
      }
    }
  }
  run("DELETE FROM trash WHERE id=?", t.id);
  audit(
    req.user.id,
    null,
    `Restored from trash: ${t.label}.`,
    "system",
    "internal",
  );
  return { ok: true };
});
write(
  "/api/trash/:id",
  ["admin"],
  (req) => {
    const t = found("trash", req.params.id, "Deleted item");
    run("DELETE FROM trash WHERE id=?", t.id);
    return { ok: true };
  },
  "delete",
);

// Full backup (download) ---------------------------------------------------
app.get("/api/admin/backup", async (req, res, next) => {
  try {
    allow(req, ["admin"]);
    protectRegistryBackupOrReset(req.user);
    const folder = await mkdtemp(join(tmpdir(), "luminol-backup-"));
    const file = join(folder, "backup.sqlite");
    try {
      db.exec(`VACUUM INTO '${file.replaceAll("'", "''")}'`);
      // A recovery copy restores business data, never old login sessions.
      // Scrub the exported database only; active users remain signed in.
      const copy = new DatabaseSync(file);
      try {
        copy.exec(
          "PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON; DELETE FROM auth_sessions;",
        );
      } finally {
        copy.close();
      }
      const bytes = await readFile(file);
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="luminol-backup-${now().slice(0, 10)}.sqlite"`,
      );
      res.type("application/vnd.sqlite3").send(bytes);
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  } catch (e) {
    next(e);
  }
});

// Import clients from Excel / CSV -------------------------------------------
write("/api/import/contacts", ["admin", "admissions"], (req) => {
  const rows = req.body.rows;
  must(
    Array.isArray(rows) && rows.length > 0 && rows.length <= 2000,
    "Choose a file with 1 to 2000 rows.",
  );
  const advisor = req.body.create_requests
    ? owner(req.body.owner_id || req.user.id)
    : null;
  let created = 0,
    requests = 0;
  const skipped = [];
  const clean = (v, max) =>
    String(v ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, max);
  rows.forEach((raw, index) => {
    const line = index + 2; // row 1 is the header in the spreadsheet
    db.exec("SAVEPOINT import_row");
    try {
      const name = clean(raw.name, 100);
      const email = clean(raw.email, 254).toLowerCase();
      let phone = clean(raw.phone, 40);
      if (/^[567]\d{8}$/.test(phone.replace(/\D/g, "")))
        phone = "0" + phone.replace(/\D/g, ""); // Excel removes the leading 0
      must(name, "Name is missing.");
      must(email || phone, "Phone or email is missing.");
      must(
        !email || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email),
        "Email is not valid.",
      );
      must(!findDuplicate(email, phone), "Already in the CRM.");
      const id = insert("contacts", {
        name,
        email,
        phone,
        language: clean(raw.language, 40) || "العربية",
        level: clean(raw.level, 40),
        consent: /^(1|yes|oui|true|نعم|x)$/i.test(clean(raw.consent, 10))
          ? 1
          : 0,
        guardian: clean(raw.guardian, 300),
        notes: clean(raw.notes, 4000),
        created_at: now(),
      });
      created++;
      const interest = clean(raw.interest, 180);
      const service = clean(raw.service_type, 80);
      if (advisor && (interest || service)) {
        const p = interest
          ? all("SELECT * FROM programs").find(
              (x) => x.name.toLowerCase() === interest.toLowerCase(),
            )
          : null;
        insert("opportunities", {
          contact_id: id,
          program_id: p?.id ?? null,
          owner_id: advisor,
          service_type: service || (p ? "Course" : "Other"),
          interest: interest || p?.name || "",
          stage: "New inquiry",
          source: clean(raw.source, 100) || "Import",
          tags: "import",
          created_at: now(),
          stage_at: now(),
          version: 1,
        });
        requests++;
      }
      db.exec("RELEASE import_row");
    } catch (error) {
      db.exec("ROLLBACK TO import_row");
      db.exec("RELEASE import_row");
      skipped.push({ line, name: clean(raw.name, 100), reason: error.message });
    }
  });
  audit(
    req.user.id,
    null,
    `Imported ${created} client(s) from a file${requests ? `, ${requests} request(s)` : ""}.`,
    "contact",
  );
  return {
    created,
    requests,
    skipped: skipped.slice(0, 200),
    skippedCount: skipped.length,
  };
});

// ---------------------------------------------------------------------------
// Online booking settings, working hours, time off and reminders.
// ---------------------------------------------------------------------------
write(
  "/api/booking/settings",
  ["admin"],
  (req) => {
    const b = req.body;
    run(
      "UPDATE settings SET booking_enabled=?, booking_intro=?, booking_notice_hours=? WHERE id=1",
      b.booking_enabled ? 1 : 0,
      text(b.booking_intro ?? "", "Welcome text", 1000, false),
      integer(b.booking_notice_hours ?? 2, "Minimum notice", 0, 168),
    );
    audit(req.user.id, null, "Online booking settings updated.", "settings");
    return { ok: true };
  },
  "patch",
);
function serviceFields(b, existing = {}) {
  return {
    name: text(b.name ?? existing.name, "Service name", 120),
    kind: text(b.kind ?? existing.kind ?? "Consultation", "Type", 60),
    duration_min: integer(
      b.duration_min ?? existing.duration_min ?? 60,
      "Duration (minutes)",
      10,
      480,
    ),
    description: text(
      b.description ?? existing.description ?? "",
      "Description",
      500,
      false,
    ),
    active: (b.active ?? existing.active ?? 1) ? 1 : 0,
    online: (b.online ?? existing.online ?? 0) ? 1 : 0,
  };
}
function setServiceStaff(serviceId, ids) {
  must(Array.isArray(ids) && ids.length, "Choose at least one person.");
  run("DELETE FROM booking_service_staff WHERE service_id=?", serviceId);
  for (const id of ids) {
    const u = found("users", id, "Staff member");
    must(u.active, "Choose active staff members.");
    run(
      "INSERT INTO booking_service_staff(service_id,user_id) VALUES (?,?)",
      serviceId,
      u.id,
    );
  }
}
write("/api/booking/services", ["admin", "admissions"], (req) => {
  const id = insert("booking_services", {
    ...serviceFields(req.body),
    sort: 50,
  });
  setServiceStaff(id, req.body.staff_ids);
  return { id };
});
write(
  "/api/booking/services/:id",
  ["admin", "admissions"],
  (req) => {
    const s = found("booking_services", req.params.id, "Service");
    const v = serviceFields(req.body, s);
    run(
      "UPDATE booking_services SET name=?,kind=?,duration_min=?,description=?,active=?,online=? WHERE id=?",
      v.name,
      v.kind,
      v.duration_min,
      v.description,
      v.active,
      v.online,
      s.id,
    );
    if (req.body.staff_ids) setServiceStaff(s.id, req.body.staff_ids);
    return { ok: true };
  },
  "patch",
);
del("/api/booking/services/:id", ["admin", "admissions"], (req) => {
  const s = found("booking_services", req.params.id, "Service");
  drop("DELETE FROM booking_service_staff WHERE service_id=?", s.id);
  drop("DELETE FROM booking_services WHERE id=?", s.id);
  return { ok: true };
});

/** Admins edit anyone's hours; everyone else edits only their own. */
function ownOrAdmin(req) {
  const u = found("users", req.params.id, "Staff member");
  must(
    req.user.role === "admin" || req.user.id === u.id,
    "You can only change your own schedule.",
    403,
  );
  return u;
}
const everyone = [
  "admin",
  "admissions",
  "academic",
  "instructor",
  "finance",
  "manager",
];
write("/api/users/:id/hours", everyone, (req) => {
  const u = ownOrAdmin(req);
  const ranges = req.body.ranges;
  must(Array.isArray(ranges) && ranges.length <= 30, "Invalid working hours.");
  run("DELETE FROM staff_hours WHERE user_id=?", u.id);
  for (const r of ranges) {
    const weekday = integer(r.weekday, "Day", 0, 6);
    const start = integer(r.start_min, "Start", 0, 1439);
    const end = integer(r.end_min, "End", 1, 1440);
    must(end > start, "Each period must end after it starts.");
    insert("staff_hours", {
      user_id: u.id,
      weekday,
      start_min: start,
      end_min: end,
    });
  }
  if (req.body.public_title != null)
    run(
      "UPDATE users SET public_title=? WHERE id=?",
      text(req.body.public_title, "Title shown to clients", 80, false),
      u.id,
    );
  audit(
    req.user.id,
    null,
    `Working hours updated: ${u.name}.`,
    "settings",
    "internal",
  );
  return { ok: true };
});
write("/api/users/:id/time-off", everyone, (req) => {
  const u = ownOrAdmin(req);
  const start = date(req.body.start_date, "First day"),
    end = date(req.body.end_date || req.body.start_date, "Last day");
  must(end >= start, "The last day must be after the first day.");
  const id = insert("time_off", {
    user_id: u.id,
    start_date: start,
    end_date: end,
    reason: text(req.body.reason || "", "Reason", 120, false),
    created_at: now(),
  });
  const clash = one(
    "SELECT COUNT(*) n FROM appointments WHERE staff_id=? AND status IN ('Scheduled','Pending') AND substr(starts_at,1,10) BETWEEN ? AND ?",
    u.id,
    start,
    end,
  ).n;
  audit(
    req.user.id,
    null,
    `Time off added: ${u.name}, ${start} → ${end}.`,
    "settings",
    "internal",
  );
  return { id, clash };
});
del("/api/time-off/:id", everyone, (req) => {
  const t = found("time_off", req.params.id, "Time off");
  must(
    req.user.role === "admin" || req.user.id === t.user_id,
    "You can only change your own schedule.",
    403,
  );
  drop("DELETE FROM time_off WHERE id=?", t.id);
  return { ok: true };
});

/** Record that a WhatsApp reminder was sent (the message itself opens in WhatsApp). */
write(
  "/api/reminders",
  ["admin", "admissions", "academic", "instructor", "finance"],
  (req) => {
    const kind = req.body.kind;
    must(["appointment", "payment"].includes(kind), "Invalid reminder.");
    const row =
      kind === "appointment"
        ? appointmentAccess(req.user, req.body.ref_id)
        : found("charges", req.body.ref_id, "Charge");
    const id = insert("reminders", {
      kind,
      ref_id: row.id,
      contact_id: row.contact_id,
      user_id: req.user.id,
      sent_at: now(),
    });
    audit(
      req.user.id,
      row.contact_id,
      kind === "appointment"
        ? `WhatsApp reminder sent for “${row.title}”.`
        : `WhatsApp payment reminder sent for “${row.label}”.`,
      "communication",
      kind === "payment" ? "finance" : "general",
    );
    return { id };
  },
);

// ---------------------------------------------------------------------------
// Two-step sign-in, psychology files, language progress, certificates, pay.
// ---------------------------------------------------------------------------
const allStaff = [
  "admin",
  "admissions",
  "academic",
  "instructor",
  "finance",
  "manager",
];
// Sensitive account changes require fresh authentication outside the cached
// mutation path. The rate counter persists even when verification fails.
function limitMfaAttempt(userId) {
  const key = createHash("sha256").update(`mfa:${userId}`).digest("hex");
  const time = Date.now();
  run("DELETE FROM login_attempts WHERE window_start < ?", time - 600000);
  run(
    "INSERT INTO login_attempts(ip_hash,attempts,window_start) VALUES (?,1,?) ON CONFLICT(ip_hash) DO UPDATE SET attempts=attempts+1",
    key,
    time,
  );
  must(
    one("SELECT attempts FROM login_attempts WHERE ip_hash=?", key).attempts <=
      12,
    "Too many attempts. Try again in ten minutes.",
    429,
  );
}
function requireMfaPassword(actor, password) {
  must(
    typeof password === "string" &&
      password.length <= 200 &&
      verifyPassword(password, actor.password_hash),
    "Your current password is incorrect.",
    403,
  );
}
function requireCurrentMfaCode(actor, code) {
  must(
    actor.totp_enabled && verifyTotp(actor.totp_secret, code),
    "Enter the 6-digit code from your authenticator app.",
    403,
  );
}
function revokeOtherMfaSessions(req, userId) {
  must(
    typeof req.authSessionHash === "string" &&
      /^[a-f0-9]{64}$/.test(req.authSessionHash),
    "Please sign in to your workspace.",
    401,
  );
  run(
    "DELETE FROM auth_sessions WHERE user_id=? AND token<>?",
    userId,
    req.authSessionHash,
  );
}
function mfaWrite(path, roles, authorize, operation) {
  app.post(path, async (req, res, next) => {
    try {
      allow(req, roles);
      const actor = found("users", req.user.id, "Staff member");
      limitMfaAttempt(actor.id);
      requireMfaPassword(actor, req.body?.password);
      const target = authorize(req, actor);
      const result = mutate(req, () => operation(req, actor, target));
      await pumpEvents();
      res.json(result);
    } catch (e) {
      next(e);
    }
  });
}
mfaWrite(
  "/api/account/2fa/setup",
  allStaff,
  (_req, u) => {
    must(!u.totp_enabled, "Two-step sign-in is already on.");
  },
  (_req, u) => {
    const secret = newTotpSecret();
    run("UPDATE users SET totp_secret=? WHERE id=?", secret, u.id);
    const academy = one("SELECT academy FROM settings WHERE id=1").academy;
    return {
      secret,
      uri: `otpauth://totp/${encodeURIComponent(academy)}:${encodeURIComponent(u.email)}?secret=${secret}&issuer=${encodeURIComponent(academy)}`,
    };
  },
);
mfaWrite(
  "/api/account/2fa/enable",
  allStaff,
  (req, u) => {
    must(!u.totp_enabled, "Two-step sign-in is already on.");
    must(u.totp_secret, "Start the setup first.");
    must(
      verifyTotp(u.totp_secret, req.body?.code),
      "The code is not correct. Check the time on your phone and try again.",
    );
  },
  (req, u) => {
    run("UPDATE users SET totp_enabled=1 WHERE id=?", u.id);
    revokeOtherMfaSessions(req, u.id);
    audit(u.id, null, "Two-step sign-in turned on.", "security", "internal");
    return { ok: true };
  },
);
mfaWrite(
  "/api/account/2fa/disable",
  allStaff,
  (req, u) => {
    requireCurrentMfaCode(u, req.body?.code);
  },
  (req, u) => {
    run("UPDATE users SET totp_enabled=0, totp_secret='' WHERE id=?", u.id);
    revokeOtherMfaSessions(req, u.id);
    audit(u.id, null, "Two-step sign-in turned off.", "security", "internal");
    return { ok: true };
  },
);
mfaWrite(
  "/api/users/:id/2fa/reset",
  ["admin"],
  (req, actor) => {
    const u = found("users", req.params.id, "Staff member");
    must(
      u.id !== actor.id,
      "Use My account to change your own two-step sign-in.",
      403,
    );
    protectRegistryOwner(req.user, u.id);
    if (actor.totp_enabled) requireCurrentMfaCode(actor, req.body?.code);
    return u;
  },
  (req, _actor, u) => {
    run("UPDATE users SET totp_enabled=0, totp_secret='' WHERE id=?", u.id);
    run("DELETE FROM auth_sessions WHERE user_id=?", u.id);
    audit(
      req.user.id,
      null,
      `Two-step sign-in reset for ${u.name}.`,
      "security",
      "internal",
    );
    return { ok: true };
  },
);
write(
  "/api/users/:id/pay",
  ["admin"],
  (req) => {
    const u = found("users", req.params.id, "Staff member");
    must(
      ["none", "hour", "session"].includes(req.body.pay_mode),
      "Choose how this person is paid.",
    );
    run(
      "UPDATE users SET pay_mode=?, pay_rate=? WHERE id=?",
      req.body.pay_mode,
      integer(req.body.pay_rate || 0, "Rate", 0),
      u.id,
    );
    audit(
      req.user.id,
      null,
      `Pay rate updated: ${u.name}.`,
      "finance",
      "finance",
    );
    return { ok: true };
  },
  "patch",
);

// Psychology ------------------------------------------------------------------
const psyRoles = ["admin", "academic", "instructor", "admissions"];
write(
  "/api/settings/intake",
  ["admin"],
  (req) => {
    const q = req.body.questions;
    must(
      Array.isArray(q) && q.length > 0 && q.length <= 30,
      "Add between 1 and 30 questions.",
    );
    const clean = q.map((x) => text(x, "Question", 200)).filter(Boolean);
    run(
      "UPDATE settings SET intake_questions=? WHERE id=1",
      JSON.stringify(clean),
    );
    return { ok: true };
  },
  "patch",
);
write("/api/contacts/:id/intake", psyRoles, (req) => {
  const c = contactAccess(req.user, req.params.id);
  const answers = req.body.answers;
  must(
    answers && typeof answers === "object" && !Array.isArray(answers),
    "Invalid answers.",
  );
  const clean = {};
  for (const [k, v] of Object.entries(answers).slice(0, 40))
    clean[text(k, "Question", 200)] = text(
      String(v ?? ""),
      "Answer",
      4000,
      false,
    );
  const existing = one(
    "SELECT * FROM intake_forms WHERE contact_id=? AND user_id=?",
    c.id,
    req.user.id,
  );
  if (existing)
    run(
      "UPDATE intake_forms SET answers=?, updated_at=? WHERE id=?",
      JSON.stringify(clean),
      now(),
      existing.id,
    );
  else
    insert("intake_forms", {
      contact_id: c.id,
      user_id: req.user.id,
      answers: JSON.stringify(clean),
      created_at: now(),
      updated_at: now(),
    });
  audit(
    req.user.id,
    c.id,
    "First consultation file updated (private).",
    "consultation",
    "private",
  );
  return { ok: true };
});
write("/api/appointments/:id/note", psyRoles, (req) => {
  const a = appointmentAccess(req.user, req.params.id);
  const prev = one("SELECT * FROM session_notes WHERE appointment_id=?", a.id);
  must(
    !prev || prev.user_id === req.user.id,
    "Only the author can change this session note.",
    403,
  );
  const body = text(req.body.text ?? "", "Session note", 8000, false);
  if (prev)
    run(
      "UPDATE session_notes SET text=?, updated_at=? WHERE appointment_id=?",
      body,
      now(),
      a.id,
    );
  else
    insert("session_notes", {
      appointment_id: a.id,
      user_id: req.user.id,
      text: body,
      updated_at: now(),
    });
  return { ok: true };
});
write(
  "/api/packages/:id/plan",
  packageRoles,
  (req) => {
    const p = found("packages", req.params.id, "Package");
    run(
      "UPDATE packages SET plan=? WHERE id=?",
      text(req.body.plan ?? "", "Plan", 4000, false),
      p.id,
    );
    return { ok: true };
  },
  "patch",
);

// Languages -------------------------------------------------------------------
const teachRoles = ["admin", "academic", "instructor", "admissions"];
write("/api/placement", teachRoles, (req) => {
  const c = contactAccess(req.user, req.body.contact_id);
  const level = text(req.body.level || "", "Level", 40, false);
  const id = insert("placement_results", {
    contact_id: c.id,
    test_name: text(req.body.test_name || "Placement test", "Test", 120),
    score:
      req.body.score === "" || req.body.score == null
        ? null
        : Number(req.body.score),
    max_score:
      req.body.max_score === "" || req.body.max_score == null
        ? null
        : Number(req.body.max_score),
    level,
    notes: text(req.body.notes || "", "Notes", 2000, false),
    user_id: req.user.id,
    taken_on: req.body.taken_on
      ? date(req.body.taken_on, "Date")
      : now().slice(0, 10),
  });
  if (level) run("UPDATE contacts SET level=? WHERE id=?", level, c.id);
  audit(
    req.user.id,
    c.id,
    `Placement test: ${level || "result recorded"}.`,
    "enrollment",
  );
  return { id };
});
del("/api/placement/:id", teachRoles, (req) => {
  const p = found("placement_results", req.params.id, "Result");
  contactAccess(req.user, p.contact_id);
  drop("DELETE FROM placement_results WHERE id=?", p.id);
  return { ok: true };
});
write("/api/grades", teachRoles, (req) => {
  const e = found("enrollments", req.body.enrollment_id, "Enrollment");
  cohortAccess(req.user, e.cohort_id);
  const max = Number(req.body.max_score || 20);
  const score = Number(req.body.score);
  must(
    Number.isFinite(score) && score >= 0 && score <= max && max > 0,
    "The mark must be between 0 and the maximum.",
  );
  const id = insert("grades", {
    enrollment_id: e.id,
    title: text(req.body.title, "Assessment", 120),
    score,
    max_score: max,
    taken_on: req.body.taken_on
      ? date(req.body.taken_on, "Date")
      : now().slice(0, 10),
    user_id: req.user.id,
  });
  return { id };
});
write("/api/grades/bulk", teachRoles, (req) => {
  const c = cohortAccess(req.user, req.body.cohort_id);
  const title = text(req.body.title, "Assessment", 120);
  const max = Number(req.body.max_score || 20);
  must(max > 0, "Choose a maximum mark.");
  const rows = req.body.marks;
  must(Array.isArray(rows) && rows.length <= 200, "Invalid marks.");
  let n = 0;
  for (const r of rows) {
    if (r.score === "" || r.score == null) continue;
    const e = one(
      "SELECT * FROM enrollments WHERE id=? AND cohort_id=?",
      integer(r.enrollment_id, "Enrollment"),
      c.id,
    );
    must(e, "Student is not in this group.");
    const score = Number(r.score);
    must(
      Number.isFinite(score) && score >= 0 && score <= max,
      `Marks must be between 0 and ${max}.`,
    );
    insert("grades", {
      enrollment_id: e.id,
      title,
      score,
      max_score: max,
      taken_on: req.body.taken_on
        ? date(req.body.taken_on, "Date")
        : now().slice(0, 10),
      user_id: req.user.id,
    });
    n++;
  }
  audit(
    req.user.id,
    null,
    `Marks recorded for ${c.name}: ${title} (${n}).`,
    "enrollment",
  );
  return { count: n };
});
del("/api/grades/:id", teachRoles, (req) => {
  const g = found("grades", req.params.id, "Mark");
  const e = found("enrollments", g.enrollment_id, "Enrollment");
  cohortAccess(req.user, e.cohort_id);
  drop("DELETE FROM grades WHERE id=?", g.id);
  return { ok: true };
});
/** Finish this level and continue in a group of the next level. */
write(
  "/api/enrollments/:id/promote",
  ["admin", "academic", "admissions"],
  (req) => {
    const e = found("enrollments", req.params.id, "Enrollment");
    must(
      e.status === "Active",
      "Only an active enrollment can move to the next level.",
      409,
    );
    const target = cohortAccess(req.user, req.body.cohort_id);
    must(target.id !== e.cohort_id, "Choose the group of the next level.");
    const used = one(
      "SELECT COUNT(*) n FROM enrollments WHERE cohort_id=? AND status='Active'",
      target.id,
    ).n;
    must(used < target.capacity, "That group is full.", 409);
    const level = text(req.body.level || "", "Level reached", 40, false);
    run(
      "UPDATE enrollments SET status='Completed', completed_at=?, level=? WHERE id=?",
      now(),
      level,
      e.id,
    );
    if (level)
      run("UPDATE contacts SET level=? WHERE id=?", level, e.contact_id);
    const id = insert("enrollments", {
      contact_id: e.contact_id,
      cohort_id: target.id,
      status: "Active",
      created_at: now(),
    });
    const p = program(target.program_id);
    if (p.price > 0 && req.body.charge !== false)
      insert("charges", {
        contact_id: e.contact_id,
        enrollment_id: id,
        label: `${p.name} · Tuition`,
        amount: p.price,
        currency: p.currency,
        due_date: now().slice(0, 10),
        created_at: now(),
      });
    audit(
      req.user.id,
      e.contact_id,
      `Level completed${level ? ` (${level})` : ""}; continues in ${target.name}.`,
      "enrollment",
    );
    waitlistTasks();
    return { id };
  },
);
write(
  "/api/enrollments/:id/certificate",
  ["admin", "academic", "admissions", "instructor"],
  (req) => {
    const e = found("enrollments", req.params.id, "Enrollment");
    cohortAccess(req.user, e.cohort_id);
    must(e.status === "Completed", "Complete the course first.");
    const existing = one(
      "SELECT * FROM certificates WHERE enrollment_id=?",
      e.id,
    );
    if (existing) return existing;
    const code = randomBytes(6).toString("hex").toUpperCase();
    insert("certificates", { code, enrollment_id: e.id, issued_at: now() });
    return { code, enrollment_id: e.id };
  },
);

// ---------------------------------------------------------------------------
// Online payment, WhatsApp sending, client portal, surveys, expenses,
// invoices and campaigns (staff side).
// ---------------------------------------------------------------------------
const financeRoles = ["admin", "finance"];
app.post("/api/charges/:id/checkout", async (req, res, next) => {
  try {
    allow(req, ["admin", "finance", "admissions"]);
    res.json(
      await createCheckout(req.params.id, originOf(req, isHosted), req.user.id),
    );
  } catch (e) {
    next(e);
  }
});
write(
  "/api/charges/:id/invoice",
  financeRoles.concat(["admissions"]),
  (req) => {
    const ch = found("charges", req.params.id, "Charge");
    if (!ch.invoice_no)
      run(
        "UPDATE charges SET invoice_no=(SELECT COALESCE(MAX(invoice_no),0)+1 FROM charges) WHERE id=?",
        ch.id,
      );
    return {
      invoice_no: one("SELECT invoice_no FROM charges WHERE id=?", ch.id)
        .invoice_no,
    };
  },
);
write(
  "/api/settings/legal",
  ["admin"],
  (req) => {
    const b = req.body;
    const f = (k, label, max = 200) => text(b[k] ?? "", label, max, false);
    const vat = Number(b.vat_rate || 0);
    must(vat >= 0 && vat <= 30, "VAT must be between 0 and 30 %.");
    run(
      "UPDATE settings SET legal_name=?,legal_address=?,legal_nif=?,legal_rc=?,legal_nis=?,legal_ai=?,legal_rib=?,vat_rate=? WHERE id=1",
      f("legal_name", "Company name"),
      f("legal_address", "Address", 400),
      f("legal_nif", "NIF", 40),
      f("legal_rc", "RC", 40),
      f("legal_nis", "NIS", 40),
      f("legal_ai", "AI", 40),
      f("legal_rib", "RIB", 60),
      vat,
    );
    audit(req.user.id, null, "Invoice details updated.", "settings");
    return { ok: true };
  },
  "patch",
);

write(
  "/api/contacts/:id/portal-link",
  ["admin", "admissions", "academic"],
  (req) => {
    const c = contactAccess(req.user, req.params.id);
    const token = newToken();
    run(
      "UPDATE contacts SET portal_token_hash=? WHERE id=?",
      tokenHash(token),
      c.id,
    );
    audit(
      req.user.id,
      c.id,
      "Client space link created (previous link no longer works).",
      "contact",
    );
    return { token };
  },
);
write(
  "/api/contacts/:id/portal-link/revoke",
  ["admin", "admissions", "academic"],
  (req) => {
    const c = contactAccess(req.user, req.params.id);
    run("UPDATE contacts SET portal_token_hash='' WHERE id=?", c.id);
    return { ok: true };
  },
);

write(
  "/api/feedback",
  ["admin", "admissions", "academic", "instructor"],
  (req) => {
    const c = contactAccess(req.user, req.body.contact_id);
    const token = newToken();
    insert("feedback", {
      contact_id: c.id,
      token_hash: tokenHash(token),
      about: text(req.body.about || "Your experience", "About", 150),
      staff_id: req.body.staff_id
        ? found("users", req.body.staff_id, "Staff member").id
        : null,
      sent_at: now(),
    });
    return { token };
  },
);

write("/api/expenses", financeRoles, (req) => {
  const b = req.body;
  const currency = text(
    b.currency || one("SELECT currency FROM settings").currency,
    "Currency",
    3,
  ).toUpperCase();
  must(
    ["DZD", "EUR", "USD", "GBP"].includes(currency),
    "Unsupported currency.",
  );
  const direction = b.direction === "in" ? "in" : "out";
  const id = insert("expenses", {
    spent_on: date(b.spent_on, "Date"),
    category: text(b.category, "Category", 80),
    label: text(b.label || "", "Description", 200, false),
    amount: integer(b.amount, "Amount"),
    currency,
    direction,
    method: text(b.method || "", "Payment method", 60, false),
    party: text(
      b.party || "",
      direction === "in" ? "Received from" : "Paid to",
      120,
      false,
    ),
    user_id: req.user.id,
    created_at: now(),
  });
  audit(
    req.user.id,
    null,
    `${direction === "in" ? "Money in" : "Expense"} recorded: ${b.category} ${(b.amount / 100).toFixed(2)} ${currency}.`,
    "finance",
    "finance",
  );
  return { id };
});
del("/api/expenses/:id", financeRoles, (req) => {
  const x = found("expenses", req.params.id, "Expense");
  drop("DELETE FROM expenses WHERE id=?", x.id);
  return { ok: true };
});

/** Send one message through the WhatsApp Business API and log it. */
app.post("/api/whatsapp/send", async (req, res, next) => {
  try {
    allow(req, ["admin", "admissions", "academic", "instructor", "finance"]);
    const c = contactAccess(req.user, req.body.contact_id);
    if (req.body.kind === "appointment") {
      const a = appointmentAccess(req.user, req.body.ref_id);
      must(
        a.contact_id === c.id,
        "This appointment belongs to another contact.",
        403,
      );
    }
    must(
      c.consent,
      "Communication consent is required before sending a message.",
    );
    const body = text(req.body.text, "Message", 2000);
    await sendWhatsApp(c.phone, body);
    transaction(() => {
      logMessage({
        contact_id: c.id,
        direction: "out",
        body,
        user_id: req.user.id,
      });
      if (req.body.kind && req.body.ref_id)
        insert("reminders", {
          kind: String(req.body.kind).slice(0, 20),
          ref_id: Number(req.body.ref_id),
          contact_id: c.id,
          user_id: req.user.id,
          channel: "whatsapp-api",
          sent_at: now(),
        });
      audit(
        req.user.id,
        c.id,
        `WhatsApp sent: ${body.slice(0, 120)}`,
        "communication",
      );
    });
    res.json({ ok: true });
  } catch (e) {
    next(e);
  }
});
app.get("/api/automations/whatsapp/due", (req, res, next) => {
  try {
    allow(req, ["admin", "admissions", "finance"]);
    res.json({ configured: whatsappConfigured(), messages: dueMessages() });
  } catch (e) {
    next(e);
  }
});
app.post("/api/automations/whatsapp/run", async (req, res, next) => {
  try {
    allow(req, ["admin"]);
    res.json(await runDailyMessages(req.user.id));
  } catch (e) {
    next(e);
  }
});

write("/api/campaigns", ["admin", "admissions"], (req) => {
  const b = req.body;
  const ids = b.contact_ids;
  must(
    Array.isArray(ids) && ids.length > 0 && ids.length <= 2000,
    "Choose at least one client.",
  );
  const id = insert("campaigns", {
    name: text(b.name, "Campaign name", 120),
    filters: JSON.stringify(b.filters || {}),
    message: text(b.message, "Message", 2000),
    user_id: req.user.id,
    created_at: now(),
  });
  let n = 0;
  for (const cid of ids) {
    const c = one(
      "SELECT id, consent FROM contacts WHERE id=?",
      integer(cid, "Client"),
    );
    if (!c || !c.consent) continue;
    run(
      "INSERT OR IGNORE INTO campaign_recipients(campaign_id,contact_id) VALUES (?,?)",
      id,
      c.id,
    );
    n++;
  }
  must(n > 0, "None of these clients agreed to be contacted.");
  audit(
    req.user.id,
    null,
    `Campaign created: ${b.name} (${n} recipients).`,
    "communication",
  );
  return { id, recipients: n };
});
write("/api/campaigns/:id/sent", ["admin", "admissions"], (req) => {
  const camp = found("campaigns", req.params.id, "Campaign");
  run(
    "UPDATE campaign_recipients SET status='sent', sent_at=? WHERE campaign_id=? AND contact_id=?",
    now(),
    camp.id,
    integer(req.body.contact_id, "Client"),
  );
  return { ok: true };
});
app.post("/api/campaigns/:id/send-auto", async (req, res, next) => {
  try {
    allow(req, ["admin", "admissions"]);
    const camp = found("campaigns", req.params.id, "Campaign");
    must(whatsappConfigured(), "WhatsApp sending is not set up yet.", 503);
    let sent = 0,
      failed = 0;
    for (const r of all(
      "SELECT r.*, c.name, c.phone FROM campaign_recipients r JOIN contacts c ON c.id=r.contact_id WHERE r.campaign_id=? AND r.status='pending'",
      camp.id,
    )) {
      try {
        await sendWhatsApp(
          r.phone,
          fillTemplate(camp.message, {
            name: r.name.split(" ")[0],
            academy: one("SELECT academy FROM settings").academy,
          }),
        );
        run(
          "UPDATE campaign_recipients SET status='sent', sent_at=? WHERE campaign_id=? AND contact_id=?",
          now(),
          camp.id,
          r.contact_id,
        );
        sent++;
      } catch {
        run(
          "UPDATE campaign_recipients SET status='failed' WHERE campaign_id=? AND contact_id=?",
          camp.id,
          r.contact_id,
        );
        failed++;
      }
    }
    res.json({ sent, failed });
  } catch (e) {
    next(e);
  }
});
del("/api/campaigns/:id", ["admin", "admissions"], (req) => {
  const camp = found("campaigns", req.params.id, "Campaign");
  drop("DELETE FROM campaign_recipients WHERE campaign_id=?", camp.id);
  drop("DELETE FROM campaigns WHERE id=?", camp.id);
  return { ok: true };
});

// ---------------------------------------------------------------------------
// Team tools: appointment waiting list, monthly goals, lesson materials,
// weekly report.
// ---------------------------------------------------------------------------
const deskRoles = ["admin", "admissions", "academic"];
write("/api/appointment-waitlist", deskRoles, (req) => {
  const b = req.body;
  const c = contactAccess(req.user, b.contact_id);
  const id = insert("appointment_waitlist", {
    contact_id: c.id,
    staff_id: b.staff_id ? found("users", b.staff_id, "Staff member").id : null,
    kind: text(b.kind || "", "Service", 80, false),
    notes: text(b.notes || "", "Notes", 300, false),
    status: "Waiting",
    user_id: req.user.id,
    created_at: now(),
  });
  audit(
    req.user.id,
    c.id,
    "Added to the appointment waiting list.",
    "appointment",
  );
  return { id };
});
write(
  "/api/appointment-waitlist/:id",
  deskRoles,
  (req) => {
    const w = found(
      "appointment_waitlist",
      req.params.id,
      "Waiting list entry",
    );
    must(
      ["Waiting", "Offered", "Booked", "Removed"].includes(req.body.status),
      "Choose a valid status.",
    );
    run(
      "UPDATE appointment_waitlist SET status=? WHERE id=?",
      req.body.status,
      w.id,
    );
    return { ok: true };
  },
  "patch",
);
write("/api/goals", ["admin", "finance"], (req) => {
  const month = text(req.body.month, "Month", 7);
  must(/^\d{4}-\d{2}$/.test(month), "Choose a month.");
  run(
    "INSERT INTO goals (month,revenue,new_clients,updated_at) VALUES (?,?,?,?) ON CONFLICT(month) DO UPDATE SET revenue=excluded.revenue,new_clients=excluded.new_clients,updated_at=excluded.updated_at",
    month,
    integer(req.body.revenue || 0, "Revenue goal", 0),
    integer(req.body.new_clients || 0, "New clients goal", 0, 100000),
    now(),
  );
  audit(req.user.id, null, `Goals set for ${month}.`, "settings");
  return { ok: true };
});
const materialRoles = ["admin", "academic", "instructor"];
write("/api/cohorts/:id/materials", materialRoles, (req) => {
  const c = cohortAccess(req.user, req.params.id);
  const url = text(req.body.url, "Link", 600);
  must(
    /^https?:\/\//i.test(url),
    "The link must start with http:// or https://.",
  );
  const id = insert("cohort_materials", {
    cohort_id: c.id,
    title: text(req.body.title, "Title", 150),
    url,
    user_id: req.user.id,
    created_at: now(),
  });
  audit(req.user.id, null, `Material added to ${c.name}.`, "academic");
  return { id };
});
del("/api/materials/:id", materialRoles, (req) => {
  const m = found("cohort_materials", req.params.id, "Material");
  cohortAccess(req.user, m.cohort_id);
  drop("DELETE FROM cohort_materials WHERE id=?", m.id);
  return { ok: true };
});
app.get("/api/reports/weekly", (req, res, next) => {
  try {
    allow(req, ["admin", "finance"]);
    res.json(weeklyReport());
  } catch (e) {
    next(e);
  }
});
app.post("/api/reports/weekly/send", async (req, res, next) => {
  try {
    allow(req, ["admin", "finance"]);
    res.json(await sendWeeklyReport(true));
  } catch (e) {
    next(e);
  }
});

// ---------------------------------------------------------------------------
// Reception tools: signed consent, questionnaire link, merging duplicates.
// ---------------------------------------------------------------------------
write("/api/contacts/:id/signature", deskRoles, (req) => {
  const c = contactAccess(req.user, req.params.id);
  const m = String(req.body.image || "").match(
    /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/,
  );
  must(m, "Sign in the box first.");
  const bytes = Buffer.from(m[1], "base64");
  must(
    bytes.length > 200 && bytes.length < 400000,
    "The signature is not valid.",
  );
  const day = now().slice(0, 10);
  insert("documents", {
    contact_id: c.id,
    name: `Consentement signé ${day}.png`,
    mime: "image/png",
    bytes,
    size: bytes.length,
    user_id: req.user.id,
    created_at: now(),
  });
  run(
    "UPDATE contacts SET consent=1, consent_signed_at=? WHERE id=?",
    now(),
    c.id,
  );
  audit(req.user.id, c.id, "Consent signed on the tablet.", "contact");
  return { ok: true };
});
write("/api/contacts/:id/intake-link", deskRoles, (req) => {
  const c = contactAccess(req.user, req.params.id);
  const token = randomBytes(18).toString("base64url");
  insert("intake_links", {
    contact_id: c.id,
    token_hash: createHash("sha256").update(token).digest("hex"),
    created_at: now(),
  });
  audit(req.user.id, c.id, "Questionnaire link created.", "contact");
  return { token };
});
/** Move everything from one client card to another, then remove the copy. */
write("/api/contacts/:id/merge", ["admin"], (req) => {
  const keep = found("contacts", req.params.id, "Client");
  const from = found("contacts", req.body.from_id, "Client");
  must(keep.id !== from.id, "Choose two different clients.");
  prepareContactMerge(keep.id, from.id);
  const tables = all(
    "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'",
  )
    .map((t) => t.name)
    .filter((table) => table !== "crm_portal_contact_references");
  for (const table of tables)
    for (const fk of all(`PRAGMA foreign_key_list("${table}")`))
      if (fk.table === "contacts") {
        run(
          `UPDATE OR IGNORE "${table}" SET "${fk.from}"=? WHERE "${fk.from}"=?`,
          keep.id,
          from.id,
        );
        // Rows that would be duplicates (same class, same session…) go.
        run(`DELETE FROM "${table}" WHERE "${fk.from}"=?`, from.id);
      }
  // The copy goes first: its e-mail must be free before the kept card takes it.
  run("DELETE FROM contacts WHERE id=?", from.id);
  const fill = (k) => (keep[k] ? keep[k] : from[k] || "");
  run(
    "UPDATE contacts SET email=?, phone=?, guardian=?, emergency_contact=?, birth_date=?, level=?, consent=?, notes=? WHERE id=?",
    keep.email ||
      (one(
        "SELECT id FROM contacts WHERE email=? AND id<>?",
        from.email,
        from.id,
      )
        ? ""
        : from.email),
    fill("phone"),
    fill("guardian"),
    fill("emergency_contact"),
    fill("birth_date"),
    fill("level"),
    keep.consent || from.consent ? 1 : 0,
    [keep.notes, from.notes && `— ${from.name} : ${from.notes}`]
      .filter(Boolean)
      .join("\n")
      .slice(0, 4000),
    keep.id,
  );
  audit(
    req.user.id,
    keep.id,
    `Duplicate merged into this card: ${from.name} (${from.phone || from.email || "#" + from.id}).`,
    "contact",
  );
  return { ok: true };
});

// Stock ---------------------------------------------------------------------
const stockRoles = ["admin", "admissions", "finance"];
write("/api/stock", stockRoles, (req) => {
  const b = req.body;
  const id = insert("stock_items", {
    name: text(b.name, "Item", 120),
    unit: text(b.unit || "", "Unit", 30, false),
    quantity: integer(b.quantity || 0, "Quantity", 0, 100000),
    min_quantity: integer(b.min_quantity || 0, "Alert below", 0, 100000),
    price: integer(b.price || 0, "Price", 0),
    updated_at: now(),
  });
  audit(req.user.id, null, `Stock item added: ${b.name}.`, "finance");
  return { id };
});
write(
  "/api/stock/:id",
  stockRoles,
  (req) => {
    const x = found("stock_items", req.params.id, "Item");
    const b = req.body;
    const quantity =
      b.delta != null
        ? x.quantity + integer(b.delta, "Change", -100000, 100000)
        : b.quantity != null
          ? integer(b.quantity, "Quantity", 0, 100000)
          : x.quantity;
    must(quantity >= 0, "There is not enough in stock.", 409);
    run(
      "UPDATE stock_items SET name=?, unit=?, quantity=?, min_quantity=?, price=?, updated_at=? WHERE id=?",
      b.name != null ? text(b.name, "Item", 120) : x.name,
      b.unit != null ? text(b.unit, "Unit", 30, false) : x.unit,
      quantity,
      b.min_quantity != null
        ? integer(b.min_quantity, "Alert below", 0, 100000)
        : x.min_quantity,
      b.price != null ? integer(b.price, "Price", 0) : x.price,
      now(),
      x.id,
    );
    if (b.delta != null)
      audit(
        req.user.id,
        null,
        `Stock ${b.delta > 0 ? "+" : ""}${b.delta}: ${x.name} (${quantity} left).`,
        "finance",
      );
    return { ok: true, quantity };
  },
  "patch",
);
/** Sell items to a client: the stock goes down and an amount due is created. */
write("/api/stock/:id/sell", stockRoles, (req) => {
  const x = found("stock_items", req.params.id, "Item");
  const c = contactAccess(req.user, req.body.contact_id);
  const qty = integer(req.body.quantity || 1, "Quantity", 1, 1000);
  must(qty <= x.quantity, "There is not enough in stock.", 409);
  run(
    "UPDATE stock_items SET quantity=quantity-?, updated_at=? WHERE id=?",
    qty,
    now(),
    x.id,
  );
  let chargeId = null;
  if (x.price > 0)
    chargeId = insert("charges", {
      contact_id: c.id,
      enrollment_id: null,
      label: `${x.name}${qty > 1 ? ` × ${qty}` : ""}`,
      amount: x.price * qty,
      discount: 0,
      discount_reason: "",
      currency: one("SELECT currency FROM settings").currency,
      due_date: now().slice(0, 10),
      created_at: now(),
    });
  audit(req.user.id, c.id, `Sold: ${x.name} × ${qty}.`, "finance");
  return { charge_id: chargeId };
});
del("/api/stock/:id", ["admin"], (req) => {
  const x = found("stock_items", req.params.id, "Item");
  drop("DELETE FROM stock_items WHERE id=?", x.id);
  return { ok: true };
});

installPlatform(app, {
  write,
  del,
  allow,
  must,
  text,
  integer,
  date,
  found,
  contactAccess,
  drop,
});
installAi(app, { allow, contactAccess, must, text });
installSmart(app, {
  write,
  del,
  allow,
  must,
  text,
  integer,
  found,
  drop,
  stateFor: (u) => state(u),
});
app.post("/api/predictions/train", (req, res, next) => {
  try {
    allow(req, ["admin"]);
    res.json(transaction(() => trainAll()));
  } catch (e) {
    next(e);
  }
});

app.use("/api", (req, res) =>
  res.status(404).json({ error: "This endpoint does not exist." }),
);
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status || 500;
  if (status === 500) {
    console.error(err);
    try {
      run(
        "INSERT INTO error_log(path, message, created_at) VALUES (?,?,?)",
        String(req.path).slice(0, 200),
        String(err?.message || err).slice(0, 500),
        now(),
      );
      run(
        "DELETE FROM error_log WHERE id NOT IN (SELECT id FROM error_log ORDER BY id DESC LIMIT 200)",
      );
    } catch {
      /* the log must never hide the original error */
    }
  }
  res.status(status).json({
    error:
      status === 500
        ? "The operation could not be saved. Refresh and try again."
        : err.message,
    ...(err.extra || {}),
  });
});
export default app;

if (!isHosted) {
  if (process.argv.includes("--dev")) {
    const { createServer } = await import("vite");
    const vite = await createServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    must(
      existsSync(resolve(root, "dist/index.html")),
      "Run npm run build before npm start.",
      500,
    );
    app.use(express.static(resolve(root, "dist")));
    app.get("/{*splat}", (req, res) =>
      res.sendFile(resolve(root, "dist/index.html")),
    );
  }
  const port = Number(process.env.PORT || 4173);
  const server = app.listen(port, "127.0.0.1", () =>
    console.log(
      `Luminol Academy CRM: http://127.0.0.1:${server.address().port}`,
    ),
  );
  const shutdown = () =>
    server.close(() => {
      db.close();
      process.exit(0);
    });
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}
