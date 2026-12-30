import * as blobClient from "@vercel/blob";

/** The database blob is private; its URL is never exposed to the browser. */
export function createBlobSnapshotStore(blob = blobClient) {
  const environment =
    process.env.VERCEL_ENV === "production"
      ? "production"
      : `preview-${(process.env.VERCEL_GIT_COMMIT_REF || "default").replace(/[^a-zA-Z0-9-]/g, "-")}`;
  const pathname = `luminol-crm/${environment}/workspace.sqlite`;
  return {
    async read() {
      const result = await blob.get(pathname, {
        access: "private",
        useCache: false,
      });
      if (!result) return null;
      if (result.statusCode !== 200 || !result.stream)
        throw new Error("Database snapshot was not readable.");
      return {
        bytes: Buffer.from(await new Response(result.stream).arrayBuffer()),
        etag: result.blob.etag,
      };
    },
    /** One private copy per day, the last 30 days are kept. */
    async backup(bytes, day) {
      const backupPath = `luminol-crm/${environment}/backups/${day}.sqlite`;
      const contentType = "application/vnd.sqlite3";
      try {
        await blob.put(backupPath, bytes, {
          access: "private",
          contentType,
          addRandomSuffix: false,
          allowOverwrite: false,
        });
      } catch (error) {
        // A previous copy may have succeeded before confirmation was saved.
        // Never overwrite that daily restore point with a later request.
        const existing = await blob.head(backupPath).catch(() => null);
        if (
          existing?.pathname !== backupPath ||
          existing.contentType !== contentType ||
          !Number.isSafeInteger(existing.size) ||
          existing.size < 512 ||
          existing.size > 64 * 1024 * 1024 ||
          !existing.etag
        )
          throw error;
      }
      const { blobs } = await blob.list({
        prefix: `luminol-crm/${environment}/backups/`,
      });
      const old = blobs
        .map((b) => b.pathname)
        .sort()
        .slice(0, -30);
      if (old.length) await blob.del(old);
    },
    async write(bytes, etag) {
      // The first create must not overwrite a concurrent first initialization.
      // Later saves compare ETags, preventing lost updates across function instances.
      return blob.put(pathname, bytes, {
        access: "private",
        contentType: "application/vnd.sqlite3",
        addRandomSuffix: false,
        allowOverwrite: Boolean(etag),
        cacheControlMaxAge: 60,
        ...(etag ? { ifMatch: etag } : {}),
      });
    },
  };
}
