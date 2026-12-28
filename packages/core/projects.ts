import type {
  Data,
  RecentContextData,
  ResourceKindType,
  ResourceRefData,
  Space,
  Task,
} from "./model";

export const builtInDomains = [
  ["research", "科研"],
  ["dev", "开发"],
  ["study", "学习"],
  ["life", "生活"],
  ["games", "游戏"],
  ["personal", "个人"],
].map(([id, label]) => ({ id, label }));

const domainCodeMap: Record<string, string> = {
  research: "RES",
  dev: "DEV",
  study: "STD",
  life: "LIFE",
  games: "GAME",
  personal: "PER",
};

export function projectOrder(a: Space, b: Space) {
  return (
    Number(!!a.paused) - Number(!!b.paused) ||
    Number(!!b.pinned) - Number(!!a.pinned) ||
    a.sortOrder - b.sortOrder ||
    a.id.localeCompare(b.id)
  );
}

export function assignedTo(t: Task, workspaceId: string | null): Task {
  return {
    ...t,
    workspaceId,
    status:
      t.status === "todo" || t.status === "inbox"
        ? workspaceId
          ? "todo"
          : "inbox"
        : t.status,
  };
}

export function owners(spaces: Space[], id: string) {
  return spaces.filter(
    (s) =>
      !s.deletedAt &&
      s.bindings.some(
        (b) => b.type === "orca-workspace" && b.workspaceId === id,
      ),
  );
}

export function jumpTarget(
  project: Space,
  projects: Space[],
  available: string[],
  active?: string,
  last?: string,
) {
  const valid = new Set(
    project.bindings.flatMap((b) =>
      b.type === "orca-workspace" &&
      b.workspaceId &&
      available.includes(b.workspaceId) &&
      owners(projects, b.workspaceId).length === 1
        ? [b.workspaceId]
        : [],
    ),
  );
  if (project.deletedAt || project.archivedAt) return;
  if (active && valid.has(active)) return active;
  if (last && valid.has(last)) return last;
  if (valid.size === 1) return [...valid][0];
}

export function isSafeUrl(raw: string): boolean {
  const t = raw.trim();
  if (!t || /[\r\n\0]/.test(t)) return false;
  try {
    const u = new URL(t);
    if (u.protocol === "http:" || u.protocol === "https:") {
      return Boolean(u.hostname);
    }
    if (u.protocol === "mailto:") {
      return Boolean(u.pathname.trim());
    }
    if (u.protocol === "obsidian:") {
      return Boolean(u.hostname || u.pathname.replace(/^\/+/, ""));
    }
    return false;
  } catch {
    return false;
  }
}

export function normalizeResourceKey(
  target: string,
  kind: ResourceKindType,
): string {
  const trimmed = target.trim();
  if (kind === "url") return trimmed;
  const normalized = trimmed.replace(/\\/g, "/").replace(/\/+$/, "");
  return normalized || (trimmed.startsWith("/") || trimmed.startsWith("\\") ? "/" : "");
}

export function normalizeCodePrefix(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const compact = trimmed.replace(/[\s\-_/\\:：]+/g, "");
  if (!compact) return "";
  const ascii = compact
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 8);
  if (ascii.length >= 2 || ascii.length === compact.length) return ascii;
  return compact.slice(0, 4);
}

export function projectCodePrefix(w?: Space | null): string {
  if (!w) return "INB";
  if (w.codePrefix?.trim()) {
    const custom = normalizeCodePrefix(w.codePrefix);
    if (custom) return custom;
  }
  const tokens = w.name.match(/[A-Za-z][A-Za-z0-9]*/g);
  if (tokens && tokens.length) {
    const joined = tokens[0].toUpperCase().slice(0, 4);
    if (joined.length >= 2) return joined;
    const multi = tokens.join("").toUpperCase().slice(0, 4);
    if (multi.length >= 2) return multi;
  }
  if (w.domainId && domainCodeMap[w.domainId]) {
    return domainCodeMap[w.domainId];
  }
  return "PRJ";
}

