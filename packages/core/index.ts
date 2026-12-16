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

export const CalendarView = z.enum(["week", "month", "closed"]);
export const TaskSort = z.enum(["default", "due", "priority", "updated"]);
export type CalendarViewMode = z.infer<typeof CalendarView>;
export type TaskSortMode = z.infer<typeof TaskSort>;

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
        calendarView: CalendarView.default("week"),
        taskSort: TaskSort.default("default"),
        foldedWorkspaces: z.record(str, bool).default({}),
        showEmptyWorkspaces: bool.default(false),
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

export type MetaData = z.infer<typeof Meta>;
export type Data = z.infer<typeof Snapshot>;
export type Task = z.infer<typeof Item>;
export type Space = z.infer<typeof Workspace>;

export type WriteExpectation =
  | { mode: "create" }
  | {
      mode: "update";
      revision: number;
      hash?: string;
      baseDeletedAt?: string | null;
      allowDeleted?: boolean;
    }
  | { mode: "unconditional" };

export type WriteRejectReason =
  | "conflict"
  | "deleted"
  | "exists"
  | "busy"
  | "corrupt";

export type ConditionalWriteResult =
  | { ok: true; text: string; hash: string; revision: number | null }
  | {
      ok: false;
      reason: WriteRejectReason;
      currentText: string | null;
      currentHash: string | null;
      currentRevision: number | null;
      message?: string;
    };

export interface StorageAdapter {
  list(dir: string): Promise<string[]>;
  read(path: string): Promise<string | null>;
  write(path: string, text: string): Promise<void>;
  conditionalWrite?(
    path: string,
    text: string,
    expect: WriteExpectation,
  ): Promise<ConditionalWriteResult>;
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

export interface RecordBaseline<T = Task | Space> {
  record: T;
  revision: number;
  hash: string;
  deletedAt: string | null;
}

export interface SaveOptions<T = Task | Space> {
  mode?: "create" | "update" | "auto";
  base?: RecordBaseline<T>;
  allowDeleted?: boolean;
}

export interface MergeReport {
  applied: string[];
  skipped: string[];
  conflicts: { path: string; id: string; reason: string }[];
  failed: { path: string; id: string; error: string }[];
}

// Pure FIPS 180-4 SHA-256 over UTF-8 bytes so browser, Node and Rust share identical hashes.
const K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

const encoder = new TextEncoder();

export function sha256Hex(text: string): string {
  const bytes = encoder.encode(text);
  const len = bytes.length;
  const total = (((len + 9 + 63) >> 6) << 6) || 64;
  const buf = new Uint8Array(total);
  buf.set(bytes);
  buf[len] = 0x80;
  const view = new DataView(buf.buffer);
  const bitLenHi = Math.floor(len / 0x20000000);
  const bitLenLo = (len << 3) >>> 0;
  view.setUint32(total - 8, bitLenHi, false);
  view.setUint32(total - 4, bitLenLo, false);

  let h0 = 0x6a09e667,
    h1 = 0xbb67ae85,
    h2 = 0x3c6ef372,
    h3 = 0xa54ff53a,
    h4 = 0x510e527f,
    h5 = 0x9b05688c,
    h6 = 0x1f83d9ab,
    h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 =
        ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^
        ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^
        (w[i - 15] >>> 3);
      const s1 =
        ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^
        ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^
        (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0,
      b = h1,
      c = h2,
      d = h3,
      e = h4,
      f = h5,
      g = h6,
      h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 =
        ((e >>> 6) | (e << 26)) ^
        ((e >>> 11) | (e << 21)) ^
        ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 =
        ((a >>> 2) | (a << 30)) ^
        ((a >>> 13) | (a << 19)) ^
        ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, "0"))
    .join("");
}

function defaultWriteErrorMessage(reason: WriteRejectReason): string {
  switch (reason) {
    case "conflict":
      return "此任务已在另一端更新";
    case "deleted":
      return "此任务已在另一端删除";
    case "exists":
      return "记录已存在，未覆盖写入";
    case "busy":
      return "文件正被另一端占用，请稍后重试";
    case "corrupt":
      return "无法读取最新版本，已停止覆盖写入";
  }
}

