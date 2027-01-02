import {
  capture,
  displayShortCode,
  Item,
  localDayFromIso,
  nextShortCode,
  resolveNextStep,
  sha256Hex,
  Store,
  type Data,
  type Space,
  type Task,
} from "@quiver/core";
import { NodeFsAdapter } from "@quiver/core/node";
import { CliError, type Request } from "./args";
import { available, dataRoot, projectInfo } from "./scope";
import { creationKey, readScope } from "./snapshot";

const projectLine = (w: Space) =>
  w.name + "  " + w.id + (w.paused ? "  [暂停]" : "");
const taskLine = (t: Task, spaces: Space[]) =>
  [
    displayShortCode(t, spaces),
    t.title,
    t.dueAt && localDayFromIso(t.dueAt),
    t.status,
    t.id,
  ]
    .filter(Boolean)
    .join("  ");

export function summary(t: Task, spaces: Space[]) {
  return {
    id: t.id,
    shortCode: displayShortCode(t, spaces),
    title: t.title,
    workspaceId: t.workspaceId,
    revision: t.revision,
    status: t.status,
    priority: t.priority,
    dueAt: t.dueAt,
    blocked: !!t.blocked,
  };
}

function receipt(task: Task, spaces: Space[], piped: boolean) {
  const saved = summary(task, spaces);
  return piped ? { ...saved, title: undefined } : saved;
}

function findTask(tasks: Task[], spaces: Space[], ref: string) {
  const byId = tasks.find((t) => t.id === ref);
  if (byId) return byId;
  const found = tasks.filter(
    (t) => displayShortCode(t, spaces).toUpperCase() === ref.toUpperCase(),
  );
  if (!found.length) throw new CliError("NOT_FOUND", "当前范围内没有这条任务");
  if (found.length > 1)
    throw new CliError("AMBIGUOUS", "短编号重复，请使用任务 ID");
  return found[0];
}

export function resume(w: Space, data: Data) {
  const context = w.recentContext;
  const step = resolveNextStep(w, data.items, data.workspaces);
  const next =
    step.kind === "task"
      ? {
          kind: step.kind,
          task: summary(step.task, data.workspaces),
          text: step.text,
        }
      : step.kind === "stale" || step.kind === "completed"
        ? { kind: step.kind, text: step.fallbackText }
        : { kind: step.kind, text: step.kind === "text" ? step.text : "" };
  const info = {
    project: projectInfo(w),
    goal: w.goal ?? "",
    doneSummary: context?.doneSummary ?? "",
    blockers: context?.blockers ?? "",
    updatedAt: context?.updatedAt ?? null,
    nextStep: next,
  };
  const label =
    next.kind === "stale"
      ? "[原任务已失效] "
      : next.kind === "completed"
        ? "[原任务已完成或归档] "
        : "";
  return {
    data: info,
    text: [
      projectLine(w),
      "目标 " + (info.goal || "—"),
      "进度 " + (info.doneSummary || "—"),
      "阻塞 " + (info.blockers || "—"),
      "下一步 " +
        label +
        (next.task ? next.task.shortCode + " " : "") +
        (next.text || "未指定"),
    ].join("\n"),
  };
}

function draft(request: Request, data: Data, projectId: string | null) {
  const v = request.flags;
  const result = Item.safeParse({
    ...capture(request.arg, projectId),
    shortCode: nextShortCode(data.items, data.workspaces, projectId),
    lastModifiedBy: request.source ?? "cli",
    priority: v.priority ?? "medium",
    dueAt: v.due ?? null,
    notes: v.notes ?? "",
  });
  if (!result.success || (v.due && v.due.length !== 10))
    throw new CliError(
      "USAGE",
      "请检查优先级和截止日期，日期格式为 YYYY-MM-DD",
    );
  return result.data;
}

export function selectTasks(
  tasks: Task[],
  spaces: Space[],
  command: "today" | "task list" | "search",
  keyword: string,
  includeNotes: boolean,
) {
  const today = localDayFromIso(new Date().toISOString());
  const query = keyword.toLowerCase();
  const selected = tasks.filter((t) => {
    if (command === "search") {
      const fields = [t.title, displayShortCode(t, spaces), t.id];
      if (includeNotes) fields.push(t.notes);
      return fields.some((s) => s.toLowerCase().includes(query));
    }
    if (t.status === "done") return false;
    return (
      command !== "today" || (!!t.dueAt && localDayFromIso(t.dueAt) <= today)
    );
  });
  const due = (t: Task) => (t.dueAt ? localDayFromIso(t.dueAt) : "9999-12-31");
  selected.sort(
    (a, b) =>
      due(a).localeCompare(due(b)) ||
      a.sortOrder - b.sortOrder ||
      a.id.localeCompare(b.id),
  );
  return { selected, today };
}

