import { parseMarkdown } from "./markdown";
import { ulid } from "ulid";
import {
  Meta,
  Workspace,
  Item,
  Snapshot,
  space,
  touch,
  type Data,
  type MetaData,
  type Task,
  type Space,
} from "./model";
export * from "./model";
export * from "./planning";
export * from "./reminders";
export * from "./projects";
export * from "./obsidian";
export * from "./focus-timer";
const now = () => new Date().toISOString();

export type WriteExpectation = { checkProject?: boolean } & (
  | { mode: "create" }
  | {
      mode: "update";
      revision: number;
      hash?: string;
      baseDeletedAt?: string | null;
      allowDeleted?: boolean;
    }
  | { mode: "unconditional" }
);

export type WriteRejectReason =
  "conflict" | "deleted" | "exists" | "busy" | "corrupt";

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

export interface ShardBundle {
  meta: string | null;
  items: Record<string, string>;
  workspaces: Record<string, string>;
}

export interface StorageAdapter {
  list(dir: string): Promise<string[]>;
  read(path: string): Promise<string | null>;
  readAll?(): Promise<ShardBundle>;
  write(path: string, text: string): Promise<void>;
  conditionalWrite(
    path: string,
    text: string,
    expect: WriteExpectation,
  ): Promise<ConditionalWriteResult>;
  remove(path: string, expectedHash: string): Promise<boolean>;
  watch(fn: () => void): Promise<() => void>;
}

export interface ResourceCheckInput {
  kind: "folder" | "repo" | "note" | "file" | "url" | "orca-workspace";
  target: string;
  recordedBranch?: string;
}

export interface ResourceStatus {
  exists: boolean;
  kind?: "dir" | "file" | "url" | "workspace" | "missing";
  branch?: string;
  branchChanged?: boolean;
  canOpen: boolean;
  reason?: string;
}

export type DesktopInkMode = "light" | "dark";
export type DesktopMaterial = "glass" | "ink" | "solid";
export type DesktopWindowLayer = "top" | "normal" | "bottom";
export type DesktopSurface = "widget" | "settings";
export type DesktopDockCorner = "top-right" | "bottom-right" | "top-left" | "center";
export type DesktopSettingsSection =
  | "appearance"
  | "obsidian"
  | "reminders"
  | "system";

export interface LiubaiScreen {
  id: string;
  label: string;
  primary: boolean;
  width: number;
  height: number;
  scale: number;
}

export interface DesktopWindowState {
  liubaiMonitor?: string;
  liubaiScreens?: LiubaiScreen[];
  liubaiAvailable?: boolean;
  liubai?: boolean;
  liubaiCompatibility?: boolean;
  liubaiLayout?: number[];
  surface: DesktopSurface;
  widgetMode: boolean;
  miniPill: boolean;
  pinned: boolean;
  windowLayer: DesktopWindowLayer;
  clickThrough: boolean;
  privacyBlur: boolean;
  ink: DesktopInkMode;
  glassOpacity: number;
  material: DesktopMaterial;
}

export interface DesktopBridge {
  setLiubaiMonitor?(id: string): Promise<DesktopWindowState>;
  setLiubai?(enabled: boolean): Promise<DesktopWindowState>;
  setLiubaiCompatibility?(enabled: boolean): Promise<DesktopWindowState>;
  setLiubaiLayout?(positions: number[]): Promise<DesktopWindowState>;
  surface: DesktopSurface;
  getState(): Promise<DesktopWindowState>;
  focusWidget(): Promise<void>;
  openSettings(section?: DesktopSettingsSection): Promise<void>;
  setMiniPill(enabled: boolean): Promise<DesktopWindowState>;
  setWindowLayer(layer: DesktopWindowLayer): Promise<DesktopWindowState>;
  setInk(ink: DesktopInkMode): Promise<DesktopWindowState>;
  setGlassOpacity(opacity: number): Promise<DesktopWindowState>;
  setMaterial(material: DesktopMaterial): Promise<DesktopWindowState>;
  setClickThrough(enabled: boolean): Promise<DesktopWindowState>;
  setPrivacyBlur(enabled: boolean): Promise<DesktopWindowState>;
  dockWindow(corner: DesktopDockCorner): Promise<DesktopWindowState>;
  resetPosition(): Promise<DesktopWindowState>;
  startDrag(): Promise<void>;
  hideWindow(): Promise<void>;
  setTrayStatus(text: string): Promise<void>;
  notify(body: string, title?: string): Promise<void>;
  onDesktopEvent?(
    fn: (event: {
      type: "state" | "settings-section" | "capture";
      state?: DesktopWindowState;
      section?: DesktopSettingsSection;
    }) => void,
  ): () => void;
}