export class StoreWriteError extends Error {
  constructor(
    public readonly reason: WriteRejectReason,
    public readonly path: string,
    public readonly currentText: string | null,
    public readonly currentHash: string | null,
    public readonly currentRevision: number | null,
    message?: string,
  ) {
    super(message || defaultWriteErrorMessage(reason));
    this.name = "StoreWriteError";
  }

  parseTask(): Task | null {
    if (!this.currentText) return null;
    try {
      return Item.parse(JSON.parse(this.currentText));
    } catch {
      return null;
    }
  }

  parseSpace(): Space | null {
    if (!this.currentText) return null;
    try {
      return Workspace.parse(JSON.parse(this.currentText));
    } catch {
      return null;
    }
  }

  parseMeta(): MetaData | null {
    if (!this.currentText) return null;
    try {
      return Meta.parse(JSON.parse(this.currentText));
    } catch {
      return null;
    }
  }
}

function parseVersionHeader(text: string): {
  revision: number | null;
  deletedAt: string | null;
  valid: boolean;
} {
  try {
    const obj = JSON.parse(text);
    if (!obj || typeof obj !== "object" || Array.isArray(obj))
      return { revision: null, deletedAt: null, valid: false };
    const rev = (obj as Record<string, unknown>).revision;
    const del = (obj as Record<string, unknown>).deletedAt;
    const revision =
      typeof rev === "number" && Number.isInteger(rev) && rev >= 0 ? rev : null;
    const deletedAt = typeof del === "string" ? del : null;
    return { revision, deletedAt, valid: true };
  } catch {
    return { revision: null, deletedAt: null, valid: false };
  }
}

export function evaluateCondition(
  currentText: string | null,
  nextText: string,
  expect: WriteExpectation,
): ConditionalWriteResult {
  const nextParsed = parseVersionHeader(nextText);
  if (!nextParsed.valid) {
    return {
      ok: false,
      reason: "corrupt",
      currentText,
      currentHash: currentText === null ? null : sha256Hex(currentText),
      currentRevision:
        currentText === null ? null : parseVersionHeader(currentText).revision,
      message: "待写入内容不是有效 JSON",
    };
  }
  const nextHash = sha256Hex(nextText);

  if (expect.mode === "unconditional") {
    return {
      ok: true,
      text: nextText,
      hash: nextHash,
      revision: nextParsed.revision,
    };
  }

  if (expect.mode === "create") {
    if (currentText !== null) {
      const currentParsed = parseVersionHeader(currentText);
      return {
        ok: false,
        reason: "exists",
        currentText,
        currentHash: sha256Hex(currentText),
        currentRevision: currentParsed.revision,
        message: defaultWriteErrorMessage("exists"),
      };
    }
    return {
      ok: true,
      text: nextText,
      hash: nextHash,
      revision: nextParsed.revision,
    };
  }

  // mode === "update"
  if (currentText === null) {
    return {
      ok: false,
      reason: "deleted",
      currentText: null,
      currentHash: null,
      currentRevision: null,
      message: defaultWriteErrorMessage("deleted"),
    };
  }

  const currentHash = sha256Hex(currentText);
  const currentParsed = parseVersionHeader(currentText);
  if (!currentParsed.valid || currentParsed.revision === null) {
    return {
      ok: false,
      reason: "corrupt",
      currentText,
      currentHash,
      currentRevision: null,
      message: defaultWriteErrorMessage("corrupt"),
    };
  }

  const revMatch = currentParsed.revision === expect.revision;
  const hashMatch = expect.hash === undefined || currentHash === expect.hash;
  const deletedChangedToDeleted =
    currentParsed.deletedAt !== null &&
    !expect.baseDeletedAt &&
    !expect.allowDeleted;

  if (!revMatch || !hashMatch) {
    if (deletedChangedToDeleted) {
      return {
        ok: false,
        reason: "deleted",
        currentText,
        currentHash,
        currentRevision: currentParsed.revision,
        message: defaultWriteErrorMessage("deleted"),
      };
    }
    return {
      ok: false,
      reason: "conflict",
      currentText,
      currentHash,
      currentRevision: currentParsed.revision,
      message: defaultWriteErrorMessage("conflict"),
    };
  }

  if (deletedChangedToDeleted) {
    return {
      ok: false,
      reason: "deleted",
      currentText,
      currentHash,
      currentRevision: currentParsed.revision,
      message: defaultWriteErrorMessage("deleted"),
    };
  }

  return {
    ok: true,
    text: nextText,
    hash: nextHash,
    revision: nextParsed.revision,
  };
}

