import {
  Store,
  deliverReminders,
  Item,
  Meta,
  ObsidianNoteLink,
  ObsidianSource,
  Workspace,
  summarizeStatusBar,
  type Data,
  type ObsidianOpenRequest,
  type ResourceCheckInput,
  type Space,
  type Task,
  type WriteExpectation,
} from "@quiver/core";
import {
  NodeFsAdapter,
  checkLocalResource,
  openLocalResource,
  openObsidianNote,
  scanObsidianSource,
  verifyObsidianNote,
} from "@quiver/core/node";
import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import type { OrcaWorkerApi } from "orca/worker";

function validateExpect(raw: unknown): WriteExpectation {
  if (!raw || typeof raw !== "object") throw Error("invalid expect");
  const obj = raw as Record<string, unknown>;
  if (obj.mode === "create" || obj.mode === "unconditional") {
    return { mode: obj.mode, checkProject: obj.checkProject === true };
  }
  if (obj.mode === "update") {
    if (
      typeof obj.revision !== "number" ||
      !Number.isInteger(obj.revision) ||
      obj.revision < 0
    ) {
      throw Error("invalid revision");
    }
    return {
      mode: "update",
      checkProject: obj.checkProject === true,
      revision: obj.revision,
      hash: typeof obj.hash === "string" ? obj.hash : undefined,
      baseDeletedAt:
        typeof obj.baseDeletedAt === "string" || obj.baseDeletedAt === null
          ? obj.baseDeletedAt
          : undefined,
      allowDeleted:
        typeof obj.allowDeleted === "boolean" ? obj.allowDeleted : undefined,
    };
  }
  throw Error("invalid expect mode");
}

function validateResourceInput(raw: unknown): ResourceCheckInput {
  if (!raw || typeof raw !== "object") throw Error("invalid resource");
  const obj = raw as Record<string, unknown>;
  const kind = obj.kind;
  if (
    kind !== "folder" &&
    kind !== "repo" &&
    kind !== "note" &&
    kind !== "file" &&
    kind !== "url" &&
    kind !== "orca-workspace"
  ) {
    throw Error("invalid resource kind");
  }
  if (typeof obj.target !== "string" || !obj.target.trim()) {
    throw Error("invalid resource target");
  }
  return {
    kind,
    target: obj.target,
    ...(typeof obj.recordedBranch === "string" && obj.recordedBranch.trim()
      ? { recordedBranch: obj.recordedBranch }
      : {}),
  };
}

interface HostContextPayload {
  spaces: { id: string; path: string; branch: string; name: string }[];
  active: string;
}

const CONTEXT_TTL_MS = 1500;
const NOTIFY_DEBOUNCE_MS = 180;
const STATUS_BAR_DEBOUNCE_MS = 280;
const PENDING_COMMAND_TTL_MS = 10000;
const MIDNIGHT_CHECK_MS = 60000;

function localToday(): string {
  const d = new Date();
  return (
    d.getFullYear() +
    "-" +
    String(d.getMonth() + 1).padStart(2, "0") +
    "-" +
    String(d.getDate()).padStart(2, "0")
  );
}

let activeDispose: (() => Promise<void>) | undefined;

export async function deactivate() {
  const fn = activeDispose;
  activeDispose = undefined;
  await fn?.();
}

function parseSnapshotFromBundle(bundle: {
  meta: string | null;
  items: Record<string, string>;
  workspaces: Record<string, string>;
}): Data {
  let meta = Meta.parse({});
  if (bundle.meta) {
    try {
      meta = Meta.parse(JSON.parse(bundle.meta));
    } catch {
      // Fallback to default meta for status bar summary.
    }
  }
  const items: Task[] = [];
  for (const [f, raw] of Object.entries(bundle.items)) {
    if (f.includes(".sync-conflict-")) continue;
    try {
      items.push(Item.parse(JSON.parse(raw)));
    } catch {
      // Ignore unreadable shard in passive status computation.
    }
  }
  const workspaces: Space[] = [];
  for (const [f, raw] of Object.entries(bundle.workspaces)) {
    if (f.includes(".sync-conflict-")) continue;
    try {
      workspaces.push(Workspace.parse(JSON.parse(raw)));
    } catch {
      // Ignore unreadable shard in passive status computation.
    }
  }
  return { meta, items, workspaces };
}