export interface HostBridge {
  storage: StorageAdapter;
  desktop?: DesktopBridge;
  reminderDevice?(): Promise<import("./model").Receiver>;
  settings(): Promise<{ root: string; shortcut?: string }>;
  configure(root: string, shortcut?: string): Promise<void>;
  context?(): Promise<{
    spaces: { id: string; name: string; path: string; branch?: string }[];
    active?: string;
  }>;
  recall?(key: string): Promise<string>;
  remember?(key: string, value: string): Promise<void>;
  open?(id: string): Promise<void>;
  checkResources?(items: ResourceCheckInput[]): Promise<ResourceStatus[]>;
  openResource?(
    item: ResourceCheckInput,
  ): Promise<{ ok: boolean; message?: string }>;
  scanObsidianSource?(
    source: import("./model").ObsidianSourceConfig,
  ): Promise<import("./obsidian").ObsidianScanResult>;
  verifyObsidianNote?(
    source: import("./model").ObsidianSourceConfig,
    link: import("./model").ObsidianNoteLinkData,
  ): Promise<import("./obsidian").ObsidianVerifyResult>;
  openObsidianNote?(
    req: import("./obsidian").ObsidianOpenRequest,
  ): Promise<{ ok: boolean; message?: string; via?: "obsidian" | "file" }>;
  pickFolder?(): Promise<string | null>;
  pickFile?(): Promise<string | null>;
  pin?(): Promise<boolean>;
  onCommand?(fn: (action: string) => void): () => void;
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
  checkProject?: boolean;
}

export interface MergeReport {
  applied: string[];
  skipped: string[];
  conflicts: { path: string; id: string; reason: string }[];
  failed: { path: string; id: string; error: string }[];
}

import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
export const sha256Hex = (text: string) =>
  bytesToHex(sha256(new TextEncoder().encode(text)));

export const isWorkspacePath = (p: string) =>
  p.startsWith("workspaces/") && !p.includes(".sync-conflict-");
export const bindingIds = (w: Space) =>
  w.deletedAt
    ? []
    : w.bindings.flatMap((b) =>
        b.type === "orca-workspace" && b.workspaceId ? [b.workspaceId] : [],
      );

