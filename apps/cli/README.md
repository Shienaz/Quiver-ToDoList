# Quiver CLI 0.3.4

用终端或本机 Agent 查询已有 Quiver 项目、创建任务、追加进度。使用 Node.js 22 或更高版本。CLI 在本机运行，无需启动桌面端和 Orca，无需网络或常驻服务。

## 安装发布包

从 [GitHub 发布页](https://github.com/Shienaz/Quiver-ToDoList/releases/tag/v0.3.4) 下载 `quiver-cli-0.3.4.tgz` 并按 SHA256SUMS.txt 校验。在下载目录运行以下命令。压缩包已包含运行所需依赖。

```powershell
npm install -g --offline --ignore-scripts ./quiver-cli-0.3.4.tgz
quiver --version
quiver project current --json
```

## 从仓库开始

在仓库根目录安装工作区依赖后即可使用。下面的示例只读取数据或预览操作。

```powershell
pnpm install --frozen-lockfile
pnpm --silent quiver --help
pnpm --silent quiver project list --json
pnpm --silent quiver project current --json
pnpm --silent quiver resume
pnpm --silent quiver today --json
pnpm --silent quiver task add "核对实验结果" --priority high --dry-run
```

要在其他代码仓库里运行，先生成独立文件。在 PowerShell 中把绝对路径存入当前会话，切换目录后仍可用同一命令。

```powershell
pnpm --filter @quiver/cli build
$cli = (Resolve-Path 'apps/cli/dist/quiver.cjs').Path
node $cli --version
node $cli project current --cwd . --json
```

可以单独复制 `quiver.cjs` 到已安装 Node.js 的电脑上。脚本应直接调用 `node`，并以参数数组传入文本。无需将桌面程序 `quiver.exe` 加入 PATH。

## 选择数据与项目

- 数据根目录依次取 `--root <绝对路径>`、`QUIVER_ROOT`、桌面端设置和 `~/QuiverTasks`。必须是已有的 Quiver 目录，包含 `meta.json`。Orca 单独配置过位置时请显式指定。配置损坏时停止，避免误切目录。
- 默认从运行目录沿父目录匹配最近的项目路径绑定。也可用 `--cwd <目录>` 模拟当前目录，或用 `--project <完整名称或 ws_… ID>` 指定项目。嵌套绑定以最近一层为准，同一层有多个项目时请指定 ID。未绑定时不会自动写入收集箱。
- 用 `--inbox` 选取未归属项目的任务。该选项、`--cwd` 和 `--project` 三选一。项目名称区分大小写。短编号仅在选定范围内解析，重号时使用完整 `item_…` ID。
- 使用 `QUIVER_PROJECT_ID` 固定单个项目。设置后默认进入该项目，其他项目和收集箱都不可选。设置 `QUIVER_READ_ONLY=1` 禁止实际写入，允许预览。环境变量适合减少误操作。能自行改环境或读写文件的本机程序仍有当前用户的文件权限。

## 命令

| 命令 | 返回或写入内容 |
|---|---|
| `project list` | 可用项目的 ID、名称和暂停标记，不包含归档和删除项目 |
| `project current` | 解析出的单个项目 |
| `resume` | 项目目标、上次进度、阻塞、时间和下一步。下一步可能是 task、text、completed、stale 或 none |
| `today` | 按本机日期列出逾期和今日到期的未完成任务 |
| `task list` | 当前范围所有未完成任务，含未设截止日的任务 |
| `search <关键词>` | 按标题、备注、短编号或 ID 查找，包含已完成任务，返回摘要 |
| `task get <编号>` | 指定任务的摘要、子任务和当前 `etag`，另加 `--include-notes` 才返回任务备注 |
| `task add <标题>` | 新建待办。可加 `--due YYYY-MM-DD`、`--priority low\|medium\|high\|urgent`、`--notes <备注>` |
| `progress <编号> --message <进度> --if-match <etag>` | 追加一行带时间的任务备注，保留原有状态、项目上下文和完成标记 |

两个写入命令均支持 `--dry-run`。预览不会保留编号。任务查询排除已删除和已归档记录。输出不含工作区路径绑定、原始链接对象和笔记正文。任务标题、任务备注及项目进度是用户输入的自由文本，可能包含个人信息，传给外部服务前请核对。

## 给 Agent 和脚本使用

- 用 `--stdin` 传 UTF-8 文本，最多 64 KiB。新增任务时省略标题表示从输入读取标题，已有标题则从输入读取备注。进度命令从输入读取消息。
- 用 `--stdin-json` 同时传多个字段。新增任务只接收 `title` 和可选 `notes`，已有标题时只接收 `notes`。进度只接收 `message`。不要把敏感正文直接写在终端命令里。管道写入和预览不会回显标题或备注。
- 新增时为每个逻辑请求分配 `--request-id`，例如 `job-42.step-3`，支持 1 至 128 位 ASCII 字母、数字或点号、冒号、下划线、连字符，首位须为字母或数字。同一项目中重试请保持 ID、标题、备注、截止日和优先级一致，返回原任务及 `replayed: true`。改动请求内容或原任务已归档、删除、移出项目时返回冲突。去重凭据随原始任务分片保存，永久清除或丢失原记录后不保证去重。不同项目的 ID 分开处理。
- 项目查询跳过任务目录，按任务 ID 读取只校验目标。列表按批次识别同一数据目录内的分片，无法判断归属的损坏记录会提示结果可能不完整。原始修订号缺失时允许查看，进度预览与写入均拒绝。

以下示例从本地文件读取，文件中保存一份 UTF-8 JSON，字段为 `title` 和 `notes`。使用 Windows PowerShell 5 时请先将管道输出编码设为 UTF-8。

```powershell
$OutputEncoding = [Text.UTF8Encoding]::new($false)
Get-Content -Raw -Encoding UTF8 ./task.json | quiver task add --stdin-json --request-id job-42.step-3 --dry-run --json
```

## 一次受版本保护的进度追加

```powershell
$tasks = node $cli task list --json | ConvertFrom-Json
if (-not $tasks.ok -or -not $tasks.data.tasks.Count) { throw '请先选择一个有待办的项目' }
$id = $tasks.data.tasks[0].id
$read = node $cli task get $id --json | ConvertFrom-Json
if (-not $read.ok) { throw $read.error.message }
node $cli progress $id --message '已核对第一组结果' --if-match $read.data.etag --dry-run --json
```

确认目标和内容后移除 `--dry-run` 才会写入。写入返回新的 `etag`。如果桌面端或插件已改动任务，旧 `etag` 会失效，需重读并核对现有进度。未携带请求 ID 时新增仍会分别创建任务，超时后先查询确认。CLI 之间的创建操作串行分配短编号，其他宿主并发创建仍可能产生重号，自动化应保留完整 ID。

## JSON 与退出码

加 `--json` 后标准输出只有一个 JSON 对象。成功含 `schemaVersion: 1`、`ok: true` 和 `data`，失败含 `ok: false`、`error.code` 和 `error.message`。发现同步冲突副本会提示 `warning`。查询不合并也不清理副本。相关项目或目标任务有冲突时停止写入。

| 退出码 | 含义 |
|---|---|
| 0 | 成功，含预览 |
| 2 | USAGE，参数或格式错误 |
| 3 | NOT_FOUND，未找到目标 |
| 4 | AMBIGUOUS 或 SCOPE，需要明确选择或操作超出范围 |
| 5 | CONFLICT，版本冲突、记录不可修改或写入竞争 |
| 6 | STORAGE，数据缺失、损坏或不可访问 |

## 回归测试

在仓库根目录运行 `pnpm --filter @quiver/cli test`。测试构建独立 CLI，在临时目录中运行多个真实子进程。测试结束清理临时目录，不写入日常任务。
