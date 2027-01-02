<p align="center">
  <img src="apps/orca-plugin/images/icon.png" alt="Quiver" width="96" />
</p>

<h1 align="center">Quiver</h1>

<p align="center">
  <strong>面向 Orca 与独立桌面端的本地优先任务和项目工作台。</strong><br />
  随时接续上次进度——在 Orca 插件、独立桌面端、本地 CLI 与项目级 MCP 之间共用同一份本地分片 JSON 目录，跨进程写入受文件锁与版本摘要保护。
</p>

<p align="center">
  <a href="https://github.com/Shienaz/Quiver-ToDoList/releases/latest"><img src="https://img.shields.io/github/v/release/Shienaz/Quiver-ToDoList?label=release&amp;color=222222" alt="最新版本" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-222222" alt="开源协议：MIT" /></a>
</p>

<p align="center">
  <a href="#核心功能">核心功能</a> ·
  <a href="#安装与使用">安装与使用</a> ·
  <a href="#桌面端形态与快捷键">桌面端形态</a> ·
  <a href="#本地-cli-与-mcp">CLI 与 MCP</a> ·
  <a href="#权限与本地数据边界">权限说明</a> ·
  <a href="#本地开发">本地开发</a> ·
  <a href="#版本记录">版本记录</a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="apps/orca-plugin/images/projects-dark.png" />
    <img src="apps/orca-plugin/images/projects-light.png" alt="Quiver 侧栏：今日日历、按领域分类的项目以及多 Orca 工作区绑定" width="900" />
  </picture>
</p>

<details>
<summary>查看收集箱、DDL 倒计时与双端冲突保护截图</summary>
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="apps/orca-plugin/images/inbox-conflict-dark.png" />
    <img src="apps/orca-plugin/images/inbox-conflict-light.png" alt="Quiver 收集箱整理、DDL 倒计时与双端写入冲突差异预览" width="900" />
  </picture>
</p>
</details>

## 产品形态

Quiver 不依赖云端账号或常驻后台服务。四个入口直接读写同一份本地数据目录（默认 `~/QuiverTasks`，`schemaVersion: 1` 分片 JSON），可按场景单独使用，也可以并行开启：

| 入口 | 定位与适用场景 | 技术栈 / 运行要求 |
| --- | --- | --- |
| **Orca 侧栏插件** | 嵌入 Orca 侧栏与底部状态栏，适合在多工作区科研或开发时直接查看今日待办、记录进展与切换工作区 | Orca `1.4.274` 及以上 |
| **独立桌面端** | 驻留系统托盘的轻量桌面挂件与番茄钟，支持液态玻璃、浮墨和 Windows 留白桌面 | Windows / macOS / Linux（Rust + Tauri v2） |
| **本地 CLI（`quiver`）** | 供终端和脚本按当前目录自动匹配项目、查询进度、创建任务与追加进展，无需启动 GUI | Node.js 22 及以上 |
| **本地 MCP 与 Skills** | 为单个项目签发可撤销的局部授权，让 Codex 等本机 Agent 安全接续项目、拆解待办并执行受控变更 | Node.js 22 及以上（stdio 传输） |

## 核心功能

### 项目管理与「继续上次工作」

- **长期项目与多工作区绑定**：按领域（科研、开发、学习、生活、游戏、个人或自定义领域）组织长期项目，支持将一个项目关联到多个 Orca 工作区，并支持置顶、暂停、归档与合并预览；解绑工作区不会删除任务。
- **继续上次工作**：每个项目可手动维护一份轻量上下文，包含已完成进展、待确认或阻塞项、下一步（关联一条未完成任务，或离开前留下一句话提示）以及暂停状态。勾掉关联的下一步任务时，会提示选择下一项。
- **本地资料核验与安全打开**：除了 Orca 工作区，还可为项目挂载本地文件夹、Git 仓库、笔记、文件或链接。打开前会校验磁盘路径并只读检查 `.git/HEAD` 分支变化，发现分支漂移时仅作提示，不会自动切分支或覆盖本地文件；路径迁移后保留原有摘要，支持一键重绑。
- **可读任务短编号**：底层沿用 ULID 主键，同时为每条任务生成可读短编号（例如 `PAPER-12`、`DEV-4`、`INB-2`，支持自定义项目前缀），支持检索和一键复制，便于在笔记、提交信息与对话中引用。

