import { z } from "zod";
import { ulid } from "ulid";

const str = z.string(),
  num = z.number(),
  bool = z.boolean(),
  time = str.datetime({ offset: true }),
  now = () => new Date().toISOString();

const id = (prefix: string) =>
  str.regex(new RegExp("^" + prefix + "_[0-7][0-9A-HJKMNP-TV-Z]{25}$"));

const base = {
  schemaVersion: z.literal(1).default(1),
  revision: num.int().nonnegative().default(1),
  updatedAt: time.default(now),
  lastModifiedBy: str.default("local"),
};

const entity = {
  ...base,
  createdAt: time.default(now),
  deletedAt: time.nullable().default(null),
  sortOrder: num.default(0),
};

export const CalendarView = z.enum(["week", "month", "closed"]);
export const TaskSort = z.enum(["default", "due", "priority", "updated"]);
export type CalendarViewMode = z.infer<typeof CalendarView>;
export type TaskSortMode = z.infer<typeof TaskSort>;

export const ResourceKind = z.enum([
  "folder",
  "repo",
  "note",
  "file",
  "url",
  "orca-workspace",
]);
export type ResourceKindType = z.infer<typeof ResourceKind>;

export const ResourceRef = z
  .object({
    id: str.min(1),
    label: str.min(1),
    kind: ResourceKind,
    target: str.min(1),
    branch: str.optional(),
  })
  .passthrough();
export type ResourceRefData = z.infer<typeof ResourceRef>;

export const RecentContext = z
  .object({
    doneSummary: str.default(""),
    blockers: str.default(""),
    nextStepTaskId: id("item").nullable().optional(),
    nextStepText: str.default(""),
    resources: z.array(ResourceRef).default([]),
    updatedAt: time.optional(),
    updatedBy: str.optional(),
  })
  .passthrough();
export type RecentContextData = z.infer<typeof RecentContext>;

const clock = str.regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const ReminderSettings = z
  .object({
    receiver: z
      .object({ host: z.enum(["desktop", "orca"]), id: str.min(1) })
      .nullable(),
    quiet: z.object({ start: clock, end: clock }).nullable(),
    showTitle: bool.default(false),
  })
  .passthrough();
export type ReminderPrefs = z.infer<typeof ReminderSettings>;
export type Receiver = NonNullable<ReminderPrefs["receiver"]>;

export const ObsidianSource = z
  .object({
    id: id("obs"),
    label: str.min(1),
    folderPath: str.min(1),
    workspaceId: id("ws").nullable().default(null),
    excludeDirs: str.array().default([]),
    vaultName: str.optional(),
    enabled: bool.default(true),
    addedAt: time.default(now),
  })
  .passthrough();
export type ObsidianSourceConfig = z.infer<typeof ObsidianSource>;

export const ObsidianNoteLink = z
  .object({
    type: z.literal("obsidian-note"),
    sourceId: str.min(1),
    rootPath: str.min(1),
    relativePath: str.min(1),
    line: num.int().min(1),
    heading: str.optional(),
    rawLine: str.min(1),
    lineHash: str.min(1),
    textHash: str.min(1),
    contextHash: str.min(1),
    fileHash: str.min(1),
    vaultName: str.optional(),
    vaultRelPath: str.optional(),
    indexedAt: time.optional(),
  })
  .passthrough();
export type ObsidianNoteLinkData = z.infer<typeof ObsidianNoteLink>;

export const Meta = z
  .object({
    ...base,
    tags: z
      .array(z.object({ id: str, label: str, color: str }).passthrough())
      .default([]),
    cooldownPresets: z
      .array(
        z
          .object({
            id: str,
            label: str,
            durationMinutes: num,
            defaultFilterTags: str.array(),
          })
          .passthrough(),
      )
      .default([]),
    activeCooldown: z
      .object({ presetId: str, startedAt: time, endsAt: time })
      .passthrough()
      .nullable()
      .default(null),
    preferences: z
      .object({
        reminders: ReminderSettings.optional(),
        obsidianSources: z.array(ObsidianSource).optional(),
        projectView: z.enum(["today", "projects", "inbox", "ddl"]).optional(),
        domains: z
          .array(z.object({ id: str, label: str }).passthrough())
          .optional(),
        defaultSidebarView: z.enum(["workspace", "ddl"]).default("workspace"),
        ddlSoonDays: num.default(3),
        tombstoneRetentionDays: num.default(30),
        obsidianMirrorEnabled: bool.default(false),
        obsidianMirrorPath: str.default("TODO-Board.md"),
        calendarView: CalendarView.default("week"),
        taskSort: TaskSort.default("default"),
        foldedWorkspaces: z.record(str, bool).default({}),
        showEmptyWorkspaces: bool.default(false),
      })
      .passthrough()
      .prefault({}),
  })
  .passthrough();

