# Quiver Todo for Orca

Local-first personal task & project sidebar for **Orca** and the standalone **Quiver Desktop** app (Windows / macOS / Linux). Share one local sharded-JSON folder (`~/QuiverTasks`) across both clients with cross-process lock protection.

本地优先的个人任务与项目侧栏插件，与 Quiver 独立桌面端共用同一份分片 JSON 数据目录（默认 `~/QuiverTasks`），双端并发写入受跨进程文件锁与版本摘要保护。

## Features / 核心功能

- **Resume Last Work / 继续上次工作**：每个项目可手动记录上次完成进展、待确认/阻塞、下一步（优先引用项目内任务或离开前写一句短句）及本机资料入口（目录、仓库、笔记、文件、链接）；打开前校验路径与 Git 分支变化（仅提示差异，不自动切分支），路径失效仍保留摘要并支持一键重绑；引用的下一步任务完成后自动提示选择下一项。
- **Readable Task Short Codes / 可读短编号**：底层沿用 ULID 主键，同时为任务提供可读短编号（如 `PAPER-12`、`INB-1`，支持自定义项目前缀），便于检索与在笔记、提交信息、对话中一键复制引用。
- **Orca Native Ergonomics / Orca 原生轻入口**：底部状态栏实时显示今日/逾期计数与当前项目下一步（点击开关侧栏），内置命令面板与快捷键（`Mod+Alt+Q` / `Mod+Alt+N`）及 Quiver 双勾专属侧栏图标，零新增重权限。
- **Today & Local Calendar / 今日与本地日历**：周视图、月视图与折叠视图自由切换，圆环标记今天、实心底标记截止日、下划线标出逾期，支持键盘方向键导航与日期预览。
- **Projects & Multi-Workspace Bindings / 工作区项目化与多绑定**：支持将多个 Orca 工作区关联到同一个项目，按领域（科研、开发、学习、生活、游戏、个人及自定义领域）筛选、置顶、暂停与归档；解绑不删任务，项目合并提供差异预览。
- **Inbox Triage & Cooldown / 收集箱与冷却期**：快速记录未归类灵感与零散待办，转入项目时保留原任务 ID、备注与创建时间；内置临期与冷却期筛选。
- **Cross-Process Safe Sync / 双端写入保护**：Node（Orca）与 Rust（桌面端）共用 `.lock` 排他锁 + 修订号 + SHA-256 摘要校验；冲突时保留草稿并展示字段级差异，支持合并保存、载入最新或另存副本。

## Permissions Transparency / 权限说明

Quiver declares `storage:own`, `workspace:read` and `notifications:show`. Desktop notifications are disabled until you select this Orca installation as the receiver. The trusted worker also handles these local operations.
1. Read/write your local `~/QuiverTasks` directory (shared with the standalone desktop app, Obsidian, or Syncthing);
2. Check existence / read `.git/HEAD` branch metadata and launch the OS native opener for local folders/files you explicitly attach to a project;
3. Call `workspace.list`, `project.list`, and `workspace.open` to link and switch Orca workspaces.

Quiver strictly restricts writes to your configured data directory shard whitelist (`meta.json`, `items/`, `workspaces/`, `conflicts_archive/`). It makes **no network requests**, reads **no credentials or SSH keys**, never runs arbitrary shell commands, and never modifies your terminals or agents.

Quiver 申请 `storage:own`、`workspace:read` 和 `notifications:show`。升级时 Orca 可能要求重新授权。系统通知默认关闭，指定本机 Orca 接收提醒后才会发送。`trusted-worker` 还负责读写本机任务目录、检查/打开你主动关联到项目的本地资料路径，以及读取/跳转 Orca 工作区；写入严格限制在数据目录白名单内，**不联网、不读取 SSH/凭据、不执行任意命令、不干预终端或智能体**。

## Install & Update / 安装与更新

Requires Orca `1.4.274` or later. Install from **Orca Community Plugins** (search **Quiver Todo** in Settings → Plugins) or directly via CLI:

```sh
orca plugin install Shienaz/Quiver-ToDoList@orca-plugin-release
orca plugin update shienaz.quiver-todo
```

The plugin and desktop app default to `~/QuiverTasks`. Choose a dedicated data folder in Settings. Exported Markdown includes the full JSON snapshot (including deleted tasks and workspace paths).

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
