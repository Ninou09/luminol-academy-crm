import { all } from "./db.mjs";

// A student's course enrollment is not an appointment assignment.
export function canAccessAppointment(user, appointment) {
  return user.role !== "instructor" || appointment.staff_id === user.id;
}

export function scopedAppointmentSnapshot(user, remindersSince, scope = {}) {
  const instructor = user.role === "instructor";
  const appointments = all(
    "SELECT * FROM appointments ORDER BY starts_at",
  ).filter((a) => canAccessAppointment(user, a));
  const assigned = new Map(appointments.map((a) => [a.id, a.contact_id]));
  const waitlists = new Map(
    (scope.waitlists || []).map((w) => [w.id, w.contact_id]),
  );
  const charges = new Map(
    (scope.charges || []).map((ch) => [ch.id, ch.contact_id]),
  );
  return {
    appointments,
    sessionNotes: all(
      "SELECT * FROM session_notes WHERE user_id=?",
      user.id,
    ).filter((n) => !instructor || assigned.has(n.appointment_id)),
    reminders: all(
      "SELECT * FROM reminders WHERE sent_at >= ? ORDER BY id DESC",
      remindersSince,
    ).filter((r) => {
      if (!instructor) return true;
      const byKind =
        r.kind === "appointment"
          ? assigned
          : r.kind === "waitlist"
            ? waitlists
            : r.kind === "payment"
              ? charges
              : null;
      return (
        !!byKind &&
        byKind.has(r.ref_id) &&
        byKind.get(r.ref_id) === r.contact_id
      );
    }),
  };
}
