import { serializeCsv } from "../shared/safe-csv.mjs";

export function downloadCsv(
  rows: readonly (readonly unknown[])[],
  filename: string,
  delimiter: "," | ";" = ",",
) {
  const url = URL.createObjectURL(
    new Blob([serializeCsv(rows, delimiter)], {
      type: "text/csv;charset=utf-8",
    }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.hidden = true;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
    // Give mobile browsers a chance to start the download before revocation.
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
}
