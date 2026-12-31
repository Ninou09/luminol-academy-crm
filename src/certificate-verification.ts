export type CertificateView =
  | { kind: "loading" | "unavailable" | "not-found" }
  | {
      kind: "valid";
      student: string;
      program: string;
      cohort: string;
      academy: string;
      code: string;
      level: string;
      date: string;
    };

export function decodeCertificateView(
  value: unknown,
  code: string,
): CertificateView {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return { kind: "unavailable" };
  const r = value as Record<string, unknown>;
  if (r.valid === false) return { kind: "not-found" };
  const date =
    typeof r.completed_at === "string" && r.completed_at
      ? r.completed_at
      : r.issued_at;
  if (
    r.valid !== true ||
    typeof r.code !== "string" ||
    r.code.toUpperCase() !== code.toUpperCase() ||
    typeof r.student !== "string" ||
    !r.student.trim() ||
    typeof r.program !== "string" ||
    !r.program.trim() ||
    typeof r.cohort !== "string" ||
    !r.cohort.trim() ||
    typeof r.academy !== "string" ||
    !r.academy.trim() ||
    typeof date !== "string" ||
    !Number.isFinite(Date.parse(date))
  )
    return { kind: "unavailable" };
  return {
    kind: "valid",
    student: r.student,
    program: r.program,
    cohort: r.cohort,
    academy: r.academy,
    code: r.code,
    level: typeof r.level === "string" ? r.level : "",
    date,
  };
}