export default function activate(orca: OrcaWorkerApi) {
  if (activeDispose) void activeDispose();
  let adapter: NodeFsAdapter | undefined,
    stop: (() => void | Promise<void>) | undefined;
  let watchPromise: Promise<void> | undefined;
  let cachedRoot: string | undefined;
  let rootPromise: Promise<string> | undefined;
  const memCache = new Map<string, string>();
  let lastWorkspace: string | undefined;
  let notifyTimer: ReturnType<typeof setTimeout> | undefined;
  let statusBarTimer: ReturnType<typeof setTimeout> | undefined;
  let midnightTimer: ReturnType<typeof setInterval> | undefined;
  let lastStatusBarJson = "";
  let lastStatusDay = localToday();
  let cachedSnapshot: Data | undefined;
  let snapshotDirty = true;
  let disposed = false;
  let cachedContext: { data: HostContextPayload; at: number } | undefined;
  let contextEpoch = 0;
  let contextInFlight: Promise<HostContextPayload> | undefined;
  let commandSeq = 0;
  let pendingCommand: { id: number; action: string; at: number } | undefined;

  const getRoot = async (): Promise<string> => {
    if (cachedRoot !== undefined) return cachedRoot;
    rootPromise ??= Promise.resolve(orca.storage.get("root"))
      .then((val) => {
        cachedRoot = String(val || join(homedir(), "QuiverTasks"));
        return cachedRoot;
      })
      .finally(() => {
        rootPromise = undefined;
      });
    return rootPromise;
  };

  const getAdapter = async (): Promise<NodeFsAdapter> => {
    const root = await getRoot();
    return (adapter ??= new NodeFsAdapter(root));
  };

  let identity: Promise<string> | undefined;
  function deviceId() {
    identity ??= (async () => {
      const stored = await orca.storage.get("reminder-device");
      if (typeof stored === "string" && stored) return stored;
      const id = randomUUID();
      await orca.storage.set("reminder-device", id);
      return id;
    })().catch((e) => {
      identity = undefined;
      throw e;
    });
    return identity;
  }
  let scanning = false;
  async function checkReminders() {
    if (scanning || disposed || !orca.host.has("notifications.show")) return;
    scanning = true;
    try {
      const fs = await getAdapter();
      const raw = await fs.read("meta.json");
      if (
        !raw ||
        Meta.parse(JSON.parse(raw)).preferences.reminders?.receiver?.host !==
          "orca"
      )
        return;
      const id = await deviceId();
      if (disposed || fs !== adapter) return;
      let attempted = false;
      await deliverReminders(
        new Store(fs, "orca"),
        { host: "orca", id },
        async (body) => {
          if (disposed || fs !== adapter) return false;
          attempted = true;
          try {
            return (
              await orca.host.call("notifications.show", {
                title: "Quiver",
                body,
              })
            ).delivered;
          } catch {
            return false;
          }
        },
      );
      if (attempted && !disposed) scheduleChanged(true);
    } catch {
      // A read or lock failure is retried on the next native worker tick.
    } finally {
      scanning = false;
    }
  }

  const invalidateContext = () => {
    contextEpoch++;
    cachedContext = undefined;
    contextInFlight = undefined;
  };

  const invalidateSnapshot = () => {
    snapshotDirty = true;
  };

  const computeStatusSummary = async () => {
    let data = cachedSnapshot;
    if (!data || snapshotDirty) {
      const fs = await getAdapter();
      const bundle = await fs.readAll();
      data = parseSnapshotFromBundle(bundle);
      cachedSnapshot = data;
      snapshotDirty = false;
    }
    const activeId = lastWorkspace ?? cachedContext?.data.active ?? undefined;
    lastStatusDay = localToday();
    return summarizeStatusBar(data, activeId, lastStatusDay);
  };

  const refreshStatusBarNow = async () => {
    if (disposed || !orca.host.has("statusBar.update")) return;
    try {
      const summary = await computeStatusSummary();
      if (disposed) return;
      const payload = {
        id: "focus",
        text: summary.text,
        icon: "check" as const,
        tone: summary.tone,
        tooltip: summary.tooltip,
        visible: true,
      };
      const serialized = JSON.stringify(payload);
      if (serialized === lastStatusBarJson) return;
      await orca.host.call("statusBar.update", payload);
      lastStatusBarJson = serialized;
    } catch {
      // Passive status bar update must never disrupt the worker.
    }
  };

  const scheduleStatusBar = (delay = STATUS_BAR_DEBOUNCE_MS) => {
    if (disposed || !orca.host.has("statusBar.update")) return;
    if (statusBarTimer) clearTimeout(statusBarTimer);
    statusBarTimer = setTimeout(() => {
      statusBarTimer = undefined;
      void refreshStatusBarNow();
    }, delay);
  };

  const scheduleChanged = (fromDisk = true) => {
    if (disposed) return;
    if (fromDisk) invalidateSnapshot();
    if (notifyTimer) clearTimeout(notifyTimer);
    notifyTimer = setTimeout(() => {
      notifyTimer = undefined;
      if (!disposed) orca.panels.post("quiver.changed", null);
    }, NOTIFY_DEBOUNCE_MS);
    scheduleStatusBar();
  };

  const ensureWatch = async () => {
    if (disposed || stop) return;
    watchPromise ??= (async () => {
      const fs = await getAdapter();
      if (disposed || stop) return;
      const closer = await fs.watch(() => scheduleChanged(true));
      if (disposed) {
        await closer();
      } else {
        stop = closer;
      }
    })().finally(() => {
      watchPromise = undefined;
    });
    return watchPromise;
  };

  const fetchContextOnce = async (): Promise<HostContextPayload> => {
    const [{ workspaces }, { projects }, current] = await Promise.all([
      orca.host.call("workspace.list", {}),
      orca.host.call("project.list", {}),
      orca.host.call("workspace.readContext", {}),
    ]);
    const projectMap = new Map(projects.map((p) => [p.id, p.name]));
    const active = current?.workspaceId ?? "";
    return {
      spaces: workspaces.map((w) => ({
        id: w.id,
        path: w.path,
        branch: w.branch ?? "",
        name: [w.projectId ? projectMap.get(w.projectId) : undefined, w.name]
          .filter(Boolean)
          .join(" / "),
      })),
      active,
    };
  };

  const getContext = async (): Promise<HostContextPayload> => {
    if (disposed) throw Error("Quiver worker stopped");
    if (cachedContext && Date.now() - cachedContext.at < CONTEXT_TTL_MS) {
      return cachedContext.data;
    }
    if (contextInFlight) return contextInFlight;
    // Each workspace change starts a new generation. Late readers join the
    // current generation instead of returning stale data to the panel.
    const epoch = contextEpoch;
    contextInFlight = (async () => {
      let data: HostContextPayload;
      try {
        data = await fetchContextOnce();
      } catch (e) {
        if (epoch !== contextEpoch) return getContext();
        const err = e as { code?: string; retryAfterMs?: number };
        if (err?.code !== "rate_limited") throw e;
        if (cachedContext) return cachedContext.data;
        const wait = Math.min(Math.max(err.retryAfterMs ?? 500, 150), 2000);
        await new Promise((r) => setTimeout(r, wait));
        if (epoch !== contextEpoch || disposed) return getContext();
        try {
          data = await fetchContextOnce();
        } catch (retryError) {
          if (epoch !== contextEpoch) return getContext();
          throw retryError;
        }
      }
      if (epoch !== contextEpoch || disposed) return getContext();
      lastWorkspace = data.active;
      cachedContext = { data, at: Date.now() };
      return data;
    })().finally(() => {
      if (epoch === contextEpoch) contextInFlight = undefined;
    });
    return contextInFlight;
  };

  const shortcutHint =
    process.platform === "darwin" ? "Option+Cmd+Q" : "Ctrl+Alt+Q";

  const dispatchCommand = async (action: string): Promise<string> => {
    const id = ++commandSeq;
    pendingCommand = { id, action, at: Date.now() };
    orca.panels.post("quiver.command", { id, action });
    const summary = await computeStatusSummary().catch(() => null);
    scheduleStatusBar(50);
    if (action === "quickAdd") {
      return summary
        ? `Quiver 快速添加 · 当前待办 ${summary.openCount} 项（如侧栏未打开，请按 ${shortcutHint} 或点击右下角 Quiver 状态栏）`
        : `Quiver 快速添加（请按 ${shortcutHint} 打开侧栏）`;
    }
    if (action === "showToday") {
      return summary
        ? `Quiver 今日 ${summary.todayCount} 项 · 逾期 ${summary.overdueCount} 项 · 总待办 ${summary.openCount} 项`
        : "Quiver 今日待办";
    }
    if (action === "resumeProject") {
      if (summary?.activeProjectName) {
        return summary.activeNextStep
          ? `${summary.activeProjectName} · 下一步：${summary.activeNextStep}`
          : `${summary.activeProjectName} · 尚未记录下一步，可在 Quiver 侧栏更新进展`;
      }
      return "当前工作区尚未关联 Quiver 项目，请打开侧栏关联或查看项目";
    }
    return "Quiver";
  };

  const subscriptions = [
    orca.events.on("workspace.changed", ({ context }) => {
      // Empty focus is a real transition, distinct from not yet initialized.
      const nextId = context?.workspaceId ?? "";
      if (lastWorkspace !== nextId) {
        lastWorkspace = nextId;
        invalidateContext();
        scheduleChanged(false);
      }
    }),
    orca.events.on("workspace.created", () => {
      invalidateContext();
      scheduleChanged(false);
    }),
    orca.events.on("workspace.removed", ({ workspaceId }) => {
      if (workspaceId === lastWorkspace) lastWorkspace = "";
      invalidateContext();
      scheduleChanged(false);
    }),
    orca.commands.register("quiver.quickAdd", () =>
      dispatchCommand("quickAdd"),
    ),
    orca.commands.register("quiver.showToday", () =>
      dispatchCommand("showToday"),
    ),
    orca.commands.register("quiver.resumeProject", () =>
      dispatchCommand("resumeProject"),
    ),
  ];

  // Initial passive status bar refresh, disk watch, and midnight date check.
  if (orca.host.has("statusBar.update")) {
    scheduleStatusBar(400);
    void ensureWatch().catch(() => {});
    midnightTimer = setInterval(() => {
      if (disposed) return;
      const day = localToday();
      if (day !== lastStatusDay) {
        lastStatusDay = day;
        scheduleStatusBar(50);
      }
    }, MIDNIGHT_CHECK_MS);
    midnightTimer.unref?.();
  }

  const reminderTimer = setInterval(checkReminders, 30000);
  reminderTimer.unref?.();
  void checkReminders();

  subscriptions.push(
    orca.panels.handle("quiver.rpc", async (input) => {
      const {
        op,
        path = "",
        value = "",
        expect,
      } = input as {
        op: string;
        path?: string;
        value?: string;
        expect?: unknown;
      };
      const root = await getRoot();
      if (op === "settings") return { root };
      if (op === "reminderDevice") {
        if (!orca.host.has("notifications.show"))
          throw Error("Orca 未授权通知，请检查插件权限");
        return { host: "orca", id: await deviceId() };
      }
      if (op === "configure") {
        const trimmedPath = path.trim();
        const next = new NodeFsAdapter(trimmedPath);
        await next.list("items");
        await orca.storage.set("root", trimmedPath);
        cachedRoot = trimmedPath;
        memCache.clear();
        const prevStop = stop;
        stop = undefined;
        watchPromise = undefined;
        await prevStop?.();
        adapter = next;
        cachedSnapshot = undefined;
        snapshotDirty = true;
        lastStatusBarJson = "";
        if (orca.host.has("statusBar.update")) {
          void ensureWatch().catch(() => {});
        }
        scheduleStatusBar(50);
        return null;
      }
      if (op === "ackCommand") {
        if (pendingCommand && String(pendingCommand.id) === path) {
          pendingCommand = undefined;
        }
        return null;
      }
      if (op === "takePendingCommand") {
        if (
          pendingCommand &&
          Date.now() - pendingCommand.at < PENDING_COMMAND_TTL_MS
        ) {
          const action = pendingCommand.action;
          pendingCommand = undefined;
          return action;
        }
        pendingCommand = undefined;
        return "";
      }
      const memoryKey = (id: string) =>
        "project-" +
        createHash("sha256")
          .update(JSON.stringify([root, id]))
          .digest("hex");
      if (op === "remember") {
        const key = memoryKey(path);
        memCache.set(key, value);
        await orca.storage.set(key, value);
        return null;
      }
      if (op === "recall") {
        const key = memoryKey(path);
        if (memCache.has(key)) return memCache.get(key)!;
        const val = String((await orca.storage.get(key)) ?? "");
        memCache.set(key, val);
        return val;
      }
      if (op === "context") {
        const prevActive = lastWorkspace;
        const data = await getContext();
        if (
          lastWorkspace !== prevActive ||
          snapshotDirty ||
          !lastStatusBarJson
        ) {
          scheduleStatusBar();
        }
        return data;
      }
      if (op === "open") {
        const epoch = contextEpoch;
        const res = await orca.host.call("workspace.open", {
          workspaceId: path,
        });
        if (epoch === contextEpoch) {
          invalidateContext();
          lastWorkspace = path;
          scheduleChanged(false);
        }
        return res;
      }
      if (op === "checkResources") {
        const parsed = JSON.parse(value);
        if (!Array.isArray(parsed) || parsed.length > 40) {
          throw Error("invalid resources batch");
        }
        const items = parsed.map(validateResourceInput);
        const results = await Promise.all(items.map(checkLocalResource));
        return JSON.parse(JSON.stringify(results));
      }
      if (op === "openResource") {
        const item = validateResourceInput(JSON.parse(value));
        const res = await openLocalResource(item);
        return JSON.parse(JSON.stringify(res));
      }
      if (op === "scanObsidianSource") {
        const source = ObsidianSource.parse(JSON.parse(value));
        const res = await scanObsidianSource(source);
        return JSON.parse(JSON.stringify(res));
      }
      if (op === "verifyObsidianNote") {
        const parsed = JSON.parse(value) as {
          source?: unknown;
          link?: unknown;
        };
        const source = ObsidianSource.parse(parsed.source);
        const link = ObsidianNoteLink.parse(parsed.link);
        const res = await verifyObsidianNote(source, link);
        return JSON.parse(JSON.stringify(res));
      }
      if (op === "openObsidianNote") {
        const parsed = JSON.parse(value) as Partial<ObsidianOpenRequest>;
        if (
          typeof parsed.folderPath !== "string" ||
          typeof parsed.relativePath !== "string" ||
          (parsed.mode !== "obsidian" && parsed.mode !== "file")
        ) {
          throw Error("invalid obsidian open request");
        }
        const req: ObsidianOpenRequest = {
          folderPath: parsed.folderPath,
          relativePath: parsed.relativePath,
          excludeDirs: Array.isArray(parsed.excludeDirs)
            ? parsed.excludeDirs.filter((x): x is string => typeof x === "string")
            : [],
          mode: parsed.mode,
          ...(typeof parsed.vaultName === "string"
            ? { vaultName: parsed.vaultName }
            : {}),
          ...(typeof parsed.vaultRelPath === "string"
            ? { vaultRelPath: parsed.vaultRelPath }
            : {}),
        };
        const res = await openObsidianNote(req);
        return JSON.parse(JSON.stringify(res));
      }
      const fs = (adapter ??= new NodeFsAdapter(root));
      if (op === "watch") {
        await ensureWatch();
        scheduleStatusBar();
        return null;
      }
      if (op === "readAll") {
        const bundle = await fs.readAll();
        if (orca.host.has("statusBar.update")) {
          cachedSnapshot = parseSnapshotFromBundle(bundle);
          snapshotDirty = false;
        }
        return bundle;
      }
      if (op === "list" && ["items", "workspaces"].includes(path))
        return fs.list(path);
      if (
        !/^(meta\.json|(items|workspaces|conflicts_archive)\/[\w.-]+\.json)$/.test(
          path,
        )
      )
        throw Error("invalid shard");
      if (op === "read") return fs.read(path);
      if (op === "write") {
        JSON.parse(value);
        await fs.write(path, value);
        invalidateSnapshot();
        scheduleStatusBar();
        return null;
      }
      if (op === "conditionalWrite") {
        JSON.parse(value);
        const res = await fs.conditionalWrite(
          path,
          value,
          validateExpect(expect),
        );
        if (res.ok) {
          invalidateSnapshot();
          scheduleStatusBar();
        }
        return JSON.parse(JSON.stringify(res));
      }
      if (op === "remove" && path.includes(".sync-conflict-")) {
        const removed = await fs.remove(path, value);
        if (removed) {
          invalidateSnapshot();
          scheduleStatusBar();
        }
        return removed;
      }
      throw Error("invalid operation");
    }),
  );

  const cleanup = async () => {
    if (disposed) return;
    disposed = true;
    if (notifyTimer) clearTimeout(notifyTimer);
    if (statusBarTimer) clearTimeout(statusBarTimer);
    if (midnightTimer) clearInterval(midnightTimer);
    clearInterval(reminderTimer);
    for (const sub of subscriptions) sub.dispose();
    const prevStop = stop;
    stop = undefined;
    await prevStop?.();
  };
  activeDispose = cleanup;
}