export const Workspace = z
  .object({
    ...entity,
    id: id("ws"),
    name: str.min(1),
    color: str.default("#498577"),
    icon: str.default("folder"),
    domainId: str.optional(),
    goal: str.optional(),
    pinned: bool.optional(),
    paused: bool.optional(),
    codePrefix: str.optional(),
    recentContext: RecentContext.optional(),
    archivedAt: time.nullable().optional(),
    collapsedDefault: bool.default(false),
    bindings: z
      .array(
        z
          .object({
            type: z.enum([
              "path",
              "orca-workspace",
              "obsidian-folder",
              "vscode-folder",
              "dsh-workspace",
            ]),
            workspaceId: str.optional(),
            displayName: str.optional(),
            branch: str.optional(),
            path: str.optional(),
          })
          .passthrough(),
      )
      .default([]),
  })
  .passthrough();

export const FocusSession = z
  .object({
    startedAt: time,
    endedAt: time,
    minutes: num.positive(),
    mode: z.enum(["focus", "deep", "sprint", "custom"]).default("focus"),
    completed: bool.default(true),
  })
  .passthrough();
export type FocusSessionData = z.infer<typeof FocusSession>;

// Occurrence overrides are sparse. Zod 4 applies defaults even inside
// partial(), so defaults belong only to complete task records.
const taskPatch = z.object({
  title: str.min(1),
  notes: str,
  priority: z.enum(["low", "medium", "high", "urgent"]),
  workspaceId: id("ws").nullable(),
  tags: str.array(),
  energyLevel: z.enum(["low", "medium", "high"]),
  cooldownFriendly: bool,
  estimatedMinutes: num.nullable(),
  actualMinutes: num.nonnegative().optional(),
  requiredHost: z.enum(["orca", "desktop"]).nullable().optional(),
  blocked: bool.optional(),
});
const taskFields = taskPatch.extend({
  notes: taskPatch.shape.notes.default(""),
  priority: taskPatch.shape.priority.default("medium"),
  workspaceId: taskPatch.shape.workspaceId.default(null),
  tags: taskPatch.shape.tags.default([]),
  energyLevel: taskPatch.shape.energyLevel.default("medium"),
  cooldownFriendly: taskPatch.shape.cooldownFriendly.default(false),
  estimatedMinutes: taskPatch.shape.estimatedMinutes.default(null),
});
const dueDate = time.or(str.date());
export const Recurrence = z
  .object({
    unit: z.enum(["day", "week", "month"]),
    interval: num.int().min(1).max(365),
    anchor: dueDate,
    anchorReminder: time.nullable(),
    nextIndex: num.int().nonnegative(),
    // Restore the baseline for fields overridden only in this occurrence.
    restore: taskPatch.partial().optional(),
  })
  .passthrough();
export type RepeatRule = z.infer<typeof Recurrence>;

export const Item = z
  .object({
    ...entity,
    id: id("item"),
    shortCode: str.optional(),
    cliCreation: z.object({
      key: str.regex(/^[0-9a-f]{64}$/),
      fingerprint: str.regex(/^[0-9a-f]{64}$/),
    }).optional(),
    ...taskFields.shape,
    status: z
      .enum(["inbox", "todo", "in_progress", "done", "archived"])
      .default("inbox"),
    dueAt: dueDate.nullable().default(null),
    remindAt: time.nullable().default(null),
    reminder: z
      .object({
        snoozedUntil: time.optional(),
        delivery: z
          .object({
            forAt: time,
            at: time,
            state: z.enum(["sending", "sent", "failed"]),
            token: str,
            host: z.enum(["desktop", "orca"]),
          })
          .optional(),
      })
      .passthrough()
      .optional(),
    recurrence: Recurrence.optional(),
    occurrences: z
      .array(
        z
          .object({
            dueAt: dueDate,
            title: str,
            at: time,
            result: z.enum(["done", "skipped"]),
          })
          .passthrough(),
      )
      .optional(),
    links: z
      .array(
        z
          .object({
            type: z.enum([
              "obsidian-note",
              "obsidian-folder",
              "code-file",
              "url",
            ]),
          })
          .passthrough(),
      )
      .default([]),
    subtasks: z
      .array(
        z
          .object({ id: id("sub"), title: str, done: bool, sortOrder: num })
          .passthrough(),
      )
      .default([]),
    focusSessions: z.array(FocusSession).optional(),
    completedAt: time.nullable().default(null),
  })
  .passthrough();

