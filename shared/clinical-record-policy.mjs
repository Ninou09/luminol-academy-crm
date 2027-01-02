/** Clinical files are distinct from operational reception and management. */
export function canUseClinicalRecord(role) {
  return ["admin", "academic", "instructor"].includes(role);
}