export function nextShortCode(
  items: Task[],
  workspaces: Space[],
  workspaceId: string | null,
): string {
  const w = workspaceId
    ? workspaces.find((x) => x.id === workspaceId && !x.deletedAt)
    : null;
  const prefix = projectCodePrefix(w);
  const head = prefix + "-";
  let max = 0;
  for (const item of items) {
    const code = item.shortCode?.trim();
    if (!code || !code.startsWith(head)) continue;
    const tail = code.slice(head.length);
    if (/^\d+$/.test(tail)) {
      const n = Number(tail);
      if (n > max) max = n;
    }
  }
  return head + String(max + 1);
}

export function displayShortCode(task: Task, workspaces: Space[]): string {
  if (task.shortCode?.trim()) return task.shortCode.trim();
  const w = task.workspaceId
    ? workspaces.find((x) => x.id === task.workspaceId && !x.deletedAt)
    : null;
  return projectCodePrefix(w) + "-" + task.id.slice(-4).toUpperCase();
}

export function hasRecentContext(w: Space): boolean {
  const rc = w.recentContext;
  if (!rc) return false;
  return Boolean(
    rc.doneSummary.trim() ||
      rc.blockers.trim() ||
      rc.nextStepText.trim() ||
      rc.nextStepTaskId ||
      rc.resources.length > 0,
  );
}

export type ResolvedNextStep =
  | { kind: "task"; task: Task; code: string; text: string }
  | {
      kind: "completed";
      task: Task;
      code: string;
      fallbackText: string;
    }
  | { kind: "stale"; taskId: string; fallbackText: string }
  | { kind: "text"; text: string }
  | { kind: "none" };

export function resolveNextStep(
  w: Space,
  items: Task[],
  workspaces: Space[],
): ResolvedNextStep {
  const rc = w.recentContext;
  if (!rc) return { kind: "none" };
  if (rc.nextStepTaskId) {
    const task = items.find((i) => i.id === rc.nextStepTaskId);
    if (!task || task.deletedAt || task.workspaceId !== w.id) {
      return {
        kind: "stale",
        taskId: rc.nextStepTaskId,
        fallbackText: rc.nextStepText.trim(),
      };
    }
    const code = displayShortCode(task, workspaces);
    if (task.status === "done" || task.status === "archived") {
      return {
        kind: "completed",
        task,
        code,
        fallbackText: rc.nextStepText.trim(),
      };
    }
    return { kind: "task", task, code, text: task.title };
  }
  if (rc.nextStepText.trim()) {
    return { kind: "text", text: rc.nextStepText.trim() };
  }
  return { kind: "none" };
}

export interface ProjectResourceEntry {
  id: string;
  label: string;
  kind: ResourceKindType;
  target: string;
  branch?: string;
  source: "context" | "binding";
  bindingIndex?: number;
}

export function projectResources(w: Space): ProjectResourceEntry[] {
  const out: ProjectResourceEntry[] = [];
  const seen = new Set<string>();
  const push = (entry: ProjectResourceEntry) => {
    const key = normalizeResourceKey(entry.target, entry.kind);
    if (seen.has(key)) return;
    seen.add(key);
    out.push(entry);
  };
  for (const r of w.recentContext?.resources ?? []) {
    push({
      id: r.id,
      label: r.label,
      kind: r.kind,
      target: r.target,
      branch: r.branch,
      source: "context",
    });
  }
  w.bindings.forEach((b, idx) => {
    if (b.type === "orca-workspace") return;
    if (!b.path) return;
    const kind: ResourceKindType =
      b.type === "obsidian-folder" ? "note" : "folder";
    push({
      id: "binding-" + idx,
      label: b.displayName || b.path.split(/[\\/]/).filter(Boolean).pop() || b.path,
      kind,
      target: b.path,
      branch: b.branch,
      source: "binding",
      bindingIndex: idx,
    });
  });
  return out;
}

export function normalizeRecentContext(
  rc?: Partial<RecentContextData> | null,
): RecentContextData | undefined {
  if (!rc) return undefined;
  const resources: ResourceRefData[] = (rc.resources ?? []).filter(
    (r) => r.label.trim() && r.target.trim(),
  );
  const next: RecentContextData = {
    doneSummary: (rc.doneSummary ?? "").trim(),
    blockers: (rc.blockers ?? "").trim(),
    nextStepTaskId: rc.nextStepTaskId ?? null,
    nextStepText: (rc.nextStepText ?? "").trim(),
    resources,
    ...(rc.updatedAt ? { updatedAt: rc.updatedAt } : {}),
    ...(rc.updatedBy ? { updatedBy: rc.updatedBy } : {}),
  };
  if (
    !next.doneSummary &&
    !next.blockers &&
    !next.nextStepTaskId &&
    !next.nextStepText &&
    !next.resources.length
  ) {
    return undefined;
  }
  return next;
}

