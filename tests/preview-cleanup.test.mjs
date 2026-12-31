import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { spawn } from "node:child_process";
import { mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanupPreviewWorkspace } from "../scripts/preview-cleanup.mjs";

function child({ needsKill = false, alreadyExited = false } = {}) {
  const proc = new EventEmitter();
  proc.exitCode = alreadyExited ? 0 : null;
  proc.signalCode = null;
  proc.signals = [];
  proc.kill = (signal) => {
    proc.signals.push(signal);
    if (signal === "SIGTERM" && needsKill) return true;
    queueMicrotask(() => {
      proc.signalCode = signal;
      proc.emit("exit", null, signal);
    });
    return true;
  };
  return proc;
}

test("cleanup waits for its own children to exit, including forced termination, then retries recursive removal", async () => {
  const server = child(),
    chrome = child({ needsKill: true }),
    dead = child({ alreadyExited: true });
  let closed = false,
    removed = false;
  await cleanupPreviewWorkspace(
    "/synthetic/workspace",
    [server, chrome, dead],
    {
      close() {
        closed = true;
      },
    },
    {
      graceMs: 5,
      async remove(path, options) {
        assert.equal(path, "/synthetic/workspace");
        assert.equal(closed, true);
        assert.equal(chrome.signalCode, "SIGKILL");
        assert.equal(server.signalCode, "SIGTERM");
        assert.deepEqual(options, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 200,
        });
        removed = true;
      },
    },
  );
  assert.equal(removed, true);
  assert.deepEqual(chrome.signals, ["SIGTERM", "SIGKILL"]);
  assert.deepEqual(server.signals, ["SIGTERM"]);
  assert.deepEqual(dead.signals, []);
});
test("cleanup still fails if the owned temp workspace cannot be removed", async () => {
  const failure = new Error("synthetic permanent cleanup failure");
  await assert.rejects(
    cleanupPreviewWorkspace("/synthetic/workspace", [], null, {
      remove: async () => {
        throw failure;
      },
    }),
    failure,
  );
});

test("real owned child that ignores SIGTERM is stopped before its temporary profile is removed", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "synthetic-preview-cleanup-"));
  const proc = spawn(
    process.execPath,
    [
      "-e",
      `const fs = require('node:fs'); process.on('SIGTERM', () => {}); setInterval(() => fs.writeFileSync(${JSON.stringify(join(folder, "synthetic-profile"))}, 'test'), 5); console.log('ready');`,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  t.after(async () => {
    if (proc.exitCode === null && proc.signalCode === null) {
      const exited = once(proc, "exit");
      proc.kill("SIGKILL");
      await exited;
    }
    await rm(folder, { recursive: true, force: true });
  });
  await once(proc.stdout, "data");
  await cleanupPreviewWorkspace(folder, [proc], null, { graceMs: 1000 });
  assert.equal(proc.signalCode, "SIGKILL");
  await assert.rejects(stat(folder), { code: "ENOENT" });
});
