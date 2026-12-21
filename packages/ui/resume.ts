import type {
  ProjectResourceEntry,
  ResourceCheckInput,
  ResourceKindType,
} from "@quiver/core";
import { localDay } from "./calendar";

export const resourceKindLabels: Record<ResourceKindType, string> = {
  folder: "目录",
  repo: "仓库",
  note: "笔记",
  file: "文件",
  url: "链接",
  "orca-workspace": "Orca",
};

export function resourceCheckKey(item: ResourceCheckInput): string {
  return [item.kind, item.target.trim(), item.recordedBranch?.trim() ?? ""].join(
    "::",
  );
}

export function toResourceCheckInput(
  entry: ProjectResourceEntry,
): ResourceCheckInput {
  return {
    kind: entry.kind,
    target: entry.target,
    ...(entry.branch ? { recordedBranch: entry.branch } : {}),
  };
}

export function formatContextDate(iso?: string): string {
  if (!iso || Number.isNaN(Date.parse(iso))) return "";
  const day = localDay(iso);
  const today = localDay();
  if (day === today) return "今天";
  const d = new Date(today + "T12:00:00");
  d.setDate(d.getDate() - 1);
  if (day === localDay(d)) return "昨天";
  const [, m, dd] = day.split("-");
  const thisYear = today.slice(0, 4);
  if (day.startsWith(thisYear)) return `${Number(m)}月${Number(dd)}日`;
  return day;
}

export function defaultResourceLabel(target: string, kind: ResourceKindType) {
  const clean = target.trim();
  if (kind === "url") {
    try {
      const u = new URL(clean);
      return u.hostname || clean.slice(0, 24);
    } catch {
      return clean.slice(0, 24);
    }
  }
  const parts = clean.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || clean.slice(0, 24);
}
