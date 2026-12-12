import { NodeFsAdapter } from "@quiver/core/node";
import { homedir } from "node:os";
import { join } from "node:path";
import type { OrcaWorkerApi } from "orca/worker";
export default function activate(orca: OrcaWorkerApi) {
  let adapter: NodeFsAdapter | undefined, stop: (() => void) | undefined;
  orca.panels.handle("quiver.rpc", async (input) => {
    const { op, path, value } = input as Record<string, string>;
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
    if (op === "context") {
      const { workspaces } = await orca.host.call("workspace.list", {});
      const { projects } = await orca.host.call("project.list", {});
      const current = await orca.host.call("workspace.readContext", {});
      return {
        spaces: workspaces.map((w) => ({
          id: w.id,
          path: w.path,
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
    if (op === "remove" && path.includes(".sync-conflict-")) {
      await fs.remove(path);
      return null;
    }
    throw Error("invalid operation");
  });
  return {
    dispose() {
      stop?.();
    },
  };
}
