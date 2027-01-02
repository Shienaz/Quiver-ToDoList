import { parseArgs } from "node:util";

export const help = [
  "Quiver CLI · 本地项目与任务",
  "quiver <命令> [--json] [--root 绝对路径]",
  "",
  "  project list                     列出未归档项目",
  "  project current                  识别当前项目",
  "  resume                           上次进度、阻塞与下一步",
  "  today                            逾期和今天到期的未完成任务",
  "  search <关键词>                   在当前范围搜索任务",
  "  task list                        当前范围未完成任务",
  "  task get <短编号或 ID> [--include-notes]  查看任务和 etag，按需读取备注",
  "  task add <标题> [--due YYYY-MM-DD] [--priority low|medium|high|urgent] [--notes 备注]",
  "  progress <短编号或 ID> --message 内容 --if-match <etag>",
  "",
  "新增可指定 --request-id <请求 ID>，重试沿用同一 ID。",
  "使用 --stdin 从标准输入读取标题、有标题时的备注或进度。--stdin-json 可传多个字段。",
  "项目默认从当前目录识别。可选 --project <名称或 ID> 或 --cwd <目录>。",
  "任务命令可改用 --inbox。写入命令可先加 --dry-run 预览。",
  "环境变量 QUIVER_ROOT、QUIVER_PROJECT_ID、QUIVER_READ_ONLY=1。--version 显示版本。",
].join("\n");

const exits = {
  USAGE: 2,
  NOT_FOUND: 3,
  AMBIGUOUS: 4,
  SCOPE: 4,
  CONFLICT: 5,
  STORAGE: 6,
};
export class CliError extends Error {
  constructor(
    public code: keyof typeof exits,
    message: string,
  ) {
    super(message);
  }
  get exitCode() {
    return exits[this.code];
  }
}

const options = {
  help: { type: "boolean", short: "h" },
  version: { type: "boolean", short: "V" },
  json: { type: "boolean" },
  root: { type: "string" },
  cwd: { type: "string" },
  project: { type: "string" },
  inbox: { type: "boolean" },
  due: { type: "string" },
  priority: { type: "string" },
  notes: { type: "string" },
  message: { type: "string" },
  "if-match": { type: "string" },
  "dry-run": { type: "boolean" },
  "include-notes": { type: "boolean" },
  "request-id": { type: "string" },
  stdin: { type: "boolean" },
  "stdin-json": { type: "boolean" },
} as const;
const commands = [
  "project list",
  "project current",
  "resume",
  "today",
  "task list",
  "task get",
  "search",
  "task add",
  "progress",
] as const;
type Command = (typeof commands)[number];

function usage(message: string): never {
  throw new CliError("USAGE", message + "。请查看 quiver --help");
}

export function parse(argv: string[]) {
  const args = (() => {
    try {
      return parseArgs({
        args: argv,
        options,
        allowPositionals: true,
        tokens: true,
      });
    } catch {
      return usage("未知参数或缺少参数值");
    }
  })();
  const used = new Set<string>();
  for (const t of args.tokens) {
    if (t.kind !== "option") continue;
    if (used.has(t.name)) usage("参数重复 --" + t.name);
    used.add(t.name);
    if (t.value !== undefined && !t.value.trim()) usage("空参数 --" + t.name);
  }
  const { values: v, positionals: p } = args;
  if (v.help || argv.length === 0) return { command: "help" as const };
  if (v.version) return { command: "version" as const };
  const first = p.shift();
  const cmd =
    first === "task" || first === "project" ? first + " " + p.shift() : first;
  const command = commands.find((c) => c === cmd);
  if (!command) return usage("未知命令");
  const expects: Command[] = ["task get", "task add", "search", "progress"];
  const arg = p[0]?.trim() ?? "";
  const pipe = v.stdin || v["stdin-json"];
  if (
    pipe &&
    ((v.stdin && v["stdin-json"]) ||
      v.notes ||
      v.message ||
      !["task add", "progress"].includes(command))
  )
    usage("标准输入选项与命令或参数冲突");
  if (v["include-notes"] && command !== "task get")
    usage("仅 task get 可读取备注");
  if (
    v["request-id"] &&
    (command !== "task add" ||
      !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v["request-id"]))
  )
    usage("新增请求 ID 需为 1 至 128 个字母、数字或 . _ : -，以字母或数字开头");
  const pipedTitle = command === "task add" && pipe && !p.length;
  if (
    !pipedTitle &&
    (expects.includes(command) ? p.length !== 1 || !arg : p.length !== 0)
  )
    usage("命令参数不匹配");

  if ([v.project, v.cwd, v.inbox].filter(Boolean).length > 1)
    usage("项目、目录和收集箱不能同时指定");
  if (command === "project list" && (v.project || v.cwd || v.inbox))
    usage("列出项目时无需指定范围");
  if (v.inbox && (command === "resume" || command === "project current"))
    usage("此命令需要项目");
  if (command !== "task add" && (v.due || v.priority || v.notes))
    usage("仅新增任务接受截止日、优先级和备注");
  if (command !== "progress" && (v.message || v["if-match"]))
    usage("仅进度命令接受消息和 etag");
  if (
    command === "progress" &&
    ((!v.message && !pipe) || !/^[a-f0-9]{64}$/.test(v["if-match"] ?? ""))
  )
    usage("需要 --message 和 task get 返回的 --if-match 值");
  if (v["dry-run"] && command !== "task add" && command !== "progress")
    usage("只有写入命令可预览");
  return { command, arg, flags: v };
}
export type Request = Extract<
  ReturnType<typeof parse>,
  { command: Command }
> & {
  // Internal caller identity, never parsed from user flags.
  source?: "mcp";
};

export async function readInput(request: Request): Promise<Request> {
  const { command, flags } = request;
  if (!flags.stdin && !flags["stdin-json"]) return request;
  if (process.stdin.isTTY) usage("请通过管道传入 UTF-8 文本");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > 65536) usage("标准输入最多 64 KiB");
    chunks.push(chunk);
  }
  let value: unknown;
  try {
    const raw = new TextDecoder("utf-8", { fatal: true })
      .decode(Buffer.concat(chunks))
      .trim();
    const field =
      command === "progress" ? "message" : request.arg ? "notes" : "title";
    value = flags["stdin-json"] ? JSON.parse(raw) : { [field]: raw };
  } catch {
    return usage("标准输入格式无效");
  }
  const allowed =
    command === "progress"
      ? ["message"]
      : request.arg
        ? ["notes"]
        : ["title", "notes"];
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !Object.hasOwn(value, allowed[0]) ||
    Object.entries(value).some(
      ([k, v]) =>
        !allowed.includes(k) ||
        typeof v !== "string" ||
        !v.trim() ||
        v.includes("\0"),
    )
  )
    return usage("标准输入字段缺失、重复或不受支持");
  const input = value as Record<string, string>;
  return {
    ...request,
    arg: input.title?.trim() ?? request.arg,
    flags: { ...flags, notes: input.notes, message: input.message?.trim() },
  };
}