export class MemoryStorageAdapter implements StorageAdapter {
  private files = new Map<string, string>();
  private watchers = new Set<() => void>();
  private queues = new Map<string, Promise<unknown>>();

  constructor(initial?: Record<string, string>) {
    if (initial) {
      for (const [k, v] of Object.entries(initial)) this.files.set(k, v);
    }
  }

  private enqueue<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    this.queues.set(
      key,
      next.finally(() => {
        if (this.queues.get(key) === next) this.queues.delete(key);
      }),
    );
    return next;
  }

  private emit() {
    for (const fn of this.watchers) fn();
  }

  async list(dir: string): Promise<string[]> {
    const prefix = dir + "/";
    const out: string[] = [];
    for (const key of this.files.keys()) {
      if (key.startsWith(prefix)) {
        const rest = key.slice(prefix.length);
        if (!rest.includes("/")) out.push(rest);
      }
    }
    return out.sort();
  }

  async read(path: string): Promise<string | null> {
    return this.files.get(path) ?? null;
  }

  async write(path: string, text: string): Promise<void> {
    await this.enqueue(path, async () => {
      this.files.set(path, text);
      this.emit();
    });
  }

  async conditionalWrite(
    path: string,
    text: string,
    expect: WriteExpectation,
  ): Promise<ConditionalWriteResult> {
    return this.enqueue(path, async () => {
      const currentText = this.files.get(path) ?? null;
      const evaluated = evaluateCondition(currentText, text, expect);
      if (!evaluated.ok) return evaluated;
      this.files.set(path, text);
      this.emit();
      return evaluated;
    });
  }

  async remove(path: string): Promise<void> {
    await this.enqueue(path, async () => {
      this.files.delete(path);
      this.emit();
    });
  }

  async watch(fn: () => void): Promise<() => void> {
    this.watchers.add(fn);
    return () => {
      this.watchers.delete(fn);
    };
  }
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

const priorityRank: Record<Task["priority"], number> = {
  urgent: 0,
  high: 1,
  medium: 2,
  low: 3,
};

