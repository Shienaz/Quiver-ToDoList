import type { JsonValue } from "orca";
import { assert, mockHost, mountWorker, test } from "orca/testing";
import * as main from "../dist/worker.js";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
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
      expect?: JsonValue,
    ) =>
      worker.request("quiver.rpc", {
        op,
        path,
        value,
        ...(expect === undefined ? {} : { expect }),
      });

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

    await assert.rejects(rpc("write", "meta.json", "{}"));
    await assert.rejects(rpc("conditionalWrite", "meta.json", "{}", {mode:"unconditional"}));
    await assert.rejects(rpc("conditionalWrite", "meta.json", "{}", {mode:"update",revision:1}));
    assert.equal(await rpc("read", "meta.json"), null);
    await rpc("conditionalWrite", "meta.json", "{}", {mode:"create"});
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

test("workspace switches discard late context reads and coalesce the latest requests", async () => {
  const root = await mkdtemp(join(tmpdir(), "quiver-switch-"));
  const context = (workspaceId: string) => ({
    workspaceId,
    branch: "main",
    displayName: workspaceId,
    terminals: [],
  });
  let start!: () => void;
  let finish!: () => void;
  const started = new Promise<void>((resolve) => { start = resolve; });
  const pending = new Promise<void>((resolve) => { finish = resolve; });
  const host = mockHost({
    storage: { root },
    results: {
      "workspace.list": { workspaces: [], truncated: false },
      "project.list": { projects: [], truncated: false },
      "workspace.readContext": context("A"),
    },
  });
  let reads = 0;
  const worker = await mountWorker({
    deactivate: main.deactivate,
    default(orca) {
      const delayed: typeof orca.host = {
        ...orca.host,
        async call(method, ...args) {
          const value = await orca.host.call(method, ...args);
          if (method === "workspace.readContext" && ++reads === 1) {
            start();
            await pending;
          }
          return value;
        },
      };
      return main.default({ ...orca, host: delayed });
    },
  }, { host });
  const read = async () =>
    (await worker.request("quiver.rpc", { op: "context" }) as { active: string }).active;
  const switchTo = async (id: string | null) => {
    host.respond("workspace.readContext", id ? context(id) : null);
    await worker.emit("workspace.changed", { context: id ? context(id) : null });
  };
  try {
    const old = read();
    await Promise.race([
      started,
      old.then(() => { throw Error("first read did not block"); }),
    ]);
    await switchTo("B");
    await switchTo("C");
    const latest = Promise.all([read(), read()]);
    finish();
    assert.deepEqual(await latest, ["C", "C"]);
    assert.equal(await old, "C");
    assert.equal(await read(), "C");
    assert.equal(reads, 2);
    await switchTo(null);
    assert.equal(await read(), "");
    await switchTo("B");
    assert.equal(await read(), "B");
  } finally {
    finish();
    await worker.deactivate();
    await rm(root, { recursive: true, force: true });
  }
});