export async function runScoped(
  request: Request,
  store: Store,
  snapshot: Awaited<ReturnType<typeof readScope>>,
  checkLock?: () => Promise<void>,
) {
  const { command, flags: v, arg } = request;
  const { data, w, legacy } = snapshot;
  const spaces = data.workspaces;
  const pin = process.env.QUIVER_PROJECT_ID;
  if (command === "project list") {
    const all = available(spaces, pin);
    return {
      data: { projects: all.map(projectInfo) },
      text: all.map(projectLine).join("\n") || "暂无可用项目",
    };
  }

  const id = w?.id ?? null;
  const project = w ? projectInfo(w) : null;
  const scope = w ? projectLine(w) : "收集箱";
  if (command === "project current" && w)
    return { data: { project }, text: scope };
  if (command === "resume" && w) return resume(w, data);

  const tasks = data.items.filter(
    (t) => t.workspaceId === id && !t.deletedAt && t.status !== "archived",
  );
  if (command === "today" || command === "task list" || command === "search") {
    const { selected, today } = selectTasks(tasks, spaces, command, arg, true);
    return {
      data: {
        project,
        ...(command === "today" ? { date: today } : {}),
        tasks: selected.map((t) => summary(t, spaces)),
      },
      text:
        scope +
        "\n" +
        (selected.map((t) => taskLine(t, spaces)).join("\n") ||
          "没有匹配的任务"),
    };
  }

  const dryRun = !!v["dry-run"];
  const hasConflict = (key: string) =>
    store.conflicts.some((file) => file.startsWith(key + ".sync-conflict-"));
  if (
    (command === "task add" || command === "progress") &&
    id &&
    hasConflict("workspaces/" + id)
  )
    throw new CliError("CONFLICT", "项目存在同步冲突，请先在 Quiver 中处理");
  if (command === "task add") {
    const t = draft(request, data, id);
    const piped = !!(v.stdin || v["stdin-json"]);
    const key = creationKey(id, request);
    if (key) {
      const fingerprint = sha256Hex(
        JSON.stringify([t.title, t.notes, t.priority, t.dueAt]),
      );
      const previous = data.items.filter(
        (item) => item.cliCreation?.key === key,
      );
      if (previous.length) {
        const old = previous[0];
        if (
          previous.length !== 1 ||
          old.deletedAt ||
          old.status === "archived" ||
          hasConflict("items/" + old.id) ||
          old.cliCreation?.fingerprint !== fingerprint
        )
          throw new CliError(
            "CONFLICT",
            "该请求 ID 已使用，输入不一致或原任务不可用",
          );
        return {
          data: {
            project,
            task: receipt(old, spaces, piped),
            etag: store.baselineOf(old).hash,
            replayed: true,
            dryRun,
          },
          text: "已存在  " + displayShortCode(old, spaces) + "  " + old.id,
        };
      }
      t.cliCreation = { key, fingerprint };
    }
    if (dryRun)
      return {
        data: {
          dryRun,
          project,
          title: piped ? undefined : t.title,
          priority: t.priority,
          dueAt: t.dueAt,
        },
        text: "预览新增  " + scope + (piped ? "" : "\n" + t.title),
      };
    if (!checkLock) throw new CliError("CONFLICT", "未获取任务创建锁");
    await checkLock();
    const { record, hash } = await store.create(t);
    return {
      data: {
        project,
        task: receipt(record, spaces, piped),
        etag: hash,
        replayed: false,
      },
      text:
        "已创建  " +
        scope +
        "\n" +
        (piped
          ? record.shortCode + "  " + record.id
          : taskLine(record, spaces)) +
        "\netag " +
        hash,
    };
  }

  const t = findTask(tasks, spaces, arg);
  const base = store.baselineOf(t);
  if (command === "task get") {
    const subtasks = t.subtasks.map(({ title, done }) => ({ title, done }));
    return {
      data: {
        project,
        task: {
          ...summary(t, spaces),
          notes: v["include-notes"] ? t.notes : undefined,
          subtasks,
        },
        etag: base.hash,
      },
      text: [
        scope,
        taskLine(t, spaces),
        v["include-notes"] && t.notes,
        ...subtasks.map((s) => (s.done ? "[x] " : "[ ] ") + s.title),
        "etag " + base.hash,
      ]
        .filter(Boolean)
        .join("\n"),
    };
  }
  if (command !== "progress" || !v.message)
    throw new CliError("USAGE", "需要进度消息");
  if (legacy.has(t.id))
    throw new CliError("STORAGE", "任务缺少原始修订号，请先核实并修复旧记录");
  if (hasConflict("items/" + t.id))
    throw new CliError("CONFLICT", "任务存在同步冲突，请先在 Quiver 中处理");
  if (t.status === "done")
    throw new CliError("CONFLICT", "不能修改已完成的任务");
  if (base.hash !== v["if-match"])
    throw new CliError("CONFLICT", "任务已变化，请重新读取后确认进度");
  const message = v.message.trim();
  if (dryRun)
    return {
      data: {
        dryRun,
        project,
        task: receipt(t, spaces, !!(v.stdin || v["stdin-json"])),
      },
      text: "预览追加  " + scope + "\n" + t.id,
    };
  const entry = "[进度 " + new Date().toISOString() + "] " + message;
  const { record, hash } = await store.update(
    base,
    { ...t, notes: t.notes ? t.notes + "\n" + entry : entry },
    { checkProject: true },
  );
  return {
    data: {
      project,
      task: receipt(record, spaces, !!(v.stdin || v["stdin-json"])),
      etag: hash,
    },
    text: "已追加进度  " + scope + "\n" + record.id + "\netag " + hash,
  };
}

export async function execute(request: Request) {
  const write =
    (request.command === "task add" || request.command === "progress") &&
    !request.flags["dry-run"];
  const readOnly = process.env.QUIVER_READ_ONLY;
  if (write && readOnly !== undefined && readOnly !== "0")
    throw new CliError("SCOPE", "当前命令行会话为只读模式");
  const adapter = new NodeFsAdapter(await dataRoot(request.flags.root));
  const store = new Store(adapter, "cli");
  const run = async (checkLock?: () => Promise<void>) => {
    const snapshot = await readScope(adapter, store, request);
    const result = await runScoped(request, store, snapshot, checkLock);
    return { ...result, warning: snapshot.warning };
  };
  return request.command === "task add" && write
    ? adapter.withTaskCreationLock(run)
    : run();
}
