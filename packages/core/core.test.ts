import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  NodeFsAdapter,
  checkLocalResource,
  openLocalResource,
  readGitBranch,
} from "./node";
import {
  applySpaceDraftToLatest,
  assignedTo,
  bindingIds,
  displayShortCode,
  hasRecentContext,
  jumpTarget,
  nextShortCode,
  normalizeRecentContext,
  owners,
  projectCodePrefix,
  projectOrder,
  projectResources,
  resolveNextStep,
  resourceRef,
  summarizeStatusBar,
  applyDraftToLatest,
  capture,
  cool,
  ddl,
  diffTasks,
  groups,
  markdown,
  MemoryStorageAdapter,
  Meta,
  parseMarkdown,
  sha256Hex,
  sortTasks,
  space,
  Store,
  StoreWriteError,
  touch,
  type Space,
} from "./index";

test("queries, sorting, schema compatibility and lossless Markdown", () => {
  const w = space("A");
  const i = {
    ...capture("test", w.id),
    tags: ["quick-win"],
    dueAt: "2026-12-12",
    notes: "abc",
    priority: "high" as const,
    extra: 42,
  };
  const b = {
    ...capture("b", w.id),
    priority: "urgent" as const,
    dueAt: "2026-12-20",
  };
  const d = { items: [i, b], workspaces: [w], meta: Meta.parse({}) };
  assert.equal(groups(d)[1].items[0], i);
  assert.equal(sortTasks([i, b], "priority")[0].id, b.id);
  assert.equal(sortTasks([b, i], "due")[0].id, i.id);
  assert.ok(cool(i));
  assert.deepEqual(ddl(d.items), [i, b]);
  assert.deepEqual(parseMarkdown(markdown(d), d, "test"), d);
  assert.equal(
    parseMarkdown(markdown(d).replace("[ ] test", "[x] test"), d, "test")
      .items[0].status,
    "done",
  );
  // Old 0.1.4 meta without new preference keys parses cleanly with defaults
  const legacyMeta = Meta.parse({
    schemaVersion: 1,
    revision: 3,
    preferences: { defaultSidebarView: "ddl", ddlSoonDays: 5 },
  });
  assert.equal(legacyMeta.preferences.calendarView, "week");
  assert.equal(legacyMeta.preferences.taskSort, "default");
  assert.deepEqual(legacyMeta.preferences.foldedWorkspaces, {});
});

test("sha256Hex matches Node crypto SHA-256 across UTF-8 inputs", () => {
  for (const sample of ["", "abc", '{"title":"中文备注 🎯","revision":1}']) {
    const expected = createHash("sha256").update(sample, "utf8").digest("hex");
    assert.equal(sha256Hex(sample), expected);
  }
});

test("Section 2.1: dual clients editing different fields (A->B and B->A) never silently overwrite", async () => {
  for (const order of ["A->B", "B->A"] as const) {
    const mem = new MemoryStorageAdapter();
    const storeA = new Store(mem, "orca");
    const storeB = new Store(mem, "desktop");

    const seed = capture("双端任务");
    await storeA.create(seed);

    const dataA = await storeA.load();
    const dataB = await storeB.load();
    const taskA = dataA.items[0];
    const taskB = dataB.items[0];
    const baseA = storeA.baselineOf(taskA);
    const baseB = storeB.baselineOf(taskB);

    const draftA = { ...taskA, notes: "note by A" };
    const draftB = { ...taskB, dueAt: "2027-01-01" };

    if (order === "A->B") {
      await storeA.update(baseA, draftA);
      let caught: StoreWriteError | undefined;
      try {
        await storeB.update(baseB, draftB);
      } catch (e) {
        caught = e as StoreWriteError;
      }
      assert.ok(caught instanceof StoreWriteError);
      assert.equal(caught.reason, "conflict");
      const latest = caught.parseTask()!;
      assert.equal(latest.revision, 2);
      assert.equal(latest.notes, "note by A");
      assert.equal(latest.dueAt, null);

      const diffs = diffTasks(baseB.record, latest, draftB);
      assert.equal(diffs.length, 2);
      const merged = applyDraftToLatest(baseB.record, latest, draftB);
      await storeB.update(
        {
          record: latest,
          revision: latest.revision,
          hash: caught.currentHash!,
          deletedAt: latest.deletedAt,
        },
        merged,
      );
    } else {
      await storeB.update(baseB, draftB);
      let caught: StoreWriteError | undefined;
      try {
        await storeA.update(baseA, draftA);
      } catch (e) {
        caught = e as StoreWriteError;
      }
      assert.ok(caught instanceof StoreWriteError);
      assert.equal(caught.reason, "conflict");
      const latest = caught.parseTask()!;
      assert.equal(latest.revision, 2);
      assert.equal(latest.dueAt, "2027-01-01");
      assert.equal(latest.notes, "");

      const merged = applyDraftToLatest(baseA.record, latest, draftA);
      await storeA.update(
        {
          record: latest,
          revision: latest.revision,
          hash: caught.currentHash!,
          deletedAt: latest.deletedAt,
        },
        merged,
      );
    }

    const final = (await storeA.load()).items[0];
    assert.equal(final.notes, "note by A");
    assert.equal(final.dueAt, "2027-01-01");
    assert.equal(final.revision, 3);
  }
});