// Call inside the shared workspace lock, after validating the target version.
export async function conflictingBinding(
  fs: StorageAdapter,
  path: string,
  text: string,
): Promise<ConditionalWriteResult | null> {
  const ids = new Set(bindingIds(Workspace.parse(JSON.parse(text))));
  if (!ids.size) return null;
  for (const file of await fs.list("workspaces")) {
    const p = "workspaces/" + file;
    if (p === path || !file.endsWith(".json") || !isWorkspacePath(p)) continue;
    const raw = await fs.read(p);
    if (
      raw &&
      bindingIds(Workspace.parse(JSON.parse(raw))).some((id) => ids.has(id))
    ) {
      return {
        ok: false,
        reason: "conflict",
        currentText: null,
        currentRevision: null,
        currentHash: null,
        message: "Orca 工作区已绑定",
      };
    }
  }
  return null;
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
    (expect.baseDeletedAt !== currentParsed.deletedAt ||
      (nextParsed.deletedAt === null && !expect.allowDeleted));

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
    this.queues.set(key, next);
    const clear = () => {
      if (this.queues.get(key) === next) this.queues.delete(key);
    };
    void next.then(clear, clear);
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

  async readAll(): Promise<ShardBundle> {
    const items: Record<string, string> = {};
    const workspaces: Record<string, string> = {};
    for (const [k, v] of this.files.entries()) {
      if (k.startsWith("items/") && k.endsWith(".json")) {
        const f = k.slice("items/".length);
        if (!f.includes("/")) items[f] = v;
      } else if (k.startsWith("workspaces/") && k.endsWith(".json")) {
        const f = k.slice("workspaces/".length);
        if (!f.includes("/")) workspaces[f] = v;
      }
    }
    return { meta: this.files.get("meta.json") ?? null, items, workspaces };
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
    return this.enqueue(
      isWorkspacePath(path) ? "workspaces/.bindings" : path,
      async () => {
        const currentText = this.files.get(path) ?? null;
        const evaluated = evaluateCondition(currentText, text, expect);
        if (!evaluated.ok) return evaluated;
        if (isWorkspacePath(path)) {
          const dup = await conflictingBinding(this, path, text);
          if (dup) return dup;
        }
        this.files.set(path, text);
        this.emit();
        return evaluated;
      },
    );
  }

  async remove(path: string, expectedHash: string): Promise<boolean> {
    return this.enqueue(path, async () => {
      const raw = this.files.get(path);
      if (raw === undefined || sha256Hex(raw) !== expectedHash) return false;
      this.files.set(
        "conflicts_archive/" + ulid() + "-" + path.split("/").pop(),
        raw,
      );
      this.files.delete(path);
      this.emit();
      return true;
    });
  }
  async watch(fn: () => void): Promise<() => void> {
    this.watchers.add(fn);
    return () => {
      this.watchers.delete(fn);
    };
  }
}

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
  | "estimatedMinutes"
  | "actualMinutes"
  | "focusSessions"
  | "energyLevel"
  | "blocked"
  | "requiredHost"
  | "recurrence"
  | "remindAt"
  | "reminder"
  | "occurrences"
  | "cooldownFriendly"
  | "links"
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
  "estimatedMinutes",
  "actualMinutes",
  "focusSessions",
  "energyLevel",
  "blocked",
  "requiredHost",
  "recurrence",
  "remindAt",
  "reminder",
  "occurrences",
  "cooldownFriendly",
  "links",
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

export function applyDraftToLatest(
  base: Task,
  latest: Task,
  draft: Task,
): Task {
  if (!sameValue(base.occurrences, latest.occurrences))
    throw Error("周期任务已进入下一次，请载入最新任务或另存副本");
  if (
    !sameValue(base.recurrence, latest.recurrence) &&
    ["recurrence", "dueAt", "remindAt", "reminder"].some(
      (k) => !sameValue(base[k], draft[k]),
    )
  )
    throw Error("周期规则已变化，请载入最新任务再修改时间");
  const merged: Task = structuredClone(latest);
  for (const field of DIFF_FIELDS) {
    if (field === "deletedAt") continue;
    // Preserve a concurrent completion when the editor moved an open task.
    if (
      field === "status" &&
      base.workspaceId !== draft.workspaceId &&
      ["inbox", "todo"].includes(base.status) &&
      ["inbox", "todo"].includes(draft.status)
    )
      continue;
    if (!sameValue(base[field], draft[field])) {
      (merged as Record<string, unknown>)[field] = structuredClone(
        draft[field],
      );
    }
  }
  if (
    !sameValue(base.workspaceId, draft.workspaceId) &&
    (merged.status === "inbox" || merged.status === "todo")
  ) {
    merged.status = merged.workspaceId ? "todo" : "inbox";
  }
  // Never attach a concurrent delivery receipt to a newly selected time.
  if (base.remindAt !== draft.remindAt) merged.reminder = draft.reminder;
  if (!sameValue(latest.status, merged.status)) {
    merged.completedAt = merged.status === "done" ? now() : null;
  }
  return merged;
}

function recordPath(idStr: string) {
  return (
    (idStr.startsWith("item_") ? "items/" : "workspaces/") + idStr + ".json"
  );
}

