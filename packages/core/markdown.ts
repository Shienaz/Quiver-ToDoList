import {
  groups,
  capture,
  Item,
  Snapshot,
  touch,
  type Task,
  type Data,
} from "./model";
import { advanceOccurrence } from "./planning";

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
    ) {
      if (local) Object.assign(original, local);
      continue;
    }
    if (local?.deletedAt) throw Error("Markdown 导入冲突，任务已删除 · " + key);
    const title = m[2]
      .split(/ \[(?:due|priority|tag|cooldown|est)::| <!-- todo-id:/)[0]
      .trim();
    const i = { ...(original ?? local ?? capture(title, ws)), title };
    if (original && title === original.title.replace(/\n/g, " ").trim())
      i.title = original.title;
    if (original && !row.includes("[due::")) i.dueAt = null;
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
      i.completedAt = i.status === "done" ? new Date().toISOString() : null;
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
    const merged = structuredClone(local ?? i);
    if (original && local) {
      const equal = (a: unknown, b: unknown) =>
        JSON.stringify(a) === JSON.stringify(b);
      if (
        !equal(original.occurrences, local.occurrences) ||
        !equal(original.recurrence, local.recurrence)
      )
        throw Error("Markdown 导入冲突，周期任务已变更 · " + local.title);
      for (const field of [
        "title",
        "priority",
        "dueAt",
        "tags",
        "cooldownFriendly",
        "estimatedMinutes",
        "workspaceId",
        "status",
      ] as const) {
        if (equal(i[field], original[field]) || equal(i[field], local[field]))
          continue;
        if (!equal(local[field], original[field]))
          throw Error("Markdown 导入冲突 · " + local.title + " · " + field);
        Object.assign(merged, { [field]: i[field] });
        if (field === "status") merged.completedAt = i.completedAt;
      }
      if (
        merged.workspaceId !== local.workspaceId &&
        ["inbox", "todo"].includes(merged.status)
      )
        merged.status = merged.workspaceId ? "todo" : "inbox";
      if (equal(merged, local)) {
        Object.assign(original, local);
        continue;
      }
    } else if (local) {
      throw Error("Markdown 缺少可核对的原始记录 · " + local.id);
    }
    const completed =
      merged.recurrence &&
      merged.status === "done" &&
      original?.status !== "done";
    const record = completed
      ? advanceOccurrence({ ...merged, status: "todo" }, "done")
      : merged;
    const next = Item.parse(touch(record, host));
    if (original) {
      if (completed) delete original.reminder;
      Object.assign(original, next);
    } else data.items.push(next);
  }
  return data;
}
