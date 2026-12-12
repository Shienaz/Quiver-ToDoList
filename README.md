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

## Orca plugin · 0.1.0 Beta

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