test("Section 3.3: same-field conflict shows both titles and guards against 3rd concurrent edit", async () => {
  const mem = new MemoryStorageAdapter();
  const storeA = new Store(mem, "orca");
  const storeB = new Store(mem, "desktop");
  const storeC = new Store(mem, "orca-2");

  const seed = capture("原标题");
  await storeA.create(seed);

  const taskA = (await storeA.load()).items[0];
  const taskB = (await storeB.load()).items[0];
  const baseA = storeA.baselineOf(taskA);
  const baseB = storeB.baselineOf(taskB);

  await storeA.update(baseA, { ...taskA, title: "A 改的标题" });

  let firstConflict: StoreWriteError | undefined;
  try {
    await storeB.update(baseB, { ...taskB, title: "B 改的标题" });
  } catch (e) {
    firstConflict = e as StoreWriteError;
  }
  assert.ok(firstConflict instanceof StoreWriteError);
  assert.equal(firstConflict.reason, "conflict");
  const latestV2 = firstConflict.parseTask()!;
  const diffs = diffTasks(baseB.record, latestV2, {
    ...taskB,
    title: "B 改的标题",
  });
  assert.equal(diffs[0].field, "title");
  assert.equal(diffs[0].bothChanged, true);
  assert.equal(diffs[0].latest, "A 改的标题");
  assert.equal(diffs[0].draft, "B 改的标题");

  // While B is reviewing v2, C performs a 3rd edit -> v3
  const taskC = (await storeC.load()).items[0];
  await storeC.update(storeC.baselineOf(taskC), {
    ...taskC,
    title: "C 第三次修改",
  });

  // B confirming against v2 must be rejected and refreshed to v3
  let thirdConflict: StoreWriteError | undefined;
  try {
    await storeB.update(
      {
        record: latestV2,
        revision: latestV2.revision,
        hash: firstConflict.currentHash!,
        deletedAt: latestV2.deletedAt,
      },
      { ...latestV2, title: "B 改的标题" },
    );
  } catch (e) {
    thirdConflict = e as StoreWriteError;
  }
  assert.ok(thirdConflict instanceof StoreWriteError);
  assert.equal(thirdConflict.reason, "conflict");
  const latestV3 = thirdConflict.parseTask()!;
  assert.equal(latestV3.revision, 3);
  assert.equal(latestV3.title, "C 第三次修改");

  // B now confirms against v3 -> succeeds as v4
  await storeB.update(
    {
      record: latestV3,
      revision: latestV3.revision,
      hash: thirdConflict.currentHash!,
      deletedAt: latestV3.deletedAt,
    },
    { ...latestV3, title: "B 最终决定" },
  );
  const final = (await storeA.load()).items[0];
  assert.equal(final.revision, 4);
  assert.equal(final.title, "B 最终决定");
});

test("Section 3.3: delete and undo/restore interleaving prevents stale resurrection", async () => {
  const mem = new MemoryStorageAdapter();
  const storeA = new Store(mem, "orca");
  const storeB = new Store(mem, "desktop");

  const seed = capture("待删任务");
  await storeA.create(seed);

  const taskA = (await storeA.load()).items[0];
  const taskB = (await storeB.load()).items[0];
  const baseA = storeA.baselineOf(taskA);
  const baseB = storeB.baselineOf(taskB);

  // A deletes -> rev 2
  const deleted = await storeA.update(baseA, {
    ...taskA,
    deletedAt: new Date().toISOString(),
  });
  assert.equal(deleted.record.revision, 2);
  assert.ok(deleted.record.deletedAt);

  // B submits stale edit based on rev 1 -> rejected with reason="deleted", must NOT resurrect
  let delErr: StoreWriteError | undefined;
  try {
    await storeB.update(baseB, { ...taskB, notes: "B 的草稿" });
  } catch (e) {
    delErr = e as StoreWriteError;
  }
  assert.ok(delErr instanceof StoreWriteError);
  assert.equal(delErr.reason, "deleted");
  assert.ok((await storeA.load()).items[0].deletedAt);

  // A clicks undo using the exact deleted rev 2 baseline -> rev 3
  const undoBase = {
    record: deleted.record,
    revision: deleted.record.revision,
    hash: deleted.hash,
    deletedAt: deleted.record.deletedAt,
  };
  const restored = await storeA.update(
    undoBase,
    { ...deleted.record, deletedAt: null },
    { allowDeleted: true },
  );
  assert.equal(restored.record.revision, 3);
  assert.equal(restored.record.deletedAt, null);

  // Stale restore attempt from rev 2 must be rejected with conflict
  await assert.rejects(
    () =>
      storeB.update(
        undoBase,
        { ...deleted.record, deletedAt: null, notes: "过期恢复" },
        { allowDeleted: true },
      ),
    (e: unknown) => e instanceof StoreWriteError && e.reason === "conflict",
  );
});

