import * as fs from "node:fs/promises";
import { resolve, dirname, sep, isAbsolute } from "node:path";
import { randomUUID, createHash } from "node:crypto";
import { watch } from "chokidar";
import type { StorageAdapter } from "./index";
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export class NodeFsAdapter implements StorageAdapter {
  private own = new Map<string, string>();
  constructor(private root: string) {
    if (!isAbsolute(root)) throw Error("需要绝对路径");
    this.root = resolve(root);
  }
  private path(p: string) {
    const file = resolve(this.root, p);
    if (!file.startsWith(this.root + sep)) throw Error("invalid path");
    return file;
  }
  async list(p: string) {
    const f = this.path(p);
    await fs.mkdir(f, { recursive: true });
    return fs.readdir(f);
  }
  async read(p: string) {
    try {
      return await fs.readFile(this.path(p), "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
  }
  async write(p: string, s: string) {
    const file = this.path(p),
      tmp = file + "." + randomUUID() + ".tmp";
    await fs.mkdir(dirname(file), { recursive: true });
    try {
      await fs.writeFile(tmp, s, { flush: true });
      for (let i = 0; ; i++) {
        try {
          await fs.rename(tmp, file);
          break;
        } catch (e) {
          if (i >= 4) throw e;
          await new Promise((r) => setTimeout(r, 25 * (i + 1)));
        }
      }
      this.own.set(file, hash(s));
    } finally {
      await fs.rm(tmp, { force: true });
    }
  }
  async remove(p: string) {
    await fs.unlink(this.path(p));
  }
  async watch(fn: () => void) {
    await fs.mkdir(this.root, { recursive: true });
    let timer: ReturnType<typeof setTimeout>;
    const watcher = watch(this.root, {
      depth: 1,
      ignoreInitial: true,
      ignored: (p) =>
        p.endsWith(".tmp") || p.includes(sep + "conflicts_archive"),
    });
    watcher.on("all", async (_, p) => {
      if (!p.endsWith(".json")) return;
      const value = await fs.readFile(p, "utf8").catch(() => null);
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
