import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeFsAdapter } from "./node";
import {
  capture,
  space,
  groups,
  cool,
  ddl,
  markdown,
  parseMarkdown,
  Store,
  Meta,
} from "./index";
test("queries and lossless Markdown", () => {
  const w = space("A"),
    i = {
      ...capture("test", w.id),
      tags: ["quick-win"],
      dueAt: "2026-12-12",
      notes: "abc",
      extra: 42,
    };
  const d = { items: [i, capture("b")], workspaces: [w], meta: Meta.parse({}) };
  assert.equal(groups(d)[1].items[0], i);
  assert.ok(cool(i));
  assert.deepEqual(ddl(d.items), [i]);
  assert.deepEqual(parseMarkdown(markdown(d), d, "test"), d);
  assert.equal(
    parseMarkdown(markdown(d).replace("[ ] test", "[x] test"), d, "test")
      .items[0].status,
    "done",
  );
});
test("atomic, watcher, merge and conflict", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "q-")),
    fs = new NodeFsAdapter(root),
    s = new Store(fs, "test"),
    i = capture("a"),
    p = "items/" + i.id;
  await s.load();
  let events = 0;
  const stop = await fs.watch(() => events++);
  t.after(async () => {
    stop();
    await rm(root, { recursive: true, force: true });
  });
  await Promise.all(Array.from({ length: 50 }, () => s.save(i)));
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(events, 0);
  assert.equal((await fs.list("items")).length, 1);
  await writeFile(
    join(root, p + ".sync-conflict-X.json"),
    JSON.stringify({ ...i, tags: ["quick-win"] }),
  );
  await new Promise((r) => setTimeout(r, 600));
  assert.ok(events > 0);
  const d = await s.load();
  assert.ok(cool(d.items[0]));
  assert.equal((await fs.list("conflicts_archive")).length, 1);
  await s.merge({ ...d, items: [i, capture("new")] });
  const final = await s.load();
  assert.equal(final.items.length, 2);
  assert.ok(final.items.some(cool));
});
