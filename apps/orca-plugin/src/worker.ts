import type { WriteExpectation } from "@quiver/core";
import { NodeFsAdapter } from "@quiver/core/node";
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

interface HostContextPayload {
  spaces: { id: string; path: string; branch: string; name: string }[];
  active: string;
}

const CONTEXT_TTL_MS = 1500;
const NOTIFY_DEBOUNCE_MS = 180;

export default function activate(orca: OrcaWorkerApi) {
  let adapter: NodeFsAdapter | undefined, stop: (() => void) | undefined;
  let cachedRoot: string | undefined;
  let rootPromise: Promise<string> | undefined;
  const memCache = new Map<string, string>();
  let lastWorkspace: string | undefined;
  let notifyTimer: ReturnType<typeof setTimeout> | undefined;
  let cachedContext: { data: HostContextPayload; at: number } | undefined;
  let contextInFlight: Promise<HostContextPayload> | undefined;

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

  const invalidateContext = () => {
    cachedContext = undefined;
  };

  const scheduleChanged = () => {
    if (notifyTimer) clearTimeout(notifyTimer);
    notifyTimer = setTimeout(() => {
      notifyTimer = undefined;
      orca.panels.post("quiver.changed", null);
    }, NOTIFY_DEBOUNCE_MS);
  };

  const fetchContextOnce = async (): Promise<HostContextPayload> => {
    const [{ workspaces }, { projects }, current] = await Promise.all([
      orca.host.call("workspace.list", {}),
      orca.host.call("project.list", {}),
      orca.host.call("workspace.readContext", {}),
    ]);
    const projectMap = new Map(projects.map((p) => [p.id, p.name]));
    return {
      spaces: workspaces.map((w) => ({
        id: w.id,
        path: w.path,
        branch: w.branch ?? "",
        name: [w.projectId ? projectMap.get(w.projectId) : undefined, w.name]
          .filter(Boolean)
          .join(" / "),
      })),
      active: current?.workspaceId ?? "",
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
  ];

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
      return null;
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
    if (op === "context") return getContext();
    if (op === "open") {
      invalidateContext();
      return orca.host.call("workspace.open", { workspaceId: path });
    }
    const fs = (adapter ??= new NodeFsAdapter(root));
    if (op === "watch") {
      stop ??= await fs.watch(scheduleChanged);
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
      return null;
    }
    if (op === "conditionalWrite") {
      JSON.parse(value);
      const res = await fs.conditionalWrite(
        path,
        value,
        validateExpect(expect),
      );
      return JSON.parse(JSON.stringify(res));
    }
    if (op === "remove" && path.includes(".sync-conflict-")) {
      return fs.remove(path, value);
    }
    throw Error("invalid operation");
  });
  return {
    dispose() {
      if (notifyTimer) clearTimeout(notifyTimer);
      for (const sub of subscriptions) sub.dispose();
      stop?.();
    },
  };
}
