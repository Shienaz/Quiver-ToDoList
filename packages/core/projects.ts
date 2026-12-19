import type { Space, Task } from "./model";

export const builtInDomains = [
  ["research", "科研"],
  ["dev", "开发"],
  ["study", "学习"],
  ["life", "生活"],
  ["games", "游戏"],
  ["personal", "个人"],
].map(([id, label]) => ({ id, label }));

export function projectOrder(a: Space, b: Space) {
  return (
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
