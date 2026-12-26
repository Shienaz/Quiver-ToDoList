<p align="center">
  <img src="apps/orca-plugin/images/icon.png" alt="Quiver" width="96" />
</p>

<h1 align="center">Quiver</h1>

<p align="center">
  <strong>Local-first personal task &amp; project workbench for Orca and Desktop.</strong><br />
  Pick up right where you left off — share one sharded-JSON folder across Orca and the standalone desktop app with cross-process lock protection.
</p>

<p align="center">
  <a href="https://github.com/Shienaz/Quiver-ToDoList/releases/latest"><img src="https://img.shields.io/github/v/release/Shienaz/Quiver-ToDoList?label=release&amp;color=222222" alt="Latest release" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-222222" alt="License: MIT" /></a>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="apps/orca-plugin/images/projects-dark.png" />
    <img src="apps/orca-plugin/images/projects-light.png" alt="Quiver sidebar: Today calendar, projects by domain, and multi-Orca workspace bindings" width="900" />
  </picture>
</p>

## Highlights

- **Obsidian read-only index & note jump (`0.3.0`)** — Pick specific Obsidian folders (with optional private subdirectory exclusions), scan Markdown task lines read-only without ever writing IDs or modifying original notes, selectively import tasks into Quiver, and jump back to the original note with SHA-256 verification and safe relocation prompts (never mis-jumping on renamed or same-named files).
- **Reminders and recurring tasks (`0.2.4`)** — Choose one installation for notifications, defer them overnight, and snooze an individual reminder. Complete or skip a single occurrence without shifting the rest of a series.
- **Manual focus (`0.2.4`)** — Find a task that fits your time, energy and current client, with an optional cooldown filter. No external API or quota detection.

- **Resume Last Work (`0.2.2`)** — Keep a lightweight manual summary per project (*Done*, *Blockers*, *Next Step* linked to an open task or one-sentence leave prompt, and *Paused* status). Checking off a project's next-step task prompts you to pick the next item.
- **Local Resource Check & Safe Open (`0.2.2`)** — Attach local folders, Git repositories, notes, files, or URLs alongside Orca workspaces. Quiver verifies paths on disk, detects Git branch changes without ever auto-checking-out or overwriting, and keeps your saved summary with one-click rebinding if a path moves.
- **Readable Task Short Codes (`0.2.2`)** — Every task keeps a ULID primary key while displaying a short reference code (e.g. `PAPER-12`, `DEV-4`, `INB-2`) that is searchable and one-click copyable for notes, commits, and agent chats.
- **Orca Native Ergonomics (`0.2.2`)** — Bottom status bar badge showing today/overdue counts and the active project's next step, command palette actions & shortcuts (`Mod+Alt+Q`, `Mod+Alt+N`), and a custom monochrome double-check sidebar icon — with **zero** extra host permissions.
- **Projects & Multi-Workspace Bindings** — Organize workspaces as long-lived projects across domains (Research, Dev, Study, Life, Games, Personal, or custom), link multiple Orca workspaces to one project, pin/pause/archive projects, and unlink without deleting tasks.
- **Inbox, Today & Local Calendar** — Fast capture in **Inbox**, daily focus in **Today**, week/month/collapsed calendar with local-day overdue & deadline countdowns, plus a **Cooldown** filter for low-energy or quota-cooldown windows.
- **Cross-Process Safe Sync** — Node (Orca) and Rust (Desktop) coordinate writes on `~/QuiverTasks` using `.lock` exclusive locks, revision checks, and SHA-256 content hashes. Stale edits never silently overwrite newer changes or resurrect deleted tasks: drafts stay open with field-level diff preview and safe merge.

<details>
<summary>Inbox, deadlines &amp; dual-client conflict protection screenshots</summary>
<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="apps/orca-plugin/images/inbox-conflict-dark.png" />
    <img src="apps/orca-plugin/images/inbox-conflict-light.png" alt="Quiver inbox triage, deadlines and conflict resolution diff" width="900" />
  </picture>
</p>
</details>

## Install

### Orca Plugin

Requires **Orca 1.4.274** or later. Search **Quiver Todo** in Orca Settings → Plugins (Orca Community Plugins), or install via CLI:

```sh
orca plugin install Shienaz/Quiver-ToDoList@orca-plugin-release
```

Update anytime with:

```sh
orca plugin update shienaz.quiver-todo
```

### Desktop App (Windows, macOS, Linux)

