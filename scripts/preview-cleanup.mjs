import { rm } from "node:fs/promises";

const stopped = (child) =>
  child.exitCode != null || child.signalCode != null || child.failure;

function waitForExit(child, timeoutMs) {
  if (stopped(child)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const finish = (exited) => {
      clearTimeout(timer);
      child.removeListener("exit", onExit);
      resolve(exited);
    };
    const onExit = () => finish(true);
    const timer = setTimeout(() => finish(Boolean(stopped(child))), timeoutMs);
    child.once("exit", onExit);
  });
}

async function stopChild(child, graceMs) {
  if (stopped(child)) return;
  const graceful = waitForExit(child, graceMs);
  child.kill("SIGTERM");
  if (await graceful) return;
  const forced = waitForExit(child, graceMs);
  child.kill("SIGKILL");
  if (!(await forced)) throw new Error("Synthetic preview child did not exit");
}

// Chrome can briefly flush profile files after the browser process exits. Wait
// for each owned child, then allow bounded filesystem retries for ENOTEMPTY /
// EBUSY. A permanent failure still fails CI; never silently skip cleanup.
export async function cleanupPreviewWorkspace(
  temp,
  children,
  socket,
  { graceMs = 3000, remove = rm } = {},
) {
  const failures = [];
  try {
    socket?.close();
  } catch (error) {
    failures.push(error);
  }
  for (const child of [...children].reverse()) {
    try {
      await stopChild(child, graceMs);
    } catch (error) {
      failures.push(error);
    }
  }
  try {
    await remove(temp, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 200,
    });
  } catch (error) {
    failures.push(error);
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1)
    throw new AggregateError(failures, "Synthetic preview cleanup failed");
}
