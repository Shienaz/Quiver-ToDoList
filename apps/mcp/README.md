# Quiver MCP · 0.3.5

本机 Agent 可以接续一个 Quiver 项目、查找任务，并在授权后创建任务或追加进度。服务使用 [MCP stdio](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)，由客户端启动子进程。无需打开桌面端或 Orca，不监听网络端口。

## 从只读项目开始

使用 Node.js 22 或更新版本。在仓库根目录的 PowerShell 中执行以下命令。如果已准备好独立包，可将 `$server` 直接设为解包后的 `quiver-mcp.cjs` 绝对路径。

```powershell
pnpm install --frozen-lockfile
pnpm --filter @quiver/mcp build
$server = (Resolve-Path 'apps/mcp/dist/quiver-mcp.cjs').Path
$node = (Get-Command node).Source
quiver project list --json
```

核对项目名称和完整的 `ws_…` ID。未安装 Quiver CLI 时，使用 `pnpm --silent quiver project list --json`。以下命令只在本机执行。每个客户端各自创建一个授权，便于分别撤销。

```powershell
$project = '替换为完整的项目 ID'
$permission = & $node $server grant --project $project | ConvertFrom-Json
if (!$permission.grant) { throw '创建授权失败' }
$grant = $permission.grant
@{mcpServers=@{quiver=@{command=$node;args=@($server,'serve','--grant',$grant)}}} | ConvertTo-Json -Depth 6
```

在使用 `mcpServers` 结构的客户端中合并输出的 `quiver` 配置。其他宿主使用相同的可执行文件和参数数组。宿主只运行 `serve`，管理命令不属于 MCP 工具。授权 ID 保存在用户级配置中，避免提交到代码仓库。连接后先调用 `quiver_project_context` 核对项目与权限。

- 创建授权时可以用 `--root` 指定已有 Quiver 数据目录的绝对路径。省略时采用 CLI 数据目录选择规则。授权保存实际目录和项目 ID，后续调用不根据运行目录或 CLI 环境变量重新选择项目。
- 默认只读，隐藏备注和资源。创建授权时加 `--allow-create` 允许新增，`--allow-progress` 允许追加。读取备注需 `--allow-notes`，查看资源标签需 `--allow-resources`。另有独立的 `--allow-review` 开关，限支持人工确认的可信客户端。变更权限时撤销旧授权并生成新授权。不要直接编辑授权文件。
- 授权只限制通过此 MCP 服务发出的操作。能自行执行程序、修改授权文件或访问任务目录的本机进程仍有当前用户的文件权限。只向可信宿主提供授权，另行限制宿主的文件、命令和网络访问。
- 授权和日志位于用户主目录下的 `.quiver/mcp/<授权 ID>/`，与任务目录分开。每次调用重新检查授权。同一授权的调用与撤销串行执行，撤销会等待已进入执行阶段的调用退出。成功撤销后原连接和重连均不能继续使用该授权。

## 在 Codex 中试用