test("Section 3.3: NodeFsAdapter lock, concurrency, stale lock, busy, corrupt, external edit, watcher and sync-conflict", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "q-")),
    fs = new NodeFsAdapter(root, { lockTimeoutMs: 4000, staleLockMs: 250 }),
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

  // 25 concurrent creates of same ID -> exactly 1 succeeds, 24 get exists
  const createResults = await Promise.allSettled(
    Array.from({ length: 25 }, () => s.create(i)),
  );
  assert.equal(createResults.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(
    createResults.filter(
      (r) =>
        r.status === "rejected" &&
        r.reason instanceof StoreWriteError &&
        r.reason.reason === "exists",
    ).length,
    24,
  );
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(events, 0);
  const files = await fs.list("items");
  assert.deepEqual(files, [i.id + ".json"]);

  // 15 concurrent updates from same rev 1 baseline -> exactly 1 succeeds, 14 get conflict
  const loaded = (await s.load()).items[0];
  const base1 = s.baselineOf(loaded);
  const updateResults = await Promise.allSettled(
    Array.from({ length: 15 }, (_, idx) =>
      s.update(base1, { ...loaded, notes: "n" + idx }),
    ),
  );
  assert.equal(updateResults.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(
    updateResults.filter(
      (r) =>
        r.status === "rejected" &&
        r.reason instanceof StoreWriteError &&
        r.reason.reason === "conflict",
    ).length,
    14,
  );
  const afterRace = (await s.load()).items[0];
  assert.equal(afterRace.revision, 2);

  // External edit without bumping revision -> caught via content hash mismatch
  const base2 = s.baselineOf(afterRace);
  await writeFile(
    join(root, p + ".json"),
    JSON.stringify({ ...afterRace, notes: "edited externally" }),
  );
  await assert.rejects(
    () => s.update(base2, { ...afterRace, title: "new title" }),
    (e: unknown) => e instanceof StoreWriteError && e.reason === "conflict",
  );

  // Fresh lock blocks with busy; stale lock is automatically reclaimed
  const lockPath = join(root, p + ".json.lock");
  const fastBusyFs = new NodeFsAdapter(root, {
    lockTimeoutMs: 80,
    staleLockMs: 5000,
  });
  await writeFile(
    lockPath,
    JSON.stringify({
      pid: process.pid,
      owner: "holder",
      createdAt: Date.now(),
    }),
  );
  const busyRes = await fastBusyFs.conditionalWrite(
    p + ".json",
    JSON.stringify(afterRace),
    { mode: "unconditional" },
  );
  assert.equal(busyRes.ok, false);
  if (!busyRes.ok) assert.equal(busyRes.reason, "busy");

  // Make the lock stale -> NodeFsAdapter reclaims and succeeds
  await writeFile(
    lockPath,
    JSON.stringify({
      pid: 999999,
      owner: "crashed",
      createdAt: Date.now() - 5000,
    }),
  );
  const latest = (await s.load()).items[0];
  await s.update(s.baselineOf(latest), {
    ...latest,
    notes: "after stale lock",
  });
  assert.equal((await s.load()).items[0].notes, "after stale lock");

  // Corrupt JSON on disk stops overwrite and leaves original intact
  const corruptId = capture("corrupt-target");
  await s.create(corruptId);
  const corruptBase = s.baselineOf(
    (await s.load()).items.find((x) => x.id === corruptId.id)!,
  );
  const corruptFile = join(root, "items", corruptId.id + ".json");
  await writeFile(corruptFile, "{truncated");
  await assert.rejects(
    () => s.update(corruptBase, { ...corruptBase.record, title: "overwrite?" }),
    (e: unknown) => e instanceof StoreWriteError && e.reason === "corrupt",
  );
  assert.equal(await readFile(corruptFile, "utf8"), "{truncated");
  await rm(corruptFile, { force: true });

  // Sync-conflict file triggers watcher, auto-merges safely and archives original
  const latestNow = (await s.load()).items[0];
  await writeFile(
    join(root, p + ".sync-conflict-X.json"),
    JSON.stringify({ ...latestNow, tags: ["quick-win"] }),
  );
  await new Promise((r) => setTimeout(r, 500));
  assert.ok(events > 0);
  const d = await s.load();
  assert.ok(cool(d.items[0]));
  assert.equal((await fs.list("conflicts_archive")).length, 1);

  // Merge old snapshot must not overwrite newer revision; new item is added
  const report = await s.merge({ ...d, items: [i, capture("new")] });
  assert.equal(report.applied.length, 1);
  assert.ok(report.skipped.includes(p + ".json"));
  const final = await s.load();
  assert.equal(final.items.length, 2);
  assert.ok(final.items.some(cool));

  // Verify no leftover .tmp or .lock files
  const allItemFiles = await readdir(join(root, "items"));
  assert.ok(allItemFiles.every((f) => f.endsWith(".json")));
});

