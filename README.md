# Quiver Todo for Orca

Local-first personal task & project sidebar for **Orca** and the standalone **Quiver Desktop** app (Windows / macOS / Linux). Share one local sharded-JSON folder (`~/QuiverTasks`) across both clients with cross-process lock protection.

本地优先的个人任务与项目侧栏插件，与 Quiver 独立桌面端共用同一份分片 JSON 数据目录（默认 `~/QuiverTasks`），双端并发写入受跨进程文件锁与版本摘要保护。

## Features / 核心功能

- **Obsidian Read-Only Index & Note Jump / Obsidian 只读索引与原文跳转**：在「更多操作 → Obsidian 笔记索引」或项目详情中自选目录与排除私密子目录，只读扫描 Markdown 任务行并按需导入 Quiver；**绝不向笔记写入 ID 或修改原文**。打开原文前自动核验内容哈希与行定位，移动/重命名需确认后跳转，重名与重复项绝不误跳，原笔记缺失时保留任务。
- **Reminders, Recurrence & Manual Focus / 提醒、周期任务与手动专注**：支持按天/周/月周期任务（仅改本次/仅改后续/本次及后续、跳过单次）、单设备提醒与跨午夜免打扰、稍后提醒（snooze）以及按可用分钟和精力手动推荐待办。
- **Resume Last Work / 继续上次工作**：每个项目可手动记录上次完成进展、待确认/阻塞、下一步（优先引用项目内任务或离开前写一句短句）及本机资料入口（目录、仓库、笔记、文件、链接）；打开前校验路径与 Git 分支变化（仅提示差异，不自动切分支），路径失效仍保留摘要并支持一键重绑；引用的下一步任务完成后自动提示选择下一项。
- **Readable Task Short Codes / 可读短编号**：底层沿用 ULID 主键，同时为任务提供可读短编号（如 `PAPER-12`、`INB-1`，支持自定义项目前缀），便于检索与在笔记、提交信息、对话中一键复制引用。
- **Orca Native Ergonomics / Orca 原生轻入口**：底部状态栏实时显示今日/逾期计数与当前项目下一步（点击开关侧栏），内置命令面板与快捷键（`Mod+Alt+Q` / `Mod+Alt+N`）及 Quiver 双勾专属侧栏图标，零新增重权限。
- **Today & Local Calendar / 今日与本地日历**：周视图、月视图与折叠视图自由切换，圆环标记今天、实心底标记截止日、下划线标出逾期，支持键盘方向键导航与日期预览。
- **Projects & Multi-Workspace Bindings / 工作区项目化与多绑定**：支持将多个 Orca 工作区关联到同一个项目，按领域（科研、开发、学习、生活、游戏、个人及自定义领域）筛选、置顶、暂停与归档；解绑不删任务，项目合并提供差异预览。
- **Inbox Triage & Cooldown / 收集箱与冷却期**：快速记录未归类灵感与零散待办，转入项目时保留原任务 ID、备注与创建时间；内置临期与冷却期筛选。
- **Cross-Process Safe Sync / 双端写入保护**：Node（Orca）与 Rust（桌面端）共用 `.lock` 排他锁 + 修订号 + SHA-256 摘要校验；冲突时保留草稿并展示字段级差异，支持合并保存、载入最新或另存副本。

## Permissions Transparency / 权限说明

Quiver declares `storage:own`, `workspace:read` and `notifications:show` (no extra permissions added in `0.3.0`). Desktop notifications are disabled until you select this Orca installation as the receiver. The trusted worker also handles these local operations.
1. Read/write your local `~/QuiverTasks` directory (shared with the standalone desktop app, Obsidian, or Syncthing);
2. Read-only scan/verify Obsidian directories you explicitly configure (respecting excluded private subdirectories and never writing to any Markdown note);
3. Check existence / read `.git/HEAD` branch metadata and launch the OS native opener for local folders/files you explicitly attach to a project;
4. Call `workspace.list`, `project.list`, and `workspace.open` to link and switch Orca workspaces.