### 日程、周期任务、提醒与专注

- **收集箱、今日与本地日历**：零散想法先入**收集箱**（转入项目时保留原 ID 与创建时间），日常处理聚焦**今日**视图；支持周视图、月视图与折叠日历，按本地日期标注逾期与 DDL 倒计时，并提供适合低精力或配额冷却时段的**冷却期**筛选。
- **周期任务与单设备提醒**：支持按天、周、月重复，完成或跳过单次实例时只推进一个周期，不打乱后续安排；编辑时可选**仅改本次**、**仅改后续**或**本次及后续**。可为同一数据目录指定唯一一台客户端接收系统通知，支持跨午夜免打扰、默认隐藏任务标题、单条延后 10/30/60 分钟以及恢复运行后的合并补提醒。
- **手动专注与番茄钟**：按可用时间、当前精力、所在客户端与冷却期条件，从跨项目待办中筛选单项可完成的任务（不依赖外部 API 或配额检测）。桌面端内置无漂移番茄钟（25/5、50/10、15/3 或自定义），倒计时同步到托盘提示，自动记录 `actualMinutes` 与 `focusSessions` 并写回共享数据，在 Orca 侧栏中也可查看和手动校准。

### Obsidian 只读索引与原文跳转

- **指定目录与私密排除**：可在全局设置或项目详情中选择允许扫描的 Obsidian 目录，并排除私密子目录（如 `Private`、`日记`）。扫描过程严格只读，自动跳过 frontmatter、代码块、HTML 注释、`.obsidian`/`.git`/`.trash`/`node_modules`、排除路径与越界软链，**绝不向原笔记写入 ID 或改动正文**。
- **按需导入与哈希核验跳转**：扫描结果按文件分组预览，勾选导入后在 `Item.links` 中保存文件、行、正文与上下文指纹（兼容 `schemaVersion: 1`）。点击跳转原文前先校验 SHA-256 哈希，再通过 `obsidian://open` 或系统默认应用打开；若行号位移、文件移动/重命名（按内容与行哈希匹配，绝不凭文件名猜测）或存在多处重复，会暂停并请用户确认；原笔记缺失或原行删除时，Quiver 中的任务保持完整。

### Orca 原生集成与跨进程同步保护

- **Orca 轻量入口**：底部状态栏实时显示今日/逾期计数与当前项目的下一步，内置命令面板动作、快捷键（`Mod+Alt+Q`、`Mod+Alt+N`）与单色双勾侧栏图标。
- **跨进程安全写入**：Node（Orca / CLI / MCP）与 Rust（桌面端）在 `~/QuiverTasks` 上共用 `.lock` 排他锁、修订号与 SHA-256 内容哈希校验。所有更新必须同时匹配原始修订号和内容哈希，过期草稿不会静默覆盖新改动或复活已删除任务，冲突时会保留当前草稿并给出字段级差异对比，支持合并保存、载入最新或另存副本。

## 安装与使用

### Orca 插件

需要 **Orca 1.4.274** 或更高版本。可在 Orca 的「设置 → 插件」中搜索 **Quiver Todo**（Orca 社区插件），或通过 CLI 安装与更新：

```sh
orca plugin install Shienaz/Quiver-ToDoList@orca-plugin-release
```

```sh
orca plugin update shienaz.quiver-todo
```

### 独立桌面端（Windows / macOS / Linux）

