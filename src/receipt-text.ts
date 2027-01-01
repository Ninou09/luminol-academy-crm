/** Extract suggestions only from explicitly labelled local receipt text. */
const normalize = (value: string) =>
  value
    .replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x660))
    .replace(/[۰-۹]/g, (digit) => String(digit.charCodeAt(0) - 0x6f0))
    .replace(/٫/g, ".")
    .replace(/[٬\u00a0\u202f]/g, " ");

function amountValue(raw: string): number | null {
  let value = raw.trim();
  if (/^\d{1,3}(?:[ .,]\d{3})+(?:[.,]\d{1,2})?$/.test(value)) {
    const decimal = value.match(/[.,](\d{1,2})$/);
    const whole = decimal ? value.slice(0, -decimal[0].length) : value;
    const groups = whole.match(/[ .,]/g) || [];
    if (new Set(groups).size > 1 || (decimal && groups[0] === decimal[0][0]))
      return null;
    value = whole.replace(/[ .,]/g, "") + (decimal ? "." + decimal[1] : "");
  } else if (/^\d+(?:[.,]\d{1,2})?$/.test(value)) {
    value = value.replace(",", ".");
  } else {
    return null;
  }
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0 && amount < 10_000_000
    ? amount
    : null;
}

function unique<T>(values: T[]): T | null {
  const choices = [...new Set(values)];
  return choices.length === 1 ? choices[0] : null;
}

export function parseReceipt(text: string) {
  const lines = normalize(text.slice(0, 4000)).split(/\r?\n/);
  const amounts: number[] = [];
  const dates: string[] = [];
  const references: string[] = [];
  let ambiguousAmount = false;
  for (const line of lines) {
    const label = line.match(
      /^(?:montant|total|somme|amount|المبلغ|المجموع)\s*[:=]?\s*(\d[\d .,]*?)\s*(?:DZD|DA|د\.?\s?ج\.?)?\s*$/i,
    );
    if (label) {
      const parsed = amountValue(label[1]);
      if (parsed === null) ambiguousAmount = true;
      else amounts.push(parsed);
    }
    const candidate = line.match(
      /^(?:date|التاريخ)\s*[:=]?\s*(\d{4}-\d{2}-\d{2}|\d{2}[/.-]\d{2}[/.-]\d{4})\s*$/i,
    );
    if (candidate) {
      const parts = candidate[1].split(/[/.-]/);
      const iso =
        parts[0].length === 4 ? parts.join("-") : parts.reverse().join("-");
      const date = new Date(iso + "T00:00:00.000Z");
      if (
        !Number.isNaN(date.valueOf()) &&
        date.toISOString().slice(0, 10) === iso
      )
        dates.push(iso);
    }
    const ref = line.match(
      /^(?:r[ée]f(?:[ée]rence)?|transaction|المرجع)\s*[:#]?\s*([A-Z0-9-]{5,64})\s*$/i,
    );
    if (ref) references.push(ref[1]);
  }
  return {
    amount: ambiguousAmount ? null : unique(amounts),
    date: unique(dates),
    reference: unique(references),
  };
}
