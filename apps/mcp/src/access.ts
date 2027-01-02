import { randomUUID } from "node:crypto";
import {
  appendFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  unlink,
  writeFile,
} from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { Store, sha256Hex } from "@quiver/core";
import { NodeFsAdapter, withFileLock } from "@quiver/core/node";
import { dataRoot } from "@quiver/cli/scope";
import { readScope } from "@quiver/cli/snapshot";

export const projectId = z.string().regex(/^ws_[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
const policy = z.strictObject({
  projectId,
  root: z.string().refine(isAbsolute),
  create: z.boolean(),
  progress: z.boolean(),
  review: z.boolean().default(false),
  notes: z.boolean(),
  resources: z.boolean(),
  days: z.int().min(1).max(365),
});
export type Policy = z.infer<typeof policy>;
const home = () => join(homedir(), ".quiver", "mcp");
const logName = /^\d{4}-\d{2}-\d{2}\.jsonl$/;
export class AccessDenied extends Error {}
export type Event = {
  action: string;
  result: string;
  taskId?: string;
  requestHash?: string;
  creationHash?: string;
  reviewHash?: string;
  detail?: "notes" | "resourceLabels";
  before?: number;
  after?: number;
};

export async function grant(input: Omit<Policy, "root"> & { root?: string }) {
  const p = policy.parse({
    ...input,
    root: await realpath(await dataRoot(input.root)),
  });
  const fs = new NodeFsAdapter(p.root);
  const { w, warning } = await readScope(
    fs,
    new Store(fs, "mcp"),
    {
      command: "project current",
      arg: "",
      flags: { project: p.projectId },
    },
    { projectId: p.projectId, signal: AbortSignal.timeout(8000) },
  );
  if (!w || w.id !== p.projectId || warning) throw new AccessDenied();
  const id = randomUUID();
  await mkdir(home(), { recursive: true, mode: 0o700 });
  const dir = join(home(), id);
  await mkdir(dir, { mode: 0o700 });
  await writeFile(join(dir, "grant.json"), JSON.stringify(p), {
    mode: 0o600,
    flag: "wx",
    flush: true,
  });
  return {
    grant: id,
    projectId: p.projectId,
    create: p.create,
    progress: p.progress,
    review: p.review,
    notes: p.notes,
    resources: p.resources,
    days: p.days,
  };
}

export class Access {
  private dir: string;
  private file: string;
  private fingerprint?: string;
  constructor(id: string) {
    this.dir = join(home(), z.uuidv4().parse(id));
    this.file = join(this.dir, "grant.json");
  }

  // The ID comes only from local launch configuration. Never adopt a different
  // policy in a running process, even if the host file is edited in place.
  async current() {
    try {
      if (
        !(await lstat(this.dir)).isDirectory() ||
        !(await lstat(this.file)).isFile()
      )
        throw new AccessDenied();
      const raw = await readFile(this.file, "utf8");
      const p = policy.parse(JSON.parse(raw));
      const digest = sha256Hex(raw);
      this.fingerprint ??= digest;
      if (this.fingerprint !== digest || (await realpath(p.root)) !== p.root)
        throw new AccessDenied();
      return p;
    } catch {
      throw new AccessDenied();
    }
  }

  // Revocation and calls use the same lock. After revoke returns, no in-flight
  // operation on this grant can still publish a task.
  async locked<T>(fn: () => Promise<T>) {
    if (!(await lstat(this.dir)).isDirectory()) throw new AccessDenied();
    return withFileLock(this.file, 10000, 15000, fn);
  }

  revoke() {
    return this.locked(async () => {
      await unlink(this.file);
    });
  }

  // Consume an id before displaying the prompt. A crash or reconnect must
  // never reissue the same request, even after audit retention expires.
  async claimReview(requestId: string) {
    const marker = join(this.dir, "review-" + sha256Hex(requestId));
    try {
      await writeFile(marker, "", { flag: "wx", mode: 0o600, flush: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw error;
    }
    return true;
  }

  private async logs() {
    return (await readdir(this.dir, { withFileTypes: true }))
      .filter((f) => f.isFile() && logName.test(f.name))
      .map((f) => f.name)
      .sort();
  }

  async prune(days: number) {
    const date = new Date(Date.now() - (days - 1) * 86400000)
      .toISOString()
      .slice(0, 10);
    for (const name of await this.logs()) {
      if (name.slice(0, 10) < date) await unlink(join(this.dir, name));
    }
  }

  async audit(p: Policy, event: Event) {
    const at = new Date().toISOString();
    const file = join(this.dir, at.slice(0, 10) + ".jsonl");
    const row = { at, source: "mcp-stdio", projectId: p.projectId, ...event };
    await appendFile(file, JSON.stringify(row) + "\n", {
      mode: 0o600,
      flush: true,
    });
  }

  async history(clear: boolean) {
    return this.locked(async () => {
      if (!clear) {
        const current = await this.current().catch(() => undefined);
        if (current) await this.prune(current.days);
      }
      const names = await this.logs();
      for (const name of names) {
        const file = join(this.dir, name);
        if (clear) await unlink(file);
        else process.stdout.write(await readFile(file, "utf8"));
      }
      if (clear) console.log(JSON.stringify({ removedDays: names.length }));
    });
  }
}
