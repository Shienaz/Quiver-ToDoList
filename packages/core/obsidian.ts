import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  ObsidianNoteLink,
  type ObsidianNoteLinkData,
  type ObsidianSourceConfig,
  type Task,
} from "./model";

export interface ObsidianIndexedTask {
  sourceId: string;
  relativePath: string;
  line: number;
  heading: string;
  title: string;
  rawLine: string;
  status: "todo" | "in_progress" | "done" | "archived";
  isSubtask: boolean;
  tags: string[];
  dueAt: string | null;
  lineHash: string;
  textHash: string;
  contextHash: string;
  fileHash: string;
  vaultName?: string;
  vaultRelPath?: string;
}

export interface ObsidianScanResult {
  sourceId: string;
  rootPath: string;
  vaultName?: string;
  scannedFiles: number;
  excludedEntries: number;
  skippedSymlinks: number;
  truncated: boolean;
  scannedAt: string;
  tasks: ObsidianIndexedTask[];
  error?: string;
}

export interface ObsidianCandidate {
  relativePath: string;
  absPath: string;
  line: number;
  heading: string;
  rawLine: string;
  status: "todo" | "in_progress" | "done" | "archived";
  lineHash: string;
  textHash: string;
  contextHash: string;
  fileHash: string;
  vaultName?: string;
  vaultRelPath?: string;
}

export type ObsidianVerifyStatus =
  | "exact"
  | "line-moved"
  | "relocated"
  | "ambiguous"
  | "missing-line"
  | "missing"
  | "excluded"
  | "error";

export interface ObsidianVerifyResult {
  status: ObsidianVerifyStatus;
  canOpen: boolean;
  fileChanged: boolean;
  lineMoved: boolean;
  matchKind?: "exact" | "file-hash" | "line-hash" | "text-context";
  currentPath?: string;
  currentAbsPath?: string;
  currentLine?: number;
  currentHeading?: string;
  currentRawLine?: string;
  currentStatus?: "todo" | "in_progress" | "done" | "archived";
  currentFileHash?: string;
  currentLineHash?: string;
  currentTextHash?: string;
  currentContextHash?: string;
  vaultName?: string;
  vaultRelPath?: string;
  candidates?: ObsidianCandidate[];
  reason?: string;
}

export interface ObsidianOpenRequest {
  folderPath: string;
  relativePath: string;
  excludeDirs: string[];
  mode: "obsidian" | "file";
  vaultName?: string;
  vaultRelPath?: string;
}

export interface ScannedMarkdownFile {
  relativePath: string;
  absPath: string;
  fileHash: string;
  tasks: ObsidianIndexedTask[];
  vaultName?: string;
  vaultRelPath?: string;
}

export const ALWAYS_EXCLUDED_SEGMENTS = new Set([
  ".git",
  ".obsidian",
  ".trash",
  "node_modules",
]);

export const OBSIDIAN_MAX_FILES = 2000;
export const OBSIDIAN_MAX_FILE_BYTES = 2 * 1024 * 1024;
export const OBSIDIAN_MAX_DEPTH = 16;

const hashUtf8 = (text: string) =>
  bytesToHex(sha256(new TextEncoder().encode(text)));

export function sha256BytesHex(bytes: Uint8Array): string {
  return bytesToHex(sha256(bytes));
}

export function normalizeRelPosix(raw: string): string {
  return raw
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "")
    .replace(/\/{2,}/g, "/");
}

