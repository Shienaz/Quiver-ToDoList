import { readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { projectOrder, type Space } from "@quiver/core";
import { normalizeLocalPath } from "@quiver/core/node";
import { CliError, type Request } from "./args";

async function desktopRoot() {
  const home = homedir();
  const config =
    process.platform === "win32"
      ? process.env.APPDATA || join(home, "AppData", "Roaming")
      : process.platform === "darwin"
        ? join(home, "Library", "Application Support")
        : process.env.XDG_CONFIG_HOME || join(home, ".config");
  try {
    const settings = JSON.parse(
      await readFile(
        join(config, "local.quiver.tasks", "settings.json"),
        "utf8",
      ),
    );
    if (settings.root != null) return settings.root;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT")
      throw new CliError("STORAGE", "无法读取桌面端设置，请显式指定 --root");
  }
  return join(home, "QuiverTasks");
}

export async function dataRoot(explicit?: string) {
  const value: unknown =
    explicit ?? process.env.QUIVER_ROOT ?? (await desktopRoot());
  const root = typeof value === "string" && normalizeLocalPath(value);
  if (!root || dirname(root) === root)
    throw new CliError("USAGE", "需要已初始化的 Quiver 数据目录绝对路径");
  return root;
}

export const projectInfo = ({ id, name, paused }: Space) => ({
  id,
  name,
  paused: !!paused,
});

export function available(spaces: Space[], pin?: string) {
  const visible = spaces.filter(
    (w) => !w.deletedAt && !w.archivedAt && (pin === undefined || w.id === pin),
  );
  if (pin !== undefined && !visible.length)
    throw new CliError("SCOPE", "限定的项目不可用");
  return visible.sort(projectOrder);
}

function pathKey(path: string) {
  return process.platform === "win32" ? path.toLowerCase() : path;
}

// Walk actual parent directories, not string prefixes or repository names.
// Stop even if the nearest binding is archived or outside the selected scope.
async function byDirectory(spaces: Space[], cwd: string) {
  let dir: string;
  try {
    dir = await realpath(resolve(cwd));
    if (!(await stat(dir)).isDirectory()) throw Error();
  } catch {
    throw new CliError("NOT_FOUND", "无法定位项目目录");
  }
  const bindings = new Map<string, Set<Space>>();
  for (const w of spaces) {
    if (w.deletedAt) continue;
    for (const b of w.bindings) {
      if (!b.path || !isAbsolute(b.path)) continue;
      const key = pathKey(resolve(b.path));
      const projects = bindings.get(key) ?? new Set<Space>();
      projects.add(w);
      bindings.set(key, projects);
    }
  }
  while (true) {
    const matched = bindings.get(pathKey(dir));
    if (matched) return [...matched];
    const parent = dirname(dir);
    if (parent === dir) return [];
    dir = parent;
  }
}

export async function selectProject(
  spaces: Space[],
  flags: Request["flags"],
  pin?: string,
) {
  const projects = available(spaces, pin);
  if (flags.inbox) {
    if (pin !== undefined)
      throw new CliError("SCOPE", "已限定项目，无法访问收集箱");
    return null;
  }
  let matches: Space[];
  if (flags.project) {
    const ref = flags.project.trim();
    const byId = projects.find((w) => w.id === ref);
    matches = byId ? [byId] : projects.filter((w) => w.name === ref);
    if (pin !== undefined && !matches.length)
      throw new CliError("SCOPE", "所选项目超出限定范围");
  } else if (pin !== undefined && !flags.cwd) {
    matches = projects;
  } else {
    matches = await byDirectory(spaces, flags.cwd ?? process.cwd());
    if (matches.some((w) => !projects.includes(w)))
      throw new CliError("SCOPE", "目录所属项目已归档或不在指定范围");
  }
  if (!matches.length)
    throw new CliError(
      "NOT_FOUND",
      "无法识别项目，请用 project list 查找后指定 --project，或明确选择 --inbox",
    );
  if (matches.length !== 1)
    throw new CliError("AMBIGUOUS", "匹配多个项目，请用 --project 指定项目 ID");
  return matches[0];
}