test("0.2.2: worker checks local resources, updates status bar with active next step, and handles commands", async () => {
  const root = await mkdtemp(join(tmpdir(), "quiver-022-"));
  const repoDir = join(root, "sample-repo");
  await mkdir(join(repoDir, ".git"), { recursive: true });
  await writeFile(join(repoDir, ".git", "HEAD"), "ref: refs/heads/exp-022\n");
  const host = mockHost({
    storage: { root },
    results: {
      "statusBar.update": { ok: true },
      "workspace.list": {
        workspaces: [
          {
            id: "ws-active",
            kind: "worktree",
            name: "main",
            projectId: "proj-1",
            path: repoDir,
            branch: "exp-022",
            hostId: "local",
          },
        ],
        truncated: false,
      },
      "project.list": {
        projects: [
          {
            id: "proj-1",
            name: "Thesis",
            kind: "git",
            hostId: "local",
            path: repoDir,
          },
        ],
        truncated: false,
      },
      "workspace.readContext": {
        workspaceId: "ws-active",
        branch: "exp-022",
        displayName: "main",
        terminals: [],
      },
    },
  });
  const worker = await mountWorker(main, { host });
  try {
    const rpc = (op: string, path = "", value = "", expect?: JsonValue) =>
      worker.request("quiver.rpc", {
        op,
        path,
        value,
        ...(expect === undefined ? {} : { expect }),
      });

    // Create linked project with recentContext nextStepText
    const wsId = "ws_01J00000000000000000000001";
    const createdWs = (await rpc(
      "conditionalWrite",
      "workspaces/" + wsId + ".json",
      JSON.stringify({
        schemaVersion: 1,
        revision: 1,
        updatedAt: "2026-12-21T08:00:00.000Z",
        createdAt: "2026-12-21T08:00:00.000Z",
        lastModifiedBy: "orca",
        deletedAt: null,
        sortOrder: 0,
        id: wsId,
        name: "大论文",
        color: "#498577",
        icon: "folder",
        collapsedDefault: false,
        bindings: [
          { type: "orca-workspace", workspaceId: "ws-active", branch: "main" },
        ],
        recentContext: {
          doneSummary: "核对基线",
          blockers: "",
          nextStepText: "检查候选数量",
          resources: [],
          updatedAt: "2026-12-21T08:00:00.000Z",
          updatedBy: "orca",
        },
      }),
      { mode: "create" },
    )) as { ok: boolean };
    assert.equal(createdWs.ok, true);

    // Fetch context to bind lastWorkspace and trigger statusBar.update
    await rpc("context", "");
    await new Promise((r) => setTimeout(r, 380));
    const sbCalls = host.callsOf("statusBar.update");
    assert.ok(sbCalls.length >= 1);
    const lastSb = sbCalls[sbCalls.length - 1] as {
      id: string;
      text: string;
      tone: string;
      tooltip: string;
    };
    assert.equal(lastSb.id, "focus");
    assert.match(lastSb.text, /检查候选数量/);
    assert.equal(lastSb.tone, "accent");

    // checkResources detects repo branch drift and missing path
    const checked = (await rpc(
      "checkResources",
      "",
      JSON.stringify([
        { kind: "repo", target: repoDir, recordedBranch: "main" },
        { kind: "file", target: join(root, "missing.md") },
        { kind: "url", target: "obsidian://open?vault=Paper" },
      ]),
    )) as {
      exists: boolean;
      branch?: string;
      branchChanged?: boolean;
      canOpen: boolean;
    }[];
    assert.equal(checked[0].exists, true);
    assert.equal(checked[0].branch, "exp-022");
    assert.equal(checked[0].branchChanged, true);
    assert.equal(checked[1].exists, false);
    assert.equal(checked[1].canOpen, false);
    assert.equal(checked[2].exists, true);

    // Commands return summaries and queue takePendingCommand
    const resumeMsg = await worker.command("quiver.resumeProject");
    assert.equal(typeof resumeMsg, "string");
    assert.match(String(resumeMsg), /大论文/);
    assert.match(String(resumeMsg), /检查候选数量/);
    assert.equal(await rpc("takePendingCommand"), "resumeProject");
    assert.equal(await rpc("takePendingCommand"), "");

    const todayMsg = await worker.command("quiver.showToday");
    assert.match(String(todayMsg), /Quiver 今日/);
    // Simulate a live open panel acking the broadcasted command id -> takePendingCommand won't replay it
    const lastPost = worker.posts
      .filter((p) => p.event === "quiver.command")
      .at(-1);
    const postedId = (lastPost?.payload as { id?: number } | undefined)?.id;
    assert.equal(typeof postedId, "number");
    await rpc("ackCommand", String(postedId));
    assert.equal(await rpc("takePendingCommand"), "");

    // External disk edit refreshes statusBar passively even when panel never called watch()
    const itemId = "item_01J00000000000000000000099";
    await mkdir(join(root, "items"), { recursive: true });
    await writeFile(
      join(root, "items", itemId + ".json"),
      JSON.stringify({
        schemaVersion: 1,
        revision: 1,
        updatedAt: "2026-12-21T08:05:00.000Z",
        createdAt: "2026-12-21T08:05:00.000Z",
        lastModifiedBy: "desktop",
        deletedAt: null,
        sortOrder: 0,
        id: itemId,
        title: "桌面端逾期任务",
        notes: "",
        status: "todo",
        priority: "high",
        workspaceId: wsId,
        dueAt: "2020-01-01",
        remindAt: null,
        tags: [],
        energyLevel: "medium",
        cooldownFriendly: false,
        estimatedMinutes: null,
        links: [],
        subtasks: [],
        completedAt: null,
      }),
    );
    await new Promise((r) => setTimeout(r, 750));
    const sbAfterDisk = host.callsOf("statusBar.update").at(-1) as {
      text: string;
      tone: string;
    };
    assert.equal(sbAfterDisk.tone, "danger");
    assert.match(sbAfterDisk.text, /逾期 1/);
  } finally {
    await worker.deactivate();
    assert.equal(typeof main.deactivate, "function");
    await rm(root, { recursive: true, force: true });
  }
});