Download the latest release from [GitHub Releases](https://github.com/Shienaz/Quiver-ToDoList/releases/latest) (Windows x64 NSIS / portable `.exe`, macOS Apple Silicon & Intel `.zip`, Linux `.deb`).

- Global quick capture: `Alt+Shift+Q` (customizable in Settings).
- Closing the window hides to the system tray; quit from the tray menu.
- Both Orca and Desktop default to `~/QuiverTasks` and share data safely on the same machine (`schemaVersion: 1` sharded JSON).

## Permissions Transparency (Orca)

Quiver declares `storage:own`, `workspace:read` and `notifications:show` (unchanged in `0.3.0` — read-only Obsidian indexing requires **zero** extra permissions). Notifications are off by default. The `trusted-worker` can submit notifications for this installation when selected, read/write your local `~/QuiverTasks` shards, read-only index/verify Obsidian directories you explicitly add (respecting your excluded private subdirectories and never modifying any note), check/open local resources you explicitly attach to a project, and query/switch Orca workspaces (`workspace.list`, `project.list`, `workspace.open`). It makes **no network requests**, reads **no credentials or SSH keys**, never runs arbitrary shell commands (only invokes the OS native file/URL opener on explicit user click), and never modifies terminals or agents.

## Monorepo Layout

```text
Quiver-ToDoList/
├── packages/
│   ├── core/          # @quiver/core — schema, conditional writes, NodeFsAdapter, resource checks, Markdown codec
│   └── ui/            # @quiver/ui   — shared monochrome sidebar, calendar, projects & resume UI
├── apps/
│   ├── desktop/       # Rust + Tauri v2 desktop app (tray, global shortcut, cross-process storage)
│   └── orca-plugin/   # Orca sidebar plugin (worker, panel, status bar, commands & keybindings)
└── scripts/           # Smoke, concurrency, projects, resume, cross-process race & release scripts
```

## Release Notes

### 0.3.0 · Obsidian read-only index & original-note jump

- **Scoped Read-Only Indexing**: Open **更多操作 → Obsidian 笔记索引** or a project's **Obsidian 索引目录** section to pick specific local folders and optionally list excluded private subdirectories (e.g. `Private, 日记`). Quiver scans Markdown task lines strictly read-only — it skips frontmatter, fenced code blocks, HTML comments, `.obsidian`/`.git`/`.trash`/`node_modules`, excluded paths, and escaping symlinks, and **never writes IDs or modifies original note files** (file SHA-256 remains unchanged).
- **Selective Import & Deduplication**: Preview scanned tasks grouped by file with line numbers, headings, tags, and due dates, filter open or unimported items, and import selected tasks into a project or Inbox while storing full source fingerprints (`fileHash`, `lineHash`, `textHash`, `contextHash`) in `Item.links` (`schemaVersion: 1` compatible). Snapshot imports preserve each device's local Obsidian index sources and privacy exclusions.
- **Verified Jump & Safe Relocation**: Click a task's `笔记 · file:line` badge or the **关联 Obsidian 原文** card in the editor to verify the note before jumping via `obsidian://open` or the OS default app. Moved lines, moved/renamed notes (matched by content/line hash, never by filename alone), and duplicate matches pause with an explicit confirmation or candidate picker so Quiver never mis-jumps to a same-named file. Missing notes or deleted lines keep your Quiver task intact.
- **Desktop CI Reliability**: Hardened `.github/workflows/desktop.yml` macOS/Linux Rust toolchain setup with `dtolnay/rust-toolchain@stable` (`RUSTUP_USE_CURL=1`) and non-multiplexed Cargo HTTP settings.

### 0.2.4 · Recurring tasks, reminders and manual focus

1. In the task editor, expand **提醒、重复、估时与备注**. Choose a due date to repeat every N days, weeks or months. Set an independent local reminder time, including before the due date.
2. In **更多操作 → 提醒与免打扰**, select the installation that should notify you. Selecting another receiver replaces the previous one for that data folder. Clearing that installation's local settings may require selecting it again. Snapshot imports keep the current receiver and privacy settings.
3. Open **更多操作 → 任务提醒** to find scheduled tasks. On a task row, click the reminder to snooze for 10, 30 or 60 minutes. The delay starts at the later of the current time and the scheduled time. System notifications hide task titles by default and combine overdue reminders.
4. **专注** shows individual tasks that fit the available minutes and energy level. A task needs a positive estimate. Paused projects, pending dependencies and tasks requiring the other client are excluded. Candidates are sorted by deadline day, shorter estimate, then pinned project.

**Timing and delivery.** The desktop app uses a Rust timer and Tauri native notifications. The Orca worker uses `notifications.show`. The selected client checks on startup and every 30 seconds while running. Desktop also checks on window focus. Hiding the desktop window keeps it in the tray. There is no separate wake service. After exit, sleep or quiet hours, the next active check submits missed reminders for open tasks. Quiet hours use local time with an inclusive start and exclusive end. Saved one-time alarms are absolute instants. Changing time zones changes their displayed local time. Repeating dates use local calendar arithmetic on the device advancing the series.

**Recovery.** The task shard stores the pending claim and host submission result. A rejected submission is eligible again after five minutes. A claim interrupted by a crash is retried after two minutes. A crash between host acceptance and writing the receipt may repeat a notification. Host acceptance does not guarantee that the OS displayed a banner.

**Recurrence.** One active occurrence shares the task's ID and short code. Completing or skipping advances exactly one interval, even when several are overdue. The history and next occurrence are saved in one conditional write. The calendar shows the current occurrence only. The editor supports **仅改本次**, **仅改后续** and **本次及后续**. Changes to future occurrences leave the current one intact. When you specify a new future date, it becomes the first date in that new sequence. Monthly rules clamp to the end of short months without losing the original day. Choose **本次及后续 → 不重复** to end a series. Use 0.2.4 on both clients before editing recurring tasks.

### 0.2.3 (0.2.2 Patch)

- **Orca Worker Lifecycle & Command Reliability**: Exported `deactivate()` to cleanly release Chokidar watchers and timers, added cold-start command queueing & live command acknowledgment (`ackCommand`) without clobbering open forms, added passive file watching + midnight rollover + snapshot caching for the bottom status bar, and preserved multiline status bar tooltips.
- **Lossless 3-Way Context Merge & Conflict Dialogs**: Fixed clearing `recentContext` fields wiping concurrent remote edits, merged `nextStep` atomically and `resources` by ID, added conflict merge UI to project/resource editing, and surfaced errors inside next-step & branch-drift dialogs.
- **Cross-Platform Resource & Desktop Stability**: Made Desktop's Tauri `local` command async (`spawn_blocking`) to prevent UI freezes on slow mounts/locks, switched Windows desktop launch to native `ShellExecuteW`, normalized Windows `/` paths and rejected relative paths, hardened strict URL validation across Node & Rust, extended Git branch lookup (16 levels + SHA-256 detached HEAD), and fixed `paused` project reordering, `saveAsCopy` short codes, and Inbox bulk-select short-code filtering.

### 0.2.2

- **Resume Last Work**: Added `recentContext` (*Done*, *Blockers*, *Next Step* task link or one-sentence prompt, attached local resources, timestamps) and `paused` project state on `Workspace` (fully `schemaVersion: 1` backward-compatible with cross-process conflict merge).
- **Local Resource Verification & Safe Launch**: Added read-only filesystem checks and `.git/HEAD` branch drift detection (both Node & Rust, no shell execution), branch-drift warnings without auto-checkout, safe OS opening, and moved-path rebinding with saved summary preservation.
- **Readable Task Short Codes**: Added per-project short codes (e.g. `PAPER-12`, `INB-1`, customizable project prefix) searchable and one-click copyable while keeping ULID primary keys.
- **Orca Native Polish**: Added bottom status bar focus item (`contributes.statusBarItems`), command palette commands & shortcuts (`Mod+Alt+Q`, `Mod+Alt+N`), and Quiver's inline double-check SVG sidebar icon — still strictly `storage:own` + `workspace:read`.

### 0.2.1 (0.2.0 Patch)

Fixes Orca IPC rate-limiting (`Error: 请求过多`) on workspaces with many projects by batching shard reads (`readAll`), removing duplicate passes in `Store.load`, caching the data directory root and workspace context in the Orca worker, debouncing change notifications, and throttling rapid focus refreshes.

### 0.2.0

Organizes workspaces as long-lived **Projects** (`schemaVersion: 1` compatible) with multi-Orca workspace bindings, domain filters (Research, Dev, Study, Life, Games, Personal, and custom), pin/archive, merge preview, and dedicated **Inbox** & **Today** views.

### 0.1.5

Enforces cross-process conditional writes (`.lock` exclusive locks, revision checks, SHA-256 content hashes) across Node and Rust, field-level conflict diff & draft preservation, remote delete protection, and persisted view preferences.

## Development

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm build
pnpm test
cargo test --locked --manifest-path apps/desktop/src-tauri/Cargo.toml
orca plugin test apps/orca-plugin
orca plugin validate apps/orca-plugin
node scripts/sidebar-smoke.cjs
node --import tsx scripts/sidebar-concurrency.mjs
node --import tsx scripts/sidebar-projects.mjs
node --import tsx scripts/sidebar-resume.mjs
node --import tsx scripts/sidebar-planning.mjs
node --import tsx scripts/sidebar-obsidian.mjs
cargo build --locked --manifest-path apps/desktop/src-tauri/Cargo.toml
node --import tsx scripts/cross-process-race.mjs
node --import tsx scripts/obsidian-parity.mjs
```

Build the Windows desktop bundle with `pnpm --filter @quiver/desktop bundle`. Rehearse or publish the Orca plugin with `pnpm release:orca` / `pnpm release:orca --publish`.

## License

[MIT](LICENSE)
