# Quiver Todo for Orca

Requires Orca 1.4.259 or later. Install from the dedicated release branch.

```sh
orca plugin install Shienaz/Quiver-ToDoList@orca-plugin-release
orca plugin update shienaz.quiver-todo
```

Review the trusted worker permissions and use the fingerprint printed by Orca to approve installation. The worker reads workspace context and writes task shards under ~/QuiverTasks by default. Choose a dedicated directory in Settings. Workspace names and paths may be saved there. Exported Markdown includes the full JSON snapshot, including deleted tasks.

[Source and build instructions](https://github.com/Shienaz/Quiver-ToDoList/tree/main)

## 0.2.0-beta

Open Projects and select a project name to manage its Orca workspace entries. Changing workspaces does not create a project automatically. The panel listens for workspace changes, creation and removal. It stores last-used entries and skipped prompts in plugin storage. Unlinking leaves tasks in their project. Use matching versions on both hosts because older versions can recreate removed associations. The merge action only previews changes.
