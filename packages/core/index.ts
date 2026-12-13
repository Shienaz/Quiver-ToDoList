import { z } from "zod";
import { ulid } from "ulid";
const str = z.string(),
  num = z.number(),
  bool = z.boolean(),
  time = str.datetime({ offset: true }),
  now = () => new Date().toISOString();
const id = (prefix: string) =>
  str.regex(new RegExp("^" + prefix + "_[0-7][0-9A-HJKMNP-TV-Z]{25}$"));
const base = {
  schemaVersion: z.literal(1).default(1),
  revision: num.int().nonnegative().default(1),
  updatedAt: time.default(now),
  lastModifiedBy: str.default("local"),
};
const entity = {
  ...base,
  createdAt: time.default(now),
  deletedAt: time.nullable().default(null),
  sortOrder: num.default(0),
};
export const Meta = z
  .object({
    ...base,
    tags: z
      .array(z.object({ id: str, label: str, color: str }).passthrough())
      .default([]),
    cooldownPresets: z
      .array(
        z
          .object({
            id: str,
            label: str,
            durationMinutes: num,
            defaultFilterTags: str.array(),
          })
          .passthrough(),
      )
      .default([]),
    activeCooldown: z
      .object({ presetId: str, startedAt: time, endsAt: time })
      .passthrough()
      .nullable()
      .default(null),
    preferences: z
      .object({
        defaultSidebarView: z.enum(["workspace", "ddl"]).default("workspace"),
        ddlSoonDays: num.default(3),
        tombstoneRetentionDays: num.default(30),
        obsidianMirrorEnabled: bool.default(false),
        obsidianMirrorPath: str.default("TODO-Board.md"),
      })
      .passthrough()
      .default({}),
  })
  .passthrough();
export const Workspace = z
  .object({
    ...entity,
    id: id("ws"),
    name: str.min(1),
    color: str.default("#498577"),
    icon: str.default("folder"),
    collapsedDefault: bool.default(false),
    bindings: z
      .array(
        z
          .object({
            type: z.enum([
              "path",
              "orca-workspace",
              "obsidian-folder",
              "vscode-folder",
              "dsh-workspace",
            ]),
            workspaceId: str.optional(),
            path: str.optional(),
          })
          .passthrough(),
      )
      .default([]),
  })
  .passthrough();
export const Item = z
  .object({
    ...entity,
    id: id("item"),
    title: str.min(1),
    notes: str.default(""),
    status: z
      .enum(["inbox", "todo", "in_progress", "done", "archived"])
      .default("inbox"),
    priority: z.enum(["low", "medium", "high", "urgent"]).default("medium"),
    workspaceId: id("ws").nullable().default(null),
    dueAt: time.or(str.date()).nullable().default(null),
    remindAt: time.nullable().default(null),
    tags: str.array().default([]),
    energyLevel: z.enum(["low", "medium", "high"]).default("medium"),
    cooldownFriendly: bool.default(false),
    estimatedMinutes: num.nullable().default(null),
    links: z
      .array(
        z
          .object({
            type: z.enum([
              "obsidian-note",
              "obsidian-folder",
              "code-file",
              "url",
            ]),
          })
          .passthrough(),
      )
      .default([]),
    subtasks: z
      .array(
        z
          .object({ id: id("sub"), title: str, done: bool, sortOrder: num })
          .passthrough(),
      )
      .default([]),
    completedAt: time.nullable().default(null),
  })
  .passthrough();
export const Snapshot = z.object({
  meta: Meta,
  workspaces: Workspace.array(),
  items: Item.array(),
});
export type Data = z.infer<typeof Snapshot>;
export type Task = z.infer<typeof Item>;
export type Space = z.infer<typeof Workspace>;
export interface StorageAdapter {
  list(dir: string): Promise<string[]>;
  read(path: string): Promise<string | null>;
  write(path: string, text: string): Promise<void>;
  remove(path: string): Promise<void>;
  watch(fn: () => void): Promise<() => void>;
}
export interface HostBridge {
  storage: StorageAdapter;
  settings(): Promise<{ root: string; shortcut?: string }>;
  configure(root: string, shortcut?: string): Promise<void>;
  context?(): Promise<{
    spaces: { id: string; name: string; path: string }[];
    active?: string;
  }>;
  open?(id: string): Promise<void>;
  pickFolder?(): Promise<string | null>;
  pin?(): Promise<boolean>;
}
export const capture = (title: string, workspaceId: string | null = null) =>
  Item.parse({
    id: "item_" + ulid(),
    title: title.trim(),
    workspaceId,
    status: workspaceId ? "todo" : "inbox",
  });
