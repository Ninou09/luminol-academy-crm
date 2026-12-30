import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

// Native SQLite fixture and actual query/helper; no application data or sender.
process.env.VERCEL = "1";
const { withDatabase } = await import("../server/db.mjs");
const { scopedNotifications, scopedMentionRecipients } = await import("../server/notification-scope.mjs");

test("notification previews follow the current contact scope before the read cap", (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE contacts(id INTEGER PRIMARY KEY, created_at TEXT NOT NULL);
    CREATE TABLE notifications(id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL, kind TEXT NOT NULL,
      text TEXT NOT NULL, contact_id INTEGER, link TEXT, created_at TEXT NOT NULL, read_at TEXT);
    INSERT INTO contacts VALUES (7,'2026-12-27T12:00:00.000Z'),(8,'2026-12-27T12:00:00.000Z'),(9,'2026-12-27T13:00:00.000Z');
  `);
  const insert = db.prepare("INSERT INTO notifications VALUES(?,?,'mention',?,?, '',?,NULL)");
  const at = "2026-12-27T12:30:00.000Z";
  for (let id=1; id<=62; id++) insert.run(id,1,"Synthetic visible",7,at);
  for (let id=63; id<=130; id++) insert.run(id,1,"Synthetic other contact",8,at);
  insert.run(131,1,"Synthetic global notification",null,at);
  insert.run(132,1,"Synthetic removed contact",99,at);
  insert.run(133,1,"Synthetic old contact reference",9,at);
  insert.run(134,1,"Synthetic current contact reference",9,"2026-12-27T13:30:00.000Z");
  insert.run(135,2,"Synthetic other recipient",7,at);
  const get = (user, ids) => withDatabase(db, () => scopedNotifications(user,new Set(ids)));
  const rows = get(1,[7,9]);
  assert.equal(rows.length,60);
  assert.deepEqual(rows.slice(0,3).map((row)=>row.id),[134,131,62]);
  assert.equal(rows.at(-1).id,5);
  assert.ok(rows.every((row)=>[7,9,null].includes(row.contact_id) && row.user_id===1));
  assert.deepEqual(get(1,[]).map((row)=>row.id),[131]);
  assert.deepEqual(get(2,[7]).map((row)=>row.id),[135]);
  assert.deepEqual(get(2,[8]),[]);
  assert.deepEqual(get(1,[9]).map((row)=>row.id),[134,131]);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM notifications").get().n,135);
});

test("mentions only select active authorized contact recipients and count actual targets", () => {
  const users = [
    {id:1,name:"Owner",role:"admin"},
    {id:2,name:"Assigned",role:"instructor"},
    {id:3,name:"Other",role:"instructor"},
    {id:4,name:"Finance",role:"finance"},
  ];
  const visited = [];
  const guard = (user, contactId) => {
    assert.equal(contactId,7);
    visited.push(user.id);
    if (user.id===3) throw Object.assign(new Error("Scope denied"),{status:403});
  };
  assert.deepEqual(scopedMentionRecipients(users,1,7,"@Assigned @Other @Finance",[2,3,4,99,1],guard),[2,4]);
  assert.deepEqual(visited,[2,3,4]);
  assert.deepEqual(scopedMentionRecipients(users,1,7,"Synthetic",[3],guard),[]);
  assert.deepEqual(scopedMentionRecipients(users,1,7,"@Assigned",undefined,guard),[2]);
  assert.throws(()=>scopedMentionRecipients(users,1,7,"@Assigned",[],()=>{throw new Error("Fixture fault");}),/Fixture fault/);
});
