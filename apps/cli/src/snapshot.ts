import {
  Workspace,
  sha256Hex,
  type Store,
  type ShardBundle,
} from "@quiver/core";
import type { NodeFsAdapter } from "@quiver/core/node";
import { CliError, type Request } from "./args";
import { selectProject } from "./scope";

const isTaskId = (value?: string) =>
  !!value && /^item_[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(value);
const isSpaceId = (value: string) =>
  /^ws_[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(value);
const conflict = ".sync-conflict-";

export function creationKey(project: string | null, request: Request) {
  const id = request.flags["request-id"];
  const source = request.source === "mcp" ? "quiver-mcp" : "quiver-cli";
  return id && sha256Hex(JSON.stringify([source, project, id]));
}

function selectConflicts(files: string[], selected: Record<string, string>) {
  for (const f of files) {
    const pos = f.indexOf(conflict);
    if (pos > 0 && Object.hasOwn(selected, f.slice(0, pos) + ".json"))
      selected[f] = "";
  }
}

// A flat store has no project index. Resolve project scope first. For lists,
// inspect a bounded batch of records at a time, keeping only matching bytes.
// A direct task ID only requires its own file. Never merge conflict copies here.
export async function readScope(
  adapter: NodeFsAdapter,
  store: Store,
  request: Request,
  binding?: { projectId: string; signal: AbortSignal },
) {
  const { command, flags, arg } = request;
  const pin = binding?.projectId ?? process.env.QUIVER_PROJECT_ID;
  const bundle: ShardBundle = {
    meta: await adapter.readExisting("meta.json"),
    workspaces: {},
    items: {},
  };
  const warnings = new Set<string>();
  const legacy = new Set<string>();
  const projectFiles = flags.inbox
    ? []
    : await adapter.listExisting("workspaces");
  // An explicit directory can sit inside a more specific project binding.
  // Resolve that binding before applying the pin.
  const explicit = flags.cwd
    ? undefined
    : (pin ??
      (flags.project && isSpaceId(flags.project) ? flags.project : undefined));
  for (const name of projectFiles) {
    if (name.includes(conflict) || (explicit && name !== explicit + ".json"))
      continue;
    try {
      const raw = await adapter.readExisting("workspaces/" + name);
      const space = Workspace.parse(JSON.parse(raw));
      if (space.id + ".json" !== name) throw Error();
      bundle.workspaces[name] = raw;
    } catch {
      if (explicit) throw new CliError("STORAGE", "无法读取指定项目");
      warnings.add("有项目无法读取，项目列表可能不完整");
    }
  }
  if (
    warnings.size &&
    command !== "project list" &&
    (flags.cwd || command === "task add" || command === "progress")
  )
    throw new CliError(
      "SCOPE",
      "无法核实全部项目绑定，请用 --project 指定项目 ID",
    );
  const projects = await store.loadSnapshot(bundle);
  const w =
    command === "project list"
      ? null
      : await selectProject(projects.workspaces, flags, pin);
  if (command !== "project list") {
    const key = w?.id + ".json";
    bundle.workspaces = w ? { [key]: bundle.workspaces[key] } : {};
  }
  selectConflicts(projectFiles, bundle.workspaces);
  const projectId = w?.id ?? null;
  const requestKey = creationKey(projectId, request);
  const target =
    command === "resume"
      ? w?.recentContext?.nextStepTaskId
      : (command === "task get" || command === "progress") && isTaskId(arg)
        ? arg
        : undefined;
  const needTasks =
    !command.startsWith("project ") && (command !== "resume" || !!target);
  if (needTasks) {
    const files = await adapter.listExisting("items");
    const names = files.filter(
      (name) =>
        !name.includes(conflict) && (!target || name === target + ".json"),
    );
    for (let i = 0; i < names.length; i += 12) {
      binding?.signal.throwIfAborted();
      await Promise.all(
        names.slice(i, i + 12).map(async (name) => {
          let raw: string, item;
          try {
            raw = await adapter.readExisting("items/" + name);
            item = JSON.parse(raw);
            if (
              !item ||
              typeof item !== "object" ||
              typeof item.id !== "string" ||
              name !== item.id + ".json"
            )
              throw Error();
          } catch {
            const copy = files.find((f) =>
              f.startsWith(name.slice(0, -5) + conflict),
            );
            let ownCopy = false;
            if (copy && !target) {
              try {
                const candidate = JSON.parse(
                  await adapter.readExisting("items/" + copy),
                );
                ownCopy = (candidate.workspaceId ?? null) === projectId;
              } catch {
                /* Both unreadable: report incomplete scope below. */
              }
            }
            if (target || ownCopy)
              throw new CliError("STORAGE", "指定任务文件损坏或不可读");
            warnings.add("存在无法归属的记录，结果可能不完整");
            return;
          }
          if ((item.workspaceId ?? null) !== projectId) {
            if (requestKey && item.cliCreation?.key === requestKey)
              throw new CliError(
                "CONFLICT",
                "该请求对应的任务已迁移，请核实原任务",
              );
            return;
          }
          if (!Object.hasOwn(item, "revision")) legacy.add(item.id);
          bundle.items[name] = raw;
        }),
      );
    }
    selectConflicts(files, bundle.items);
  }
  binding?.signal.throwIfAborted();
  const data = await store.loadSnapshot(bundle);
  if (store.conflicts.length)
    warnings.add("所选范围存在同步冲突，仅读取主副本");
  if (legacy.size) warnings.add("旧任务缺少原始修订号，修复前仅供读取");
  return { data, w, legacy, warning: [...warnings].join(" · ") || undefined };
}
