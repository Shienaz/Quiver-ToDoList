# Quiver Todo for Orca

Local-first personal task & project sidebar for **Orca** and the standalone **Quiver Desktop** app (Windows / macOS / Linux). Share one local sharded-JSON folder (`~/QuiverTasks`) across both clients with cross-process lock protection.

本地优先的个人任务与项目侧栏插件，与 Quiver 独立桌面端共用同一份分片 JSON 数据目录（默认 `~/QuiverTasks`），双端并发写入受跨进程文件锁与版本摘要保护。

## Features / 核心功能

- **Today & Local Calendar / 今日与本地日历**：周视图、月视图与折叠视图自由切换，圆环标记今天、实心底标记截止日、下划线标出逾期，支持键盘方向键导航与日期预览。
- **Projects & Multi-Workspace Bindings / 工作区项目化与多绑定**：支持将多个 Orca 工作区关联到同一个项目，按领域（科研、开发、学习、生活、游戏、个人及自定义领域）筛选、置顶与归档；解绑不删任务，项目合并提供差异预览。
- **Inbox Triage / 收集箱**：快速记录未归类灵感与零散待办，转入项目时保留原任务 ID、备注与创建时间。
- **DDL & Cooldown / 临期与冷却期筛选**：统一按本地自然日计算逾期与临期倒计时，内置冷却期筛选，方便在 AI 冷却或碎片时间挑选合适任务。
- **Cross-Process Safe Sync / 双端写入保护**：Node（Orca）与 Rust（桌面端）共用 `.lock` 排他锁 + 修订号 + SHA-256 摘要校验；冲突时保留草稿并展示字段级差异，支持合并保存、载入最新或另存副本。

## Permissions Transparency / 权限说明

Quiver only declares the minimum two Orca host capabilities: `storage:own` and `workspace:read`. It runs as a `trusted-worker` solely because Orca's sandboxed UI frames cannot:
1. Read/write your local `~/QuiverTasks` directory (required to share tasks with the standalone desktop app, Obsidian, or Syncthing);
2. Call `workspace.list`, `project.list`, and `workspace.open` to link and switch Orca workspaces.

Quiver's worker strictly restricts file operations to your configured data directory shard whitelist (`meta.json`, `items/`, `workspaces/`, `conflicts_archive/`). It makes **no network requests**, reads **no credentials or SSH keys**, spawns **no shell commands**, and never modifies your terminals or agents.

Quiver 仅申请最小宿主能力（`storage:own` 与 `workspace:read`）。使用 `trusted-worker` 仅用于读写本机任务目录（与桌面端共享）以及读取/跳转 Orca 工作区；插件严格校验分片路径白名单，**不联网、不读取 SSH/凭据、不执行外部命令、不干预终端或智能体**。

## Install & Update / 安装与更新

Requires Orca `1.4.259` or later. Install from **Orca Community Plugins** (search **Quiver Todo** in Settings → Plugins) or directly via CLI:

```sh
orca plugin install Shienaz/Quiver-ToDoList@orca-plugin-release
orca plugin update shienaz.quiver-todo
```

The plugin and desktop app default to `~/QuiverTasks`. Choose a dedicated data folder in Settings. Exported Markdown includes the full JSON snapshot (including deleted tasks and workspace paths).

## What's New in 0.2.1 (0.2.0 Patch)

- **Eliminated `Error: 请求过多` (`rate_limited`) in Orca**: Added single-RPC batch loading (`readAll`), eliminated duplicate shard reads in `Store.load`, cached worker storage root and memory keys, coalesced/short-cached workspace context queries with rate-limit backoff, and throttled focus refreshes — cutting Orca IPC calls per refresh by >95%.

## What's New in 0.2.0

- **Projects & Multi-Workspace Bindings**: Open **Projects** and click any project to manage multiple linked Orca workspaces, set goals, assign domains, pin or archive projects, and preview project merges before applying.
- **Smart Workspace Linking**: Switching workspaces no longer auto-creates duplicate projects; unlinked Orca workspaces prompt once to link, create, or skip (remembered in plugin storage). Unlinking keeps all tasks in the project.
- **Dedicated Inbox & Today Views**: Triage unassigned items cleanly in **Inbox** and focus on daily priorities in **Today**.

[Source, Desktop Downloads & License (MIT)](https://github.com/Shienaz/Quiver-ToDoList)