export function normalizeExcludeDirs(raw: readonly string[] | undefined): string[] {
  if (!raw?.length) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const clean = normalizeRelPosix(item);
    if (!clean) continue;
    const segs = clean.split("/");
    if (segs.some((s) => !s || s === "." || s === "..")) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

export function parseExcludeDirsInput(text: string): string[] {
  return normalizeExcludeDirs(text.split(/[\r\n,，;；]+/));
}

export function isPathExcluded(
  relPosix: string,
  excludeDirs: readonly string[],
): boolean {
  const clean = normalizeRelPosix(relPosix);
  if (!clean) return false;
  const segs = clean.split("/");
  if (segs.some((s) => s === ".." || ALWAYS_EXCLUDED_SEGMENTS.has(s.toLowerCase()))) {
    return true;
  }
  const lower = clean.toLowerCase();
  const lowerSegs = segs.map((s) => s.toLowerCase());
  for (const ex of normalizeExcludeDirs(excludeDirs)) {
    const exLower = ex.toLowerCase();
    if (!exLower.includes("/")) {
      if (lowerSegs.includes(exLower)) return true;
    } else if (lower === exLower || lower.startsWith(exLower + "/")) {
      return true;
    }
  }
  return false;
}

export function isValidCalendarDate(date: string): boolean {
  const m = date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const y = Number(m[1]),
    mo = Number(m[2]),
    d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === mo - 1 &&
    dt.getUTCDate() === d
  );
}

const TASK_LINE_RE =
  /^([ \t]*)(?:[-*+]|(?:\d+[.)]))[ \t]+\[([ xX/\-])\][ \t]+(.+)$/;

export function normalizeTaskText(rawLine: string): string {
  const m = rawLine.match(TASK_LINE_RE);
  const body = m ? m[3] : rawLine;
  return body.replace(/[ \t]+/g, " ").trim();
}

function isTagBoundaryChar(ch: string): boolean {
  return (
    ch === "" ||
    ch === " " ||
    ch === "\t" ||
    ch === "\r" ||
    ch === "\n" ||
    ch === "(" ||
    ch === "[" ||
    ch === "（" ||
    ch === "【"
  );
}

function isTagStopChar(ch: string): boolean {
  return (
    ch === " " ||
    ch === "\t" ||
    ch === "\r" ||
    ch === "\n" ||
    ch === "#" ||
    ch === "," ||
    ch === ";" ||
    ch === ":" ||
    ch === "." ||
    ch === "!" ||
    ch === "?" ||
    ch === ")" ||
    ch === "(" ||
    ch === "]" ||
    ch === "[" ||
    ch === "}" ||
    ch === "{" ||
    ch === '"' ||
    ch === "'" ||
    ch === "`" ||
    ch === "，" ||
    ch === "。" ||
    ch === "！" ||
    ch === "？" ||
    ch === "；" ||
    ch === "：" ||
    ch === "）" ||
    ch === "（" ||
    ch === "】" ||
    ch === "【" ||
    ch === "《" ||
    ch === "》"
  );
}

export function extractTaskMeta(body: string): {
  title: string;
  tags: string[];
  dueAt: string | null;
} {
  let clean = body.replace(/<!--[\s\S]*?-->/g, " ");
  let dueAt: string | null = null;

  const dvDue = clean.match(/\[due::\s*(\d{4}-\d{2}-\d{2})\s*\]/i);
  if (dvDue && isValidCalendarDate(dvDue[1])) {
    dueAt = dvDue[1];
    clean = clean.replace(dvDue[0], " ");
  } else {
    const emojiDue = clean.match(/📅\s*(\d{4}-\d{2}-\d{2})/);
    if (emojiDue && isValidCalendarDate(emojiDue[1])) {
      dueAt = emojiDue[1];
      clean = clean.replace(emojiDue[0], " ");
    }
  }

  const tags: string[] = [];
  const seen = new Set<string>();
  const chars = Array.from(clean);
  let inCode = false;
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (ch === "`") {
      inCode = !inCode;
      continue;
    }
    if (inCode || ch !== "#") continue;
    const prev = i === 0 ? "" : chars[i - 1];
    if (!isTagBoundaryChar(prev)) continue;
    let j = i + 1;
    while (j < chars.length && !isTagStopChar(chars[j])) j++;
    const tag = chars.slice(i + 1, j).join("");
    if (tag && !/^\d+$/.test(tag) && !seen.has(tag)) {
      seen.add(tag);
      tags.push(tag);
    }
    i = j - 1;
  }

  const title = clean.replace(/[ \t]+/g, " ").trim() || body.trim();
  return { title, tags, dueAt };
}

