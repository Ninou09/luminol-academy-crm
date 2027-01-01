/** Only ordinary HTTPS meeting links, without userinfo or hidden characters. */
export function safeMeetingUrl(value) {
  if (
    typeof value !== "string" ||
    value.length > 300 ||
    !value.startsWith("https://") ||
    /[\p{White_Space}\p{Cc}\p{Cf}\\]/u.test(value)
  )
    return null;
  const authority = /^https:\/\/([^/?#]+)/.exec(value)?.[1];
  if (!authority || authority.includes("@")) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" &&
      url.hostname &&
      !url.username &&
      !url.password
      ? value
      : null;
  } catch {
    return null;
  }
}

/** RFC 5545 TEXT values: normalize all newline forms before escaping. */
export function escapeCalendarText(value) {
  return String(value ?? "")
    .replace(/[\x00-\x09\x0b\x0c\x0e-\x1f\x7f]/g, " ")
    .replace(/[\\;,]/g, "\\$&")
    .replace(/\r\n|\r|\n/g, "\\n");
}

/** RFC 5545 folds physical lines at 75 UTF-8 octets without splitting code points. */
export function calendarDocument(lines) {
  const folded = [];
  for (const original of lines) {
    let line = "",
      size = 0;
    for (const character of original) {
      const bytes = Buffer.byteLength(character, "utf8");
      if (size + bytes > 75) {
        folded.push(line);
        line = " ";
        size = 1;
      }
      line += character;
      size += bytes;
    }
    folded.push(line);
  }
  return folded.join("\r\n") + "\r\n";
}