export const space = (name: string) =>
  Workspace.parse({ id: "ws_" + ulid(), name });
export function groups(d: Data, active?: string) {
  const spaces = d.workspaces
    .filter((w) => !w.deletedAt)
    .sort(
      (a, b) =>
        Number(b.id === active) - Number(a.id === active) ||
        a.sortOrder - b.sortOrder,
    );
  return [null, ...spaces].map((w) => ({
    w,
    items: d.items.filter(
      (i) =>
        !i.deletedAt &&
        (w
          ? i.workspaceId === w.id
          : !spaces.some((s) => s.id === i.workspaceId)),
    ),
  }));
}
const deadline = (i: Task) =>
  i.dueAt
    ? Date.parse(i.dueAt.length === 10 ? i.dueAt + "T23:59:59.999" : i.dueAt)
    : Infinity;
export const ddl = (items: Task[], until = Infinity) =>
  items
    .filter(
      (i) =>
        !i.deletedAt &&
        i.dueAt &&
        !["done", "archived"].includes(i.status) &&
        deadline(i) <= until,
    )
    .sort((a, b) => deadline(a) - deadline(b));
export const cool = (i: Task) =>
  !i.deletedAt &&
  (i.cooldownFriendly ||
    i.tags.some((t) => ["cooldown-friendly", "quick-win"].includes(t)));
export const touch = <T extends Task | Space>(i: T, host: string): T => ({
  ...i,
  revision: i.revision + 1,
  updatedAt: now(),
  lastModifiedBy: host,
});
const stamp = (i: Task | Space) =>
  [
    i.revision.toString().padStart(16, "0"),
    Date.parse(i.updatedAt),
    i.lastModifiedBy,
  ].join("/");
export class Store {
  constructor(
    public fs: StorageAdapter,
    public host: string,
  ) {}
  async save(i: Task | Space) {
    const item = i.id.startsWith("item_"),
      record = (item ? Item : Workspace).parse(i);
    await this.fs.write(
      (item ? "items/" : "workspaces/") + record.id + ".json",
      JSON.stringify(record),
    );
  }
  conflicts: string[] = [];
  async load() {
    this.conflicts = [];
    const raw = await this.fs.read("meta.json"),
      meta = Meta.parse(raw ? JSON.parse(raw) : {});
    if (raw === null) await this.fs.write("meta.json", JSON.stringify(meta));
    const d: Data = { meta, items: [], workspaces: [] };
    for (const dir of ["items", "workspaces"] as const) {
      const schema = dir === "items" ? Item : Workspace;
      const files = (await this.fs.list(dir))
        .filter((f) => f.endsWith(".json"))
        .sort();
      for (const f of files) {
        const path = dir + "/" + f,
          body = await this.fs.read(path);
        if (body === null) continue;
        const a = schema.parse(JSON.parse(body)),
          name = a.id + ".json";
        if (f === name) continue;
        if (!f.startsWith(a.id + ".sync-conflict-")) throw Error(path);
        const other = await this.fs.read(dir + "/" + name);
        let merged = a;
        if (other) {
          const b = schema.parse(JSON.parse(other));
          if (
            [
              "id",
              "title",
              "notes",
              "status",
              "deletedAt",
              "name",
              "workspaceId",
              "subtasks",
              "links",
            ].some((k) => JSON.stringify(a[k]) !== JSON.stringify(b[k]))
          ) {
            this.conflicts.push(path);
            continue;
          }
          merged = touch(stamp(a) > stamp(b) ? a : b, this.host);
          if (dir === "items")
            Object.assign(merged, {
              tags: [...new Set([...(a as Task).tags, ...(b as Task).tags])],
              dueAt: merged.dueAt ?? a.dueAt ?? b.dueAt,
            });
        }
        await this.fs.write("conflicts_archive/" + ulid() + "-" + f, body);
        await this.save(merged);
        await this.fs.remove(path);
      }
      for (const f of await this.fs.list(dir)) {
        if (!f.endsWith(".json") || f.includes(".sync-conflict-")) continue;
        const raw = await this.fs.read(dir + "/" + f);
        if (raw === null) continue;
        const record = schema.parse(JSON.parse(raw));
        if (f !== record.id + ".json") throw Error(f);
        if (dir === "items") d.items.push(record as Task);
        else d.workspaces.push(record as Space);
      }
    }
    return d;
  }
  async merge(input: unknown) {
    const incoming = Snapshot.parse(input),
      current = await this.load();
    for (const key of ["workspaces", "items"] as const)
      for (const i of incoming[key]) {
        const old = current[key].find((x) => x.id === i.id);
        if (
          !old ||
          Date.parse(i.updatedAt) > Date.parse(old.updatedAt) ||
          (i.updatedAt === old.updatedAt && stamp(i) > stamp(old))
        )
          await this.save(i);
      }
    if (
      Date.parse(incoming.meta.updatedAt) > Date.parse(current.meta.updatedAt)
    )
      await this.fs.write("meta.json", JSON.stringify(incoming.meta));
  }
}

