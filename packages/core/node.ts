import * as fs from "node:fs/promises";
import { existsSync, realpathSync } from "node:fs";
import { resolve, dirname, sep, isAbsolute } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { watch } from "chokidar";
import {
  evaluateCondition,
  type ConditionalWriteResult,
  type StorageAdapter,
  type WriteExpectation,
} from "./index";

const hash = (s: string) => createHash("sha256").update(s, "utf8").digest("hex");

class LockBusyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LockBusyError";
  }
}

export interface NodeFsOptions {
  lockTimeoutMs?: number;
  staleLockMs?: number;
}

function canonicalRoot(root: string): string {
  const resolved = resolve(root);
  if (!existsSync(resolved)) return resolved;
  try {
    return (realpathSync.native ?? realpathSync)(resolved);
  } catch {
    return resolved;
  }
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return false;
    return true;
  }
}

function isTransientFsError(e: unknown): boolean {
  const code = (e as NodeJS.ErrnoException)?.code;
  return code === "EPERM" || code === "EACCES" || code === "EBUSY";
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

export class NodeFsAdapter implements StorageAdapter {
  private own = new Map<string, string>();
  private lockTimeoutMs: number;
  private staleLockMs: number;

  constructor(
    private root: string,
    options?: NodeFsOptions,
  ) {
    if (!isAbsolute(root)) throw Error("需要绝对路径");
    this.root = canonicalRoot(root);
    this.lockTimeoutMs =
      options?.lockTimeoutMs ??
      (Number(process.env.QUIVER_LOCK_TIMEOUT_MS) || 5000);
    this.staleLockMs =
      options?.staleLockMs ??
      (Number(process.env.QUIVER_LOCK_STALE_MS) || 10000);
  }

  private path(p: string) {
    const file = resolve(this.root, p);
    if (!file.startsWith(this.root + sep)) throw Error("invalid path");
    return file;
  }

  private async readRaw(file: string): Promise<string | null> {
    for (let attempt = 0; ; attempt++) {
      try {
        return await fs.readFile(file, "utf8");
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
        if (isTransientFsError(e) && attempt < 6) {
          await sleep(15 * (attempt + 1));
          continue;
        }
        throw e;
      }
    }
  }

  private async tryReclaimStaleLock(lockPath: string): Promise<boolean> {
    let createdAt: number | null = null;
    let pid: number | null = null;
    try {
      const [raw, st] = await Promise.all([
        fs.readFile(lockPath, "utf8").catch(() => ""),
        fs.stat(lockPath),
      ]);
      if (raw.trim()) {
        try {
          const parsed = JSON.parse(raw) as {
            pid?: number;
            createdAt?: number;
          };
          if (typeof parsed.createdAt === "number") createdAt = parsed.createdAt;
          if (typeof parsed.pid === "number") pid = parsed.pid;
        } catch {
          // Partial write during crash; fall back to mtime.
        }
      }
      const ts = createdAt ?? st.mtimeMs;
      const age = Date.now() - ts;
      const deadPid = pid !== null && age > 150 && !isPidAlive(pid);
      const expired = age > this.staleLockMs;
      if (!deadPid && !expired) return false;
      const staleTmp = lockPath + ".stale." + randomUUID();
      await fs.rename(lockPath, staleTmp);
      await fs.rm(staleTmp, { force: true });
      return true;
    } catch {
      return false;
    }
  }

  private async withFileLock<T>(
    file: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    const lockPath = file + ".lock";
    const owner = randomUUID();
    await fs.mkdir(dirname(file), { recursive: true });
    const deadline = Date.now() + this.lockTimeoutMs;

    let attempt = 0;
    while (true) {
      let fh: fs.FileHandle | undefined;
      try {
        fh = await fs.open(lockPath, "wx");
        const payload = JSON.stringify({
          pid: process.pid,
          owner,
          createdAt: Date.now(),
        });
        await fh.writeFile(payload, "utf8");
        await fh.sync();
        await fh.close();
        fh = undefined;
        break;
      } catch (e) {
        if (fh) {
          await fh.close().catch(() => {});
          await fs.rm(lockPath, { force: true }).catch(() => {});
        }
        const code = (e as NodeJS.ErrnoException).code;
        if (code === "EEXIST") {
          const reclaimed = await this.tryReclaimStaleLock(lockPath);
          if (reclaimed) continue;
        } else if (!isTransientFsError(e)) {
          throw e;
        }
        if (Date.now() >= deadline) {
          throw new LockBusyError("文件正被另一端占用，请稍后重试");
        }
        attempt++;
        const wait = Math.min(50, 10 + attempt * 5) + Math.floor(Math.random() * 10);
        await sleep(wait);
      }
    }

    try {
      return await fn();
    } finally {
      try {
        const current = await fs.readFile(lockPath, "utf8").catch(() => null);
        if (current !== null) {
          const parsed = JSON.parse(current) as { owner?: string };
          if (parsed.owner === owner) {
            await fs.unlink(lockPath).catch(() => {});
          }
        }
      } catch {
        // Lock was already replaced or removed.
      }
    }
  }

  private async writeAtomicLocked(file: string, s: string): Promise<void> {
    const tmp = file + "." + randomUUID() + ".tmp";
    await fs.mkdir(dirname(file), { recursive: true });
    let renamed = false;
    try {
      await fs.writeFile(tmp, s, { flush: true });
      for (let i = 0; ; i++) {
        try {
          await fs.rename(tmp, file);
          renamed = true;
          break;
        } catch (e) {
          if (!isTransientFsError(e) || i >= 8) throw e;
          await sleep(20 * (i + 1));
        }
      }
      this.own.set(file, hash(s));
    } finally {
      if (!renamed) await fs.rm(tmp, { force: true }).catch(() => {});
    }
  }

  async list(p: string) {
    const f = this.path(p);
    await fs.mkdir(f, { recursive: true });
    return fs.readdir(f);
  }

  async read(p: string) {
    return this.readRaw(this.path(p));
  }

  async write(p: string, s: string) {
    const file = this.path(p);
    await this.withFileLock(file, () => this.writeAtomicLocked(file, s));
  }

  async conditionalWrite(
    p: string,
    s: string,
    expect: WriteExpectation,
  ): Promise<ConditionalWriteResult> {
    const file = this.path(p);
    try {
      return await this.withFileLock(file, async () => {
        const currentText = await this.readRaw(file);
        const evaluated = evaluateCondition(currentText, s, expect);
        if (!evaluated.ok) return evaluated;
        await this.writeAtomicLocked(file, s);
        return evaluated;
      });
    } catch (e) {
      if (e instanceof LockBusyError) {
        return {
          ok: false,
          reason: "busy",
          currentText: null,
          currentHash: null,
          currentRevision: null,
          message: e.message,
        };
      }
      throw e;
    }
  }

  async remove(p: string) {
    const file = this.path(p);
    await this.withFileLock(file, async () => {
      try {
        await fs.unlink(file);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
      }
    });
  }

  async watch(fn: () => void) {
    await fs.mkdir(this.root, { recursive: true });
    let timer: ReturnType<typeof setTimeout>;
    const watcher = watch(this.root, {
      depth: 1,
      ignoreInitial: true,
      ignored: (p) =>
        p.endsWith(".tmp") ||
        p.endsWith(".lock") ||
        p.includes(".lock.stale.") ||
        p.includes(sep + "conflicts_archive"),
    });
    watcher.on("all", async (_, p) => {
      if (!p.endsWith(".json")) return;
      const value = await this.readRaw(p).catch(() => null);
      if (value !== null && this.own.get(p) === hash(value)) return;
      this.own.delete(p);
      clearTimeout(timer);
      timer = setTimeout(fn, 150);
    });
    await new Promise<void>((ok, fail) =>
      watcher.once("ready", ok).once("error", fail),
    );
    return () => {
      clearTimeout(timer);
      void watcher.close();
    };
  }
}
