import * as fs from "node:fs/promises";
import { existsSync, realpathSync } from "node:fs";
import { resolve, dirname, sep, isAbsolute } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { watch } from "chokidar";
import {
  Workspace,
  evaluateCondition,
  isWorkspacePath,
  conflictingBinding,
  type ConditionalWriteResult,
  type StorageAdapter,
  type WriteExpectation,
} from "./index";

const hash = (s: string) =>
  createHash("sha256").update(s, "utf8").digest("hex");

import {
  withFileLock,
  LockBusyError,
  sleep,
  isTransientFsError,
} from "./file-lock";
export { withFileLock } from "./file-lock";

export interface NodeFsOptions {
  lockTimeoutMs?: number;
  staleLockMs?: number;
  /** Recheck a cancellable host operation while the write locks are held. */
  beforePublish?: () => void;
}

// CLI discovery must not create missing directories or follow shard symlinks.
async function existingFiles(dir: string) {
  try {
    if (!(await fs.lstat(dir)).isDirectory()) throw Error("无效的数据目录");
    const entries = await fs.readdir(dir, { withFileTypes: true });
    if (entries.some((f) => f.name.endsWith(".json") && !f.isFile()))
      throw Error("需要常规 JSON 文件");
    return entries.map((f) => f.name);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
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

export {
  expandHome,
  normalizeLocalPath,
  isSafeUrl,
  readGitBranch,
  checkLocalResource,
  openLocalResource,
  type SpawnLauncher,
} from "./node-resources";
export {
  scanObsidianSource,
  verifyObsidianNote,
  openObsidianNote,
} from "./node-obsidian";
export class NodeFsAdapter implements StorageAdapter {
  private own = new Map<string, string>();
  private lockTimeoutMs: number;
  private staleLockMs: number;
  private beforePublish?: () => void;

  constructor(
    private root: string,
    options?: NodeFsOptions,
  ) {
    if (!isAbsolute(root)) throw Error("需要绝对路径");
    this.root = canonicalRoot(root);
    this.beforePublish = options?.beforePublish;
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

  private withFileLock<T>(
    file: string,
    fn: (check: () => Promise<void>) => Promise<T>,
  ) {
    return withFileLock(file, this.lockTimeoutMs, this.staleLockMs, fn);
  }
  private async writeAtomicLocked(
    file: string,
    s: string,
    check: () => Promise<void>,
  ): Promise<void> {
    const tmp = file + "." + randomUUID() + ".tmp";
    await fs.mkdir(dirname(file), { recursive: true });
    let renamed = false;
    try {
      await fs.writeFile(tmp, s, { flush: true });
      for (let i = 0; ; i++) {
        try {
          await check();
          this.beforePublish?.();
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

  async listExisting(dir: "items" | "workspaces") {
    return (await existingFiles(this.path(dir))).filter(f=>f.endsWith(".json")).sort();
  }

  // Bound the CLI snapshot before allocating or decoding each record.
  async readExisting(p:string) {
    const file=this.path(p);
    const st=await fs.lstat(file);
    if(!st.isFile() || st.size>8*1024*1024) throw Error("无效或过大的记录");
    return fs.readFile(file,"utf8");
  }

  async readAll() {
    const readDir = async (dir: "items" | "workspaces") => {
      const files = (await this.list(dir))
        .filter((f) => f.endsWith(".json"))
        .sort();
      const entries = await Promise.all(
        files.map(async (f) => {
          const text = await this.readRaw(this.path(dir + "/" + f));
          return [f, text] as const;
        }),
      );
      const out: Record<string, string> = {};
      for (const [f, text] of entries) {
        if (text !== null) out[f] = text;
      }
      return out;
    };
    const [meta, items, workspaces] = await Promise.all([
      this.readRaw(this.path("meta.json")),
      readDir("items"),
      readDir("workspaces"),
    ]);
    return { meta, items, workspaces };
  }

  // Serialize CLI read/allocate/create cycles. The item write still takes
  // the standard item and project locks shared by the desktop and plugin.
  async withTaskCreationLock<T>(
    run: (check: () => Promise<void>) => Promise<T>,
  ) {
    if (!(await fs.lstat(this.path("meta.json"))).isFile())
      throw Error("无效的 Quiver 元数据");
    return this.withFileLock(this.path(".cli-create"), run);
  }

  async write(p: string, s: string) {
    const file = this.path(p);
    await this.withFileLock(file, (check) =>
      this.writeAtomicLocked(file, s, check),
    );
  }

  async conditionalWrite(
    p: string,
    s: string,
    expect: WriteExpectation,
  ): Promise<ConditionalWriteResult> {
    const file = this.path(p);
    try {
      const ws = isWorkspacePath(p);
      return await this.withFileLock(
        ws ? this.path("workspaces/.bindings") : file,
        async (check) => {
          const currentText = await this.readRaw(file);
          const evaluated = evaluateCondition(currentText, s, expect);
          if (!evaluated.ok) return evaluated;
          if (ws) {
            const dup = await conflictingBinding(this, p, s);
            if (dup) return dup;
          }
          // Acquire in item -> bindings order. Project writers never lock items.
          if (expect.checkProject && p.startsWith("items/")) {
            const target = JSON.parse(s).workspaceId;
            if (typeof target !== "string" || !/^ws_[0-9A-Z]{26}$/.test(target))
              throw Error("无效项目");
            await this.withFileLock(
              this.path("workspaces/.bindings"),
              async (checkProject) => {
                const raw = await this.readRaw(
                  this.path("workspaces/" + target + ".json"),
                );
                const project = raw && Workspace.parse(JSON.parse(raw));
                if (
                  !project ||
                  project.id !== target ||
                  project.deletedAt ||
                  project.archivedAt
                )
                  throw Error("目标项目不可用，请重新选择");
                await this.writeAtomicLocked(file, s, async () => {
                  await checkProject();
                  await check();
                });
              },
            );
          } else await this.writeAtomicLocked(file, s, check);
          return evaluated;
        },
      );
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

  async remove(p: string, expectedHash: string) {
    if (!p.includes(".sync-conflict-")) throw Error("invalid conflict file");
    const file = this.path(p);
    return this.withFileLock(file, async (check) => {
      const raw = await this.readRaw(file);
      if (raw === null || hash(raw) !== expectedHash) return false;
      const archive = this.path(
        "conflicts_archive/" + randomUUID() + "-" + p.split("/").pop(),
      );
      await fs.mkdir(dirname(archive), { recursive: true });
      await check();
      await fs.rename(file, archive);
      const moved = await this.readRaw(archive);
      return moved !== null && hash(moved) === expectedHash;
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
      return watcher.close();
    };
  }
}
