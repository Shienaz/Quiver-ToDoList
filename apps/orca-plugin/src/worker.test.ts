import { assert, mockHost, mountWorker, test } from "orca/testing";
import * as main from "../dist/worker.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("round trips a local shard and enforces conditional writes", async () => {
  const root = await mkdtemp(join(tmpdir(), "quiver-test-"));
  const worker = await mountWorker(main, {
    host: mockHost({ storage: { root } }),
  });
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
  } finally {
    await worker.deactivate();
    await rm(root, { recursive: true, force: true });
  }
});