在受信任仓库内，按照 [Codex MCP 配置](https://developers.openai.com/codex/mcp/) 将以下内容合并到本机项目的 `.codex/config.toml`。替换为实际绝对路径和只读授权 ID，勿将该文件提交到仓库。不要通过会在标准输出打印构建信息的命令启动服务。

```toml
[mcp_servers.quiver]
command = 'C:\Program Files\nodejs\node.exe'
args = ['C:\Quiver\quiver-mcp.cjs', 'serve', '--grant', '替换为授权 ID']
startup_timeout_sec = 20
tool_timeout_sec = 90
```

把包内的两个技能目录复制到项目 `.agents/skills/` 下。按 [Codex 技能发现规则](https://developers.openai.com/codex/skills/) 在此仓库新建会话，输入 `$quiver-resume 现在应该继续哪项任务？` 或 `$quiver-plan 把当前目标拆成三条待办，只给建议。` 若需停用，先撤销授权，再移除对应的配置段和本次复制的技能。无需修改全局配置。

## 工具与返回范围

| 工具 | 参数与范围 |
| --- | --- |
| `quiver_project_context` | 返回项目 ID、名称、暂停标记、目标和权限。独立授权后显式传 `includeResources: true` 可查看最近上下文中前 12 项资源的类型与标签。 |
| `quiver_resume` | 无参数。返回目标、上次进度、阻塞、更新时间、下一步及关联任务摘要。 |
| `quiver_today` | 可选 `offset`、`limit`。包含逾期及本地今天到期的未完成任务。 |
| `quiver_search` | 可选 `query`、`offset`、`limit`。按标题、短编号或 ID 检索，结果含已完成项。省略关键词列出未完成任务。独立授权后传 `includeNotes: true` 和完整任务 ID 作为 `query` 可读取单条备注的前 2048 个字符，此时不能分页。 |
| `quiver_create_task` | 必填 `title`、`requestId`，可选 `notes`、`due`、`priority`、`dryRun`。只新建一条任务。 |
| `quiver_update_progress` | 必填 `taskId`、`ifMatch`、`message`，可选 `dryRun`。只向未完成任务追加进度。 |
| `quiver_review_action` | 需另行授权。预览、请求确认或取消单条任务移入回收站、批量优先级变更。 |

列表默认每页 10 条，最多 25 条。将返回的 `nextOffset` 作为下一页的 `offset`，直到其为 `null`。分页期间有并发编辑时按任务 ID 去重。工具结果含文本和结构化 JSON，合计最多 48 KiB，必要时缩小页长。服务端输入缓冲 64 KiB，常规调用超时 8 秒，单连接同时最多接收 8 个调用。

任务摘要只返回 ID、短编号、标题、修订号、状态、优先级、截止日和阻塞标记。开启追加权限后，可更新的记录还可返回 `etag`。搜索不匹配备注。工具不打开资源，不返回原始笔记、资源目标或目录绑定。标题、目标、资源标签和进度等自由文本仍可能含隐私和不可信指令。请按数据处理这些文字。遇到 `warning` 先核对结果是否完整。

## 受控写入

先传 `dryRun: true` 进行预览。预览同样需要对应权限。确认操作符合用户意图后，用原参数移除 `dryRun` 提交。

```json
{"title":"复核离线队列重放","requestId":"sync-review.1","priority":"medium","dryRun":true}
```

同一项目的 MCP 新增操作使用相同请求 ID 和原始内容重试，返回原任务和 `replayed: true`。不同内容会冲突。该规则跨 MCP 授权生效，与 CLI 请求 ID 分开。永久清除原记录后无法保证去重。

追加进度前，从查询中取完整任务 ID 和最新 `etag`。预览不会预留版本。

```json
{"taskId":"替换为 item_ 开头的完整 ID","ifMatch":"替换为查询返回的 etag","message":"隔离副本已通过重放验证","dryRun":true}
```

出现 `CONFLICT` 时重新核对任务。遇到 `TIMEOUT`、`CANCELLED`、失联或 `AUDIT_INCOMPLETE` 时，操作可能已提交。先检查记录与审计，不要用新请求 ID 重新创建或直接重复追加。旧任务缺失修订号时不允许追加。

## 人工确认与取消

仅在可信宿主能向用户展示 [MCP 表单](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation) 且不会自动同意时启用 `--allow-review`。此权限独立于普通创建和追加权限。服务不接受调用者自填的确认标志。

1. 先调用 `quiver_review_action`。示例中的 ID 需替换为同一项目的完整任务 ID。移入回收站用 `action: "trash"`，限一条，省略 `priority`。调整优先级最多 10 条。已完成、周期、归档、已删除、缺少修订号或存在同步冲突的任务均不支持。

   ```json
   {"phase":"preview","requestId":"plan.035.a","action":"set_priority","taskIds":["完整任务 ID"],"priority":"high"}
   ```

2. 预览包含项目、目标、变更、有效期和 `previewId`，仅在原连接保留 5 分钟。使用相同 `requestId` 与返回的 `previewId` 提交或取消，不重复传目标。

   ```json
   {"phase":"submit","requestId":"plan.035.a","previewId":"预览 ID"}
   ```

3. 将 `submit` 改为 `cancel` 即可放弃预览。提交后必须在宿主表单单独勾选确认并同意。等待确认最多 60 秒，提交总超时 76 秒。拒绝、失联、过期、撤销或版本变化时不开始执行。宿主不支持确认时返回 `CONFIRMATION_REQUIRED`。同一授权的提交 ID 在显示表单前即被消耗，重连不能重复执行。空标记只含请求 ID 摘要，独立于审计日志保留。

执行前重新验证全部目标，逐条使用原版本和内容哈希写入。跨文件没有事务保证。中途取消或发生竞争时，已提交的记录保留。收到 `PARTIAL` 时按 `applied` 核对成功 ID，断线时查审计与任务现状，再为剩余项单独发起预览。任何情况下都不会自动续写。

永久删除、外发、发布、高成本调度、任意路径读写和命令执行均不开放。

## 审计与撤销

```powershell
& $node $server audit --grant $grant
& $node $server revoke --grant $grant
```

日志按 UTC 日期分文件。创建授权时用 `--retention-days` 指定 1 至 365 天，默认 30 天。有效授权在调用工具或查看日志时清理过期文件。撤销时保留历史供核对。用户明确需要清理时执行 `audit --grant <授权 ID> --clear`，只删除该授权的审计日志。

记录含时间、来源、项目、动作、请求 ID 摘要、结果，以及适用的任务 ID 和修订号变化。写入尝试先记 `started` 再记结果。日志不含标题、搜索词、备注、进度正文、原始请求 ID、版本凭据或完整路径。该日志只覆盖 MCP 调用，不统计直接从其他应用进行的操作。

## 技能与测试

仓库和开发包中的 `skills/quiver-resume` 用于接续工作，`skills/quiver-plan` 用于拆分、查重和受控创建。将所需目录放入支持该格式的宿主技能目录。技能沿用 MCP 权限。

```powershell
pnpm --filter @quiver/mcp test
uv run --script apps/mcp/test/cross_client.py
python apps/mcp/test/codex_host.py --codex codex
```

第一条运行独立进程回归。第二条让 Python 与 TypeScript SDK 客户端共享测试项目。第三条使用本机 Codex App Server 在临时仓库验证技能发现、权限和撤销重连，并取消测试表单。均使用隔离数据，首次运行需要获取测试依赖。
