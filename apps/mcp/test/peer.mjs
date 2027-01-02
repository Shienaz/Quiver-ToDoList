// The TypeScript SDK peer used by cross_client.py.
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const [bin, grant, taskId] = process.argv.slice(2);
const client = new Client({ name: "quiver-ts-peer", version: "1" });
await client.connect(
  new StdioClientTransport({
    command: process.execPath,
    args: [bin, "serve", "--grant", grant],
  }),
);
try {
  const found = await client.callTool({
    name: "quiver_search",
    arguments: { query: taskId },
  });
  const task = found.structuredContent.tasks[0];
  assert.equal(task.id, taskId);
  assert(!("notes" in task));
  const updated = await client.callTool({
    name: "quiver_update_progress",
    arguments: {
      taskId,
      ifMatch: task.etag,
      message: "ts-peer",
    },
  });
  assert.equal(updated.structuredContent.task.revision, 2);
} finally {
  await client.close();
}