export function sortTasks(items: Task[], mode: TaskSortMode = "default"): Task[] {
  const copy = [...items];
  if (mode === "default") {
    return copy.sort(
      (a, b) =>
        a.sortOrder - b.sortOrder ||
        Date.parse(a.createdAt) - Date.parse(b.createdAt),
    );
  }
  if (mode === "due") {
    return copy.sort(
      (a, b) =>
        deadline(a) - deadline(b) ||
        priorityRank[a.priority] - priorityRank[b.priority] ||
        Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
    );
  }
  if (mode === "priority") {
    return copy.sort(
      (a, b) =>
        priorityRank[a.priority] - priorityRank[b.priority] ||
        deadline(a) - deadline(b) ||
        Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
    );
  }
  return copy.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

export function groups(d: Data, active?: string, sortMode?: TaskSortMode) {
  const mode = sortMode ?? d.meta.preferences.taskSort ?? "default";
  const spaces = d.workspaces
    .filter((w) => !w.deletedAt)
    .sort(
      (a, b) =>
        Number(b.id === active) - Number(a.id === active) ||
        a.sortOrder - b.sortOrder,
    );
  return [null, ...spaces].map((w) => ({
    w,
    items: sortTasks(
      d.items.filter(
        (i) =>
          !i.deletedAt &&
          (w
            ? i.workspaceId === w.id
            : !spaces.some((s) => s.id === i.workspaceId)),
      ),
      mode,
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

export type EditableTaskField =
  | "title"
  | "notes"
  | "dueAt"
  | "priority"
  | "workspaceId"
  | "tags"
  | "cooldownFriendly"
  | "status"
  | "deletedAt";

export interface FieldDiff {
  field: EditableTaskField;
  base: unknown;
  latest: unknown;
  draft: unknown;
  remoteChanged: boolean;
  localChanged: boolean;
  bothChanged: boolean;
}

const DIFF_FIELDS: EditableTaskField[] = [
  "title",
  "notes",
  "dueAt",
  "priority",
  "workspaceId",
  "tags",
  "cooldownFriendly",
  "status",
  "deletedAt",
];

const sameValue = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

export function diffTasks(base: Task, latest: Task, draft: Task): FieldDiff[] {
  const diffs: FieldDiff[] = [];
  for (const field of DIFF_FIELDS) {
    const baseVal = base[field],
      latestVal = latest[field],
      draftVal = draft[field];
    const remoteChanged = !sameValue(baseVal, latestVal);
    const localChanged = !sameValue(baseVal, draftVal);
    if (!remoteChanged && !localChanged) continue;
    const bothChanged =
      remoteChanged && localChanged && !sameValue(latestVal, draftVal);
    diffs.push({
      field,
      base: baseVal,
      latest: latestVal,
      draft: draftVal,
      remoteChanged,
      localChanged,
      bothChanged,
    });
  }
  return diffs;
}

export function applyDraftToLatest(base: Task, latest: Task, draft: Task): Task {
  const merged: Task = structuredClone(latest);
  for (const field of DIFF_FIELDS) {
    if (field === "deletedAt") continue;
    if (!sameValue(base[field], draft[field])) {
      (merged as Record<string, unknown>)[field] = structuredClone(draft[field]);
    }
  }
  if (
    !sameValue(base.workspaceId, draft.workspaceId) &&
    (merged.status === "inbox" || merged.status === "todo")
  ) {
    merged.status = merged.workspaceId ? "todo" : "inbox";
  }
  if (!sameValue(base.status, draft.status)) {
    merged.completedAt = merged.status === "done" ? now() : null;
  }
  return merged;
}

function recordPath(idStr: string) {
  return (idStr.startsWith("item_") ? "items/" : "workspaces/") + idStr + ".json";
}

function isNewer(incoming: Task | Space, existing: Task | Space): boolean {
  if (incoming.revision !== existing.revision)
    return incoming.revision > existing.revision;
  const inTime = Date.parse(incoming.updatedAt),
    exTime = Date.parse(existing.updatedAt);
  if (inTime !== exTime) return inTime > exTime;
  return stamp(incoming) > stamp(existing);
}

export class Store {
  private baselines = new Map<
    string,
    { revision: number; hash: string; deletedAt: string | null }
  >();
  private fallbackQueues = new Map<string, Promise<unknown>>();
  conflicts: string[] = [];

  constructor(
    public fs: StorageAdapter,
    public host: string,
  ) {}

  private enqueueFallback<T>(path: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.fallbackQueues.get(path) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    this.fallbackQueues.set(
      path,
      next.finally(() => {
        if (this.fallbackQueues.get(path) === next)
          this.fallbackQueues.delete(path);
      }),
    );
    return next;
  }

  private async writeConditional(
    path: string,
    text: string,
    expect: WriteExpectation,
  ): Promise<ConditionalWriteResult> {
    if (this.fs.conditionalWrite) {
      return this.fs.conditionalWrite(path, text, expect);
    }
    return this.enqueueFallback(path, async () => {
      const currentText = await this.fs.read(path);
      const evaluated = evaluateCondition(currentText, text, expect);
      if (!evaluated.ok) return evaluated;
      await this.fs.write(path, text);
      return evaluated;
    });
  }

  baselineOf<T extends Task | Space>(record: T): RecordBaseline<T> {
    const path = recordPath(record.id);
    const known = this.baselines.get(path);
    const cloned = structuredClone(record);
    return {
      record: cloned,
      revision: known?.revision ?? record.revision,
      hash: known?.hash ?? sha256Hex(JSON.stringify(record)),
      deletedAt: known?.deletedAt ?? record.deletedAt,
    };
  }

  async create<T extends Task | Space>(
    i: T,
  ): Promise<{ record: T; hash: string }> {
    return this.save(i, { mode: "create" });
  }

  async update<T extends Task | Space>(
    base: RecordBaseline<T>,
    next: T,
    options?: { allowDeleted?: boolean },
  ): Promise<{ record: T; hash: string }> {
    const updated = touch({ ...next, revision: base.revision }, this.host);
    return this.save(updated, {
      mode: "update",
      base,
      allowDeleted: options?.allowDeleted,
    });
  }

  async save<T extends Task | Space>(
    i: T,
    options?: SaveOptions<T>,
  ): Promise<{ record: T; hash: string }> {
    const item = i.id.startsWith("item_"),
      record = (item ? Item : Workspace).parse(i) as T,
      path = recordPath(record.id),
      known = this.baselines.get(path);

    let expect: WriteExpectation;
    if (options?.mode === "create") {
      expect = { mode: "create" };
    } else if (options?.base) {
      expect = {
        mode: "update",
        revision: options.base.revision,
        hash: options.base.hash,
        baseDeletedAt: options.base.deletedAt,
        allowDeleted:
          options.allowDeleted ?? options.base.deletedAt !== null,
      };
    } else if (options?.mode === "update" || known) {
      const rev = known?.revision ?? Math.max(0, record.revision - 1);
      expect = {
        mode: "update",
        revision: rev,
        hash: known?.hash,
        baseDeletedAt: known?.deletedAt ?? null,
        allowDeleted:
          options?.allowDeleted ?? (known?.deletedAt ?? null) !== null,
      };
    } else {
      expect = { mode: "create" };
    }

    if (expect.mode === "update" && record.revision !== expect.revision + 1) {
      throw new Error(
        `修订号异常：预期 ${expect.revision + 1}，实际 ${record.revision}`,
      );
    }

    const text = JSON.stringify(record);
    const res = await this.writeConditional(path, text, expect);
    if (!res.ok) {
      throw new StoreWriteError(
        res.reason,
        path,
        res.currentText,
        res.currentHash,
        res.currentRevision,
        res.message,
      );
    }
    this.baselines.set(path, {
      revision: record.revision,
      hash: res.hash,
      deletedAt: record.deletedAt,
    });
    return { record, hash: res.hash };
  }

  async updateMeta(
    updater: (current: MetaData) => MetaData,
    maxRetries = 4,
  ): Promise<MetaData> {
    let raw = await this.fs.read("meta.json");
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (raw === null) {
        const fresh = Meta.parse(updater(Meta.parse({ lastModifiedBy: this.host })));
        const created = await this.writeConditional(
          "meta.json",
          JSON.stringify(fresh),
          { mode: "create" },
        );
        if (created.ok) {
          this.baselines.set("meta.json", {
            revision: fresh.revision,
            hash: created.hash,
            deletedAt: null,
          });
          return fresh;
        }
        if (created.reason === "exists" && created.currentText !== null) {
          raw = created.currentText;
          continue;
        }
        throw new StoreWriteError(
          created.reason,
          "meta.json",
          created.currentText,
          created.currentHash,
          created.currentRevision,
          created.message,
        );
      }

      const currentHash = sha256Hex(raw);
      const current = Meta.parse(JSON.parse(raw));
      const next = Meta.parse({
        ...updater(structuredClone(current)),
        revision: current.revision + 1,
        updatedAt: now(),
        lastModifiedBy: this.host,
      });
      const res = await this.writeConditional("meta.json", JSON.stringify(next), {
        mode: "update",
        revision: current.revision,
        hash: currentHash,
      });
      if (res.ok) {
        this.baselines.set("meta.json", {
          revision: next.revision,
          hash: res.hash,
          deletedAt: null,
        });
        return next;
      }
      if (res.reason === "conflict" && res.currentText !== null) {
        raw = res.currentText;
        continue;
      }
      throw new StoreWriteError(
        res.reason,
        "meta.json",
        res.currentText,
        res.currentHash,
        res.currentRevision,
        res.message,
      );
    }
    throw new StoreWriteError(
      "conflict",
      "meta.json",
      raw,
      raw ? sha256Hex(raw) : null,
      null,
      "元数据并发冲突，请稍后重试",
    );
  }

  async ensureOrcaWorkspace(info: {
    id: string;
    name: string;
    path: string;
  }): Promise<{ workspace: Space; created: boolean }> {
    const scan = async (): Promise<Space | undefined> => {
      const files = (await this.fs.list("workspaces"))
        .filter((f) => f.endsWith(".json") && !f.includes(".sync-conflict-"))
        .sort();
      for (const f of files) {
        const raw = await this.fs.read("workspaces/" + f);
        if (raw === null) continue;
        const w = Workspace.parse(JSON.parse(raw));
        if (
          w.bindings.some(
            (b) => b.type === "orca-workspace" && b.workspaceId === info.id,
          )
        ) {
          this.baselines.set("workspaces/" + w.id + ".json", {
            revision: w.revision,
            hash: sha256Hex(raw),
            deletedAt: w.deletedAt,
          });
          return w;
        }
      }
      return undefined;
    };

    const existing = await scan();
    if (existing) return { workspace: existing, created: false };

    const created = space(info.name);
    created.lastModifiedBy = this.host;
    created.bindings.push({
      type: "orca-workspace",
      workspaceId: info.id,
      path: info.path,
    });
    await this.create(created);
    return { workspace: created, created: true };
  }

  async load(): Promise<Data> {
    this.conflicts = [];
    let raw = await this.fs.read("meta.json");
    let meta: MetaData;
    if (raw === null) {
      meta = Meta.parse({ lastModifiedBy: this.host });
      const created = await this.writeConditional(
        "meta.json",
        JSON.stringify(meta),
        { mode: "create" },
      );
      if (created.ok) {
        this.baselines.set("meta.json", {
          revision: meta.revision,
          hash: created.hash,
          deletedAt: null,
        });
      } else if (created.reason === "exists" && created.currentText !== null) {
        raw = created.currentText;
        meta = Meta.parse(JSON.parse(raw));
        this.baselines.set("meta.json", {
          revision: meta.revision,
          hash: created.currentHash ?? sha256Hex(raw),
          deletedAt: null,
        });
      } else {
        throw new StoreWriteError(
          created.reason,
          "meta.json",
          created.currentText,
          created.currentHash,
          created.currentRevision,
          created.message,
        );
      }
    } else {
      meta = Meta.parse(JSON.parse(raw));
      this.baselines.set("meta.json", {
        revision: meta.revision,
        hash: sha256Hex(raw),
        deletedAt: null,
      });
    }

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
        const targetPath = dir + "/" + name;
        const other = await this.fs.read(targetPath);
        let merged = a;
        let expect: WriteExpectation = { mode: "create" };
        if (other !== null) {
          const b = schema.parse(JSON.parse(other));
          const bHash = sha256Hex(other);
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
            ].some(
              (k) =>
                JSON.stringify((a as Record<string, unknown>)[k]) !==
                JSON.stringify((b as Record<string, unknown>)[k]),
            )
          ) {
            this.conflicts.push(path);
            continue;
          }
          const winner = stamp(a) > stamp(b) ? a : b;
          merged = touch({ ...winner, revision: b.revision }, this.host);
          if (dir === "items")
            Object.assign(merged, {
              tags: [...new Set([...(a as Task).tags, ...(b as Task).tags])],
              dueAt:
                (merged as Task).dueAt ??
                (a as Task).dueAt ??
                (b as Task).dueAt,
            });
          expect = {
            mode: "update",
            revision: b.revision,
            hash: bHash,
            baseDeletedAt: b.deletedAt,
            allowDeleted: true,
          };
        }

        const archivePath = "conflicts_archive/" + ulid() + "-" + f;
        const archived = await this.writeConditional(archivePath, body, {
          mode: "create",
        });
        if (!archived.ok) {
          this.conflicts.push(path);
          continue;
        }
        const validated = schema.parse(merged);
        const written = await this.writeConditional(
          targetPath,
          JSON.stringify(validated),
          expect,
        );
        if (!written.ok) {
          this.conflicts.push(path);
          continue;
        }
        this.baselines.set(targetPath, {
          revision: validated.revision,
          hash: written.hash,
          deletedAt: validated.deletedAt,
        });
        await this.fs.remove(path);
      }

      for (const f of (await this.fs.list(dir)).sort()) {
        if (!f.endsWith(".json") || f.includes(".sync-conflict-")) continue;
        const path = dir + "/" + f;
        const text = await this.fs.read(path);
        if (text === null) continue;
        const record = schema.parse(JSON.parse(text));
        if (f !== record.id + ".json") throw Error(f);
        this.baselines.set(path, {
          revision: record.revision,
          hash: sha256Hex(text),
          deletedAt: record.deletedAt,
        });
        if (dir === "items") d.items.push(record as Task);
        else d.workspaces.push(record as Space);
      }
    }
    return d;
  }

  async merge(input: unknown): Promise<MergeReport> {
    const incoming = Snapshot.parse(input),
      current = await this.load();
    const report: MergeReport = {
      applied: [],
      skipped: [],
      conflicts: [],
      failed: [],
    };

    // Track existing Orca workspace bindings to avoid duplicate bindings during import.
    const boundOrcaIds = new Map<string, string>();
    for (const w of current.workspaces) {
      if (w.deletedAt) continue;
      for (const b of w.bindings) {
        if (b.type === "orca-workspace" && b.workspaceId)
          boundOrcaIds.set(b.workspaceId, w.id);
      }
    }

    for (const key of ["workspaces", "items"] as const) {
      for (const inc of incoming[key]) {
        const path = recordPath(inc.id);
        const old = current[key].find((x) => x.id === inc.id);

        if (key === "workspaces" && !old) {
          const dupBinding = (inc as Space).bindings.find(
            (b) =>
              b.type === "orca-workspace" &&
              b.workspaceId &&
              boundOrcaIds.has(b.workspaceId),
          );
          if (dupBinding) {
            report.skipped.push(path);
            continue;
          }
        }

        if (old && !isNewer(inc, old)) {
          report.skipped.push(path);
          continue;
        }

        const expect: WriteExpectation = old
          ? {
              mode: "update",
              revision: old.revision,
              hash: this.baselines.get(path)?.hash,
              baseDeletedAt: old.deletedAt,
              allowDeleted: true,
            }
          : { mode: "create" };

        try {
          const res = await this.writeConditional(
            path,
            JSON.stringify(inc),
            expect,
          );
          if (res.ok) {
            this.baselines.set(path, {
              revision: inc.revision,
              hash: res.hash,
              deletedAt: inc.deletedAt,
            });
            if (key === "workspaces" && !inc.deletedAt) {
              for (const b of (inc as Space).bindings) {
                if (b.type === "orca-workspace" && b.workspaceId)
                  boundOrcaIds.set(b.workspaceId, inc.id);
              }
            }
            report.applied.push(path);
          } else {
            report.conflicts.push({
              path,
              id: inc.id,
              reason: res.message || defaultWriteErrorMessage(res.reason),
            });
          }
        } catch (err) {
          report.failed.push({
            path,
            id: inc.id,
            error: String(err),
          });
        }
      }
    }

    const metaNewer =
      incoming.meta.revision > current.meta.revision ||
      (incoming.meta.revision === current.meta.revision &&
        Date.parse(incoming.meta.updatedAt) >
          Date.parse(current.meta.updatedAt));
    if (metaNewer) {
      try {
        const res = await this.writeConditional(
          "meta.json",
          JSON.stringify(incoming.meta),
          {
            mode: "update",
            revision: current.meta.revision,
            hash: this.baselines.get("meta.json")?.hash,
          },
        );
        if (res.ok) {
          this.baselines.set("meta.json", {
            revision: incoming.meta.revision,
            hash: res.hash,
            deletedAt: null,
          });
          report.applied.push("meta.json");
        } else {
          report.conflicts.push({
            path: "meta.json",
            id: "meta",
            reason: res.message || defaultWriteErrorMessage(res.reason),
          });
        }
      } catch (err) {
        report.failed.push({
          path: "meta.json",
          id: "meta",
          error: String(err),
        });
      }
    }

    return report;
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
