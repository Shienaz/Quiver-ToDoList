import * as fs from "node:fs/promises";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";

export class LockBusyError extends Error {
  constructor() {
    super("文件正被另一端占用，请稍后重试");
    this.name = "LockBusyError";
  }
}
export const isTransientFsError = (e: unknown) =>
  ["EPERM", "EACCES", "EBUSY"].includes(
    (e as NodeJS.ErrnoException)?.code ?? "",
  );
export const sleep = (ms: number) =>
  new Promise<void>((r) => setTimeout(r, ms));

function dead(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 0 || pid > 2147483647) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "ESRCH";
  }
}

// Publish a nonempty directory in one rename. Never rename or recursively
// remove somebody else's lock. A late reaper can only unlink the old token.
async function reclaim(dir: string, staleMs: number) {
  try {
    const st = await fs.lstat(dir);
    if (st.isSymbolicLink()) return;
    const entries = st.isDirectory() ? await fs.readdir(dir) : null;
    if (entries?.length === 0) {
      await fs.rmdir(dir);
      return;
    }
    if (entries && entries.length !== 1) return;
    const token = entries ? join(dir, entries[0]) : dir; // beta.1 left a regular file
    const raw = await fs.readFile(token, "utf8");
    let info;
    try {
      info = JSON.parse(raw);
    } catch {
      if (!entries && Date.now() - st.mtimeMs > staleMs) await fs.unlink(dir);
      return;
    }
    if (entries && info.owner !== entries[0]) return;
    if (
      Date.now() - (info.createdAt ?? st.mtimeMs) <= staleMs ||
      !dead(info.pid)
    )
      return;
    await fs.unlink(token);
    if (entries) await fs.rmdir(dir);
  } catch {
    /* Another waiter may already have retired this token. */
  }
}

export async function withFileLock<T>(
  file: string,
  timeout: number,
  stale: number,
  fn: (check: () => Promise<void>) => Promise<T>,
): Promise<T> {
  const dir = file + ".lock",
    owner = randomUUID(),
    stage = dir + "." + owner + ".tmp";
  const token = join(dir, owner),
    deadline = performance.now() + timeout;
  await fs.mkdir(dirname(file), { recursive: true });
  await fs.mkdir(stage);
  let held = false;
  try {
    await fs.writeFile(
      join(stage, owner),
      JSON.stringify({ pid: process.pid, owner, createdAt: Date.now() }),
      { flag: "wx", flush: true },
    );
    for (;;) {
      try {
        if (
          await fs.lstat(dir).then(
            () => true,
            (e) => {
              if (e.code === "ENOENT") return false;
              throw e;
            },
          )
        )
          throw Object.assign(new Error("held"), { code: "EEXIST" });
        await fs.rename(stage, dir);
        held = true;
        break;
      } catch (e) {
        if (
          !isTransientFsError(e) &&
          !["EEXIST", "ENOTEMPTY", "ENOTDIR", "EISDIR"].includes(
            (e as NodeJS.ErrnoException).code ?? "",
          )
        )
          throw e;
        await reclaim(dir, stale);
        if (performance.now() >= deadline) throw new LockBusyError();
        await sleep(12 + Math.random() * 25);
      }
    }
    const check = async () => {
      try {
        await fs.access(token);
      } catch {
        throw new LockBusyError();
      }
    };
    return await fn(check);
  } finally {
    const current = held ? dir : stage;
    await fs.unlink(join(current, owner)).catch(() => {});
    await fs.rmdir(current).catch(() => {});
  }
}
