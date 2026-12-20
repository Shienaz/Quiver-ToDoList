import { assert, mockHost, mountWorker, test } from "orca/testing";
import * as main from "../dist/worker.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("round trips a local shard, batches readAll and caches root/context/memory", async () => {
  const root = await mkdtemp(join(tmpdir(), "quiver-test-"));
  const host = mockHost({
    storage: { root },
    results: {
      "workspace.list": {
        workspaces: [
          {
            id: "ws-1",
            kind: "worktree",
            name: "main",
            projectId: "proj-1",
            path: "/repo",
            branch: "main",
            hostId: "local",
          },
        ],
        truncated: false,
      },
      "project.list": {
        projects: [
          {
            id: "proj-1",
            name: "Quiver",
            kind: "git",
            hostId: "local",
            path: "/repo",
          },
        ],
        truncated: false,
      },
      "workspace.readContext": {
        workspaceId: "ws-1",
        branch: "main",
        displayName: "main",
        terminals: [],
      },
    },
  });
  const worker = await mountWorker(main, { host });
  try {
    const rpc = (
      op: string,
      path = "meta.json",
      value = "{}",
      expect?: unknown,
    ) => worker.request("quiver.rpc", { op, path, value, expect });

    const created = (await rpc(
      "conditionalWrite",
      "items/item_01J00000000000000000000001.json",
      JSON.stringify({
        id: "item_01J00000000000000000000001",
        revision: 1,
        notes: "",
        deletedAt: null,
      }),
      { mode: "create" },
    )) as { ok: boolean; hash: string };
    assert.equal(created.ok, true);

    const updated = (await rpc(
      "conditionalWrite",
      "items/item_01J00000000000000000000001.json",
      JSON.stringify({
        id: "item_01J00000000000000000000001",
        revision: 2,
        notes: "v2",
        deletedAt: null,
      }),
      { mode: "update", revision: 1, hash: created.hash, baseDeletedAt: null },
    )) as { ok: boolean };
    assert.equal(updated.ok, true);

    const stale = (await rpc(
      "conditionalWrite",
      "items/item_01J00000000000000000000001.json",
      JSON.stringify({
        id: "item_01J00000000000000000000001",
        revision: 2,
        notes: "stale",
        deletedAt: null,
      }),
      { mode: "update", revision: 1, hash: created.hash, baseDeletedAt: null },
    )) as { ok: boolean; reason: string; currentRevision: number };
    assert.equal(stale.ok, false);
    assert.equal(stale.reason, "conflict");
    assert.equal(stale.currentRevision, 2);

    await rpc("write", "meta.json", "{}");
    assert.deepEqual(await rpc("read", "meta.json"), "{}");

    // Batch readAll returns meta + items + workspaces in a single RPC
    const bundle = (await rpc("readAll", "")) as {
      meta: string | null;
      items: Record<string, string>;
      workspaces: Record<string, string>;
    };
    assert.equal(bundle.meta, "{}");
    assert.equal(Object.keys(bundle.items).length, 1);
    assert.equal(Object.keys(bundle.workspaces).length, 0);

    // root was fetched from host storage ONCE across all RPCs
    assert.equal(host.callsOf("storage.get").length, 1);

    // Concurrent/rapid context requests coalesce & cache (1 host call total)
    const [c1, c2, c3] = (await Promise.all([
      rpc("context", ""),
      rpc("context", ""),
      rpc("context", ""),
    ])) as { spaces: { id: string; name: string }[]; active: string }[];
    assert.deepEqual(c1, c2);
    assert.deepEqual(c2, c3);
    assert.equal(c1.spaces[0].name, "Quiver / main");
    assert.equal(host.callsOf("workspace.list").length, 1);
    assert.equal(host.callsOf("project.list").length, 1);

    // Remember/recall round-trips and caches in worker memory (no extra storage.get)
    await rpc("remember", "skip:ws-1", "yes");
    assert.equal(await rpc("recall", "skip:ws-1"), "yes");
    assert.equal(await rpc("recall", "skip:ws-1"), "yes");
    assert.equal(host.callsOf("storage.get").length, 1);
  } finally {
    await worker.deactivate();
    await rm(root, { recursive: true, force: true });
  }
});