test("Section 3.3: merge, workspace auto-creation, error reporting and concurrent meta updates", async () => {
  const mem = new MemoryStorageAdapter();
  const s1 = new Store(mem, "orca");
  const s2 = new Store(mem, "desktop");

  // Auto-create Orca workspace twice does not create duplicate bindings
  const first = await s1.ensureOrcaWorkspace({
    id: "orca-1",
    name: "Repo / main",
    path: "/repo",
  });
  assert.equal(first.created, true);
  const second = await s2.ensureOrcaWorkspace({
    id: "orca-1",
    name: "Repo / main",
    path: "/repo",
  });
  assert.equal(second.created, false);
  assert.equal(second.workspace.id, first.workspace.id);

  // Import snapshot with a DIFFERENT workspace id bound to same orca-1 is skipped
  const dupWs = space("Duplicate Repo");
  dupWs.bindings.push({
    type: "orca-workspace",
    workspaceId: "orca-1",
    path: "/repo",
  });
  const baseData = await s1.load();
  const task = capture("导入并发任务", first.workspace.id);
  await s1.create(task);

  const staleSnapshot = await s1.load();
  // Foreground edit advances task to rev 2
  const loadedTask = staleSnapshot.items[0];
  await s2.load();
  await s2.update(s2.baselineOf(loadedTask), {
    ...loadedTask,
    notes: "前台最新",
  });

  // Merge stale snapshot + duplicate workspace + new item
  const mergeReport = await s1.merge({
    ...staleSnapshot,
    workspaces: [...staleSnapshot.workspaces, dupWs],
    items: [loadedTask, capture("新增导入")],
  });
  assert.ok(mergeReport.skipped.includes("workspaces/" + dupWs.id + ".json"));
  assert.ok(mergeReport.skipped.includes("items/" + loadedTask.id + ".json"));
  assert.equal(mergeReport.applied.length, 1);

  const afterMerge = await s1.load();
  assert.equal(afterMerge.workspaces.length, 1);
  assert.equal(
    afterMerge.items.find((x) => x.id === loadedTask.id)?.notes,
    "前台最新",
  );

  // Concurrent meta preference updates retry cleanly without losing either preference
  await Promise.all([
    s1.updateMeta((m) => ({
      ...m,
      preferences: { ...m.preferences, calendarView: "month" },
    })),
    s2.updateMeta((m) => ({
      ...m,
      preferences: { ...m.preferences, taskSort: "priority" },
    })),
  ]);
  const finalMeta = (await s1.load()).meta;
  assert.equal(finalMeta.preferences.calendarView, "month");
  assert.equal(finalMeta.preferences.taskSort, "priority");

  // Save/merge with failing write does not swallow error
  const failAdapter: MemoryStorageAdapter = new MemoryStorageAdapter();
  const origCond = failAdapter.conditionalWrite.bind(failAdapter);
  let shouldFail = false;
  failAdapter.conditionalWrite = async (path, text, expect) => {
    if (shouldFail && path.startsWith("items/")) throw Error("disk full");
    return origCond(path, text, expect);
  };
  const sf = new Store(failAdapter, "test");
  const snap = await sf.load();
  shouldFail = true;
  const failReport = await sf.merge({ ...snap, items: [capture("will fail")] });
  assert.equal(failReport.failed.length, 1);
  assert.match(failReport.failed[0].error, /disk full/);
  // Re-running after disk recovers succeeds idempotently
  shouldFail = false;
  const retryReport = await sf.merge({
    ...snap,
    items: [capture("will pass")],
  });
  assert.equal(retryReport.failed.length, 0);
  assert.equal(retryReport.applied.length, 1);
});

test("Store.save using legacy touch() path also protects against stale overwrite", async () => {
  const mem = new MemoryStorageAdapter();
  const storeA = new Store(mem, "orca");
  const storeB = new Store(mem, "desktop");
  const seed = capture("legacy save test");
  await storeA.save(seed);

  const a = (await storeA.load()).items[0];
  const b = (await storeB.load()).items[0];
  await storeA.save(touch({ ...a, notes: "A" }, "orca"));
  await assert.rejects(
    () => storeB.save(touch({ ...b, dueAt: "2027-01-01" }, "desktop")),
    (e: unknown) => e instanceof StoreWriteError && e.reason === "conflict",
  );
});

test("old row keeps the exact digest it was rendered from, even after reload or deletion", async () => {
  const fs = new MemoryStorageAdapter(),
    a = new Store(fs, "a"),
    b = new Store(fs, "b");
  const x = capture("old"),
    path = "items/" + x.id + ".json";
  await fs.write(path, JSON.stringify(x, null, 2));
  const old = (await a.load()).items[0];
  const base = a.baselineOf(old);
  assert.equal(base.hash, sha256Hex(JSON.stringify(x, null, 2)));
  await fs.write(
    path,
    JSON.stringify({ ...x, notes: "external change without bump" }),
  );
  await a.load();
  await assert.rejects(
    a.update(a.baselineOf(old), { ...old, status: "done" }),
    { reason: "conflict" },
  );
  const current = (await b.load()).items[0];
  await b.update(b.baselineOf(current), {
    ...current,
    deletedAt: new Date().toISOString(),
  });
  const deleted = (await a.load()).items[0];
  await assert.rejects(a.update(a.baselineOf(old), old), { reason: "deleted" });
  await assert.rejects(
    a.update(a.baselineOf(deleted), { ...deleted, deletedAt: null }),
    { reason: "deleted" },
  );
  assert.ok((await b.load()).items[0].deletedAt);
});

test("simultaneous binding creation converges on disk and imported tasks follow the canonical workspace", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "quiver-bind-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const stores = Array.from(
    { length: 5 },
    (_, n) => new Store(new NodeFsAdapter(root), "proc-" + n),
  );
  const info = { id: "shared", name: "Demo", path: "demo" };
  const rows = await Promise.all(
    stores.map((s) => s.ensureOrcaWorkspace(info)),
  );
  assert.equal(new Set(rows.map((r) => r.workspace.id)).size, 1);
  assert.equal(rows.filter((r) => r.created).length, 1);
  const a = stores[0],
    snap = await a.load(),
    dup = { ...space("dup"), bindings: rows[0].workspace.bindings };
  const report = await a.merge({
    ...snap,
    workspaces: [dup],
    items: [capture("import", dup.id)],
  });
  assert.equal(report.conflicts.length, 0);
  const d = await a.load();
  assert.equal(d.items[0].workspaceId, rows[0].workspace.id);
  assert.equal(d.workspaces.length, 1);
  const w = await a.ensureOrcaWorkspace({ ...info, id: "other" });
  const ambiguous = {
    ...space("ambiguous"),
    bindings: [...dup.bindings, ...w.workspace.bindings],
  };
  const res = await a.merge({
    ...d,
    workspaces: [ambiguous],
    items: [capture("uncertain", ambiguous.id)],
  });
  assert.equal(res.conflicts.length, 2);
  assert.equal((await a.load()).items.length, 1);
});