function parseFenceOpen(line: string): { ch: string; len: number } | null {
  const trimmed = line.replace(/^[ \t]*/, "");
  const first = trimmed[0];
  if (first !== "`" && first !== "~") return null;
  let len = 0;
  while (len < trimmed.length && trimmed[len] === first) len++;
  if (len < 3) return null;
  const rest = trimmed.slice(len);
  if (first === "`" && rest.includes("`")) return null;
  return { ch: first, len };
}

function isFenceClose(line: string, fence: { ch: string; len: number }): boolean {
  const trimmed = line.replace(/^[ \t]*/, "");
  let len = 0;
  while (len < trimmed.length && trimmed[len] === fence.ch) len++;
  if (len < fence.len) return false;
  return trimmed.slice(len).trim().length === 0;
}

export function parseMarkdownTasks(
  content: string,
  meta: {
    sourceId: string;
    relativePath: string;
    fileHash: string;
    vaultName?: string;
    vaultRelPath?: string;
  },
): ObsidianIndexedTask[] {
  const normalized = content.startsWith("\uFEFF") ? content.slice(1) : content;
  const lines = normalized.split("\n").map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l));
  const out: ObsidianIndexedTask[] = [];
  const headings: { level: number; text: string }[] = [];
  let inFrontmatter = false;
  let fence: { ch: string; len: number } | null = null;
  let inHtmlComment = false;

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    const trimmed = line.trim();

    if (idx === 0 && trimmed === "---") {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (trimmed === "---" || trimmed === "...") inFrontmatter = false;
      continue;
    }

    if (fence) {
      if (isFenceClose(line, fence)) fence = null;
      continue;
    }
    const opened = parseFenceOpen(line);
    if (opened) {
      fence = opened;
      continue;
    }

    if (inHtmlComment) {
      if (line.includes("-->")) inHtmlComment = false;
      continue;
    }

    const headingMatch = line.match(/^(#{1,6})[ \t]+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const text = headingMatch[2].replace(/[ \t]+#+[ \t]*$/, "").trim();
      while (headings.length && headings[headings.length - 1].level >= level) {
        headings.pop();
      }
      if (text) headings.push({ level, text });
      continue;
    }

    const taskMatch = line.match(TASK_LINE_RE);
    if (taskMatch) {
      const indentRaw = taskMatch[1];
      let indent = 0;
      for (const ch of indentRaw) indent += ch === "\t" ? 2 : 1;
      const mark = taskMatch[2];
      const status: ObsidianIndexedTask["status"] =
        mark === " "
          ? "todo"
          : mark === "/"
            ? "in_progress"
            : mark === "-"
              ? "archived"
              : "done";
      const body = taskMatch[3];
      const { title, tags, dueAt } = extractTaskMeta(body);
      let prevNonEmpty = "";
      for (let p = idx - 1; p >= Math.max(0, idx - 3); p--) {
        const t = lines[p].trim();
        if (t) {
          prevNonEmpty = t;
          break;
        }
      }
      let nextNonEmpty = "";
      for (let n = idx + 1; n <= Math.min(lines.length - 1, idx + 3); n++) {
        const t = lines[n].trim();
        if (t) {
          nextNonEmpty = t;
          break;
        }
      }
      out.push({
        sourceId: meta.sourceId,
        relativePath: meta.relativePath,
        line: idx + 1,
        heading: headings.map((h) => h.text).join(" / "),
        title,
        rawLine: line,
        status,
        isSubtask: indent >= 2,
        tags,
        dueAt,
        lineHash: hashUtf8(trimmed),
        textHash: hashUtf8(normalizeTaskText(line)),
        contextHash: hashUtf8(prevNonEmpty + "\n" + nextNonEmpty),
        fileHash: meta.fileHash,
        ...(meta.vaultName ? { vaultName: meta.vaultName } : {}),
        ...(meta.vaultRelPath ? { vaultRelPath: meta.vaultRelPath } : {}),
      });
      continue;
    }

    const openIdx = line.indexOf("<!--");
    if (openIdx !== -1 && line.indexOf("-->", openIdx + 4) === -1) {
      inHtmlComment = true;
    }
  }
  return out;
}

