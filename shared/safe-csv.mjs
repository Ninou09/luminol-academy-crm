// Spreadsheet CSV exports are a text boundary, not a way to persist encoded
// data. Preserve actual finite numeric values, and neutralize formula-like
// *text* before quoting the field. NFKC is for detection only, not for modifying
// the displayed Arabic, French, or English value.
export function quoteCsvCell(value) {
  const text = String(value ?? "");
  const typedNumber = typeof value === "number" && Number.isFinite(value);
  const normalizedStart = text
    .normalize("NFKC")
    .replace(/^[\p{White_Space}\p{Cf}]+/u, "");
  const riskyText =
    !typedNumber &&
    (/^[=+@-]/.test(normalizedStart) ||
      /^[\p{White_Space}\p{Cf}]*[\p{Cc}]/u.test(text));
  const safe = riskyText ? "'" + text : text;
  return `"${safe.replaceAll('"', '""')}"`;
}

// Comma and semicolon are the application's two existing CSV dialects.
// A UTF-8 BOM and CRLF preserve Excel/local-language interoperability.
export function serializeCsv(rows, delimiter = ",") {
  if (delimiter !== "," && delimiter !== ";")
    throw new TypeError("Unsupported CSV delimiter");
  return (
    "\uFEFF" +
    rows.map((row) => row.map(quoteCsvCell).join(delimiter)).join("\r\n")
  );
}
