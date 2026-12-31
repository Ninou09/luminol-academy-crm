import { one } from "./db.mjs";

export const INTAKE_UNAVAILABLE =
  "This questionnaire link is no longer available. Ask the academy for a new one.";
export const INTAKE_NO_ASSIGNMENT =
  "Schedule a future consultation with an active assigned specialist first.";

const INTAKE_LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;

const eligible = `
  FROM appointments a JOIN users u ON u.id=a.staff_id
  WHERE a.kind IN ('Consultation','Psychology consultation')
    AND a.status IN ('Scheduled','Pending') AND a.starts_at>?
    AND u.active=1`;

export function upcomingIntakeAssignment(contactId, time) {
  return one(
    `SELECT a.id, a.staff_id ${eligible}
     AND a.contact_id=? ORDER BY a.starts_at, a.id LIMIT 1`,
    time,
    contactId,
  );
}

export function requireIntakeAssignment(link, time) {
  const age = Date.parse(time) - Date.parse(link.created_at);
  if (
    !Number.isFinite(age) ||
    age < 0 ||
    age >= INTAKE_LIFETIME_MS ||
    !link.appointment_id ||
    !link.staff_id ||
    link.original_contact_id !== link.contact_id ||
    !one(
      `SELECT a.id ${eligible}
       AND a.id=? AND a.staff_id=? AND a.contact_id=?`,
      time,
      link.appointment_id,
      link.staff_id,
      link.contact_id,
    )
  )
    throw Object.assign(new Error(INTAKE_UNAVAILABLE), { status: 409 });
}