Quiver strictly restricts writes to your configured data directory shard whitelist (`meta.json`, `items/`, `workspaces/`, `conflicts_archive/`). It makes **no network requests**, reads **no credentials or SSH keys**, never runs arbitrary shell commands, and never modifies your terminals or agents.

Quiver 申请 `storage:own`、`workspace:read` 和 `notifications:show`（`0.3.0` 零新增权限）。系统通知默认关闭，指定本机 Orca 接收提醒后才会发送。`trusted-worker` 还负责读写本机任务目录、只读扫描/核验你主动选择的 Obsidian 索引目录（严格遵守私密排除目录且绝不修改笔记正文）、检查/打开你主动关联到项目的本地资料路径，以及读取/跳转 Orca 工作区；写入严格限制在数据目录白名单内，**不联网、不读取 SSH/凭据、不执行任意命令、不干预终端或智能体**。

## Install & Update / 安装与更新

Requires Orca `1.4.274` or later. Install from **Orca Community Plugins** (search **Quiver Todo** in Settings → Plugins) or directly via CLI:

```sh
orca plugin install Shienaz/Quiver-ToDoList@orca-plugin-release
orca plugin update shienaz.quiver-todo
```

The plugin and desktop app default to `~/QuiverTasks`. Choose a dedicated data folder in Settings. Exported Markdown includes the full JSON snapshot (including deleted tasks and workspace paths).

## 0.3.5 · 条件写入

移除通用分片写入和无条件更新。更新必须同时匹配原始修订号和内容哈希。旧的面板与新版 Worker 需一起更新。独立 MCP 服务由宿主单独配置，插件权限不变。

## 0.3.4 · 本地 CLI 与共享数据校验

