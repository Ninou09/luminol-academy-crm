const integrationKeys = [
  "blob",
  "cron",
  "whatsapp",
  "mail",
  "chargily",
  "ai",
  "push",
] as const;
type IntegrationKey = (typeof integrationKeys)[number];
export type SystemStatus = {
  time: string;
  hosted: boolean;
  databaseBytes: number;
  lastBackup: string;
  lastFlowRun: string;
  integrationCheck: "configuration-only";
  integrations: Record<IntegrationKey, boolean>;
  counts: Record<string, number>;
  migrations: unknown[];
  errors: { id: number; created_at: string; reference: string | null }[];
  inquiryReviewQueue?: Record<string, unknown>;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const validTime = (value: unknown) =>
  typeof value === "string" && Number.isFinite(Date.parse(value));
const optionalTime = (value: unknown) => value === "" || validTime(value);
const validCount = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
const validReference = (value: unknown) =>
  value === null ||
  (typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      value,
    ));

// A gateway or older backend can succeed at the HTTP layer without providing
// a usable status snapshot. Never show green or crash on an incomplete payload.
export function validSystemStatus(value: unknown): value is SystemStatus {
  if (!isRecord(value) || !isRecord(value.integrations)) return false;
  const integrations = value.integrations;
  return (
    value.integrationCheck === "configuration-only" &&
    validTime(value.time) &&
    typeof value.hosted === "boolean" &&
    validCount(value.databaseBytes) &&
    optionalTime(value.lastBackup) &&
    optionalTime(value.lastFlowRun) &&
    integrationKeys.every((key) => typeof integrations[key] === "boolean") &&
    isRecord(value.counts) &&
    Object.values(value.counts).every(validCount) &&
    Array.isArray(value.migrations) &&
    Array.isArray(value.errors) &&
    value.errors.every(
      (row: unknown) =>
        isRecord(row) &&
        validCount(row.id) &&
        validTime(row.created_at) &&
        validReference(row.reference),
    ) &&
    (value.inquiryReviewQueue === undefined ||
      isRecord(value.inquiryReviewQueue))
  );
}

export function integrationStatusLabel(configured: boolean, local = false) {
  return local
    ? "Not applicable (local database)"
    : configured
      ? "configured, not verified"
      : "not set up";
}

const countLabels: Record<string, string> = {
  contacts: "Clients",
  opportunities: "Opportunities",
  appointments: "Appointments",
  payments: "Payments",
  messages: "Messages",
  tasks: "Tasks",
  documents: "Documents",
  users: "Staff",
};

export function statusCountLabel(key: string) {
  return Object.hasOwn(countLabels, key) ? countLabels[key] : null;
}
