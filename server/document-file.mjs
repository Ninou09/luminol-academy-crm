// A bounded file-type consistency check, not an antivirus or a PDF parser.
// This rejects obvious mismatches and safe-names downloads, while retaining
// legitimate historical bytes for authorized staff as opaque attachments.
const extensions = new Map([
  ["application/pdf", [".pdf"]],
  ["image/png", [".png"]],
  ["image/jpeg", [".jpg", ".jpeg"]],
  ["text/plain", [".txt"]],
]);
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const pngEnd = Buffer.from([0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130]);
const unsafeName = /[\u0000-\u001f\u007f/\\<>:"|?*\u202a-\u202e\u2066-\u2069]/u;

export function validDocumentName(name, mime) {
  return (
    typeof name === "string" &&
    name.isWellFormed() &&
    name.length > 0 &&
    name.length <= 150 &&
    !unsafeName.test(name) &&
    (extensions.get(mime) || []).some(
      (extension) =>
        name.toLowerCase().endsWith(extension) &&
        name.length > extension.length,
    )
  );
}

export function decodeDocumentBytes(base64, maxBytes) {
  if (
    typeof base64 !== "string" ||
    !base64.length ||
    base64.length % 4 !== 0 ||
    base64.length > Math.ceil(maxBytes / 3) * 4 ||
    !/^[A-Za-z0-9+/]*={0,2}$/.test(base64)
  )
    return null;
  const bytes = Buffer.from(base64, "base64");
  return bytes.length > 0 &&
    bytes.length <= maxBytes &&
    bytes.toString("base64") === base64
    ? bytes
    : null;
}

export function matchesDocumentMime(bytes, mime) {
  if (!Buffer.isBuffer(bytes) || !bytes.length) return false;
  if (mime === "application/pdf")
    return (
      /^%PDF-(?:1\.[0-7]|2\.0)(?:\r|\n)/.test(
        bytes.subarray(0, 16).toString("latin1"),
      ) &&
      /%%EOF[\x09\x0a\x0c\x0d\x20]*$/.test(
        bytes.subarray(-2048).toString("latin1"),
      )
    );
  if (mime === "image/png")
    return (
      bytes.length >= 33 &&
      bytes.subarray(0, 8).equals(pngSignature) &&
      bytes.subarray(12, 16).toString("ascii") === "IHDR" &&
      bytes.subarray(-12).equals(pngEnd)
    );
  if (mime === "image/jpeg")
    return (
      bytes.length >= 4 &&
      bytes[0] === 0xff &&
      bytes[1] === 0xd8 &&
      bytes[2] === 0xff &&
      bytes[bytes.length - 2] === 0xff &&
      bytes[bytes.length - 1] === 0xd9
    );
  if (mime === "text/plain") {
    try {
      return !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes),
      );
    } catch {
      return false;
    }
  }
  return false;
}

export function safeDocumentAttachment(document, bytes) {
  const valid =
    validDocumentName(document.name, document.mime) &&
    matchesDocumentMime(bytes, document.mime);
  const name = valid ? document.name : `document-${document.id}.bin`;
  const mime = valid ? document.mime : "application/octet-stream";
  const fallback = name.replace(/[^\w. -]/g, "_");
  const encoded = encodeURIComponent(name).replace(
    /['()*]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return {
    mime,
    disposition: `attachment; filename="${fallback}"; filename*=UTF-8''${encoded}`,
  };
}