export function buildObsidianUri(req: {
  absPath: string;
  vaultName?: string;
  vaultRelPath?: string;
}): string {
  if (req.vaultName?.trim() && req.vaultRelPath?.trim()) {
    return (
      "obsidian://open?vault=" +
      encodeURIComponent(req.vaultName.trim()) +
      "&file=" +
      encodeURIComponent(normalizeRelPosix(req.vaultRelPath))
    );
  }
  return "obsidian://open?path=" + encodeURIComponent(req.absPath);
}

export function toObsidianNoteLink(
  source: Pick<ObsidianSourceConfig, "id" | "folderPath">,
  task: ObsidianIndexedTask,
  indexedAt = new Date().toISOString(),
): ObsidianNoteLinkData {
  return ObsidianNoteLink.parse({
    type: "obsidian-note",
    sourceId: source.id,
    rootPath: source.folderPath,
    relativePath: task.relativePath,
    line: task.line,
    ...(task.heading ? { heading: task.heading } : {}),
    rawLine: task.rawLine,
    lineHash: task.lineHash,
    textHash: task.textHash,
    contextHash: task.contextHash,
    fileHash: task.fileHash,
    ...(task.vaultName ? { vaultName: task.vaultName } : {}),
    ...(task.vaultRelPath ? { vaultRelPath: task.vaultRelPath } : {}),
    indexedAt,
  });
}

export function getObsidianNoteLink(task: Task): ObsidianNoteLinkData | null {
  for (const entry of task.links) {
    if (entry.type !== "obsidian-note") continue;
    const parsed = ObsidianNoteLink.safeParse(entry);
    if (parsed.success) return parsed.data;
  }
  return null;
}

export function withObsidianNoteLink(
  task: Task,
  link: ObsidianNoteLinkData | null,
): Task {
  const rest = task.links.filter((l) => l.type !== "obsidian-note");
  return {
    ...task,
    links: link ? [...rest, link] : rest,
  };
}

export function findLinkedTask(
  items: readonly Task[],
  candidate: Pick<
    ObsidianIndexedTask,
    "sourceId" | "relativePath" | "lineHash" | "textHash" | "contextHash"
  >,
): Task | undefined {
  const relKey = normalizeRelPosix(candidate.relativePath).toLowerCase();
  for (const item of items) {
    if (item.deletedAt) continue;
    const link = getObsidianNoteLink(item);
    if (!link || link.sourceId !== candidate.sourceId) continue;
    if (normalizeRelPosix(link.relativePath).toLowerCase() !== relKey) continue;
    if (
      link.lineHash === candidate.lineHash ||
      (link.textHash === candidate.textHash &&
        link.contextHash === candidate.contextHash)
    ) {
      return item;
    }
  }
  return undefined;
}

function toCandidate(
  file: ScannedMarkdownFile,
  t: ObsidianIndexedTask,
): ObsidianCandidate {
  return {
    relativePath: file.relativePath,
    absPath: file.absPath,
    line: t.line,
    heading: t.heading,
    rawLine: t.rawLine,
    status: t.status,
    lineHash: t.lineHash,
    textHash: t.textHash,
    contextHash: t.contextHash,
    fileHash: file.fileHash,
    ...(file.vaultName ? { vaultName: file.vaultName } : {}),
    ...(file.vaultRelPath ? { vaultRelPath: file.vaultRelPath } : {}),
  };
}

function narrowCandidates(
  candidates: ObsidianCandidate[],
  link: ObsidianNoteLinkData,
): ObsidianCandidate[] {
  if (candidates.length <= 1) return candidates;
  const byContext = candidates.filter((c) => c.contextHash === link.contextHash);
  if (byContext.length === 1) return byContext;
  const pool = byContext.length > 0 ? byContext : candidates;
  if (link.heading) {
    const byHeading = pool.filter((c) => c.heading === link.heading);
    if (byHeading.length === 1) return byHeading;
  }
  return pool;
}

