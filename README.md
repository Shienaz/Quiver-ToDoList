# Quiver-ToDoList

> Local-First cross-platform todo & personal workbench — capture ideas anytime, ride quota cooldown windows, and keep deadlines synced across all hosts.

## Overview

**Quiver-ToDoList** is a Local-First task and personal workbench system backed by sharded JSON files and Syncthing, designed to stay effortlessly in sync across:

- **Desktop App** (Rust + Tauri v2, system tray & global quick capture)
- **Orca Plugin** (sidebar panel + workspace/project integration)
- **Obsidian Plugin** (desktop & mobile Vault support)
- **VS Code Extension** (UI-kind sidebar compatible with WSL / SSH)
- **DeepSeek Harness (`dsh`) Plugin**
- **Cloud Web Workbench & Mobile PWA**

## Planned Monorepo Layout

```text
Quiver-ToDoList/
├── packages/
│   ├── core/          # @quiver/core — JSON schema, NodeFsAdapter, Markdown codec
│   └── ui/            # @quiver/ui   — shared sidebar & workbench UI
└── apps/
    ├── desktop/       # Rust + Tauri v2 desktop app
    ├── orca-plugin/   # Orca sidebar plugin
    └── web-workbench/ # Cloud personal workbench & PWA
```

## 0.1.4 Beta

This release follows 0.4.1-beta and returns to the 0.1.x version sequence. The collapsed calendar shows today’s local date and weekday even when browsing other months. The Orca sidebar uses the host UI font and a 14 px base size.

The sidebar opens on the current week. Switch to month view or collapse the calendar, and use arrow keys to move across dates. Underlined deadlines are overdue. Hover or focus a date for counts and matching rows. The near-deadline view and row highlights include overdue tasks and all local dates through today plus `ddlSoonDays` (default 3).

Task forms keep unsaved input after a failed write. Expand More options for notes, tags and cooldown. Completed tasks fold separately in each workspace. Restore soft-deleted tasks from the overflow menu. Desktop settings include a native folder picker. Orca accepts a directory path.

## Orca plugin

Requires Orca 1.4.259 or later. Install the self-contained plugin from GitHub.

```sh
orca plugin install Shienaz/Quiver-ToDoList@orca-plugin-release
```

Review the permissions and repeat the approval command printed by Orca. Update with `orca plugin update shienaz.quiver-todo`. The plugin and desktop app default to `~/QuiverTasks`. Use a dedicated data folder. Exported Markdown includes a snapshot of all records, including deleted tasks and workspace paths.

## Development

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm test
orca plugin test apps/orca-plugin
pnpm --filter @quiver/desktop dev
```

## Publish the plugin

Update the version in `apps/orca-plugin/orca-plugin.json`, commit and push the source. Run `pnpm release:orca` for a local rehearsal. Run `pnpm release:orca --publish` to build and validate the isolated plugin tree and push the release branch and version tag atomically to origin. The first release has no source branch parent. Subsequent releases retain plugin history. Create a GitHub prerelease from the tag for beta builds.
## Desktop · Windows, macOS, Linux

[Download 0.1.4 Beta](https://github.com/Shienaz/Quiver-ToDoList/releases/tag/v0.1.4-beta) for Windows x64 (WebView2), macOS on Intel and Apple silicon, or Debian/Ubuntu amd64. The sidebar uses the host UI font when exposed, falling back to locally installed LXGW WenKai and system fonts. No font is bundled. The binaries are unsigned. Press Alt+Shift+Q to capture a task. Close hides the window. Exit from the tray menu.

Build with `pnpm --filter @quiver/desktop bundle` on Windows. Run `node scripts/sidebar-smoke.cjs` with Chrome installed for the isolated sidebar interaction test.
