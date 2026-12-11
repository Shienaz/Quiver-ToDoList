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

## Status

Repository initialized. Architecture design finalized; Sprint 0 (Monorepo scaffold & `@quiver/core`) coming next.