export function verifyObsidianSnapshot(
  link: ObsidianNoteLinkData,
  files: readonly ScannedMarkdownFile[],
  options?: { originalExcluded?: boolean },
): ObsidianVerifyResult {
  if (options?.originalExcluded) {
    return {
      status: "excluded",
      canOpen: false,
      fileChanged: false,
      lineMoved: false,
      reason: "该笔记路径位于已排除的私密目录内或超出索引范围，已拒绝访问",
    };
  }

  const targetRel = normalizeRelPosix(link.relativePath).toLowerCase();
  const original = files.find(
    (f) => normalizeRelPosix(f.relativePath).toLowerCase() === targetRel,
  );

  if (original) {
    const fileChanged = original.fileHash !== link.fileHash;
    const sameFileLine = original.tasks
      .filter((t) => t.lineHash === link.lineHash)
      .map((t) => toCandidate(original, t));
    const sameFileMatches =
      sameFileLine.length > 0
        ? sameFileLine
        : original.tasks
            .filter((t) => t.textHash === link.textHash)
            .map((t) => toCandidate(original, t));
    const atLine = original.tasks.find(
      (t) =>
        t.line === link.line &&
        (t.lineHash === link.lineHash || t.textHash === link.textHash),
    );
    const atLineTrusted =
      atLine &&
      (!fileChanged ||
        sameFileMatches.length <= 1 ||
        atLine.contextHash === link.contextHash);
    if (atLine && atLineTrusted) {
      return {
        status: "exact",
        canOpen: true,
        fileChanged,
        lineMoved: false,
        matchKind: "exact",
        currentPath: original.relativePath,
        currentAbsPath: original.absPath,
        currentLine: atLine.line,
        currentHeading: atLine.heading,
        currentRawLine: atLine.rawLine,
        currentStatus: atLine.status,
        currentFileHash: original.fileHash,
        currentLineHash: atLine.lineHash,
        currentTextHash: atLine.textHash,
        currentContextHash: atLine.contextHash,
        vaultName: original.vaultName,
        vaultRelPath: original.vaultRelPath,
        ...(fileChanged
          ? { reason: "原笔记内容有改动，但对应任务行仍精确匹配" }
          : {}),
      };
    }

    if (sameFileMatches.length > 0) {
      const narrowed = narrowCandidates(sameFileMatches, link);
      if (narrowed.length === 1) {
        const hit = narrowed[0];
        return {
          status: "line-moved",
          canOpen: true,
          fileChanged,
          lineMoved: true,
          matchKind: sameFileLine.length > 0 ? "line-hash" : "text-context",
          currentPath: hit.relativePath,
          currentAbsPath: hit.absPath,
          currentLine: hit.line,
          currentHeading: hit.heading,
          currentRawLine: hit.rawLine,
          currentStatus: hit.status,
          currentFileHash: hit.fileHash,
          currentLineHash: hit.lineHash,
          currentTextHash: hit.textHash,
          currentContextHash: hit.contextHash,
          vaultName: hit.vaultName,
          vaultRelPath: hit.vaultRelPath,
          candidates: [hit],
          reason: `原笔记中任务行已由第 ${link.line} 行移至第 ${hit.line} 行`,
        };
      }
      return {
        status: "ambiguous",
        canOpen: false,
        fileChanged,
        lineMoved: true,
        matchKind: "line-hash",
        currentPath: original.relativePath,
        currentAbsPath: original.absPath,
        currentFileHash: original.fileHash,
        vaultName: original.vaultName,
        vaultRelPath: original.vaultRelPath,
        candidates: narrowed,
        reason: "原笔记内存在多条相同任务行，已暂停自动跳转，请手动确认位置",
      };
    }

    // Task line disappeared from the original file: check if moved to another allowed file.
    const otherFiles = files.filter((f) => f !== original);
    const crossLineHits = otherFiles.flatMap((f) =>
      f.tasks
        .filter((t) => t.lineHash === link.lineHash)
        .map((t) => toCandidate(f, t)),
    );
    const crossHits =
      crossLineHits.length > 0
        ? crossLineHits
        : otherFiles.flatMap((f) =>
            f.tasks
              .filter(
                (t) =>
                  t.textHash === link.textHash &&
                  t.contextHash === link.contextHash,
              )
              .map((t) => toCandidate(f, t)),
          );
    if (crossHits.length === 1) {
      const hit = crossHits[0];
      return {
        status: "relocated",
        canOpen: false,
        fileChanged: true,
        lineMoved: true,
        matchKind: crossLineHits.length > 0 ? "line-hash" : "text-context",
        candidates: [hit],
        reason: `原文件未找到该任务行，但在 ${hit.relativePath}:${hit.line} 找到唯一匹配，请确认后更新定位`,
      };
    }
    if (crossHits.length > 1) {
      return {
        status: "ambiguous",
        canOpen: false,
        fileChanged: true,
        lineMoved: true,
        matchKind: "line-hash",
        candidates: crossHits,
        reason: "原文件未找到该任务行，且目录内存在多处匹配，请手动确认目标",
      };
    }

    return {
      status: "missing-line",
      canOpen: true,
      fileChanged,
      lineMoved: false,
      currentPath: original.relativePath,
      currentAbsPath: original.absPath,
      currentFileHash: original.fileHash,
      vaultName: original.vaultName,
      vaultRelPath: original.vaultRelPath,
      reason: "原笔记仍存在，但未找到对应任务行（可能已被删除或大幅改写）；Quiver 任务已保留",
    };
  }

  // Original file path does not exist: relocate ONLY by content/line hashes (NEVER by filename!).
  const sameFileHashFiles = files.filter((f) => f.fileHash === link.fileHash);
  if (sameFileHashFiles.length > 0) {
    const hashCandidates: ObsidianCandidate[] = [];
    for (const f of sameFileHashFiles) {
      const t =
        f.tasks.find((x) => x.line === link.line && x.lineHash === link.lineHash) ??
        f.tasks.find((x) => x.lineHash === link.lineHash);
      if (t) hashCandidates.push(toCandidate(f, t));
    }
    if (hashCandidates.length === 1) {
      const hit = hashCandidates[0];
      return {
        status: "relocated",
        canOpen: false,
        fileChanged: false,
        lineMoved: hit.line !== link.line,
        matchKind: "file-hash",
        candidates: [hit],
        reason: `原笔记已移动或重命名为 ${hit.relativePath}（内容哈希一致），请确认更新定位`,
      };
    }
    if (hashCandidates.length > 1) {
      return {
        status: "ambiguous",
        canOpen: false,
        fileChanged: false,
        lineMoved: false,
        matchKind: "file-hash",
        candidates: hashCandidates,
        reason: "目录内存在多份内容完全相同的笔记，已暂停自动跳转，请手动选择",
      };
    }
  }

  const lineHits = files.flatMap((f) =>
    f.tasks
      .filter((t) => t.lineHash === link.lineHash)
      .map((t) => toCandidate(f, t)),
  );
  const contentHits =
    lineHits.length > 0
      ? lineHits
      : files.flatMap((f) =>
          f.tasks
            .filter(
              (t) =>
                t.textHash === link.textHash &&
                t.contextHash === link.contextHash,
            )
            .map((t) => toCandidate(f, t)),
        );

  if (contentHits.length === 1) {
    const hit = contentHits[0];
    return {
      status: "relocated",
      canOpen: false,
      fileChanged: true,
      lineMoved: hit.line !== link.line,
      matchKind: lineHits.length > 0 ? "line-hash" : "text-context",
      candidates: [hit],
      reason: `原路径已失效，在 ${hit.relativePath}:${hit.line} 找到唯一匹配候选，请确认后更新定位`,
    };
  }
  if (contentHits.length > 1) {
    return {
      status: "ambiguous",
      canOpen: false,
      fileChanged: true,
      lineMoved: true,
      matchKind: "line-hash",
      candidates: contentHits,
      reason: "原路径已失效，且目录内找到多处匹配候选，请手动确认位置，避免误跳",
    };
  }

  return {
    status: "missing",
    canOpen: false,
    fileChanged: true,
    lineMoved: false,
    reason:
      "原笔记已移动、重命名、删除或位于已排除目录内，未找到可靠匹配；Quiver 任务已保留，不会按同名文件误跳",
  };
}