test("divergent imports cannot undo deletion, delete edits or replace a same revision", async () => {
  const s = new Store(new MemoryStorageAdapter(), "a"),
    a = capture("a"),
    b = capture("b");
  await s.create(a);
  await s.create(b);
  const d = await s.load(),
    ts = new Date().toISOString();
  await s.update(s.baselineOf(a), { ...a, deletedAt: ts });
  await s.update(s.baselineOf(b), { ...b, notes: "new" });
  const incoming = [
    { ...a, revision: 3, updatedAt: ts },
    { ...b, revision: 3, deletedAt: ts },
  ];
  const r = await s.merge({ ...d, items: incoming });
  assert.equal(r.conflicts.length, 2);
  assert.equal(
    (
      await s.merge({
        ...d,
        items: [
          {
            ...b,
            revision: 2,
            title: "different",
            updatedAt: "2099-01-01T00:00:00Z",
          },
        ],
      })
    ).conflicts.length,
    1,
  );
  const final = await s.load();
  assert.ok(final.items.find((x) => x.id === a.id)?.deletedAt);
  assert.equal(final.items.find((x) => x.id === b.id)?.notes, "new");
});

test("Markdown edits apply only changed fields and detect divergent changes", async () => {
  const s = new Store(new MemoryStorageAdapter(), "a"),
    a: ReturnType<typeof capture> = {
      ...capture("original"),
      priority: "low",
      tags: ["demo"],
    };
  await s.create(a);
  const md = markdown(await s.load());
  await s.update(s.baselineOf(a), {
    ...a,
    title: "current",
    priority: "urgent",
    tags: ["new"],
  });
  const d = await s.load();
  const r = await s.merge(
    parseMarkdown(md.replace("[ ] original", "[x] original"), d, "a"),
  );
  assert.equal(r.applied.length, 1);
  const t = (await s.load()).items[0];
  assert.deepEqual(
    [t.title, t.priority, t.tags, t.status],
    ["current", "urgent", ["new"], "done"],
  );
  assert.throws(
    () => parseMarkdown(md.replace("[ ] original", "[ ] conflicting"), d, "a"),
    /冲突/,
  );
});

test("sync conflict advances beyond both revisions and preserves replaced conflict source", async () => {
  const fs = new MemoryStorageAdapter(),
    s = new Store(fs, "a"),
    a = capture("sync");
  await s.create(a);
  const path = "items/" + a.id + ".sync-conflict-1.json";
  await fs.write(
    path,
    JSON.stringify({ ...a, revision: 8, priority: "urgent" }),
  );
  assert.equal((await s.load()).items[0].revision, 9);
  const d = await s.load();
  assert.equal(
    (await s.merge({ ...d, items: [{ ...a, revision: 5 }] })).applied.length,
    0,
  );
  await fs.write(path, JSON.stringify({ ...a, revision: 10 }));
  const orig = fs.remove.bind(fs);
  fs.remove = async (p, hash) => {
    await fs.write(p, JSON.stringify({ ...a, notes: "replacement" }));
    return orig(p, hash);
  };
  await s.load();
  assert.equal(JSON.parse((await fs.read(path))!).notes, "replacement");
  assert.ok(s.conflicts.includes(path));
});

test("moving an inbox item cannot undo another client's completion", () => {
  const base = capture("move");
  const latest = touch(
    { ...base, status: "done" as const, completedAt: new Date().toISOString() },
    "desktop",
  );
  const merged = applyDraftToLatest(base, latest, {
    ...base,
    workspaceId: space("target").id,
    status: "todo",
  });
  assert.equal(merged.status, "done");
  assert.equal(merged.completedAt, latest.completedAt);
});

