/** Operational calendar access is not authority to write a private session note. */
export function isAssignedSessionNoteAuthor(role, userId, staffId) {
  return (
    ["admin", "academic", "instructor"].includes(role) &&
    Number.isSafeInteger(userId) &&
    userId > 0 &&
    userId === staffId
  );
}
