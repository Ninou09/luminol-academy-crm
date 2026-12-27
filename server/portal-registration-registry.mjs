import { createHash, timingSafeEqual } from "node:crypto";
import { all, one, run, now, transaction } from "./db.mjs";

function requireValue(ok, message, status = 400) {
  if (!ok) throw Object.assign(new Error(message), { status });
}
const digest = (value) => createHash("sha256").update(value).digest();
const learnerIdPattern = /^c[a-z0-9]{24}$/;
const scope = "ACCOUNT_ADMINISTRATION_ONLY";
const credentialPattern = /^[!-~]{32,256}$/;
const bindings = () =>
  one("SELECT user_id FROM portal_registry_owner WHERE singleton=1");
const configuredOwner = () => {
  const value = process.env.CRM_OWNER_USER_ID || "";
  return /^[1-9][0-9]{0,15}$/.test(value) && Number.isSafeInteger(Number(value))
    ? Number(value)
    : null;
};
function activeOwner() {
  const id = configuredOwner();
  return id &&
    bindings()?.user_id === id &&
    one("SELECT id FROM users WHERE id=? AND role='admin' AND active=1", id)
    ? id
    : null;
}
export function isRegistryOwner(user) {
  return !!user && user.role === "admin" && user.id === activeOwner();
}
export function protectRegistryOwner(actor, targetId) {
  requireValue(
    bindings()?.user_id !== targetId || isRegistryOwner(actor),
    "Only the verified workspace owner can manage this account.",
    403,
  );
}
export function protectRegistryOwnerRole(targetId, role) {
  requireValue(
    bindings()?.user_id !== targetId || role === "admin",
    "The workspace owner cannot be demoted.",
    403,
  );
}
export function protectRegistryBackupOrReset(actor) {
  requireValue(
    !bindings() || isRegistryOwner(actor),
    "Only the verified workspace owner can export or reset this workspace.",
    403,
  );
}

function registrationStatus(row) {
  return row.deleted_at ? "DELETED" : row.reviewed_at ? "REVIEWED" : "NEW";
}
function validateEvent(body) {
  requireValue(
    body &&
      typeof body === "object" &&
      !Array.isArray(body) &&
      Object.keys(body).length === 6 &&
      Buffer.byteLength(JSON.stringify(body)) <= 1024 &&
      body.contract_version === 1 &&
      body.scope === scope &&
      typeof body.learner_id === "string" &&
      learnerIdPattern.test(body.learner_id) &&
      ["VERIFIED_STUDENT_REGISTERED", "VERIFIED_STUDENT_DELETED"].includes(
        body.event,
      ) &&
      typeof body.verified_at === "string" &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(body.verified_at) &&
      Number.isFinite(Date.parse(body.verified_at)) &&
      new Date(body.verified_at).toISOString() === body.verified_at,
    "Invalid registration event.",
  );
  const deletion = body.event === "VERIFIED_STUDENT_DELETED";
  requireValue(
    body.external_id ===
      `website:registration${deletion ? "-deleted" : ""}:${body.learner_id}`,
    "Invalid registration identifier.",
  );
  return { deletion, learnerId: body.learner_id, at: body.verified_at };
}

// Server-only account administration boundary; no staff cookie, lookup by
// email, contact creation, or role elevation. The distinct credential is unset
// by default and the immutable owner binding must exist before intake works.
export function installPortalRegistrations(app) {
  app.post("/api/integrations/portal/registrations", (req, res, next) => {
    try {
      res.set("Cache-Control", "no-store");
      const token = process.env.PORTAL_REGISTRATION_TOKEN || "";
      requireValue(
        activeOwner() &&
          credentialPattern.test(token) &&
          ![
            process.env.N8N_INTAKE_TOKEN,
            process.env.PORTAL_ENQUIRY_STATUS_TOKEN,
            process.env.CRON_SECRET,
          ].includes(token),
        "Registration integration unavailable.",
        503,
      );
      const header = req.headers.authorization || "";
      requireValue(
        typeof header === "string" &&
          /^Bearer [!-~]{32,256}$/.test(header) &&
          timingSafeEqual(digest(header.slice(7)), digest(token)),
        "Invalid integration credential.",
        401,
      );
      const { deletion, learnerId, at } = validateEvent(req.body);
      const result = transaction(() => {
        const row = one(
          "SELECT * FROM portal_student_registrations WHERE learner_id=?",
          learnerId,
        );
        const field = deletion ? "deleted_at" : "registered_at";
        if (row?.[field]) {
          requireValue(
            row[field] === at,
            "Conflicting registration event.",
            409,
          );
          return { row, replayed: true };
        }
        if (row)
          run(
            deletion
              ? "UPDATE portal_student_registrations SET deleted_at=?, reviewed_at=NULL, reviewed_by=NULL WHERE learner_id=?"
              : "UPDATE portal_student_registrations SET registered_at=? WHERE learner_id=?",
            at,
            learnerId,
          );
        else
          run(
            `INSERT INTO portal_student_registrations(learner_id,${field}) VALUES (?,?)`,
            learnerId,
            at,
          );
        return {
          row: one(
            "SELECT * FROM portal_student_registrations WHERE learner_id=?",
            learnerId,
          ),
          replayed: false,
        };
      });
      res.json({
        contract_version: 1,
        external_id: req.body.external_id,
        learner_id: learnerId,
        status: registrationStatus(result.row),
        replayed: result.replayed,
      });
    } catch (error) {
      next(error);
    }
  });
}

// Install behind the ordinary CRM session middleware, then enforce the separate
// owner permission again on every read and write. No pumpEvents() or outbound mail.
export function installOwnerRegistrationRoutes(app) {
  app.get("/api/owner/student-registrations", (req, res, next) => {
    try {
      requireValue(
        isRegistryOwner(req.user),
        "Only the verified workspace owner can view registrations.",
        403,
      );
      const records = all(
        "SELECT learner_id,registered_at,reviewed_at FROM portal_student_registrations WHERE deleted_at IS NULL ORDER BY reviewed_at IS NOT NULL, registered_at DESC, learner_id LIMIT 100",
      );
      const pending = one(
        "SELECT COUNT(*) n FROM portal_student_registrations WHERE deleted_at IS NULL AND reviewed_at IS NULL",
      ).n;
      res.json({ pending, records });
    } catch (error) {
      next(error);
    }
  });
  app.post(
    "/api/owner/student-registrations/:learnerId/review",
    (req, res, next) => {
      try {
        requireValue(
          isRegistryOwner(req.user),
          "Only the verified workspace owner can review registrations.",
          403,
        );
        requireValue(
          learnerIdPattern.test(req.params.learnerId) &&
            req.body &&
            typeof req.body === "object" &&
            !Array.isArray(req.body) &&
            Object.keys(req.body).length === 0,
          "Invalid review request.",
        );
        const record = transaction(() => {
          const row = one(
            "SELECT learner_id,registered_at,reviewed_at,deleted_at FROM portal_student_registrations WHERE learner_id=?",
            req.params.learnerId,
          );
          requireValue(row && !row.deleted_at, "Registration not found.", 404);
          if (!row.reviewed_at)
            run(
              "UPDATE portal_student_registrations SET reviewed_at=?,reviewed_by=? WHERE learner_id=?",
              now(),
              req.user.id,
              row.learner_id,
            );
          return one(
            "SELECT learner_id,registered_at,reviewed_at FROM portal_student_registrations WHERE learner_id=?",
            row.learner_id,
          );
        });
        res.json({ record });
      } catch (error) {
        next(error);
      }
    },
  );
}
