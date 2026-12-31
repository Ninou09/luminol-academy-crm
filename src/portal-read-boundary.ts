type RecordValue = Record<string, unknown>;
const record = (value: unknown): value is RecordValue =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const string = (value: unknown): value is string => typeof value === "string";
const optionalText = (value: unknown) => value == null || string(value);
const nonempty = (value: unknown) => string(value) && value.trim().length > 0;
const number = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value);
const integer = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const id = (value: unknown) => integer(value) && Number(value) > 0;
const date = (value: unknown) =>
  string(value) && Number.isFinite(Date.parse(value));
const all = (value: unknown, predicate: (row: RecordValue) => boolean) =>
  Array.isArray(value) && value.every((row) => record(row) && predicate(row));

/** Keep the existing server contract: a malformed private snapshot is not an
 * empty account. Never render partial or structurally unverified fields. */
export function hasPortalSnapshot(value: unknown): boolean {
  if (
    !record(value) ||
    !nonempty(value.name) ||
    !nonempty(value.academy) ||
    !optionalText(value.level) ||
    typeof value.payOnline !== "boolean"
  )
    return false;
  return (
    all(
      value.appointments,
      (a) =>
        id(a.id) &&
        nonempty(a.title) &&
        date(a.starts_at) &&
        optionalText(a.staff) &&
        optionalText(a.location) &&
        optionalText(a.meeting_url) &&
        (a.status === "Scheduled" || a.status === "Pending"),
    ) &&
    all(
      value.groups,
      (g) =>
        id(g.id) &&
        nonempty(g.cohort) &&
        nonempty(g.program) &&
        all(
          g.sessions,
          (s) => nonempty(s.title) && date(s.starts_at) && optionalText(s.room),
        ) &&
        all(g.materials, (m) => nonempty(m.title) && string(m.url)) &&
        (g.attendance == null ||
          (record(g.attendance) &&
            ["present", "late", "absent", "excused"].every(
              (key) =>
                g.attendance &&
                record(g.attendance) &&
                (g.attendance[key] == null || integer(g.attendance[key])),
            ))),
    ) &&
    all(
      value.packages,
      (p) => nonempty(p.title) && integer(p.sessions_total) && integer(p.used),
    ) &&
    all(
      value.grades,
      (g) =>
        nonempty(g.title) &&
        nonempty(g.cohort) &&
        number(g.score) &&
        number(g.max_score) &&
        date(g.taken_on),
    ) &&
    all(
      value.certificates,
      (c) =>
        nonempty(c.program) &&
        nonempty(c.cohort) &&
        string(c.code) &&
        /^[A-Za-z0-9-]{1,64}$/.test(c.code) &&
        optionalText(c.level),
    ) &&
    all(
      value.charges,
      (c) =>
        id(c.id) &&
        nonempty(c.label) &&
        integer(c.balance) &&
        string(c.currency) &&
        /^[A-Z]{3}$/.test(c.currency) &&
        date(c.due_date),
    )
  );
}

/** Existing meeting links are HTTPS; existing lesson materials allow HTTP or
 * HTTPS. Do not turn malformed values into executable/navigation URLs. */
export function portalSafeLink(
  value: unknown,
  httpsOnly = false,
): string | null {
  if (!string(value) || !value) return null;
  try {
    const url = new URL(value);
    if (
      (url.protocol === "https:" || (!httpsOnly && url.protocol === "http:")) &&
      url.hostname &&
      !url.username &&
      !url.password
    )
      return url.href;
  } catch {
    // Invalid absolute URL is not a link.
  }
  return null;
}
