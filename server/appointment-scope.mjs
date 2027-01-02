import { all } from "./db.mjs";
import { canUseClinicalRecord } from "../shared/clinical-record-policy.mjs";

// A student's course enrollment is not an appointment assignment.
export function canAccessAppointment(user, appointment) {
  return user.role !== "instructor" || appointment.staff_id === user.id;
}

export function scopedAppointmentSnapshot(user, remindersSince) {
  const instructor = user.role === "instructor";
  const appointments = all(
    "SELECT * FROM appointments ORDER BY starts_at",
  ).filter((a) => canAccessAppointment(user, a));
  const assigned = new Map(appointments.map((a) => [a.id, a.contact_id]));
  return {
    appointments,
    sessionNotes: canUseClinicalRecord(user.role)
      ? all("SELECT * FROM session_notes WHERE user_id=?", user.id).filter(
          (n) => !instructor || assigned.has(n.appointment_id),
        )
      : [],
    reminders: all(
      "SELECT * FROM reminders WHERE sent_at >= ? ORDER BY id DESC",
      remindersSince,
    ).filter((r) =>
      !instructor || r.kind !== "appointment" ||
      (assigned.has(r.ref_id) && assigned.get(r.ref_id) === r.contact_id),
    ),
  };
}
