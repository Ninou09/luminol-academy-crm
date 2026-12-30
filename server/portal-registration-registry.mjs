import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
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
// Configuration readiness only. Never return credentials, failure details or
// claim that the website sender is enabled, connected, or has delivered data.
function registrationIntakeConfigured(
  token = process.env.PORTAL_REGISTRATION_TOKEN || "",
) {
  return Boolean(
    activeOwner() &&
    credentialPattern.test(token) &&
    ![
      process.env.N8N_INTAKE_TOKEN,
      process.env.PORTAL_ENQUIRY_STATUS_TOKEN,
      process.env.CRON_SECRET,
    ].includes(token),
  );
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

const contactReferencePattern = /^crm-contact-[a-f0-9]{32}$/;
const exactBody = (body, keys) =>
  body &&
  typeof body === "object" &&
  !Array.isArray(body) &&
  Object.keys(body).length === keys.length &&
  keys.every((key) => Object.hasOwn(body, key));
const validContactId = (id) => Number.isSafeInteger(id) && id > 0;
function reviewedRegistration(id) {
  requireValue(learnerIdPattern.test(id), "Invalid learner reference.");
  const row = one(
    "SELECT learner_id,reviewed_at,deleted_at FROM portal_student_registrations WHERE learner_id=?",
    id,
  );
  requireValue(row && !row.deleted_at, "Registration not found.", 404);
  requireValue(
    row.reviewed_at,
    "Review the registration before associating a contact.",
    409,
  );
  return row;
}
function associationFor(learnerId) {
  return one(
    `SELECT a.contact_reference,r.contact_id,a.associated_at,a.associated_by
    FROM portal_student_contact_associations a JOIN crm_portal_contact_references r ON r.contact_reference=a.contact_reference
    WHERE a.learner_id=?`,
    learnerId,
  );
}
function contactIsAssociated(id) {
  return !!one(
    "SELECT 1 FROM crm_portal_contact_references r JOIN portal_student_contact_associations a ON a.contact_reference=r.contact_reference WHERE r.contact_id=?",
    id,
  );
}
export function protectAssociatedContactDelete(actor, id) {
  requireValue(
    !contactIsAssociated(id) || isRegistryOwner(actor),
    "Only the verified workspace owner can remove this contact.",
    403,
  );
}
export function prepareContactMerge(keep, from) {
  requireValue(
    !contactIsAssociated(keep) && !contactIsAssociated(from),
    "These contacts cannot be merged safely.",
    409,
  );
  // Invalidate any prepared (unassociated) identity after the merge; a stale
  // confirmation must not attach to the newly merged card.
  run(
    "UPDATE crm_portal_contact_references SET contact_id=NULL WHERE contact_id IN (?,?)",
    keep,
    from,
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
        registrationIntakeConfigured(token),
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
export function installOwnerRegistrationRoutes(
  app,
  { canFinance = () => false } = {},
) {
  // Read-only routing handoff. Re-check the current immutable association and
  // the existing finance permission; never infer identity from a name or row ID.
  app.get(
    "/api/owner/student-registrations/:learnerId/payment-review",
    (req, res, next) => {
      try {
        requireValue(
          isRegistryOwner(req.user) && canFinance(req.user),
          "Only the verified workspace owner with finance access can review these records.",
          403,
        );
        requireValue(
          typeof req.params.learnerId === "string" &&
            req.params.learnerId.length === 25 &&
            learnerIdPattern.test(req.params.learnerId) &&
            Object.keys(req.query).length === 0,
          "Invalid learner reference.",
        );
        res.set("Cache-Control", "no-store");
        const selection = one(
          `SELECT p.learner_id,a.contact_reference,c.id AS contact_id,c.created_at AS contact_created_at
           FROM portal_student_registrations p
           JOIN portal_student_contact_associations a ON a.learner_id=p.learner_id
           JOIN crm_portal_contact_references r ON r.contact_reference=a.contact_reference
           JOIN contacts c ON c.id=r.contact_id AND c.created_at=r.contact_created_at
           WHERE p.learner_id=? AND p.reviewed_at IS NOT NULL AND p.deleted_at IS NULL`,
          req.params.learnerId,
        );
        requireValue(selection, "Current associated contact unavailable.", 404);
        res.json({ selection });
      } catch (error) {
        next(error);
      }
    },
  );
  app.get("/api/owner/student-registrations", (req, res, next) => {
    try {
      requireValue(
        isRegistryOwner(req.user),
        "Only the verified workspace owner can view registrations.",
        403,
      );
      // Exact opaque-reference lookup, never a partial/name/email search.
      // Keep the existing default pending-first bounded list and global count.
      const keys = Object.keys(req.query);
      const lookup = req.query.learner_id;
      requireValue(
        keys.length === 0 ||
          (keys.length === 1 &&
            keys[0] === "learner_id" &&
            typeof lookup === "string" &&
            lookup.length === 25 &&
            learnerIdPattern.test(lookup)),
        "Invalid learner reference filter.",
      );
      res.set("Cache-Control", "no-store");
      const records =
        keys.length === 0
          ? all(
              "SELECT learner_id,registered_at,reviewed_at FROM portal_student_registrations WHERE deleted_at IS NULL ORDER BY reviewed_at IS NOT NULL, registered_at DESC, learner_id LIMIT 100",
            )
          : all(
              "SELECT learner_id,registered_at,reviewed_at FROM portal_student_registrations WHERE deleted_at IS NULL AND learner_id=?",
              lookup,
            );
      // Global received-record lifecycle counts, independent of the bounded
      // list or exact lookup. Association remains distinct from Portal access.
      const { pending, ...registration_counts } = one(
        `SELECT COUNT(*) AS received,
          COUNT(CASE WHEN r.reviewed_at IS NULL THEN 1 END) AS pending,
          COUNT(CASE WHEN r.reviewed_at IS NOT NULL AND a.learner_id IS NULL THEN 1 END) AS reviewed_unassociated,
          COUNT(CASE WHEN a.learner_id IS NOT NULL AND c.contact_id IS NOT NULL THEN 1 END) AS associated,
          COUNT(CASE WHEN a.learner_id IS NOT NULL AND c.contact_id IS NULL THEN 1 END) AS association_removed
         FROM portal_student_registrations r
         LEFT JOIN portal_student_contact_associations a ON a.learner_id=r.learner_id
         LEFT JOIN crm_portal_contact_references c ON c.contact_reference=a.contact_reference
         WHERE r.deleted_at IS NULL`,
      );
      res.json({
        pending,
        registration_counts,
        intake_configured: registrationIntakeConfigured(),
        records: records.map((record) => {
          const association = associationFor(record.learner_id);
          return association ? { ...record, association } : record;
        }),
      });
    } catch (error) {
      next(error);
    }
  });
  app.post(
    "/api/owner/student-registrations/:learnerId/prepare-association",
    (req, res, next) => {
      try {
        requireValue(
          isRegistryOwner(req.user),
          "Only the verified workspace owner can prepare associations.",
          403,
        );
        requireValue(
          exactBody(req.body, ["contact_id", "contact_created_at"]) &&
            validContactId(req.body.contact_id) &&
            typeof req.body.contact_created_at === "string" &&
            req.body.contact_created_at.length <= 64,
          "Invalid contact selection.",
        );
        const selection = transaction(() => {
          const learner = reviewedRegistration(req.params.learnerId);
          requireValue(
            !associationFor(learner.learner_id),
            "This registration is already associated.",
            409,
          );
          const contact = one(
            "SELECT id,created_at FROM contacts WHERE id=?",
            req.body.contact_id,
          );
          requireValue(
            contact && contact.created_at === req.body.contact_created_at,
            "The selected contact changed or no longer exists. Select it again.",
            409,
          );
          // A restored record with the same original ID and creation instant
          // cannot silently acquire a second association after deletion.
          requireValue(
            !one(
              "SELECT 1 FROM crm_portal_contact_references r JOIN portal_student_contact_associations a ON a.contact_reference=r.contact_reference WHERE r.contact_id IS NULL AND r.original_contact_id=? AND r.contact_created_at=?",
              contact.id,
              contact.created_at,
            ),
            "This restored contact has a retired association and requires owner reconciliation.",
            409,
          );
          let identity = one(
            "SELECT contact_reference,contact_id,contact_created_at FROM crm_portal_contact_references WHERE contact_id=?",
            contact.id,
          );
          if (!identity) {
            const ref = "crm-contact-" + randomBytes(16).toString("hex");
            run(
              "INSERT INTO crm_portal_contact_references(contact_reference,contact_id,original_contact_id,contact_created_at,created_at,created_by) VALUES (?,?,?,?,?,?)",
              ref,
              contact.id,
              contact.id,
              contact.created_at,
              now(),
              req.user.id,
            );
            identity = one(
              "SELECT contact_reference,contact_id,contact_created_at FROM crm_portal_contact_references WHERE contact_reference=?",
              ref,
            );
          }
          requireValue(
            !one(
              "SELECT 1 FROM portal_student_contact_associations WHERE contact_reference=?",
              identity.contact_reference,
            ),
            "The selected contact is already associated.",
            409,
          );
          return { learner_id: learner.learner_id, ...identity };
        });
        res.json({ selection });
      } catch (error) {
        next(error);
      }
    },
  );
  app.post(
    "/api/owner/student-registrations/:learnerId/associate",
    (req, res, next) => {
      try {
        requireValue(
          isRegistryOwner(req.user),
          "Only the verified workspace owner can associate registrations.",
          403,
        );
        requireValue(
          exactBody(req.body, ["contact_reference", "contact_id", "confirm"]) &&
            typeof req.body.contact_reference === "string" &&
            contactReferencePattern.test(req.body.contact_reference) &&
            validContactId(req.body.contact_id) &&
            req.body.confirm === true,
          "Explicit contact confirmation is required.",
        );
        const association = transaction(() => {
          const learner = reviewedRegistration(req.params.learnerId);
          const current = associationFor(learner.learner_id);
          if (current) {
            requireValue(
              current.contact_reference === req.body.contact_reference &&
                current.contact_id === req.body.contact_id,
              "This registration has an immutable association.",
              409,
            );
            return current;
          }
          const identity = one(
            "SELECT r.contact_reference,r.contact_id FROM crm_portal_contact_references r JOIN contacts c ON c.id=r.contact_id AND c.created_at=r.contact_created_at WHERE r.contact_reference=? AND r.contact_id=?",
            req.body.contact_reference,
            req.body.contact_id,
          );
          requireValue(
            identity,
            "The selected contact reference is no longer valid. Select it again.",
            409,
          );
          requireValue(
            !one(
              "SELECT 1 FROM portal_student_contact_associations WHERE contact_reference=?",
              identity.contact_reference,
            ),
            "The selected contact is already associated.",
            409,
          );
          run(
            "INSERT INTO portal_student_contact_associations(learner_id,contact_reference,associated_at,associated_by) VALUES (?,?,?,?)",
            learner.learner_id,
            identity.contact_reference,
            now(),
            req.user.id,
          );
          return associationFor(learner.learner_id);
        });
        res.json({ association });
      } catch (error) {
        next(error);
      }
    },
  );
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