const mark = (i: Task) =>
  ({ done: "x", archived: "-", in_progress: "/", todo: " ", inbox: " " })[
    i.status
  ];
const line = (i: Task) =>
  "- [" +
  mark(i) +
  "] " +
  i.title.replace(/\n/g, " ") +
  (i.dueAt ? " [due:: " + i.dueAt + "]" : "") +
  " [priority:: " +
  i.priority +
  "] [tag:: " +
  i.tags.join(", ") +
  "] [cooldown:: " +
  i.cooldownFriendly +
  "] <!-- todo-id:" +
  i.id +
  " -->";
export function markdown(d: Data) {
  return (
    groups(d)
      .map(
        ({ w, items }) =>
          "# " +
          (w?.name ?? "Inbox / 灵感池") +
          " <!-- todo-ws:" +
          (w?.id ?? "inbox") +
          " -->\n" +
          items.map(line).join("\n"),
      )
      .join("\n\n") +
    "\n<!-- quiver " +
    encodeURIComponent(JSON.stringify(d)) +
    " -->"
  );
}
export function parseMarkdown(text: string, current: Data, host: string) {
  const backup = text.match(/<!-- quiver (\S+) -->/)?.[1];
  const data = backup
    ? Snapshot.parse(JSON.parse(decodeURIComponent(backup)))
    : structuredClone(current);
  let ws: string | null | undefined;
  for (const row of text.split(/\r?\n/)) {
    if (row.startsWith("# ")) {
      const key = row.match(/todo-ws:(\S+)/)?.[1];
      ws =
        key === "inbox"
          ? null
          : (data.workspaces.find((w) =>
              key ? w.id === key : w.name === row.slice(2).trim(),
            )?.id ?? null);
      continue;
    }
    const m = row.match(/^- \[([ xX/-])\] (.+)$/);
    if (!m) continue;
    const key = row.match(/todo-id:(\S+)/)?.[1],
      original = data.items.find((i) => i.id === key),
      local = current.items.find((i) => i.id === key);
    if (
      original &&
      line(original) === row &&
      (ws === original.workspaceId ||
        (!data.workspaces.some((w) => w.id === original.workspaceId) &&
          ws === null))
    )
      continue;
    if (local?.deletedAt) continue;
    const title = m[2]
      .split(/ \[(?:due|priority|tag|cooldown|est)::| <!-- todo-id:/)[0]
      .trim();
    const i = { ...(local ?? original ?? capture(title, ws)), title };
    if (key) i.id = key;
    if (ws !== undefined && (!original || original.workspaceId !== ws))
      i.workspaceId = ws;
    if (!original || mark(original) !== m[1]) {
      i.status =
        m[1] === " "
          ? "todo"
          : m[1] === "/"
            ? "in_progress"
            : m[1] === "-"
              ? "archived"
              : "done";
      if (i.status === "todo" && !i.workspaceId) i.status = "inbox";
      i.completedAt = i.status === "done" ? now() : null;
    }
    for (const [, k, v] of row.matchAll(
      /\[(due|priority|tag|cooldown|est)::\s*([^\]]*)\]/g,
    )) {
      if (k === "due") i.dueAt = v || null;
      if (k === "priority") Object.assign(i, { priority: v });
      if (k === "tag")
        i.tags = v
          .split(",")
          .map((t) => t.trim())
          .filter(Boolean);
      if (k === "cooldown") i.cooldownFriendly = v === "true";
      if (k === "est") i.estimatedMinutes = parseInt(v);
    }
    const next = Item.parse(touch(i, host));
    if (original) Object.assign(original, next);
    else data.items.push(next);
  }
  return data;
}