共享数据层升级校验依赖，保留周期任务原有配置和任务修订号。独立 [Quiver CLI](https://github.com/Shienaz/Quiver-ToDoList/releases/tag/v0.3.4) 支持按项目查询、标准输入、请求去重和进度追加，需单独安装。Orca 插件权限保持不变。

## 0.3.3 · Windows 留白桌面

- Windows 桌面端新增「留白桌面」，可跟随主屏或固定到指定显示器。编辑器与留白互斥显示。
- 此次插件同步版本号和使用说明，保留现有工作区切换逻辑、插件权限和任务格式。

## 0.3.2 · 工作区切换修复

- 快速切换工作区时，侧栏和状态栏会忽略旧工作区延迟返回的结果。同一工作区的并发查询仍合并为一次读取。
- 桌面端可在「设置 → 外观与停靠」中选择「浮墨」。插件沿用 Orca 的主题，未增加权限，任务数据格式保持不变。

## 0.3.1 · 实际专注记录同步（配合桌面端 0.3.1 液态玻璃主挂件与番茄钟）

- **实际专注时长同步**：在任务编辑弹窗「提醒、重复、估时与备注」中新增「实际专注（分钟，可手动校正）」，与桌面端 0.3.1 液态玻璃主挂件内置番茄钟自动累加的 `actualMinutes` / `focusSessions` 双向兼容并纳入 3-way 冲突合并（继续保持 `schemaVersion: 1` 与零新增权限）。

## 0.3.0 · Obsidian 只读索引与原文跳转

- **自选目录与私密隔离**　在「更多操作 → Obsidian 笔记索引」或项目详情「Obsidian 索引目录」中添加允许扫描的本地目录，并可配置排除子目录（如 `Private, 日记`）。只读解析 Markdown 任务行（自动跳过 frontmatter、代码块、HTML 注释、`.obsidian`/`.git`/`.trash`、排除目录及越界软链），**绝不修改任何原笔记文件**。
- **按需导入与去重**　扫描预览按文件分组展示行号、章节、截止日与标签，勾选导入到项目或收集箱，自动标记已导入任务并保留完整定位哈希（兼容 `schemaVersion: 1`）。快照导入时保留本机索引配置与私密排除规则。
- **核验后跳转与防误跳**　点击任务行的「笔记」按钮或编辑弹窗中的「关联 Obsidian 原文」卡片，先核验文件与任务行哈希再通过 `obsidian://` 或系统默认应用打开。行号变动、文件移动/重命名（仅按内容/行哈希匹配，绝不按同名文件误跳）或存在多处重复时暂停并请用户确认，原文件缺失时完整保留 Quiver 任务。

## 0.2.4 · 周期任务、基础提醒与手动专注

- **提醒**　展开任务的「提醒、重复、估时与备注」，可独立设置本地提醒时间。在「更多操作 → 提醒与免打扰」中指定唯一接收端和免打扰时段。系统通知默认隐藏标题。打开「任务提醒」可查看清单，点击任务行的提醒可延后 10、30 或 60 分钟。
- **补提醒**　所选客户端启动时及运行中每 30 秒检查一次。完全退出、休眠和免打扰期间不弹窗，恢复后合并补发。已保存的提醒按绝对时刻触发，跨时区后按当地时间显示。已提交表示客户端接受了请求，系统仍可能屏蔽横幅。发送失败后 5 分钟重试，发送中断后 2 分钟重试。若在提交后、记录结果前意外退出，恢复时可能重复提醒。
- **周期任务**　按天、周、月设置间隔。完成或跳过只推进一次，保留短编号和历史。日历只显示当前实例。编辑时可选「仅改本次」「仅改后续」「本次及后续」。如只修改后续，新填的日期和提醒时间从下一次生效。按推进设备的本地日历计算，短月取月末，长月恢复原日期。建议两端都升级至 0.2.4 后再使用周期任务。
- **手动专注**　录入预计分钟和所需精力后，点「专注」选择可用时间、当前精力和冷却期条件。跨项目推荐单项可完成的任务，排除未估时、等待依赖、暂停项目及客户端不匹配的任务。

## What's New in 0.2.3

- **Stability & Reliability Patch for 0.2.2**: Added proper worker `deactivate()` cleanup, cold-start command queueing & ack deduplication, passive status bar disk watch + midnight rollover + multiline tooltips, lossless 3-way `recentContext` / `resources` conflict merge, stricter URL & absolute path validation with native Windows path handling, async Desktop IPC, and fixes for paused project reordering, `saveAsCopy` short codes, and resource dialogs.

## What's New in 0.2.2

- **Resume Last Work**: Added manual project `recentContext` (*Done*, *Blockers*, *Next Step* linked task or one-sentence leave prompt, attached resources) and `paused` state (`schemaVersion: 1` backward-compatible with cross-process conflict merge).
- **Local Resource Verification & Safe Open**: Added read-only path checks and `.git/HEAD` branch-drift detection without shell execution or auto-checkout, safe OS launch, and moved-path rebinding with saved summary preservation.
- **Readable Task Short Codes**: Added per-project short codes (e.g. `PAPER-12`, searchable and one-click copyable) while preserving ULID primary keys.
- **Orca Native Polish**: Added bottom status bar item (`Quiver` focus & next step), command palette shortcuts (`Mod+Alt+Q`, `Mod+Alt+N`), and Quiver's custom inline SVG sidebar icon without adding any host permissions.

## What's New in 0.2.1 (0.2.0 Patch)

- **Eliminated `Error: 请求过多` (`rate_limited`) in Orca**: Added single-RPC batch loading (`readAll`), eliminated duplicate shard reads in `Store.load`, cached worker storage root and memory keys, coalesced/short-cached workspace context queries with rate-limit backoff, and throttled focus refreshes — cutting Orca IPC calls per refresh by >95%.

## What's New in 0.2.0

- **Projects & Multi-Workspace Bindings**: Manage multiple linked Orca workspaces per project, set goals, assign domains, pin or archive projects, and preview merges. Unlinking keeps all tasks intact.
- **Dedicated Inbox & Today Views**: Triage unassigned items cleanly in **Inbox** and focus on daily priorities in **Today**.

[Source, Desktop Downloads & License (MIT)](https://github.com/Shienaz/Quiver-ToDoList)
