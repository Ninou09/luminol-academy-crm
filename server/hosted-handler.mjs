import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withDatabase, initializeDatabase, adminPassword } from "./db.mjs";
import { applyOwnerData } from "./owner-data.mjs";

function boundedSnapshot(bytes) {
  if (bytes.length > 64 * 1024 * 1024)
    throw new Error(
      "Workspace exceeded the snapshot size limit. Move it to managed SQL storage.",
    );
  return bytes;
}

/**
 * Execute each request against its own SQLite connection. Responses stay buffered
 * until a conditional durable save succeeds. A failed CAS returns 409 rather
 * than claiming that an update saved. No /tmp file is treated as durable storage.
 */
export function createHostedHandler(app, store) {
  return async function hostedHandler(req, res) {
    const directory = await mkdtemp(join(tmpdir(), "luminol-"));
    const path = join(directory, "request.sqlite");
    let connection;
    const originalEnd = res.end.bind(res);
    const originalWrite = res.write.bind(res);
    const originalWriteHead = res.writeHead.bind(res);
    const originalFlush = res.flushHeaders.bind(res);
    const chunks = [];
    let ended = false;
    const requestId = randomUUID();
    let stage = "configuration";
    try {
      if (adminPassword().length < 16) {
        throw new Error(
          "Set a strong ADMIN_PASSWORD (or DEMO_PASSWORD) before starting the hosted workspace.",
        );
      }
      stage = "snapshot-read";
      const snapshot = await store.read();
      stage = "database-prepare";
      if (snapshot) await writeFile(path, snapshot.bytes);
      connection = new DatabaseSync(path);
      connection.exec(
        "PRAGMA foreign_keys=ON; PRAGMA journal_mode=DELETE; PRAGMA busy_timeout=5000;",
      );
      const changesBefore = connection
        .prepare("SELECT total_changes() AS n")
        .get().n;
      await withDatabase(connection, async () => {
        initializeDatabase();
        // The owner's answers reach the hosted workspace on its next request.
        try {
          applyOwnerData();
        } catch {
          console.error("crm_hosted_owner_data_error", { requestId });
        }
        stage = "application";
        await new Promise((resolve, reject) => {
          res.write = (chunk, encoding, callback) => {
            if (chunk)
              chunks.push(
                Buffer.isBuffer(chunk)
                  ? chunk
                  : Buffer.from(
                      chunk,
                      typeof encoding === "string" ? encoding : undefined,
                    ),
              );
            if (typeof encoding === "function") encoding();
            callback?.();
            return true;
          };
          res.end = (chunk, encoding, callback) => {
            if (chunk)
              chunks.push(
                Buffer.isBuffer(chunk)
                  ? chunk
                  : Buffer.from(
                      chunk,
                      typeof encoding === "string" ? encoding : undefined,
                    ),
              );
            if (typeof encoding === "function") encoding();
            callback?.();
            ended = true;
            resolve();
            return res;
          };
          // Prevent an Express adapter from flushing cookies or status early.
          res.writeHead = (status, message, headers) => {
            res.statusCode = status;
            const values = typeof message === "object" ? message : headers;
            for (const [name, value] of Object.entries(values || {}))
              res.setHeader(name, value);
            return res;
          };
          res.flushHeaders = () => {};
          req.once("aborted", () => reject(new Error("Client disconnected.")));
          app(req, res, (error) =>
            error ? reject(error) : reject(new Error("Unmatched API route.")),
          );
        });
      });
      stage = "database-finalize";
      // An attempted copy from an earlier release is not proof of a backup.
      const day = new Date().toISOString().slice(0, 10);
      const backupDue =
        store.backup &&
        res.statusCode < 400 &&
        connection
          .prepare("SELECT value FROM meta WHERE key='last_backup_confirmed'")
          .get()?.value !== day;
      const changed =
        connection.prepare("SELECT total_changes() AS n").get().n !==
        changesBefore;
      connection.close();
      connection = null;
      if ((changed || backupDue) && res.statusCode < 500) {
        const bytes = changed
          ? boundedSnapshot(await readFile(path))
          : snapshot
            ? boundedSnapshot(snapshot.bytes)
            : null;
        stage = "snapshot-write";
        const saved = changed
          ? await store.write(bytes, snapshot?.etag)
          : snapshot;
        if (backupDue && saved?.etag && bytes) {
          try {
            // Copy only a durable workspace. Confirm the date with a separate
            // conditional save, so a failed copy can retry and a concurrent
            // update can never be overwritten by this housekeeping write.
            await store.backup(bytes, day);
            const confirmation = new DatabaseSync(path);
            try {
              confirmation
                .prepare(
                  "INSERT INTO meta(key,value) VALUES ('last_backup_confirmed',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                )
                .run(day);
            } finally {
              confirmation.close();
            }
            await store.write(
              boundedSnapshot(await readFile(path)),
              saved.etag,
            );
          } catch {
            // The primary save already succeeded (or the request was read-only).
            // Leave confirmation pending, without falsely rejecting that save.
            console.error("crm_hosted_backup_unconfirmed", { requestId });
          }
        }
      }
      stage = "response";
      res.write = originalWrite;
      res.writeHead = originalWriteHead;
      res.flushHeaders = originalFlush;
      res.end = originalEnd;
      const body = Buffer.concat(chunks);
      res.setHeader("Content-Length", body.length);
      originalEnd(body);
    } catch (error) {
      connection?.close();
      res.write = originalWrite;
      res.writeHead = originalWriteHead;
      res.flushHeaders = originalFlush;
      res.end = originalEnd;
      for (const name of res.getHeaderNames()) res.removeHeader(name);
      // Only a conditional durable write can have a write conflict. A read,
      // preparation or application error may contain similar provider wording.
      const conflict =
        stage === "snapshot-write" &&
        /Precondition|AlreadyExists|already exists/i.test(
          error?.name + " " + error?.message,
        );
      res.statusCode = conflict ? 409 : 503;
      res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("X-Request-ID", requestId);
      // Provider exceptions may contain private URLs or authentication details.
      // Log only a generated reference and the known phase, not exception text.
      console.error("crm_hosted_request_failed", {
        requestId,
        stage,
        outcome: conflict ? "write-conflict" : "unavailable",
      });
      originalEnd(
        JSON.stringify({
          error: conflict
            ? "Another request saved first. Refresh and retry; this change was not saved."
            : "Cloud storage is temporarily unavailable. No changes were acknowledged. Try again shortly.",
        }),
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  };
}
