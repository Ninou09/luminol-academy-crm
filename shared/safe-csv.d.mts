export function quoteCsvCell(value: unknown): string;
export function serializeCsv(
  rows: readonly (readonly unknown[])[],
  delimiter?: "," | ";",
): string;