function truncateText(s: string, max: number): string {
  const clean = s.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return clean.slice(0, Math.max(1, max - 1)) + "…";
}

function truncateMultiline(s: string, max: number): string {
  const clean = s
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
  if (clean.length <= max) return clean;
  return clean.slice(0, Math.max(1, max - 1)) + "…";
}

export function localDayFromIso(iso: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const d = new Date(iso);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export interface StatusBarSummary {
  text: string;
  tooltip: string;
  tone: "neutral" | "accent" | "danger";
  todayCount: number;
  overdueCount: number;
  openCount: number;
  activeProjectName?: string;
  activeNextStep?: string;
}

export function summarizeStatusBar(
  data: Data,
  activeOrcaWorkspaceId?: string,
  todayDay?: string,
): StatusBarSummary {
  const today =
    todayDay ??
    (() => {
      const d = new Date();
      return (
        d.getFullYear() +
        "-" +
        String(d.getMonth() + 1).padStart(2, "0") +
        "-" +
        String(d.getDate()).padStart(2, "0")
      );
    })();
  const archivedIds = new Set(
    data.workspaces
      .filter((w) => !w.deletedAt && w.archivedAt)
      .map((w) => w.id),
  );
  const openItems = data.items.filter(
    (i) =>
      !i.deletedAt &&
      !["done", "archived"].includes(i.status) &&
      !(i.workspaceId && archivedIds.has(i.workspaceId)),
  );
  let todayCount = 0;
  let overdueCount = 0;
  for (const item of openItems) {
    if (!item.dueAt) continue;
    const day = localDayFromIso(item.dueAt);
    if (day < today) overdueCount++;
    else if (day === today) todayCount++;
  }
  const openCount = openItems.length;

  const matched = activeOrcaWorkspaceId
    ? owners(data.workspaces, activeOrcaWorkspaceId).filter((w) => !w.archivedAt)
    : [];
  const activeProject = matched.length === 1 ? matched[0] : undefined;
  const nextStep = activeProject
    ? resolveNextStep(activeProject, data.items, data.workspaces)
    : { kind: "none" as const };
  const activeNextStep =
    nextStep.kind === "task"
      ? `${nextStep.code} ${nextStep.text}`
      : nextStep.kind === "text"
        ? nextStep.text
        : undefined;

  let text: string;
  let tone: "neutral" | "accent" | "danger" = "neutral";
  if (overdueCount > 0 && activeNextStep) {
    text = `逾期 ${overdueCount} · ${truncateText(activeNextStep, 20)}`;
    tone = "danger";
  } else if (activeNextStep) {
    text = `下一步: ${truncateText(activeNextStep, 24)}`;
    tone = "accent";
  } else if (overdueCount > 0) {
    text =
      todayCount > 0
        ? `Quiver · 逾期 ${overdueCount} · 今日 ${todayCount}`
        : `Quiver · 逾期 ${overdueCount}`;
    tone = "danger";
  } else if (todayCount > 0) {
    text = `Quiver · 今日 ${todayCount}`;
    tone = "accent";
  } else if (openCount > 0) {
    text = `Quiver · ${openCount} 待办`;
    tone = "neutral";
  } else {
    text = "Quiver";
    tone = "neutral";
  }

  const tipParts: string[] = [];
  if (activeProject) {
    tipParts.push(
      `项目：${activeProject.name}${activeProject.paused ? "（已暂停）" : ""}`,
    );
    if (activeNextStep) tipParts.push(`下一步：${activeNextStep}`);
    else if (nextStep.kind === "completed")
      tipParts.push("下一步任务已完成，待选下一项");
  }
  tipParts.push(
    `今日 ${todayCount} · 逾期 ${overdueCount} · 总待办 ${openCount}`,
  );
  tipParts.push("点击开关 Quiver 侧栏");

  return {
    text: truncateText(text, 60),
    tooltip: truncateMultiline(tipParts.join("\n"), 240),
    tone,
    todayCount,
    overdueCount,
    openCount,
    activeProjectName: activeProject?.name,
    activeNextStep,
  };
}

function mergeResources(
  baseList: ResourceRefData[],
  latestList: ResourceRefData[],
  draftList: ResourceRefData[],
): ResourceRefData[] {
  const same = (a: unknown, b: unknown) =>
    JSON.stringify(a) === JSON.stringify(b);
  const baseMap = new Map(baseList.map((r) => [r.id, r]));
  const draftMap = new Map(draftList.map((r) => [r.id, r]));
  const out: ResourceRefData[] = [];
  const seen = new Set<string>();

  for (const latestItem of latestList) {
    const baseItem = baseMap.get(latestItem.id);
    const draftItem = draftMap.get(latestItem.id);
    if (!baseItem) {
      // Added remotely: keep remote item (prefer draft only if same id was edited)
      out.push(structuredClone(draftItem ?? latestItem));
      seen.add(latestItem.id);
    } else if (!draftItem) {
      // Removed locally: omit unless remote modified it? Local explicit delete removes it.
      continue;
    } else if (!same(baseItem, draftItem)) {
      // Modified locally
      out.push(structuredClone(draftItem));
      seen.add(latestItem.id);
    } else {
      // Unchanged locally: preserve latest remote state
      out.push(structuredClone(latestItem));
      seen.add(latestItem.id);
    }
  }
  for (const draftItem of draftList) {
    if (seen.has(draftItem.id)) continue;
    const baseItem = baseMap.get(draftItem.id);
    if (!baseItem || !same(baseItem, draftItem)) {
      // Added locally (or modified locally after remote deleted it)
      out.push(structuredClone(draftItem));
      seen.add(draftItem.id);
    }
  }
  return out;
}

export function applySpaceDraftToLatest(
  base: Space,
  latest: Space,
  draft: Space,
): Space {
  const same = (a: unknown, b: unknown) =>
    JSON.stringify(a) === JSON.stringify(b);
  const merged: Space = structuredClone(latest);
  for (const field of [
    "name",
    "domainId",
    "goal",
    "pinned",
    "paused",
    "codePrefix",
    "archivedAt",
    "sortOrder",
    "bindings",
  ] as const) {
    if (!same(base[field], draft[field])) {
      (merged as Record<string, unknown>)[field] = structuredClone(
        draft[field],
      );
    }
  }
  if (!same(base.recentContext, draft.recentContext)) {
    const bRc = base.recentContext;
    const lRc = latest.recentContext;
    const dRc = draft.recentContext;
    const bNext = [bRc?.nextStepTaskId ?? null, bRc?.nextStepText ?? ""];
    const dNext = [dRc?.nextStepTaskId ?? null, dRc?.nextStepText ?? ""];
    const lNext = [lRc?.nextStepTaskId ?? null, lRc?.nextStepText ?? ""];
    const [nextStepTaskId, nextStepText] = !same(bNext, dNext)
      ? (dNext as [string | null, string])
      : (lNext as [string | null, string]);
    const nextRc: RecentContextData = {
      doneSummary: !same(bRc?.doneSummary ?? "", dRc?.doneSummary ?? "")
        ? (dRc?.doneSummary ?? "")
        : (lRc?.doneSummary ?? ""),
      blockers: !same(bRc?.blockers ?? "", dRc?.blockers ?? "")
        ? (dRc?.blockers ?? "")
        : (lRc?.blockers ?? ""),
      nextStepTaskId,
      nextStepText,
      resources: mergeResources(
        bRc?.resources ?? [],
        lRc?.resources ?? [],
        dRc?.resources ?? [],
      ),
      ...(dRc?.updatedAt
        ? { updatedAt: dRc.updatedAt }
        : lRc?.updatedAt
          ? { updatedAt: lRc.updatedAt }
          : {}),
      ...(dRc?.updatedBy
        ? { updatedBy: dRc.updatedBy }
        : lRc?.updatedBy
          ? { updatedBy: lRc.updatedBy }
          : {}),
    };
    merged.recentContext = normalizeRecentContext(nextRc);
  }
  return merged;
}
