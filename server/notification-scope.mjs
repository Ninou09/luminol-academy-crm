import { all } from "./db.mjs";

// Apply the same current contact scope as the client view before the cap.
// A local numeric contact ID can be reused; older previews for a clearly
// newer contact identity must not reappear.
export function scopedNotifications(userId, contactIds) {
  return all(
    `SELECT n.* FROM notifications n WHERE n.user_id=? AND (
       n.contact_id IS NULL OR (
         n.contact_id IN (SELECT value FROM json_each(?))
         AND EXISTS (SELECT 1 FROM contacts c WHERE c.id=n.contact_id
                     AND julianday(c.created_at)<=julianday(n.created_at))
       )
     ) ORDER BY n.id DESC LIMIT 60`,
    userId,
    JSON.stringify([...contactIds]),
  );
}

// Only active recipients authorized for the exact contact can receive previews.
export function scopedMentionRecipients(
  users,
  actorId,
  contactId,
  body,
  mentions,
  contactAccess,
) {
  const selected = new Set(Array.isArray(mentions) ? mentions.map(Number) : []);
  const lower = body.toLowerCase();
  const recipients = [];
  for (const user of users) {
    const first = user.name.trim().split(/\s+/)[0]?.toLowerCase();
    if (
      user.id === actorId ||
      (!selected.has(user.id) && !(first && lower.includes("@" + first)))
    )
      continue;
    try {
      contactAccess(user, contactId);
    } catch (error) {
      if (error?.status === 403 || error?.status === 404) continue;
      throw error;
    }
    recipients.push(user.id);
  }
  return recipients;
}
