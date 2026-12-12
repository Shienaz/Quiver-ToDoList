# Quiver Todo for Orca

Requires Orca 1.4.259 or later. Install from the dedicated release branch.

```sh
orca plugin install Shienaz/Quiver-ToDoList@orca-plugin-release
orca plugin update shienaz.quiver-todo
```

Review the trusted worker permissions and use the fingerprint printed by Orca to approve installation. The worker reads workspace context and writes task shards under ~/QuiverTasks by default. Choose a dedicated directory in Settings. Workspace names and paths may be saved there. Exported Markdown includes the full JSON snapshot, including deleted tasks.

[Source and build instructions](https://github.com/Shienaz/Quiver-ToDoList/tree/main)