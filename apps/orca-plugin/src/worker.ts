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

export default function activate(orca: OrcaWorkerApi) {
  let adapter: NodeFsAdapter | undefined, stop: (() => void) | undefined;
  let lastWorkspace: string | undefined;
  const changed = () => {
    orca.panels.post("quiver.changed", null);
  };
  const subscriptions = [
    orca.events.on("workspace.changed", ({ context }) => {
      if (lastWorkspace !== context?.workspaceId) {
        lastWorkspace = context?.workspaceId;
        changed();
      }
    }),
    orca.events.on("workspace.created", changed),
    orca.events.on("workspace.removed", changed),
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
    const root = String(
      (await orca.storage.get("root")) || join(homedir(), "QuiverTasks"),
    );
    if (op === "settings") return { root };
    if (op === "configure") {
      const next = new NodeFsAdapter(path);
      await next.list("items");
      await orca.storage.set("root", path);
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
      await orca.storage.set(memoryKey(path), value);
      return null;
    }
    if (op === "recall") return (await orca.storage.get(memoryKey(path))) ?? "";
    if (op === "context") {
      const { workspaces } = await orca.host.call("workspace.list", {});
      const { projects } = await orca.host.call("project.list", {});
      const current = await orca.host.call("workspace.readContext", {});
      return {
        spaces: workspaces.map((w) => ({
          id: w.id,
          path: w.path,
          branch: w.branch ?? "",
          name: [projects.find((p) => p.id === w.projectId)?.name, w.name]
            .filter(Boolean)
            .join(" / "),
        })),
        active: current?.workspaceId ?? "",
      };
    }
    if (op === "open")
      return orca.host.call("workspace.open", { workspaceId: path });
    const fs = (adapter ??= new NodeFsAdapter(root));
    if (op === "watch") {
      stop ??= await fs.watch(() => orca.panels.post("quiver.changed", null));
      return null;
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
      for (const sub of subscriptions) sub.dispose();
      stop?.();
    },
  };
}