test("0.2.4: the selected Orca worker catches up privately on startup and respects saved receipts", async () => {
  const root = await mkdtemp(join(tmpdir(), "quiver-024-"));
  const receiver = { host: "orca", id: "worker-test" };
  const id = "item_01J00000000000000000000001";
  const host = mockHost({
    storage: { root, "reminder-device": receiver.id },
    results: {
      "notifications.show": { delivered: true },
      "statusBar.update": { ok: true },
    },
  });
  try {
    await mkdir(join(root, "items"));
    await writeFile(
      join(root, "meta.json"),
      JSON.stringify({ preferences: { reminders: { receiver, quiet: null } } }),
    );
    await writeFile(
      join(root, "items", id + ".json"),
      JSON.stringify({
        id,
        revision: 1,
        title: "private",
        status: "inbox",
        deletedAt: null,
        remindAt: "2024-01-01T00:00:00Z",
      }),
    );
    for (let i = 0; i < 2; i++) {
      const worker = await mountWorker(main, { host });
      try {
        assert.deepEqual(
          await worker.request("quiver.rpc", { op: "reminderDevice" }),
          receiver,
        );
        await new Promise((resolve) => setTimeout(resolve, 500));
        const raw = await worker.request("quiver.rpc", {
          op: "read",
          path: "items/" + id + ".json",
        });
        assert.equal(JSON.parse(String(raw)).reminder?.delivery?.state, "sent");
        const calls = host.callsOf("notifications.show");
        assert.equal(calls.length, 1);
        assert.equal(JSON.stringify(calls).includes("private"), false);
      } finally {
        await worker.deactivate();
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("0.3.0: Orca worker performs read-only Obsidian scan, safe verification/relocation, and blocks private exclusions", async () => {
  const root = await mkdtemp(join(tmpdir(), "quiver-030-"));
  const vault = join(root, "Vault");
  const folder = join(vault, "Notes");
  const priv = join(folder, "Private");
  await mkdir(join(vault, ".obsidian"), { recursive: true });
  await mkdir(priv, { recursive: true });
  const notePath = join(folder, "plan.md");
  const body = "# 论文\n- [ ] 检查实验表格 #科研 [due:: 2027-03-01]\n";
  await writeFile(notePath, body, "utf8");
  await writeFile(join(priv, "diary.md"), "- [ ] 私密条目\n", "utf8");

  const host = mockHost({
    storage: { root },
    results: { "statusBar.update": { ok: true } },
  });
  const worker = await mountWorker(main, { host });
  try {
    const rpc = (op: string, value: unknown) =>
      worker.request("quiver.rpc", { op, path: "", value: JSON.stringify(value) });
    const source = {
      id: "obs_01J00000000000000000000001",
      label: "研究笔记",
      folderPath: folder,
      workspaceId: null,
      excludeDirs: ["Private"],
      enabled: true,
      addedAt: "2026-12-26T00:00:00.000Z",
    };

    const scanned = (await rpc("scanObsidianSource", source)) as {
      vaultName?: string;
      scannedFiles: number;
      excludedEntries: number;
      tasks: {
        relativePath: string;
        line: number;
        title: string;
        rawLine: string;
        lineHash: string;
        textHash: string;
        contextHash: string;
        fileHash: string;
        vaultName?: string;
        vaultRelPath?: string;
      }[];
    };
    assert.equal(scanned.vaultName, "Vault");
    assert.equal(scanned.scannedFiles, 1);
    assert.equal(scanned.excludedEntries, 1);
    assert.equal(scanned.tasks.length, 1);
    assert.equal(scanned.tasks[0].relativePath, "plan.md");

    const t = scanned.tasks[0];
    const link = {
      type: "obsidian-note",
      sourceId: source.id,
      rootPath: folder,
      relativePath: t.relativePath,
      line: t.line,
      rawLine: t.rawLine,
      lineHash: t.lineHash,
      textHash: t.textHash,
      contextHash: t.contextHash,
      fileHash: t.fileHash,
      vaultName: t.vaultName,
      vaultRelPath: t.vaultRelPath,
    };

    const vExact = (await rpc("verifyObsidianNote", { source, link })) as {
      status: string;
      canOpen: boolean;
    };
    assert.equal(vExact.status, "exact");
    assert.equal(vExact.canOpen, true);

    // Move note + plant same-name decoy -> must relocate to real file, never decoy
    await mkdir(join(folder, "sub"), { recursive: true });
    await writeFile(join(folder, "sub", "moved.md"), body, "utf8");
    await rm(notePath);
    await mkdir(join(folder, "decoy"), { recursive: true });
    await writeFile(join(folder, "decoy", "plan.md"), "- [ ] 干扰项\n", "utf8");

    const vMoved = (await rpc("verifyObsidianNote", { source, link })) as {
      status: string;
      canOpen: boolean;
      candidates?: { relativePath: string }[];
    };
    assert.equal(vMoved.status, "relocated");
    assert.equal(vMoved.canOpen, false);
    assert.equal(vMoved.candidates?.[0]?.relativePath, "sub/moved.md");

    // Private exclusion blocked on verify & open
    const vPriv = (await rpc("verifyObsidianNote", {
      source,
      link: { ...link, relativePath: "Private/diary.md" },
    })) as { status: string; canOpen: boolean };
    assert.equal(vPriv.status, "excluded");
    assert.equal(vPriv.canOpen, false);

    const openBlocked = (await rpc("openObsidianNote", {
      folderPath: folder,
      relativePath: "Private/diary.md",
      excludeDirs: ["Private"],
      mode: "file",
    })) as { ok: boolean };
    assert.equal(openBlocked.ok, false);
  } finally {
    await worker.deactivate();
    await rm(root, { recursive: true, force: true });
  }
});