从 [GitHub Releases](https://github.com/Shienaz/Quiver-ToDoList/releases/latest) 下载对应平台的最新版本（Windows x64 NSIS 安装包 / 便携版 `.exe`、macOS Apple Silicon 与 Intel `.zip`、Linux `.deb`）。

- 全局快速记录默认快捷键为 `Alt+Shift+Q`（可在设置中修改）。
- 关闭窗口时程序会隐藏到系统托盘，如需完全退出请从托盘菜单操作。
- 桌面端与 Orca 插件默认共用 `~/QuiverTasks`，同机并发读写受跨进程锁与版本校验保护。

## 桌面端形态与快捷键

独立桌面端以一块 `392×620` 可缩放主挂件承载日常操作，低频配置收纳在轻量原生**设置**窗口（`460×650`，包含 `外观与停靠`、`Obsidian`、`提醒免打扰`、`数据与系统` 四个分页，含回收站与快照备份导入导出）。

### 主挂件外观与交互

在 **设置 → 外观与停靠** 中可按壁纸与习惯自由切换：

- **液态玻璃（默认）**：采用统一的中性透明折射表面（不区分浅/深色主题，失焦后仍保持通透；Windows 11 原生圆角与实时高斯模糊，macOS 26 `LiquidGlassClear` / `HudWindow` 兜底）；支持实时调节雾度（`8%–55%`，默认 `18%`）与一键文字反色（**浅色白字 / 深色墨字**）。
- **浮墨**：移除玻璃边框，保持壁纸纹理清晰。山脊上方的圆点按本地时间从午夜到午夜自左向右移动；交互或打开编辑页面时自动加深衬底，绝不采集屏幕像素。
- **高对比纯色**：提供不透明底色兜底，适合高纹理复杂壁纸。
- **单挂件日常流**：底部悬浮导航栏切换 `今日 / 番茄 / 项目 / 收集箱`，上方内置快捷录入与剪贴板一键抓取；按需展开紧凑周/月日历、手动专注推荐、搜索与逾期/冷却期筛选抽屉；点击任务或项目在页内直接展开编辑或项目详情子页。
- **系统托盘与三级层级**：主挂件仅驻留系统托盘（不显示在任务栏与 `Alt+Tab` 中），不受 `Win+D`、`Win+M` 与 Aero Peek 影响；支持**始终置顶**、**常规层级**和**始终置于最底端**（贴近壁纸层级，点击输入不遮挡其他窗口），并支持贴边停靠与多屏离屏恢复。

### 留白桌面（Windows）

在 **设置 → 外观与停靠 → 留白桌面** 中开启后，Quiver 会在选定显示器上直接展示时钟、最多三条任务以及近期项目或周历，不改动原有壁纸文件。

- **多屏与 DPI 适配**：可在**显示器**中选择**跟随主屏**（默认）或指定某块屏幕。若指定屏幕断开，Quiver 会暂切主屏，重新连接后自动移回；位置按目标屏幕工作区计算，字号适配对应 DPI，编辑器位置独立保存。
- **布局与文字颜色**：在设置预览中拖动三组文字，或选中后用方向键微调，点击**默认布局**即可复位；文字颜色沿用外观设置中的浅/深字色。
- **显示层级**：按 `Win+D` 可直接查看桌面。**兼容显示**（默认）将透明文字置于图标层之上、普通应用之下，鼠标点击穿透至桌面；**图标下方**会在兼容的 Windows 外壳上嵌入桌面图标底层，如发现文字消失可切回兼容显示。
- **编辑器切换与隐私**：按 `Alt+Shift+L` 或点击托盘图标可呼出主挂件编辑器（编辑时留白文字自动隐藏，最小化或主视图按 `Esc` 恢复；单独打开设置不隐藏留白）；`Alt+Shift+Q` 默认打开快捷录入；再次启动 Quiver 会直接唤起已有编辑器。**仅显示时钟**与编辑器的隐私模糊共享状态，开启后桌面隐藏其余两块内容。随时可在设置或托盘菜单切回**桌面挂件**。
- **兼容性降级**：底层以 Windows `Progman` 作为桌面宿主；若系统缺少独立壁纸层会自动退回兼容显示，无法挂载桌面层时自动回退为桌面挂件。

### 常用快捷键

| 快捷键 | 适用端 | 功能 |
| --- | --- | --- |
| `Alt+Shift+Q` | 桌面端（全局） | 打开快捷录入（可在设置自定义） |
| `Alt+Shift+L` | 桌面端（全局） | 锁定/解除鼠标穿透；留白模式下切换编辑器 |
| `M` | 桌面主挂件 | 切换为迷你悬浮胶囊（`360×62`）或展开 |
| `P` | 桌面主挂件 | 切换隐私模糊（留白模式下切换仅显示时钟） |
| `Ctrl+F` | 桌面主挂件 | 展开挂件内搜索 |
| `Esc` | 桌面端（留白） | 在主视图中返回留白桌面 |
| `Mod+Alt+Q` | Orca 插件 | 开关 Quiver 侧栏 |
| `Mod+Alt+N` | Orca 插件 | 快速添加任务 |

## 本地 CLI 与 MCP

CLI 与 MCP 均运行在本机，需要 **Node.js 22** 或更高版本，不要求桌面端或 Orca 处于打开状态，也不监听网络端口。

### 本地 CLI（`quiver`）

从 [v0.3.5 发布页](https://github.com/Shienaz/Quiver-ToDoList/releases/tag/v0.3.5) 下载 `quiver-cli-0.3.5.tgz` 与 `SHA256SUMS.txt`，校验完整性后离线全局安装（压缩包已内置全部运行依赖）：

```sh
npm install -g --offline --ignore-scripts ./quiver-cli-0.3.5.tgz
```

也可直接在仓库根目录运行（需指向已有的 Quiver 数据目录）：

```sh
pnpm --silent quiver project current --json
pnpm --silent quiver resume --json
pnpm --silent quiver today
pnpm --silent quiver task add "核对实验结果" --dry-run
```

CLI 默认沿当前目录向上匹配最近绑定的项目，也支持用 `--project` 指定项目名称或 ID，或用 `--inbox` 选取未归属项目的收集箱任务；设置 `QUIVER_READ_ONLY=1` 时只允许预览而不写入。如需在其他仓库中独立调用，可执行 `pnpm --filter @quiver/cli build` 生成单文件 `quiver.cjs` 后通过 `node` 运行。完整参数、标准输入（`--stdin` / `--stdin-json`）、去重凭据（`--request-id`）与并发版本保护（`--if-match`）见 [apps/cli/README.md](apps/cli/README.md)。

### 项目级 MCP 服务与 Skills（`quiver-mcp`）

从 [v0.3.5 发布页](https://github.com/Shienaz/Quiver-ToDoList/releases/tag/v0.3.5) 下载 `quiver-mcp-0.3.5.tgz` 与 `SHA256SUMS.txt`，校验后解压到新目录；其中的 `package/` 目录包含 `quiver-mcp.cjs`、两套技能以及配置说明。源码构建方式为：

```sh
pnpm --filter @quiver/mcp build
```

- **按项目细粒度授权**：每份本地授权只绑定一个 Quiver 项目，建议每个客户端单独签发，方便独立撤销。默认仅开放只读工具（项目上下文、接续上次工作、今日待办以及按标题/编号检索）；创建任务、追加进度、读取任务备注、查看资源标签均需在签发授权时单独开启。
- **内置技能与人工确认变更**：仓库与 MCP 发行包自带 [quiver-resume](skills/quiver-resume/SKILL.md)（接续项目进度与今日待办）和 [quiver-plan](skills/quiver-plan/SKILL.md)（拆解目标、查重与受控录入）两套技能，沿用当前 MCP 授权。涉及单条任务移入回收站或批量调整优先级（最多 10 条）时，必须另行开启 `--allow-review` 并在客户端完成交互式表单确认。完整授权、审计日志与 Codex 接入指南见 [apps/mcp/README.md](apps/mcp/README.md)。

## 权限与本地数据边界

Orca 插件仅声明 `storage:own`、`workspace:read` 和 `notifications:show` 三项权限（自 `0.3.0` 起未再新增权限），系统通知默认关闭，仅在用户主动选择当前安装为提醒接收端时生效。

`trusted-worker` 的操作严格限定在以下范围内：

1. 读写用户本地配置的 `~/QuiverTasks` 白名单分片（`meta.json`、`items/`、`workspaces/`、`conflicts_archive/`）；
2. 只读扫描与核验用户显式添加的 Obsidian 索引目录，遵守私密目录排除规则，绝不修改任何笔记文件；
3. 核验用户显式挂载到项目的本地路径与 `.git/HEAD` 分支信息，并在用户主动点击时调用系统原生打开方式；
4. 调用 `workspace.list`、`project.list` 与 `workspace.open` 查询和切换 Orca 工作区。

Quiver **不发起网络请求**，**不读取凭据或 SSH 密钥**，**不执行任意 Shell 命令**，也**不修改或干预终端与智能体状态**。

## 仓库结构

```text
Quiver-ToDoList/
├── packages/
│   ├── core/          # @quiver/core —— 数据模式、条件写入、NodeFsAdapter、资料校验与 Markdown 编解码
│   └── ui/            # @quiver/ui   —— 共享侧栏、日历、项目上下文、桌面主挂件与设置界面
├── apps/
│   ├── cli/           # 本地 CLI：项目发现、任务查询与受版本保护的进度追加
│   ├── mcp/           # 项目级 stdio MCP 服务、本地授权与审计管理
│   ├── desktop/       # Rust + Tauri v2 独立桌面端（托盘、全局快捷键、跨进程存储与留白桌面）
│   └── orca-plugin/   # Orca 侧栏插件（worker、面板、状态栏、命令与快捷键）
├── skills/            # quiver-resume 与 quiver-plan 技能定义
└── scripts/           # 冒烟测试、并发/跨进程竞态测试、离线包检查与发布脚本
```

## 本地开发

安装依赖与基础检查：

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build
pnpm test
cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml
```

Orca 插件校验与端到端脚本：

```sh
orca plugin test apps/orca-plugin
orca plugin validate apps/orca-plugin
node scripts/sidebar-smoke.cjs
node --import tsx scripts/sidebar-concurrency.mjs
node --import tsx scripts/sidebar-projects.mjs
node --import tsx scripts/sidebar-resume.mjs
node --import tsx scripts/sidebar-planning.mjs
node --import tsx scripts/sidebar-obsidian.mjs
node --import tsx scripts/sidebar-desktop.mjs
```

桌面端构建与跨进程 / Obsidian 一致性验证：

```sh
cargo build --locked --manifest-path apps/desktop/src-tauri/Cargo.toml
node --import tsx scripts/cross-process-race.mjs
node --import tsx scripts/obsidian-parity.mjs
```

打包与发布：

- 构建 Windows 桌面安装包：`pnpm --filter @quiver/desktop bundle`
- 演练或发布 Orca 插件：`pnpm release:orca` / `pnpm release:orca --publish`

## 版本记录

### 0.3.5 · 项目级 MCP 服务与 Skills

- 新增本地 stdio MCP 服务，支持按单个项目签发可撤销的只读授权，并随包附带 `quiver-resume` 与 `quiver-plan` 两套技能。
- 支持按需开启创建任务、追加进度权限；单条移入回收站或批量修改最多 10 条优先级需要独立授权并在客户端完成交互式表单确认。
- 桌面端与 Orca 的数据更新统一要求同时匹配原始修订号和内容哈希；升级 Linux D-Bus 依赖，并在桌面构建流程中加入离线 CLI 与 MCP 包校验。

### 0.3.4 · 本地 CLI 与更安全的 Agent 工作流

- 发布独立 `quiver` CLI，支持查看当前项目、接续上次工作与任务检索。
- 新增 `--stdin` / `--stdin-json` 私密文本输入、`--request-id` 重试去重与 `--if-match` 并发保护，任务备注需显式传 `--include-notes` 才返回。
- 升级共享校验依赖与 Linux 桌面依赖。

### 0.3.3 · Windows 留白桌面

- Windows 桌面端新增**留白桌面**，可在指定显示器上直接显示时钟、任务与项目，并在设置预览中拖拽调整布局。
- 兼容模式可在动态壁纸上保持文字清晰；呼出编辑器时自动隐藏桌面文字，再次启动应用自动复用已运行的 Windows 实例。
- Orca 插件保持原有权限与任务数据格式不变。

### 0.3.2 · 浮墨外观与 Orca 工作区切换修复

- 桌面端在 **设置 → 外观与停靠** 中新增**浮墨**外观：无边框呈现，山间圆点按本地时间自左向右移动，交互时加深衬底，不采样屏幕，可手动选择浅/深字色与衬底浓度（液态玻璃仍为默认）。
- 桌面主挂件在切换外观、折叠与后台刷新时保留任务和项目草稿，快捷录入成功后自动清空输入，任务列表在本地午夜自动滚动日期。
- Orca 插件在快速切换工作区时丢弃过期的旧响应，并合并同一工作区的并发查询；侧栏继续沿用宿主主题与原有权限。

### 0.3.1 · 液态玻璃主挂件、桌面底层模式与番茄钟

- 桌面端移除旧版独立工作台窗口，统一为中性透明**液态玻璃**主挂件（`392×620`），提供雾度调节（`8%–55%`）、一键文字反色与高对比纯色兜底，并收敛低频配置至独立原生设置窗口（`460×650`）。
- 支持仅驻留系统托盘、免疫 `Win+D` / `Win+M` / Aero Peek，以及**始终置顶 / 常规层级 / 始终置于最底端**三种窗口层级。
- 挂件内整合 `今日 / 番茄 / 项目 / 收集箱` 悬浮导航、按需展开抽屉、页内任务/项目子页、迷你悬浮胶囊（`M`）、隐私模糊（`P`）、穿透锁定（`Alt+Shift+L`）与剪贴板快捷抓取。
- 内置无漂移番茄钟，倒计时同步到托盘提示，实际专注记录（`actualMinutes` / `focusSessions`）以 `schemaVersion: 1` 格式与 Orca 双向兼容。

### 0.3.0 · Obsidian 只读索引与原文核验跳转

- 支持在全局或项目内添加本地 Obsidian 目录并配置私密排除子目录，只读扫描 Markdown 任务行，绝不改写原笔记。
- 支持按文件分组预览与选择性导入，写入完整内容与行定位哈希；点击跳转原文前先做 SHA-256 核验，行号变动、文件移动/重命名或重复匹配时暂停等待确认，原文件缺失时保留 Quiver 任务。
- 加固 `.github/workflows/desktop.yml` 中 macOS / Linux 的 Rust 工具链与 Cargo 下载配置。

<details>
<summary>查看更早版本记录（0.2.4 — 0.1.5）</summary>

### 0.2.4 · 周期任务、提醒与手动专注

- **周期与提醒设置**：在任务编辑页展开**提醒、重复、估时与备注**，设置截止日后可按每 N 天、周、月重复，并独立设置本地提醒时间（可早于截止日）。在**更多操作 → 提醒与免打扰**中指定唯一提醒接收端；切换接收端会替换原设备，清空本地配置后可能需要重新选定，快照导入会保留本机接收端与隐私设置。
- **稍后提醒与手动专注**：在**更多操作 → 任务提醒**中查看已排期任务，点击任务行上的提醒可延后 10、30 或 60 分钟（从当前时间与原定时间中较晚者起算）；系统通知默认隐藏标题并合并逾期项。**专注**页按可用分钟与精力推荐单条已估时任务，排除暂停项目、未完成依赖与需要另一端处理的任务，按截止日、更短估时、置顶项目排序。
- **触发时机与容错恢复**：桌面端通过 Rust 定时器与 Tauri 原生通知投递，Orca 通过 `notifications.show` 投递；所选客户端在启动时及运行中每 30 秒检查一次（桌面端在窗口聚焦时也会检查），无独立后台唤醒服务。退出、休眠或免打扰时段（本地时间左闭右开）结束后，下次检查会补发未完成任务的遗漏提醒。一次性提醒按绝对时刻保存（切换时区后按新当地时间显示），周期推进按推进设备的本地日历计算。任务分片会记录领取与提交状态：提交被拒后 5 分钟重试，崩溃中断后 2 分钟重试；若在宿主接收后、写入回执前崩溃，恢复时可能重复提醒，且宿主接收不代表系统必然弹出横幅。
- **周期规则**：同一系列共享任务 ID 与短编号，完成或跳过均只推进一个周期（即便已连续逾期多期），历史与下一次实例通过单次条件写入保存；日历仅显示当前实例。编辑支持**仅改本次**、**仅改后续**与**本次及后续**——仅改后续不影响当前实例，指定新的未来日期会成为新序列首日；按月重复遇短月自动对齐月末且不丢失原始日期；选择**本次及后续 → 不重复**可结束周期。建议两端均升级至 `0.2.4` 后再编辑周期任务。

### 0.2.3（0.2.2 稳定性修复）

- **Orca Worker 生命周期与命令可靠性**：导出 `deactivate()` 正确释放 Chokidar 监听与定时器，补齐冷启动命令队列与确认机制（`ackCommand`）避免冲掉已打开的表单，为状态栏补充被动文件监听、午夜日期切换、快照缓存与多行悬停提示。
- **无损三方合并与冲突对话框**：修复清空 `recentContext` 字段时覆盖远端并发修改的问题，`nextStep` 原子合并、`resources` 按 ID 合并，项目与资料编辑补齐冲突合并界面，并在下一步与分支漂移对话框内直接展示错误。
- **跨平台资源与桌面端稳定性**：将桌面端 `local` Tauri 命令改为异步（`spawn_blocking`）避免慢盘或锁竞争卡死界面；Windows 启动改用原生 `ShellExecuteW`；规范化 Windows `/` 路径并拒绝相对路径；Node 与 Rust 双端加固严格 URL 校验；Git 分支向上查找扩展至 16 层并支持 SHA-256 分离头指针；修复暂停项目排序、`saveAsCopy` 短编号及收集箱批量筛选短编号问题。

### 0.2.2 · 继续上次工作、本地资料校验、短编号与 Orca 轻入口

- 新增 `recentContext`（已完成、阻塞、下一步任务或离开前的一句话、挂载资料与时间戳）与项目 `paused` 状态（完全兼容 `schemaVersion: 1` 及跨进程冲突合并）。
- 新增只读本地路径检查与 `.git/HEAD` 分支漂移检测（Node 与 Rust 双端实现，不调用 Shell），支持分支差异提醒、安全调用系统打开以及路径移动后保留摘要的一键重绑。
- 新增按项目生成的可读任务短编号（如 `PAPER-12`、`INB-1`，支持自定义前缀），保留底层 ULID 主键。
- 新增 Orca 底部状态栏焦点入口（`contributes.statusBarItems`）、命令面板快捷指令（`Mod+Alt+Q`、`Mod+Alt+N`）与内联双勾 SVG 侧栏图标，仍仅使用 `storage:own` 与 `workspace:read`。

### 0.2.1（0.2.0 修复）

- 通过单次批量读取分片（`readAll`）、消除 `Store.load` 重复扫描、缓存数据根目录与工作区上下文、合并变更通知与节流高频焦点刷新，修复项目较多时的 Orca IPC 限流（`Error: 请求过多`）。

### 0.2.0 · 项目化与多工作区绑定

- 将工作区升级为长期**项目**（兼容 `schemaVersion: 1`），支持一个项目绑定多个 Orca 工作区，新增领域筛选、置顶、归档、合并预览以及独立的**收集箱**与**今日**视图。

### 0.1.5 · 跨进程条件写入保护

- 在 Node 与 Rust 双端引入跨进程条件写入（`.lock` 排他锁、修订号与 SHA-256 内容哈希），提供字段级冲突差异预览与草稿保留、远端删除保护以及持久化视图偏好。

</details>

## 开源协议

[MIT](LICENSE)
