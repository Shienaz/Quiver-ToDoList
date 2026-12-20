# Quiver-ToDoList

> Local-First cross-platform todo & personal workbench — capture ideas anytime, ride quota cooldown windows, and keep deadlines synced across all hosts.

## 0.2.1 (0.2.0 Patch)

Fixes Orca IPC rate-limiting (`Error: 请求过多`) on workspaces with many projects by batching shard reads (`readAll`), removing duplicate passes in `Store.load`, caching the data directory root and workspace context in the Orca worker, debouncing change notifications, and throttling rapid focus refreshes.

## 0.2.0-beta · Local preview

[Download the 0.2.0-beta prerelease](https://github.com/Shienaz/Quiver-ToDoList/releases/tag/v0.2.0-beta) or install this exact plugin build with `orca plugin install Shienaz/Quiver-ToDoList@v0.2.0-beta`. The stable desktop release remains [0.1.5](https://github.com/Shienaz/Quiver-ToDoList/releases/tag/v0.1.5).

Projects reuse existing workspace IDs. Select a project name to view all linked Orca workspaces, choose a specific entry, or unlink it without deleting any tasks. Unrecognized workspaces require an explicit choice. The desktop shows linked entries without switching Orca. Use **Inbox** to capture a title, then move selected tasks to a project. Calendar dates filter the list. Shift-click a date for quick editing or capture. Press N to add and / to search.

Upgrade both clients before editing shared files. Older clients may recreate unlinked projects and ignore project archives. Back up the data directory before rolling back. Project merge is preview-only in this beta. Cross-device file synchronization can still produce conflicts. Review these before changing associations.

After building the panels, run `pnpm exec tsx scripts/sidebar-projects.mjs` for isolated project and inbox checks with a temporary data directory.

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

## 0.2.1 (0.2.0 Patch)

Fixes Orca IPC rate-limiting (`Error: 请求过多`) on workspaces with many projects by batching shard reads (`readAll`), removing duplicate passes in `Store.load`, caching the data directory root and workspace context in the Orca worker, debouncing change notifications, and throttling rapid focus refreshes.

## 0.2.0

Quiver now organizes workspaces as long-lived **Projects** while keeping the `schemaVersion: 1` sharded JSON format. Link multiple Orca workspaces to one project, filter by domain (Research, Dev, Study, Life, Games, Personal, or custom), pin or archive projects, and preview project merges before moving tasks. Unlinking a workspace keeps all tasks intact.

A dedicated **Inbox** captures unassigned items quickly without interrupting current work, and **Today** focuses on active daily deadlines. Switching Orca workspaces no longer auto-creates duplicate projects — unlinked workspaces prompt once to link, create, or skip. Both Orca and Desktop continue to coordinate local writes via cross-process locks, revision checks, and SHA-256 hashes.

## 0.1.5

Update both clients together before sharing a data directory. The new local lock protocol checks owner liveness and uses a unique token for each writer. It coordinates Quiver processes on one machine. It does not coordinate simultaneous writes from separate computers or external editors.

Markdown imports compare edited fields against the embedded snapshot. Review conflicts before retrying. JSON imports retain the local record on divergent equal revisions or deletion conflicts. Tasks follow existing Orca bindings when the mapping is unambiguous. View preferences save only the settings changed on that client.

Both the Orca plugin and standalone desktop app now enforce cross-process conditional writes with file locks, revision checks and SHA-256 content hashes. Stale task forms no longer silently overwrite newer changes or resurrect deleted tasks: conflicts keep the draft open, preview field-level diffs, guard against concurrent third edits, and let you merge onto the latest version, reload, keep the remote version, or save as a copy.

Calendar view mode (week, month, collapsed), workspace fold states and task sort preference persist in `meta.json` while reopening anchored on local today. Empty workspaces no longer show unused expand chevrons, long titles show full tooltips alongside notes, and failed post-save refreshes offer a one-click reload action.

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
node scripts/sidebar-smoke.cjs
node --import tsx scripts/sidebar-concurrency.mjs
cargo build --locked --manifest-path apps/desktop/src-tauri/Cargo.toml
node --import tsx scripts/cross-process-race.mjs
orca plugin test apps/orca-plugin
pnpm --filter @quiver/desktop dev
```

## Publish the plugin

Update the version in `apps/orca-plugin/orca-plugin.json`, commit and push the source. Run `pnpm release:orca` for a local rehearsal. Run `pnpm release:orca --publish` to build and validate the isolated plugin tree and push the release branch and version tag atomically to origin. The first release has no source branch parent. Subsequent releases retain plugin history. Create a GitHub prerelease from the tag for beta builds.
## Desktop · Windows, macOS, Linux

[Download 0.2.1](https://github.com/Shienaz/Quiver-ToDoList/releases/tag/v0.2.1) for Windows x64 (WebView2), macOS on Intel and Apple silicon, or Debian/Ubuntu amd64. The sidebar uses the host UI font when exposed, falling back to locally installed LXGW WenKai and system fonts. No font is bundled. The binaries are unsigned. Press Alt+Shift+Q to capture a task. Close hides the window. Exit from the tray menu.

Build with `pnpm --filter @quiver/desktop bundle` on Windows. Run `node scripts/sidebar-smoke.cjs` with Chrome installed for the isolated sidebar interaction test.
