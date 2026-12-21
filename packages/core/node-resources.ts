import * as fs from "node:fs/promises";
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { ResourceCheckInput, ResourceStatus } from "./index";
import { isSafeUrl } from "./projects";

export { isSafeUrl };

export function expandHome(raw: string): string {
  const t = raw.trim();
  if (t === "~") return homedir();
  if (t.startsWith("~/") || t.startsWith("~\\")) {
    return join(homedir(), t.slice(2));
  }
  return t;
}

export function normalizeLocalPath(raw: string): string | null {
  const expanded = expandHome(raw);
  if (!expanded || !isAbsolute(expanded)) return null;
  return resolve(expanded);
}

export async function readGitBranch(
  targetPath: string,
): Promise<string | undefined> {
  let dir = targetPath;
  try {
    const st = await fs.stat(dir);
    if (!st.isDirectory()) dir = dirname(dir);
  } catch {
    return undefined;
  }
  for (let depth = 0; depth < 16; depth++) {
    const gitEntry = join(dir, ".git");
    try {
      const gst = await fs.stat(gitEntry);
      let headFile = "";
      if (gst.isDirectory()) {
        headFile = join(gitEntry, "HEAD");
      } else if (gst.isFile()) {
        const firstLine =
          (await fs.readFile(gitEntry, "utf8"))
            .split(/\r?\n/)
            .find((l) => l.trim().length > 0)
            ?.trim() ?? "";
        const m = firstLine.match(/^gitdir:\s*(.+)$/i);
        if (m) {
          const gitDir = isAbsolute(m[1].trim())
            ? m[1].trim()
            : resolve(dir, m[1].trim());
          headFile = join(gitDir, "HEAD");
        }
      }
      if (headFile) {
        const head = (await fs.readFile(headFile, "utf8")).trim();
        const refMatch = head.match(/^ref:\s*refs\/heads\/(.+)$/);
        if (refMatch) return refMatch[1].trim();
        if (/^[0-9a-f]{7,64}$/i.test(head)) return "HEAD@" + head.slice(0, 7);
        return undefined;
      }
    } catch {
      // Not a git root at this level; walk up.
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

export async function checkLocalResource(
  item: ResourceCheckInput,
): Promise<ResourceStatus> {
  const target = item.target.trim();
  if (!target) {
    return {
      exists: false,
      kind: "missing",
      canOpen: false,
      reason: "资源路径为空",
    };
  }
  if (item.kind === "url") {
    if (!isSafeUrl(target)) {
      return {
        exists: false,
        kind: "missing",
        canOpen: false,
        reason: "仅支持 http / https / mailto / obsidian 链接",
      };
    }
    return { exists: true, kind: "url", canOpen: true };
  }
  if (item.kind === "orca-workspace") {
    return {
      exists: false,
      kind: "workspace",
      canOpen: false,
      reason: "请在 Orca 侧核对工作区状态",
    };
  }
  const resolved = normalizeLocalPath(target);
  if (!resolved) {
    return {
      exists: false,
      kind: "missing",
      canOpen: false,
      reason: "请输入绝对路径或以 ~ 开头的路径",
    };
  }
  try {
    const st = await fs.stat(resolved);
    const kind = st.isDirectory() ? "dir" : "file";
    const branch = await readGitBranch(resolved);
    const branchChanged = Boolean(
      item.recordedBranch && branch && branch !== item.recordedBranch,
    );
    return {
      exists: true,
      kind,
      ...(branch ? { branch } : {}),
      ...(branchChanged ? { branchChanged } : {}),
      canOpen: true,
    };
  } catch {
    return {
      exists: false,
      kind: "missing",
      canOpen: false,
      reason: "路径不存在或已移动",
    };
  }
}

export type SpawnLauncher = (cmd: string, args: string[]) => Promise<void>;

const defaultLauncher: SpawnLauncher = (cmd, args) =>
  new Promise((resolveOk, rejectErr) => {
    const child = spawn(cmd, args, {
      detached: true,
      stdio: "ignore",
      shell: false,
      windowsHide: true,
    });
    child.once("error", rejectErr);
    child.once("spawn", () => {
      child.unref();
      resolveOk();
    });
  });

export async function openLocalResource(
  item: ResourceCheckInput,
  launcher: SpawnLauncher = defaultLauncher,
): Promise<{ ok: boolean; message?: string }> {
  const target = item.target.trim();
  if (!target) return { ok: false, message: "资源路径为空" };

  if (item.kind === "url") {
    if (!isSafeUrl(target)) {
      return { ok: false, message: "不支持的链接协议" };
    }
    const safeHref = new URL(target).href;
    try {
      if (process.platform === "win32") {
        await launcher("rundll32.exe", [
          "url.dll,FileProtocolHandler",
          safeHref,
        ]);
      } else if (process.platform === "darwin") {
        await launcher("open", [safeHref]);
      } else {
        await launcher("xdg-open", [safeHref]);
      }
      return { ok: true };
    } catch (e) {
      return { ok: false, message: "无法打开链接 · " + String(e) };
    }
  }

  if (item.kind === "orca-workspace") {
    return { ok: false, message: "请使用 Orca 工作区入口切换" };
  }

  const resolved = normalizeLocalPath(target);
  if (!resolved) {
    return { ok: false, message: "请输入绝对路径或以 ~ 开头的路径" };
  }
  let isDir = false;
  try {
    const st = await fs.stat(resolved);
    isDir = st.isDirectory();
  } catch {
    return { ok: false, message: "路径不存在或已移动，请重新绑定" };
  }

  try {
    if (process.platform === "win32") {
      if (isDir || resolved.includes("#")) {
        await launcher("explorer.exe", [resolved]);
      } else {
        await launcher("rundll32.exe", [
          "url.dll,FileProtocolHandler",
          resolved,
        ]);
      }
    } else if (process.platform === "darwin") {
      await launcher("open", [resolved]);
    } else {
      await launcher("xdg-open", [resolved]);
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, message: "打开失败 · " + String(e) };
  }
}
