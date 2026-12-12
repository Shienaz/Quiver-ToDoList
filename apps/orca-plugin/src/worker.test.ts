import { assert, mockHost, mountWorker, test } from "orca/testing";
import * as main from "../dist/worker.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
test("round trips a local shard", async () => {
  const root = await mkdtemp(join(tmpdir(), "quiver-test-"));
  const worker = await mountWorker(main, {
    host: mockHost({ storage: { root } }),
  });
  try {
    const call = (op: string) =>
      worker.request("quiver.rpc", { op, path: "meta.json", value: "{}" });
    await call("write");
    assert.deepEqual(await call("read"), "{}");
  } finally {
    await worker.deactivate();
    await rm(root, { recursive: true, force: true });
  }
});
