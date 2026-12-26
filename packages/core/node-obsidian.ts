import * as fs from "node:fs/promises";
import { basename, dirname, join, relative, sep } from "node:path";
import {
  ALWAYS_EXCLUDED_SEGMENTS,
  OBSIDIAN_MAX_DEPTH,
  OBSIDIAN_MAX_FILE_BYTES,
  OBSIDIAN_MAX_FILES,
  buildObsidianUri,
  isPathExcluded,
  normalizeExcludeDirs,
  normalizeRelPosix,
  parseMarkdownTasks,
  sha256BytesHex,
  verifyObsidianSnapshot,
  type ObsidianIndexedTask,
  type ObsidianOpenRequest,
  type ObsidianScanResult,
  type ObsidianVerifyResult,
  type ScannedMarkdownFile,
} from "./obsidian";
import type { ObsidianNoteLinkData, ObsidianSourceConfig } from "./model";
import {
  isSafeUrl,
  normalizeLocalPath,
  openLocalResource,
  type SpawnLauncher,
} from "./node-resources";

const utf8Strict = new TextDecoder("utf-8", { fatal: true });

function compareNames(a: string, b: string): number {
  const al = a.toLowerCase();
  const bl = b.toLowerCase();
  if (al < bl) return -1;
  if (al > bl) return 1;
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function sameOrInside(canonRoot: string, canonTarget: string): boolean {
  const rootCmp =
    process.platform === "win32" ? canonRoot.toLowerCase() : canonRoot;
  const targetCmp =
    process.platform === "win32" ? canonTarget.toLowerCase() : canonTarget;
  if (targetCmp === rootCmp) return true;
  const prefix = rootCmp.endsWith(sep) ? rootCmp : rootCmp + sep;
  return targetCmp.startsWith(prefix);
}

async function detectVault(
  canonRoot: string,
  overrideName?: string,
): Promise<{ vaultName?: string; vaultRelPrefix: string }> {
  let dir = canonRoot;
  for (let depth = 0; depth < OBSIDIAN_MAX_DEPTH; depth++) {
    try {
      const st = await fs.stat(join(dir, ".obsidian"));
      if (st.isDirectory()) {
        const name = overrideName?.trim() || basename(dir);
        const prefix = normalizeRelPosix(relative(dir, canonRoot));
        return { vaultName: name || undefined, vaultRelPrefix: prefix };
      }
    } catch {
      // Not a vault root at this level.
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return {
    vaultName: overrideName?.trim() || undefined,
    vaultRelPrefix: "",
  };
}

function makeVaultRelPath(
  vaultName: string | undefined,
  vaultRelPrefix: string,
  relPosix: string,
): string | undefined {
  if (!vaultName) return undefined;
  return vaultRelPrefix ? vaultRelPrefix + "/" + relPosix : relPosix;
}

async function resolveCanonicalFolder(
  folderPath: string,
): Promise<{ ok: true; canonRoot: string } | { ok: false; error: string }> {
  const normalized = normalizeLocalPath(folderPath);
  if (!normalized) {
    return { ok: false, error: "请输入绝对路径或以 ~ 开头的目录路径" };
  }
  try {
    const st = await fs.stat(normalized);
    if (!st.isDirectory()) {
      return { ok: false, error: "所选路径不是文件夹" };
    }
    const canonRoot = await fs.realpath(normalized);
    return { ok: true, canonRoot };
  } catch {
    return { ok: false, error: "所选 Obsidian 目录不存在或无法访问" };
  }
}

async function collectMarkdownFiles(
  source: Pick<ObsidianSourceConfig, "id" | "folderPath" | "excludeDirs" | "vaultName">,
): Promise<{
  ok: true;
  canonRoot: string;
  vaultName?: string;
  vaultRelPrefix: string;
  files: ScannedMarkdownFile[];
  excludedEntries: number;
  skippedSymlinks: number;
  truncated: boolean;
} | {
  ok: false;
  error: string;
}> {
  const resolved = await resolveCanonicalFolder(source.folderPath);
  if (!resolved.ok) return resolved;
  const { canonRoot } = resolved;
  const excludeDirs = normalizeExcludeDirs(source.excludeDirs);
  const { vaultName, vaultRelPrefix } = await detectVault(
    canonRoot,
    source.vaultName,
  );

  const files: ScannedMarkdownFile[] = [];
  const visitedDirs = new Set<string>([
    process.platform === "win32" ? canonRoot.toLowerCase() : canonRoot,
  ]);
  let excludedEntries = 0;
  let skippedSymlinks = 0;
  let truncated = false;

  async function walk(dir: string, relDir: string, depth: number): Promise<void> {
    if (depth > OBSIDIAN_MAX_DEPTH || files.length >= OBSIDIAN_MAX_FILES) {
      if (files.length >= OBSIDIAN_MAX_FILES) truncated = true;
      return;
    }
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => compareNames(a.name, b.name));

    for (const entry of entries) {
      if (files.length >= OBSIDIAN_MAX_FILES) {
        truncated = true;
        return;
      }
      const entryName = entry.name;
      if (ALWAYS_EXCLUDED_SEGMENTS.has(entryName.toLowerCase())) {
        continue;
      }
      const relPosix = relDir ? relDir + "/" + entryName : entryName;
      if (isPathExcluded(relPosix, excludeDirs)) {
        excludedEntries++;
        continue;
      }
      const fullPath = join(dir, entryName);
      let canonEntry: string;
      let st;
      try {
        canonEntry = await fs.realpath(fullPath);
        if (!sameOrInside(canonRoot, canonEntry)) {
          skippedSymlinks++;
          continue;
        }
        const canonRel = normalizeRelPosix(relative(canonRoot, canonEntry));
        if (canonRel && isPathExcluded(canonRel, excludeDirs)) {
          excludedEntries++;
          continue;
        }
        st = await fs.stat(canonEntry);
      } catch {
        if (entry.isSymbolicLink()) skippedSymlinks++;
        continue;
      }

      if (st.isDirectory()) {
        const dirKey =
          process.platform === "win32" ? canonEntry.toLowerCase() : canonEntry;
        if (visitedDirs.has(dirKey)) continue;
        visitedDirs.add(dirKey);
        await walk(canonEntry, relPosix, depth + 1);
        continue;
      }

      if (!st.isFile() || !entryName.toLowerCase().endsWith(".md")) continue;
      if (st.size > OBSIDIAN_MAX_FILE_BYTES) continue;

      let bytes: Buffer;
      let content: string;
      try {
        bytes = await fs.readFile(canonEntry);
        content = utf8Strict.decode(bytes);
      } catch {
        continue;
      }
      const fileHash = sha256BytesHex(bytes);
      const vaultRelPath = makeVaultRelPath(vaultName, vaultRelPrefix, relPosix);
      const tasks: ObsidianIndexedTask[] = parseMarkdownTasks(content, {
        sourceId: source.id,
        relativePath: relPosix,
        fileHash,
        vaultName,
        vaultRelPath,
      });
      files.push({
        relativePath: relPosix,
        absPath: canonEntry,
        fileHash,
        tasks,
        vaultName,
        vaultRelPath,
      });
    }
  }

  await walk(canonRoot, "", 0);
  return {
    ok: true,
    canonRoot,
    vaultName,
    vaultRelPrefix,
    files,
    excludedEntries,
    skippedSymlinks,
    truncated,
  };
}

export async function scanObsidianSource(
  source: Pick<ObsidianSourceConfig, "id" | "folderPath" | "excludeDirs" | "vaultName">,
): Promise<ObsidianScanResult> {
  const scannedAt = new Date().toISOString();
  const collected = await collectMarkdownFiles(source);
  if (!collected.ok) {
    return {
      sourceId: source.id,
      rootPath: source.folderPath,
      scannedFiles: 0,
      excludedEntries: 0,
      skippedSymlinks: 0,
      truncated: false,
      scannedAt,
      tasks: [],
      error: collected.error,
    };
  }
  return {
    sourceId: source.id,
    rootPath: collected.canonRoot,
    ...(collected.vaultName ? { vaultName: collected.vaultName } : {}),
    scannedFiles: collected.files.length,
    excludedEntries: collected.excludedEntries,
    skippedSymlinks: collected.skippedSymlinks,
    truncated: collected.truncated,
    scannedAt,
    tasks: collected.files.flatMap((f) => f.tasks),
  };
}

export async function verifyObsidianNote(
  source: Pick<ObsidianSourceConfig, "id" | "folderPath" | "excludeDirs" | "vaultName">,
  link: ObsidianNoteLinkData,
): Promise<ObsidianVerifyResult> {
  const cleanRel = normalizeRelPosix(link.relativePath);
  if (!cleanRel || cleanRel.split("/").some((s) => s === ".." || s === ".")) {
    return {
      status: "excluded",
      canOpen: false,
      fileChanged: false,
      lineMoved: false,
      reason: "笔记相对路径非法或超出索引范围",
    };
  }
  const excludeDirs = normalizeExcludeDirs(source.excludeDirs);
  if (isPathExcluded(cleanRel, excludeDirs)) {
    return verifyObsidianSnapshot(link, [], { originalExcluded: true });
  }

  const collected = await collectMarkdownFiles(source);
  if (!collected.ok) {
    return {
      status: "error",
      canOpen: false,
      fileChanged: false,
      lineMoved: false,
      reason: collected.error,
    };
  }

  // Also reject if the original path on disk is a symlink pointing outside root or into an excluded dir.
  const directPath = join(collected.canonRoot, ...cleanRel.split("/"));
  try {
    const canonDirect = await fs.realpath(directPath);
    if (!sameOrInside(collected.canonRoot, canonDirect)) {
      return verifyObsidianSnapshot(link, [], { originalExcluded: true });
    }
    const canonRel = normalizeRelPosix(relative(collected.canonRoot, canonDirect));
    if (canonRel && isPathExcluded(canonRel, excludeDirs)) {
      return verifyObsidianSnapshot(link, [], { originalExcluded: true });
    }
  } catch {
    // Original file may have been moved/deleted; proceed to hash-based relocation.
  }

  return verifyObsidianSnapshot(link, collected.files);
}

export async function openObsidianNote(
  req: ObsidianOpenRequest,
  launcher?: SpawnLauncher,
): Promise<{ ok: boolean; message?: string; via?: "obsidian" | "file" }> {
  const resolved = await resolveCanonicalFolder(req.folderPath);
  if (!resolved.ok) return { ok: false, message: resolved.error };

  const cleanRel = normalizeRelPosix(req.relativePath);
  if (!cleanRel || cleanRel.split("/").some((s) => s === ".." || s === ".")) {
    return { ok: false, message: "笔记路径超出所选目录范围" };
  }
  const excludeDirs = normalizeExcludeDirs(req.excludeDirs);
  if (isPathExcluded(cleanRel, excludeDirs)) {
    return { ok: false, message: "该笔记位于已排除的私密目录内，已拒绝打开" };
  }

  const targetPath = join(resolved.canonRoot, ...cleanRel.split("/"));
  let canonTarget: string;
  try {
    canonTarget = await fs.realpath(targetPath);
    if (!sameOrInside(resolved.canonRoot, canonTarget)) {
      return { ok: false, message: "目标路径超出所选索引目录，已阻止打开" };
    }
    const canonRel = normalizeRelPosix(relative(resolved.canonRoot, canonTarget));
    if (canonRel && isPathExcluded(canonRel, excludeDirs)) {
      return { ok: false, message: "目标笔记位于已排除的私密目录内，已拒绝打开" };
    }
    const st = await fs.stat(canonTarget);
    if (!st.isFile()) {
      return { ok: false, message: "目标路径不是有效的笔记文件" };
    }
  } catch {
    return { ok: false, message: "笔记文件不存在或已移动，请重新核验定位" };
  }

  if (req.mode === "obsidian") {
    const detected = await detectVault(resolved.canonRoot, req.vaultName);
    const vaultName = req.vaultName?.trim() || detected.vaultName;
    const vaultRelPath =
      req.vaultRelPath?.trim() ||
      makeVaultRelPath(vaultName, detected.vaultRelPrefix, cleanRel);
    const uri = buildObsidianUri({
      absPath: canonTarget,
      vaultName,
      vaultRelPath,
    });
    if (!isSafeUrl(uri)) {
      return { ok: false, message: "生成的 Obsidian 链接无效" };
    }
    const opened = await openLocalResource({ kind: "url", target: uri }, launcher);
    return { ...opened, via: "obsidian" };
  }

  const opened = await openLocalResource(
    { kind: "file", target: canonTarget },
    launcher,
  );
  return { ...opened, via: "file" };
}