test("project entry selection never guesses between candidates or duplicate owners", () => {
  const w = space("A"),
    v = space("B");
  w.bindings = ["primary", "experiment", "paper"].map((workspaceId) => ({
    type: "orca-workspace",
    workspaceId,
  }));
  const ids = bindingIds(w);
  assert.equal(jumpTarget(w, [w], ids), undefined);
  assert.equal(jumpTarget(w, [w], ids, "experiment", "primary"), "experiment");
  assert.equal(jumpTarget(w, [w], ids, "unbound", "paper"), "paper");
  assert.equal(jumpTarget(w, [w], ["primary"], "unbound", "paper"), "primary");
  v.bindings = [w.bindings[0]];
  assert.equal(owners([w, v], "primary").length, 2);
  assert.equal(jumpTarget(w, [w, v], ["primary"]), undefined);
  assert.equal(
    jumpTarget(
      { ...w, archivedAt: new Date().toISOString() },
      [w],
      ids,
      "primary",
    ),
    undefined,
  );
  v.pinned = true;
  assert.equal([w, v].sort(projectOrder)[0], v);
});
test("assigned tasks preserve identity, metadata and completion", () => {
  const w = space("A"),
    t = capture("one");
  assert.deepEqual(assignedTo(assignedTo(t, w.id), null), t);
  for (const status of ["done", "in_progress"] as const) {
    const x = { ...t, status, notes: "kept", priority: "urgent" as const };
    assert.deepEqual(assignedTo(x, w.id), { ...x, workspaceId: w.id });
  }
});
test("disk moves reject a concurrently archived destination without changing the task", async () => {
  const root = await mkdtemp(join(tmpdir(), "quiver-target-"));
  try {
    const a = new Store(new NodeFsAdapter(root), "orca"),
      b = new Store(new NodeFsAdapter(root), "desktop");
    const w = space("sample"),
      t = capture("test");
    await a.create(w);
    await a.create(t);
    const [item] = (await a.load()).items;
    const [other] = (await b.load()).workspaces;
    await b.update(b.baselineOf(other), {
      ...other,
      archivedAt: new Date().toISOString(),
    });
    await assert.rejects(
      a.update(a.baselineOf(item), assignedTo(item, w.id)),
      /项目/,
    );
    assert.deepEqual((await a.load()).items, [item]);
    await assert.rejects(a.create(capture("wrong", w.id)), /项目/);
    const [arch] = (await b.load()).workspaces;
    await b.update(b.baselineOf(arch), { ...arch, archivedAt: null });
    await a.update(a.baselineOf(item), assignedTo(item, w.id));
    assert.equal((await b.load()).items[0].workspaceId, w.id);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("Store.load batches via readAll and avoids double-reading normal shards on fallback", async () => {
  const mem = new MemoryStorageAdapter();
  const s = new Store(mem, "orca");
  await s.load();
  for (let n = 0; n < 20; n++) await s.create(space("WS-" + n));
  for (let n = 0; n < 5; n++) await s.create(capture("Task-" + n));

  let readAllCalls = 0,
    readCalls = 0,
    listCalls = 0;
  const origReadAll = mem.readAll.bind(mem);
  const origRead = mem.read.bind(mem);
  const origList = mem.list.bind(mem);
  mem.readAll = async () => {
    readAllCalls++;
    return origReadAll();
  };
  mem.read = async (p) => {
    readCalls++;
    return origRead(p);
  };
  mem.list = async (d) => {
    listCalls++;
    return origList(d);
  };
  const d1 = await s.load();
  assert.equal(d1.workspaces.length, 20);
  assert.equal(d1.items.length, 5);
  assert.equal(readAllCalls, 1);
  assert.equal(readCalls, 0);
  assert.equal(listCalls, 0);

  let fbReads = 0,
    fbLists = 0;
  const fallbackStore = new Store(
    {
      list: async (d) => {
        fbLists++;
        return origList(d);
      },
      read: async (p) => {
        fbReads++;
        return origRead(p);
      },
      write: mem.write.bind(mem),
      conditionalWrite: mem.conditionalWrite.bind(mem),
      remove: mem.remove.bind(mem),
      watch: mem.watch.bind(mem),
    },
    "desktop",
  );
  const d2 = await fallbackStore.load();
  assert.equal(d2.workspaces.length, 20);
  assert.equal(d2.items.length, 5);
  assert.equal(fbLists, 2);
  assert.equal(fbReads, 1 + 20 + 5);
});

test("0.2.2: readable short codes, recentContext, paused ordering, conflict merge and statusBar summary", async () => {
  const research = {
    ...space("大论文"),
    domainId: "research",
    codePrefix: "paper",
  };
  const dev = { ...space("Quiver-ToDoList"), domainId: "dev" };
  const game = { ...space("塞尔达"), domainId: "games", paused: true };
  assert.equal(projectCodePrefix(research), "PAPER");
  assert.equal(projectCodePrefix(dev), "QUIV");
  assert.equal(projectCodePrefix(game), "GAME");
  assert.equal(projectCodePrefix(null), "INB");

  // Paused projects sort after active projects
  assert.deepEqual(
    [game, dev, { ...research, pinned: true }].sort(projectOrder).map((w) => w.name),
    ["大论文", "Quiver-ToDoList", "塞尔达"],
  );

  const workspaces = [research, dev, game];
  const t1 = {
    ...capture("检查候选数量", research.id),
    shortCode: nextShortCode([], workspaces, research.id),
    dueAt: "2026-12-21",
  };
  assert.equal(t1.shortCode, "PAPER-1");
  const t2 = {
    ...capture("补充消融预算表", research.id),
    shortCode: nextShortCode([t1], workspaces, research.id),
    dueAt: "2026-12-20",
  };
  assert.equal(t2.shortCode, "PAPER-2");
  const legacyTask = capture("旧任务", dev.id);
  assert.match(displayShortCode(legacyTask, workspaces), /^QUIV-[0-9A-Z]{4}$/);
  assert.equal(nextShortCode([t1, t2], workspaces, null), "INB-1");

  // RecentContext & resolveNextStep lifecycle (task -> completed -> stale -> text)
  const res1 = resourceRef("repo", "实验仓库", "/repo", "main");
  const withCtx = {
    ...research,
    bindings: [
      { type: "orca-workspace" as const, workspaceId: "orca-res", branch: "main" },
      { type: "path" as const, path: "/repo", displayName: "重复路径" },
      { type: "obsidian-folder" as const, path: "/notes", displayName: "研究笔记" },
    ],
    recentContext: normalizeRecentContext({
      doneSummary: "完成基线结果核对",
      blockers: "待确认预算对照",
      nextStepTaskId: t1.id,
      resources: [res1],
      updatedAt: "2026-12-21T08:00:00.000Z",
      updatedBy: "orca",
    }),
  };
  assert.equal(hasRecentContext(withCtx), true);
  assert.equal(projectResources(withCtx).length, 2); // deduped /repo + /notes
  const stepOpen = resolveNextStep(withCtx, [t1, t2], [withCtx, dev]);
  assert.equal(stepOpen.kind, "task");
  if (stepOpen.kind === "task") {
    assert.equal(stepOpen.code, "PAPER-1");
    assert.equal(stepOpen.text, "检查候选数量");
  }
  const t1Done = { ...t1, status: "done" as const };
  const stepDone = resolveNextStep(withCtx, [t1Done, t2], [withCtx, dev]);
  assert.equal(stepDone.kind, "completed");

  // Status bar summary highlights overdue + active project next step within schema limits
  const snap = {
    meta: Meta.parse({}),
    workspaces: [withCtx, dev, game],
    items: [t1, t2],
  };
  const sb = summarizeStatusBar(snap, "orca-res", "2026-12-21");
  assert.equal(sb.todayCount, 1);
  assert.equal(sb.overdueCount, 1);
  assert.equal(sb.openCount, 2);
  assert.equal(sb.tone, "danger");
  assert.ok(sb.text.length <= 64);
  assert.ok(sb.tooltip.length <= 256);
  assert.match(sb.text, /逾期 1/);
  assert.match(sb.tooltip, /大论文/);

  // Markdown round-trip preserves shortCode, recentContext, paused, codePrefix losslessly
  assert.deepEqual(parseMarkdown(markdown(snap), snap, "test"), snap);

  // Dual-client concurrent recentContext edit merges cleanly via applySpaceDraftToLatest
  const mem = new MemoryStorageAdapter();
  const sA = new Store(mem, "orca");
  const sB = new Store(mem, "desktop");
  await sA.create(withCtx);
  const wA = (await sA.load()).workspaces[0];
  const wB = (await sB.load()).workspaces[0];
  const baseA = sA.baselineOf(wA);
  const baseB = sB.baselineOf(wB);

  await sA.update(baseA, {
    ...wA,
    recentContext: { ...wA.recentContext!, doneSummary: "A 更新了已完成" },
  });
  let err: StoreWriteError | undefined;
  try {
    await sB.update(baseB, {
      ...wB,
      recentContext: { ...wB.recentContext!, blockers: "B 更新了阻塞" },
    });
  } catch (e) {
    err = e as StoreWriteError;
  }
  assert.ok(err instanceof StoreWriteError && err.reason === "conflict");
  const latest = err.parseSpace()!;
  const merged = applySpaceDraftToLatest(baseB.record, latest, {
    ...wB,
    recentContext: { ...wB.recentContext!, blockers: "B 更新了阻塞" },
  });
  await sB.update(
    {
      record: latest,
      revision: latest.revision,
      hash: err.currentHash!,
      deletedAt: latest.deletedAt,
    },
    merged,
  );
  const finalW = (await sA.load()).workspaces[0];
  assert.equal(finalW.revision, 3);
  assert.equal(finalW.recentContext?.doneSummary, "A 更新了已完成");
  assert.equal(finalW.recentContext?.blockers, "B 更新了阻塞");

  // Sync-conflict file modifying recentContext is NOT silently overwritten
  await mem.write(
    "workspaces/" + finalW.id + ".sync-conflict-2026.json",
    JSON.stringify({
      ...finalW,
      recentContext: { ...finalW.recentContext!, doneSummary: "另一台设备修改" },
    }),
  );
  await sA.load();
  assert.equal(sA.conflicts.length, 1);
});

test("0.2.2: Node local resource checks detect git branch drift, worktrees, missing paths and reject unsafe URLs", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "quiver-res-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const repo = join(root, "repo");
  await mkdir(join(repo, ".git"), { recursive: true });
  await writeFile(join(repo, ".git", "HEAD"), "ref: refs/heads/exp-budget\n");
  const note = join(repo, "notes.md");
  await writeFile(note, "# Notes");

  const wt = join(root, "wt");
  const wtGit = join(root, "wt-git");
  await mkdir(wt, { recursive: true });
  await mkdir(wtGit, { recursive: true });
  await writeFile(join(wtGit, "HEAD"), "ref: refs/heads/paper-rev2\n");
  await writeFile(join(wt, ".git"), "gitdir: " + wtGit + "\n");

  assert.equal(await readGitBranch(repo), "exp-budget");
  assert.equal(await readGitBranch(note), "exp-budget");
  assert.equal(await readGitBranch(wt), "paper-rev2");

  const checkedRepo = await checkLocalResource({
    kind: "repo",
    target: repo,
    recordedBranch: "main",
  });
  assert.equal(checkedRepo.exists, true);
  assert.equal(checkedRepo.kind, "dir");
  assert.equal(checkedRepo.branch, "exp-budget");
  assert.equal(checkedRepo.branchChanged, true);

  const missing = await checkLocalResource({
    kind: "file",
    target: join(root, "moved-away.md"),
  });
  assert.equal(missing.exists, false);
  assert.equal(missing.canOpen, false);

  const badUrl = await checkLocalResource({
    kind: "url",
    target: "javascript:alert(1)",
  });
  assert.equal(badUrl.exists, false);
  const obsidianUrl = await checkLocalResource({
    kind: "url",
    target: "obsidian://open?vault=Research",
  });
  assert.equal(obsidianUrl.exists, true);

  const launched: { cmd: string; args: string[] }[] = [];
  const fakeLauncher = async (cmd: string, args: string[]) => {
    launched.push({ cmd, args });
  };
  const openOk = await openLocalResource(
    { kind: "note", target: note },
    fakeLauncher,
  );
  assert.equal(openOk.ok, true);
  assert.equal(launched.length, 1);
  assert.ok(launched[0].args.includes(note));

  const openMissing = await openLocalResource(
    { kind: "note", target: join(root, "nope.md") },
    fakeLauncher,
  );
  assert.equal(openMissing.ok, false);
  assert.equal(launched.length, 1);

  // Relative paths are rejected instead of resolving against process CWD
  const relCheck = await checkLocalResource({
    kind: "file",
    target: "relative-note.md",
  });
  assert.equal(relCheck.exists, false);
  assert.match(relCheck.reason ?? "", /绝对路径/);
  const relOpen = await openLocalResource(
    { kind: "file", target: "-weird-flag" },
    fakeLauncher,
  );
  assert.equal(relOpen.ok, false);
  assert.equal(launched.length, 1);

  // Deeply nested files (>5 levels) and SHA-256 detached HEAD (64 hex chars) resolve cleanly
  const deepDir = join(repo, "a", "b", "c", "d", "e", "f", "g");
  await mkdir(deepDir, { recursive: true });
  const deepFile = join(deepDir, "deep.md");
  await writeFile(deepFile, "deep");
  assert.equal(await readGitBranch(deepFile), "exp-budget");

  const sha256Repo = join(root, "sha256-repo");
  await mkdir(join(sha256Repo, ".git"), { recursive: true });
  await writeFile(
    join(sha256Repo, ".git", "HEAD"),
    "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\n",
  );
  assert.equal(await readGitBranch(sha256Repo), "HEAD@0123456");

  // Strict URL validation rejects empty hosts/whitespace/control chars
  for (const invalid of [
    "https://",
    "http://",
    "mailto:",
    "obsidian://",
    "https://example.com bad",
  ]) {
    const r = await checkLocalResource({ kind: "url", target: invalid });
    assert.equal(r.exists, false, invalid);
  }
});

test("0.2.2 review fixes: 3-way recentContext clear/nextStep/resources merge, multiline tooltip and single-char prefix", () => {
  assert.equal(projectCodePrefix({ ...space("A"), codePrefix: "a" }), "A");
  assert.equal(projectCodePrefix({ ...space("中文"), codePrefix: "---" }), "PRJ");

  const baseWs: Space = {
    ...space("大论文"),
    recentContext: {
      doneSummary: "",
      blockers: "",
      nextStepTaskId: null,
      nextStepText: "旧下一步",
      resources: [],
    },
  };
  const rRemote = resourceRef("note", "远端笔记", "/remote/note.md");
  const rLocal = resourceRef("folder", "本地目录", "/local/dir");

  // Local clears nextStepText -> draft.recentContext becomes undefined; remote concurrently added doneSummary & resource.
  const latestRemote: Space = {
    ...baseWs,
    revision: 2,
    recentContext: {
      doneSummary: "远端已完成",
      blockers: "",
      nextStepTaskId: null,
      nextStepText: "旧下一步",
      resources: [rRemote],
    },
  };
  const draftCleared: Space = { ...baseWs, recentContext: undefined };
  const mergedClear = applySpaceDraftToLatest(baseWs, latestRemote, draftCleared);
  assert.equal(mergedClear.recentContext?.doneSummary, "远端已完成");
  assert.equal(mergedClear.recentContext?.nextStepText, "");
  assert.equal(mergedClear.recentContext?.resources.length, 1);
  assert.equal(mergedClear.recentContext?.resources[0].id, rRemote.id);

  // Concurrent nextStepTaskId (remote) vs nextStepText (local) resolves cleanly without keeping both
  const task1 = capture("任务1", baseWs.id);
  const emptyBase: Space = { ...baseWs, recentContext: undefined };
  const remoteTaskNext: Space = {
    ...emptyBase,
    revision: 2,
    recentContext: {
      doneSummary: "",
      blockers: "",
      nextStepTaskId: task1.id,
      nextStepText: "",
      resources: [rRemote],
    },
  };
  const localTextNext: Space = {
    ...emptyBase,
    recentContext: {
      doneSummary: "",
      blockers: "",
      nextStepTaskId: null,
      nextStepText: "手写下一步",
      resources: [rLocal],
    },
  };
  const mergedNext = applySpaceDraftToLatest(
    emptyBase,
    remoteTaskNext,
    localTextNext,
  );
  assert.equal(mergedNext.recentContext?.nextStepTaskId, null);
  assert.equal(mergedNext.recentContext?.nextStepText, "手写下一步");
  // Both remote & local newly added resources are preserved!
  assert.equal(mergedNext.recentContext?.resources.length, 2);

  // Status bar tooltip preserves multiline newlines
  const snap = {
    meta: Meta.parse({}),
    workspaces: [
      {
        ...latestRemote,
        bindings: [{ type: "orca-workspace" as const, workspaceId: "orca-1" }],
      },
    ],
    items: [task1],
  };
  const sb = summarizeStatusBar(snap, "orca-1", "2026-12-21");
  assert.ok(sb.tooltip.includes("\n"), "tooltip should keep line breaks");
  assert.match(sb.tooltip, /项目：大论文\n/);
});