export const Snapshot = z.object({
  meta: Meta,
  workspaces: Workspace.array(),
  items: Item.array(),
});

export type MetaData = z.infer<typeof Meta>;
export type Data = z.infer<typeof Snapshot>;
export type Task = z.infer<typeof Item>;
export type Space = z.infer<typeof Workspace>;

export const capture = (title: string, workspaceId: string | null = null) =>
  Item.parse({
    id: "item_" + ulid(),
    title: title.trim(),
    workspaceId,
    status: workspaceId ? "todo" : "inbox",
  });

export const space = (name: string) =>
  Workspace.parse({ id: "ws_" + ulid(), name });

export const obsidianSource = (
  label: string,
  folderPath: string,
  options?: {
    workspaceId?: string | null;
    excludeDirs?: string[];
    vaultName?: string;
    enabled?: boolean;
  },
): ObsidianSourceConfig =>
  ObsidianSource.parse({
    id: "obs_" + ulid(),
    label: label.trim(),
    folderPath: folderPath.trim(),
    workspaceId: options?.workspaceId ?? null,
    excludeDirs: options?.excludeDirs ?? [],
    ...(options?.vaultName?.trim()
      ? { vaultName: options.vaultName.trim() }
      : {}),
    enabled: options?.enabled ?? true,
  });

export const resourceRef = (
  kind: ResourceKindType,
  label: string,
  target: string,
  branch?: string,
): ResourceRefData =>
  ResourceRef.parse({
    id: "res_" + ulid(),
    kind,
    label: label.trim(),
    target: target.trim(),
    ...(branch?.trim() ? { branch: branch.trim() } : {}),
  });

const priorityRank: Record<Task["priority"], number> = {
  urgent: 0,
  high: 1,
  medium: 2,
  low: 3,
};

export function sortTasks(
  items: Task[],
  mode: TaskSortMode = "default",
): Task[] {
  const copy = [...items];
  if (mode === "default") {
    return copy.sort(
      (a, b) =>
        a.sortOrder - b.sortOrder ||
        Date.parse(a.createdAt) - Date.parse(b.createdAt),
    );
  }
  if (mode === "due") {
    return copy.sort(
      (a, b) =>
        deadline(a) - deadline(b) ||
        priorityRank[a.priority] - priorityRank[b.priority] ||
        Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
    );
  }
  if (mode === "priority") {
    return copy.sort(
      (a, b) =>
        priorityRank[a.priority] - priorityRank[b.priority] ||
        deadline(a) - deadline(b) ||
        Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
    );
  }
  return copy.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

export function groups(d: Data, active?: string, sortMode?: TaskSortMode) {
  const mode = sortMode ?? d.meta.preferences.taskSort ?? "default";
  const spaces = d.workspaces
    .filter((w) => !w.deletedAt)
    .sort(
      (a, b) =>
        Number(b.id === active) - Number(a.id === active) ||
        a.sortOrder - b.sortOrder,
    );
  return [null, ...spaces].map((w) => ({
    w,
    items: sortTasks(
      d.items.filter(
        (i) =>
          !i.deletedAt &&
          (w
            ? i.workspaceId === w.id
            : !spaces.some((s) => s.id === i.workspaceId)),
      ),
      mode,
    ),
  }));
}

const deadline = (i: Task) =>
  i.dueAt
    ? Date.parse(i.dueAt.length === 10 ? i.dueAt + "T23:59:59.999" : i.dueAt)
    : Infinity;

export const ddl = (items: Task[], until = Infinity) =>
  items
    .filter(
      (i) =>
        !i.deletedAt &&
        i.dueAt &&
        !["done", "archived"].includes(i.status) &&
        deadline(i) <= until,
    )
    .sort((a, b) => deadline(a) - deadline(b));

export const cool = (i: Task) =>
  !i.deletedAt &&
  (i.cooldownFriendly ||
    i.tags.some((t) => ["cooldown-friendly", "quick-win"].includes(t)));

export const touch = <T extends Task | Space>(i: T, host: string): T => ({
  ...i,
  revision: i.revision + 1,
  updatedAt: now(),
  lastModifiedBy: host,
});