export class Store {
  // A path is mutable. Each object returned to the UI retains its original bytes.
  private readonly snapshots = new WeakMap<
    Task | Space,
    { record: Task | Space; hash: string }
  >();
  private remember(record: Task | Space, hash: string) {
    this.snapshots.set(record, { record: structuredClone(record), hash });
    const path = recordPath(record.id),
      previous = this.baselines.get(path);
    if (
      previous &&
      previous.revision === record.revision &&
      previous.hash !== hash
    )
      this.ambiguousLegacy.add(path);
    this.baselines.set(path, {
      revision: record.revision,
      hash,
      deletedAt: record.deletedAt,
    });
  }
  private baselines = new Map<
    string,
    { revision: number; hash: string; deletedAt: string | null }
  >();
  private readonly metaHashes = new WeakMap<MetaData, string>();
  private readonly ambiguousLegacy = new Set<string>();
  conflicts: string[] = [];

  constructor(
    public fs: StorageAdapter,
    public host: string,
  ) {}

  private writeConditional(
    path: string,
    text: string,
    expect: WriteExpectation,
  ) {
    return this.fs.conditionalWrite(path, text, expect);
  }
  baselineOf<T extends Task | Space>(record: T): RecordBaseline<T> {
    const snapshot = this.snapshots.get(record);
    const cloned = structuredClone((snapshot?.record ?? record) as T);
    return {
      record: cloned,
      revision: cloned.revision,
      hash: snapshot?.hash ?? sha256Hex(JSON.stringify(cloned)),
      deletedAt: cloned.deletedAt,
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
    options?: { allowDeleted?: boolean; checkProject?: boolean },
  ): Promise<{ record: T; hash: string }> {
    if (
      base.record.id !== next.id ||
      base.revision !== base.record.revision ||
      base.deletedAt !== base.record.deletedAt
    )
      throw Error("任务基础版本不匹配");
    const updated = touch({ ...next, revision: base.revision }, this.host);
    return this.save(updated, {
      mode: "update",
      base,
      allowDeleted: options?.allowDeleted,
      checkProject: options?.checkProject,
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
          options.allowDeleted === true && options.base.deletedAt !== null,
      };
    } else if (options?.mode === "update" || known) {
      if (!known || this.ambiguousLegacy.has(path))
        throw new StoreWriteError(
          "conflict",
          path,
          null,
          null,
          null,
          "请重新读取并提供原始版本",
        );
      const rev = known.revision;
      expect = {
        mode: "update",
        revision: rev,
        hash: known?.hash,
        baseDeletedAt: known?.deletedAt ?? null,
        allowDeleted: false,
      };
    } else {
      expect = { mode: "create" };
    }

    if (
      expect.mode === "update" &&
      expect.baseDeletedAt &&
      !record.deletedAt &&
      !expect.allowDeleted
    )
      throw new StoreWriteError("deleted", path, null, null, expect.revision);
    if (expect.mode === "update" && record.revision !== expect.revision + 1) {
      throw new Error(
        `修订号异常：预期 ${expect.revision + 1}，实际 ${record.revision}`,
      );
    }

    if (
      item &&
      (record as Task).workspaceId &&
      (options?.checkProject ||
        options?.mode === "create" ||
        (options?.base &&
          (options.base.record as Task).workspaceId !==
            (record as Task).workspaceId))
    ) {
      expect.checkProject = true;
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
    this.remember(record, res.hash);
    return { record, hash: res.hash };
  }

  async updateMeta(
    updater: (current: MetaData) => MetaData,
    maxRetries = 4,
  ): Promise<MetaData> {
    let raw = await this.fs.read("meta.json");
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (raw === null) {
        const fresh = Meta.parse(
          updater(Meta.parse({ lastModifiedBy: this.host })),
        );
        const created = await this.writeConditional(
          "meta.json",
          JSON.stringify(fresh),
          { mode: "create" },
        );
        if (created.ok) {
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
      const res = await this.writeConditional(
        "meta.json",
        JSON.stringify(next),
        {
          mode: "update",
          revision: current.revision,
          hash: currentHash,
        },
      );
      if (res.ok) {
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
          this.remember(w, sha256Hex(raw));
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
    try {
      const { record } = await this.create(created);
      return { workspace: record, created: true };
    } catch (e) {
      if (e instanceof StoreWriteError && e.reason === "conflict") {
        const winner = await scan();
        if (winner) return { workspace: winner, created: false };
      }
      throw e;
    }
  }

  async load(): Promise<Data> {
    const bundle = this.fs.readAll ? await this.fs.readAll() : null;
    return this.loadBundle(bundle, false);
  }

  // A CLI query must not initialize storage or reconcile sync-conflict copies.
  // Keep the exact same validation and byte baselines as a normal load.
  async loadSnapshot(bundle: ShardBundle): Promise<Data> {
    return this.loadBundle(bundle, true);
  }

  private async loadBundle(
    bundle: ShardBundle | null,
    snapshot: boolean,
  ): Promise<Data> {
    this.conflicts = [];
    let raw = bundle ? bundle.meta : await this.fs.read("meta.json");
    let meta: MetaData;
    if (raw === null) {
      if (snapshot) throw Error("缺少 Quiver 元数据");
      meta = Meta.parse({ lastModifiedBy: this.host });
      const created = await this.writeConditional(
        "meta.json",
        JSON.stringify(meta),
        { mode: "create" },
      );
      if (
        !created.ok &&
        created.reason === "exists" &&
        created.currentText !== null
      ) {
        raw = created.currentText;
        meta = Meta.parse(JSON.parse(raw));
      } else if (!created.ok) {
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
    }

    this.metaHashes.set(meta, sha256Hex(raw ?? JSON.stringify(meta)));
    const d: Data = { meta, items: [], workspaces: [] };
    for (const dir of ["items", "workspaces"] as const) {
      const schema = dir === "items" ? Item : Workspace;
      const preloaded = bundle ? { ...bundle[dir] } : null;
      const files = (
        preloaded ? Object.keys(preloaded) : await this.fs.list(dir)
      )
        .filter((f) => f.endsWith(".json"))
        .sort();
      const conflictFiles = files.filter((f) => f.includes(".sync-conflict-"));
      let mutated = false;
      for (const f of conflictFiles) {
        if (snapshot) {
          this.conflicts.push(dir + "/" + f);
          continue;
        }
        const path = dir + "/" + f,
          body = preloaded ? (preloaded[f] ?? null) : await this.fs.read(path);
        if (body === null) continue;
        const a = schema.parse(JSON.parse(body)),
          name = a.id + ".json";
        if (f === name) continue;
        if (!f.startsWith(a.id + ".sync-conflict-")) throw Error(path);
        const targetPath = dir + "/" + name;
        const other =
          preloaded && !mutated
            ? (preloaded[name] ?? null)
            : await this.fs.read(targetPath);
        let merged = a;
        let expect: WriteExpectation = { mode: "create" };
        if (other !== null) {
          const b = schema.parse(JSON.parse(other));
          const bHash = sha256Hex(other);
          if (
            [
              "id",
              "shortCode",
              "title",
              "notes",
              "status",
              "deletedAt",
              "name",
              "workspaceId",
              "estimatedMinutes",
              "actualMinutes",
              "focusSessions",
              "energyLevel",
              "blocked",
              "requiredHost",
              "recurrence",
              "remindAt",
              "reminder",
              "occurrences",
              "subtasks",
              "links",
              "domainId",
              "goal",
              "pinned",
              "paused",
              "codePrefix",
              "archivedAt",
              "bindings",
              "recentContext",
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
          merged = touch(
            { ...winner, revision: Math.max(a.revision, b.revision) },
            this.host,
          );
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
            allowDeleted: false,
          };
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
        mutated = true;
        if (preloaded) preloaded[name] = written.text;
        if (!(await this.fs.remove(path, sha256Hex(body))))
          this.conflicts.push(path);
        else if (preloaded) delete preloaded[f];
      }

      const finalFiles =
        mutated && !preloaded
          ? (await this.fs.list(dir)).filter((f) => f.endsWith(".json")).sort()
          : (preloaded ? Object.keys(preloaded) : files)
              .filter((f) => f.endsWith(".json"))
              .sort();
      for (const f of finalFiles) {
        if (f.includes(".sync-conflict-")) continue;
        const path = dir + "/" + f;
        const text = preloaded
          ? (preloaded[f] ?? null)
          : await this.fs.read(path);
        if (text === null) continue;
        const record = schema.parse(JSON.parse(text));
        if (f !== record.id + ".json") throw Error(f);
        this.remember(record, sha256Hex(text));
        if (dir === "items") d.items.push(record as Task);
        else d.workspaces.push(record as Space);
      }
    }
    return d;
  }

  async merge(input: unknown): Promise<MergeReport> {
    const current = await this.load();
    const incoming = Snapshot.parse(
      typeof input === "string"
        ? parseMarkdown(input, current, this.host)
        : input,
    );
    const metaHash = this.metaHashes.get(current.meta);
    const report: MergeReport = {
      applied: [],
      skipped: [],
      conflicts: [],
      failed: [],
    };

    const spaces = new Map(current.workspaces.map((w) => [w.id, w]));
    const aliases = new Map<string, string>();
    const blocked = new Set<string>();
    for (const key of ["workspaces", "items"] as const) {
      for (const original of incoming[key]) {
        let inc = original;
        const path = recordPath(inc.id);
        const old = current[key].find((x) => x.id === inc.id);
        const conflict = (reason: string) => {
          if (key === "workspaces") blocked.add(original.id);
          report.conflicts.push({ path, id: original.id, reason });
        };
        if (key === "workspaces") {
          const ids = bindingIds(inc as Space);
          const targets = [...spaces.values()].filter(
            (w) =>
              w.id !== inc.id && bindingIds(w).some((id) => ids.includes(id)),
          );
          if (targets.length) {
            if (
              !old &&
              targets.length === 1 &&
              ids.every((id) => bindingIds(targets[0]).includes(id))
            ) {
              aliases.set(inc.id, targets[0].id);
              report.skipped.push(path);
            } else conflict("工作区绑定存在歧义，请核对后再导入");
            continue;
          }
        } else {
          const task = inc as Task;
          if (task.workspaceId) {
            const target = aliases.get(task.workspaceId) ?? task.workspaceId;
            if (
              blocked.has(task.workspaceId) ||
              !spaces.has(target) ||
              spaces.get(target)?.deletedAt
            ) {
              conflict("所属工作区不可用，请核对后再导入");
              continue;
            }
            inc = { ...task, workspaceId: target };
          }
        }
        if (
          old &&
          !sameValue(old, inc) &&
          (old.revision === inc.revision ||
            (inc.revision > old.revision &&
              Boolean(old.deletedAt) !== Boolean(inc.deletedAt)))
        ) {
          conflict("版本分歧或删除状态不同，已保留本地记录");
          continue;
        }
        if (old && inc.revision <= old.revision) {
          report.skipped.push(path);
          continue;
        }

        const expect: WriteExpectation = old
          ? {
              mode: "update",
              revision: old.revision,
              hash: this.baselineOf(old).hash,
              baseDeletedAt: old.deletedAt,
              allowDeleted: false,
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
            if (key === "workspaces") {
              spaces.set(inc.id, inc as Space);
            }
            report.applied.push(path);
          } else {
            if (key === "workspaces") blocked.add(inc.id);
            report.conflicts.push({
              path,
              id: inc.id,
              reason: res.message || defaultWriteErrorMessage(res.reason),
            });
          }
        } catch (err) {
          if (key === "workspaces") blocked.add(inc.id);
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
      // Importing a snapshot must not delegate notification delivery to another
      // machine, opt this installation in, change lock-screen privacy or alter
      // this device's local Obsidian read-only index scope / privacy exclusions.
      if (current.meta.preferences.reminders)
        incoming.meta.preferences.reminders =
          current.meta.preferences.reminders;
      else delete incoming.meta.preferences.reminders;
      if (current.meta.preferences.obsidianSources)
        incoming.meta.preferences.obsidianSources =
          current.meta.preferences.obsidianSources;
      else delete incoming.meta.preferences.obsidianSources;
      try {
        const res = await this.writeConditional(
          "meta.json",
          JSON.stringify(incoming.meta),
          {
            mode: "update",
            revision: current.meta.revision,
            hash: metaHash,
          },
        );
        if (res.ok) {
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

export { markdown, parseMarkdown } from "./markdown";
