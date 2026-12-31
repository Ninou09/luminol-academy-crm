export type BookingReceipt = {
  ok: true;
  id: number;
  day: string;
  time: string;
  staff: string;
};
export const BOOKING_RETRY_WINDOW_MS = 50 * 60 * 1000;
export const BOOKING_UNCERTAIN =
  "We could not confirm your booking request. Retry the same request here, or contact the academy before sending another one.";
export const BOOKING_EXPIRED =
  "We could not confirm your booking request. Please contact the academy before making another request.";
export const SLOTS_UNAVAILABLE =
  "Could not load available times. Please try again.";
export const BOOKING_UNAVAILABLE =
  "The original booking is no longer available. Please contact the academy.";
export const BOOKING_KEY_CONFLICT =
  "We could not verify this booking request. Please contact the academy.";
export const SLOT_TAKEN =
  "This time was just taken. Please choose another one.";
export type BookingDay = {
  day: string;
  slots: { time: string; staff: number[] }[];
};
const positiveId = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v > 0;
const validDay = (v: unknown): v is string =>
  typeof v === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  Number.isFinite(Date.parse(v + "T00:00:00Z")) &&
  new Date(v + "T00:00:00Z").toISOString().slice(0, 10) === v;
const validTime = (v: unknown): v is string =>
  typeof v === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v);
const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);
export function bookingReceipt(
  value: unknown,
  day: string,
  time: string,
): BookingReceipt | null {
  if (
    !record(value) ||
    value.ok !== true ||
    !positiveId(value.id) ||
    !validDay(value.day) ||
    !validTime(value.time) ||
    value.day !== day ||
    value.time !== time ||
    typeof value.staff !== "string" ||
    !value.staff.trim()
  )
    return null;
  return {
    ok: true,
    id: value.id,
    day: value.day,
    time: value.time,
    staff: value.staff,
  };
}
export function bookingDays(value: unknown): BookingDay[] | null {
  if (!record(value) || !Array.isArray(value.days)) return null;
  const days: BookingDay[] = [];
  const dates = new Set<string>();
  for (const d of value.days) {
    if (
      !record(d) ||
      !validDay(d.day) ||
      dates.has(d.day) ||
      !Array.isArray(d.slots)
    )
      return null;
    dates.add(d.day);
    const slots: BookingDay["slots"] = [];
    const times = new Set<string>();
    for (const s of d.slots) {
      if (
        !record(s) ||
        !validTime(s.time) ||
        times.has(s.time) ||
        !Array.isArray(s.staff) ||
        !s.staff.length ||
        !s.staff.every(positiveId)
      )
        return null;
      times.add(s.time);
      slots.push({ time: s.time, staff: s.staff });
    }
    days.push({ day: d.day, slots });
  }
  return days;
}
