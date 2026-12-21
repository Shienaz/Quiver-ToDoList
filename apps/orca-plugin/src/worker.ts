import {
  Item,
  Meta,
  Workspace,
  summarizeStatusBar,
  type Data,
  type ResourceCheckInput,
  type Space,
  type Task,
  type WriteExpectation,
} from "@quiver/core";
import {
  NodeFsAdapter,
  checkLocalResource,
  openLocalResource,
} from "@quiver/core/node";
import { createHash } from "node:crypto";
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
  let adapter: NodeFsAdapter | undefined, stop: (() => void) | undefined;
  let cachedRoot: string | undefined;
  let rootPromise: Promise<string> | undefined;
  const memCache = new Map<string, string>();
  let lastWorkspace: string | undefined;
  let notifyTimer: ReturnType<typeof setTimeout> | undefined;
  let statusBarTimer: ReturnType<typeof setTimeout> | undefined;
  let lastStatusBarJson = "";
  let disposed = false;
  let cachedContext: { data: HostContextPayload; at: number } | undefined;
  let contextInFlight: Promise<HostContextPayload> | undefined;
  let pendingCommand: { action: string; at: number } | undefined;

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

  const invalidateContext = () => {
    cachedContext = undefined;
  };

  const computeStatusSummary = async () => {
    const fs = await getAdapter();
    const bundle = await fs.readAll();
    const data = parseSnapshotFromBundle(bundle);
    const activeId = lastWorkspace ?? cachedContext?.data.active ?? undefined;
    return summarizeStatusBar(data, activeId);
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

  const scheduleChanged = () => {
    if (notifyTimer) clearTimeout(notifyTimer);
    notifyTimer = setTimeout(() => {
      notifyTimer = undefined;
      orca.panels.post("quiver.changed", null);
    }, NOTIFY_DEBOUNCE_MS);
    scheduleStatusBar();
  };

  const fetchContextOnce = async (): Promise<HostContextPayload> => {
    const [{ workspaces }, { projects }, current] = await Promise.all([
      orca.host.call("workspace.list", {}),
      orca.host.call("project.list", {}),
      orca.host.call("workspace.readContext", {}),
    ]);
    const projectMap = new Map(projects.map((p) => [p.id, p.name]));
    const active = current?.workspaceId ?? "";
    if (active) lastWorkspace = active;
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
    if (cachedContext && Date.now() - cachedContext.at < CONTEXT_TTL_MS) {
      return cachedContext.data;
    }
    if (contextInFlight) return contextInFlight;
    contextInFlight = (async () => {
      try {
        const data = await fetchContextOnce();
        cachedContext = { data, at: Date.now() };
        return data;
      } catch (e) {
        const err = e as { code?: string; retryAfterMs?: number };
        if (err?.code === "rate_limited") {
          if (cachedContext) return cachedContext.data;
          const wait = Math.min(Math.max(err.retryAfterMs ?? 500, 150), 2000);
          await new Promise((r) => setTimeout(r, wait));
          const data = await fetchContextOnce();
          cachedContext = { data, at: Date.now() };
          return data;
        }
        throw e;
      }
    })().finally(() => {
      contextInFlight = undefined;
    });
    return contextInFlight;
  };

  const dispatchCommand = async (action: string): Promise<string> => {
    pendingCommand = { action, at: Date.now() };
    orca.panels.post("quiver.command", { action });
    const summary = await computeStatusSummary().catch(() => null);
    scheduleStatusBar(50);
    if (action === "quickAdd") {
      return summary
        ? `Quiver 快速添加 · 当前待办 ${summary.openCount} 项（如侧栏未打开，请按 Ctrl+Alt+Q 或点击右下角 Quiver 状态栏）`
        : "Quiver 快速添加（请按 Ctrl+Alt+Q 打开侧栏）";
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
      if (lastWorkspace !== context?.workspaceId) {
        lastWorkspace = context?.workspaceId;
        invalidateContext();
        scheduleChanged();
      }
    }),
    orca.events.on("workspace.created", () => {
      invalidateContext();
      scheduleChanged();
    }),
    orca.events.on("workspace.removed", () => {
      invalidateContext();
      scheduleChanged();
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

  // Initial passive status bar refresh when the host supports statusBar.update.
  scheduleStatusBar(400);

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
    if (op === "configure") {
      const next = new NodeFsAdapter(path);
      await next.list("items");
      await orca.storage.set("root", path);
      cachedRoot = path;
      memCache.clear();
      stop?.();
      stop = undefined;
      adapter = next;
      lastStatusBarJson = "";
      scheduleStatusBar(50);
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
      const data = await getContext();
      scheduleStatusBar();
      return data;
    }
    if (op === "open") {
      invalidateContext();
      lastWorkspace = path;
      const res = await orca.host.call("workspace.open", { workspaceId: path });
      scheduleStatusBar();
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
    const fs = (adapter ??= new NodeFsAdapter(root));
    if (op === "watch") {
      stop ??= await fs.watch(scheduleChanged);
      scheduleStatusBar();
      return null;
    }
    if (op === "readAll") return fs.readAll();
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
      if (res.ok) scheduleStatusBar();
      return JSON.parse(JSON.stringify(res));
    }
    if (op === "remove" && path.includes(".sync-conflict-")) {
      const removed = await fs.remove(path, value);
      if (removed) scheduleStatusBar();
      return removed;
    }
    throw Error("invalid operation");
  });
  return {
    dispose() {
      disposed = true;
      if (notifyTimer) clearTimeout(notifyTimer);
      if (statusBarTimer) clearTimeout(statusBarTimer);
      for (const sub of subscriptions) sub.dispose();
      stop?.();
    },
  };
}
