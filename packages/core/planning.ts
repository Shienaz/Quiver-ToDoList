import {
  cool,
  Recurrence,
  type RepeatRule,
  type Space,
  type Task,
} from "./model";

const two = (n: number) => String(n).padStart(2, "0");
export function localInput(iso: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  return dateKey(d) + "T" + two(d.getHours()) + ":" + two(d.getMinutes());
}
function dateKey(d: Date) {
  return (
    String(d.getFullYear()).padStart(4, "0") +
    "-" +
    two(d.getMonth() + 1) +
    "-" +
    two(d.getDate())
  );
}
const localDate = (due: string) =>
  new Date(due.length === 10 ? due + "T12:00" : due);
const dayNumber = (d: Date) =>
  Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000;

// Always compute from the original anchor. Jan 31 -> Feb 28 -> Mar 31.
// Shift the reminder by calendar days so e.g. the evening before stays the evening before.
export function occurrenceDates(rule: RepeatRule) {
  const start = localDate(rule.anchor),
    d = new Date(start);
  const n = rule.interval * rule.nextIndex;
  if (rule.unit === "month") {
    d.setDate(1);
    d.setMonth(d.getMonth() + n);
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    d.setDate(Math.min(start.getDate(), last));
  } else d.setDate(d.getDate() + n * (rule.unit === "week" ? 7 : 1));
  return {
    dueAt: rule.anchor.length === 10 ? dateKey(d) : d.toISOString(),
    remindAt: shiftReminder(rule.anchorReminder, start, d),
  };
}

function shiftReminder(iso: string | null, from: Date, to: Date) {
  if (!iso) return null;
  const rem = new Date(iso);
  rem.setDate(rem.getDate() + dayNumber(to) - dayNumber(from));
  return rem.toISOString();
}

export type RepeatChoice = Pick<RepeatRule, "unit" | "interval">;
const restoredFields = [
  "title",
  "notes",
  "workspaceId",
  "priority",
  "tags",
  "energyLevel",
  "estimatedMinutes",
  "cooldownFriendly",
  "requiredHost",
  "blocked",
] as const;

export function planTask(
  base: Task,
  draft: Task,
  repeat: RepeatChoice | null,
  scope: "one" | "following" | "future",
): Task {
  const old = base.recurrence;
  const future = scope === "future" && !!old;
  const next = future ? { ...base } : { ...draft };
  if (!future && draft.remindAt !== base.remindAt) delete next.reminder;
  if (!repeat) {
    delete next.recurrence;
    return next;
  }
  if (!draft.dueAt) throw Error("请为周期任务选择截止日期");
  if (["done", "archived"].includes(draft.status))
    throw Error("请先重新打开任务再设置周期");
  const changed =
    !old || old.unit !== repeat.unit || old.interval !== repeat.interval;
  const restore = { ...old?.restore };
  for (const k of restoredFields) {
    if (JSON.stringify(base[k]) === JSON.stringify(draft[k])) continue;
    if (future) {
      Object.assign(restore, { [k]: draft[k] });
    } else if (old && scope === "one") {
      if (!(k in restore))
        Object.assign(restore, {
          [k]: base[k] ?? (k === "blocked" ? false : null),
        });
    } else delete restore[k];
  }
  if (old && scope === "one" && changed)
    throw Error("修改重复频率时请选择本次及后续");
  // The rule always points at the next occurrence. The live task may be an exception.
  const dateChanged = base.dueAt !== draft.dueAt;
  const rebase = changed || (scope !== "one" && dateChanged);
  const rule: RepeatRule = rebase
    ? {
        unit: repeat.unit,
        interval: repeat.interval,
        anchor: draft.dueAt,
        anchorReminder: draft.remindAt,
        nextIndex: future && dateChanged ? 0 : 1,
      }
    : { ...old };
  if (future && rebase && base.remindAt === draft.remindAt)
    rule.anchorReminder = shiftReminder(
      old.anchorReminder,
      localDate(old.anchor),
      localDate(rule.anchor),
    );
  if (future && base.remindAt !== draft.remindAt) {
    rule.anchorReminder = shiftReminder(
      draft.remindAt,
      localDate(occurrenceDates(rule).dueAt),
      localDate(rule.anchor),
    );
  } else if (
    !rebase &&
    scope === "following" &&
    base.remindAt !== draft.remindAt
  ) {
    rule.anchorReminder = shiftReminder(
      draft.remindAt,
      localDate(draft.dueAt),
      localDate(rule.anchor),
    );
  }
  if (
    future &&
    dateChanged &&
    base.dueAt &&
    localDate(draft.dueAt) <= localDate(base.dueAt)
  )
    throw Error("后续首次截止日期需晚于本次");
  next.recurrence = Recurrence.parse({
    ...rule,
    restore: Object.keys(restore).length ? restore : undefined,
  });
  return next;
}

export function advanceOccurrence(
  task: Task,
  result: "done" | "skipped",
  now = new Date(),
): Task {
  if (
    !task.recurrence ||
    !task.dueAt ||
    task.deletedAt ||
    ["done", "archived"].includes(task.status)
  )
    throw Error("此任务没有可推进的周期");
  const { restore, ...rule } = task.recurrence;
  const recurrence = { ...rule, nextIndex: rule.nextIndex + 1 };
  const next = { ...task, ...restore, ...occurrenceDates(rule), recurrence };
  delete next.reminder;
  return {
    ...next,
    status: next.workspaceId ? "todo" : "inbox",
    completedAt: null,
    subtasks: task.subtasks.map((s) => ({ ...s, done: false })),
    occurrences: [
      ...(task.occurrences ?? []),
      { dueAt: task.dueAt, title: task.title, result, at: now.toISOString() },
    ],
  };
}

const energy = { low: 1, medium: 2, high: 3 };
export function recommend(
  items: Task[],
  spaces: Space[],
  options: {
    host: string;
    minutes: number;
    energy: Task["energyLevel"];
    cooldown: boolean;
  },
): Task[] {
  const projects = new Map(spaces.map((w) => [w.id, w]));
  const pinned = (t: Task) =>
    Number(!!t.workspaceId && !!projects.get(t.workspaceId)?.pinned);
  const day = (t: Task) =>
    t.dueAt ? dateKey(localDate(t.dueAt)) : "9999-12-31";
  return items
    .filter((t) => {
      const w = t.workspaceId && projects.get(t.workspaceId);
      return (
        !t.deletedAt &&
        !["done", "archived"].includes(t.status) &&
        !t.blocked &&
        (!t.workspaceId || (w && !w.archivedAt && !w.deletedAt && !w.paused)) &&
        (!t.requiredHost || t.requiredHost === options.host) &&
        (!options.cooldown || cool(t)) &&
        energy[t.energyLevel] <= energy[options.energy] &&
        t.estimatedMinutes !== null &&
        t.estimatedMinutes > 0 &&
        t.estimatedMinutes <= options.minutes
      );
    })
    .sort(
      (a, b) =>
        day(a).localeCompare(day(b)) ||
        a.estimatedMinutes! - b.estimatedMinutes! ||
        pinned(b) - pinned(a) ||
        a.sortOrder - b.sortOrder,
    );
}
