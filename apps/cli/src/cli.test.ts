import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  copyFile,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { capture, localDayFromIso, space, Store } from "@quiver/core";
import { NodeFsAdapter } from "@quiver/core/node";

const today = localDayFromIso(new Date().toISOString());

async function fixture(t: TestContext) {
  const tmp = await realpath(await mkdtemp(join(tmpdir(), "quiver-cli-")));
  t.after(() => rm(tmp, { recursive: true, force: true }));
  const cli = join(tmp, "quiver.cjs");
  await copyFile(new URL("../dist/quiver.cjs", import.meta.url), cli);
  const root = join(tmp, "测试 data");
  const dir = join(tmp, "repo");
  const sub = join(dir, "src");
  const deeper = join(sub, "child");
  const sibling = join(tmp, "repo-old");
  for (const path of [deeper, sibling]) await mkdir(path, { recursive: true });
  const store = new Store(new NodeFsAdapter(root), "desktop");
  await store.load();
  const a = space("Quiver CLI");
  const b = space("项目乙");
  a.codePrefix = "CLI";
  a.bindings = [
    { type: "orca-workspace", path: dir.replaceAll("\\", "/") },
    { type: "path", path: dir },
  ];
  b.bindings = [{ type: "path", path: sub }];
  const task = capture("复查任务", a.id);
  task.shortCode = "CLI-1";
  task.notes = "第一行\n<!--保持-->";
  task.dueAt = today;
  task.links = [
    { type: "obsidian-note", rawLine: "HIDDEN_TEXT", rootPath: "HIDDEN_PATH" },
  ];
  a.recentContext = {
    doneSummary: "完成了分析",
    blockers: "等待验收",
    nextStepTaskId: task.id,
    nextStepText: "备用",
    resources: [
      { id: "x", label: "note", kind: "note", target: "HIDDEN_PATH" },
    ],
  };
  const other = capture("HIDDEN_TITLE", b.id);
  other.shortCode = "CLI-1";
  const first = await store.create(a);
  const second = await store.create(b);
  for (const item of [task, other]) await store.create(item);
  const taskFile = join(root, "items", task.id + ".json");
  async function contents() {
    const entries = (await readdir(root, { recursive: true })).sort();
    return Promise.all(
      entries.map(async (p) => [
        p,
        p.endsWith(".json") ? await readFile(join(root, p), "utf8") : "",
      ]),
    );
  }
  function invoke(
    args: string[],
    pin?: string,
    cwd = dir,
    readOnly = false,
    input?: string,
  ) {
    const env: NodeJS.ProcessEnv = { ...process.env, QUIVER_ROOT: root };
    env.QUIVER_READ_ONLY = readOnly ? "1" : "0";
    delete env.QUIVER_PROJECT_ID;
    if (pin !== undefined) env.QUIVER_PROJECT_ID = pin;
    return new Promise<{ code: number; stdout: string; stderr: string }>(
      (resolve, reject) => {
        const child = execFile(
          process.execPath,
          [cli, ...args],
          { cwd, env, encoding: "utf8", timeout: 20000 },
          (err, stdout, stderr) => {
            if (err && typeof err.code !== "number") return reject(err);
            resolve({ code: Number(err?.code ?? 0), stdout, stderr });
          },
        );
        child.stdin!.end(input);
      },
    );
  }
  async function run(args: string[], code = 0, pin?: string, cwd?: string) {
    const r = await invoke([...args, "--json"], pin, cwd);
    assert.equal(r.code, code, r.stderr + r.stdout);
    assert.equal(r.stderr, "");
    const response = JSON.parse(r.stdout);
    assert.equal(response.ok, code === 0);
    assert.equal(response.schemaVersion, 1);
    assert.doesNotMatch(r.stdout, /HIDDEN_/);
    return response;
  }
  return {
    root,
    tmp,
    sub,
    deeper,
    sibling,
    store,
    a: first.record,
    b: second.record,
    task,
    taskFile,
    other,
    run,
    invoke,
    contents,
  };
}

test("built executable resolves the closest directory, exact name, ID and pin", async (t) => {
  const { run, invoke, contents, a, b, deeper, sibling } = await fixture(t);
  const before = await contents();
  assert.match((await run(["--version"])).data.version, /^\d+\.\d+\.\d+/);
  assert.match((await invoke(["--help"])).stdout, /progress/);
  assert.equal((await run(["project", "list"])).data.projects.length, 2);
  assert.equal((await run(["project", "current"])).data.project.id, a.id);
  assert.equal(
    (await run(["project", "current"], 0, undefined, deeper)).data.project.id,
    b.id,
  );
  assert.equal(
    (await run(["project", "current", "--project", b.name])).data.project.id,
    b.id,
  );
  assert.equal(
    (await run(["project", "list"], 0, a.id)).data.projects.length,
    1,
  );
  await run(["project", "current", "--cwd", sibling], 3);
  await run(["task", "list", "--project", b.id], 4, a.id);
  await run(["task", "list", "--cwd", deeper], 4, a.id);
  await run(["task", "list", "--inbox"], 4, a.id);
  assert.deepEqual(await contents(), before);
});

test("ambiguous name, binding and short code never choose an arbitrary match", async (t) => {
  const { run, contents, a, b, store, task } = await fixture(t);
  await store.update(store.baselineOf(b), {
    ...b,
    name: a.name,
    bindings: [a.bindings[1]],
  });
  const duplicate = capture("重号", a.id);
  duplicate.shortCode = task.shortCode;
  await store.create(duplicate);
  const before = await contents();
  assert.equal(
    (await run(["task", "add", "未授权"], 4)).error.code,
    "AMBIGUOUS",
  );
  await run(["resume", "--project", a.name], 4);
  await run(["task", "get", "cli-1", "--project", a.id], 4);
  assert.equal(
    (await run(["task", "get", task.id, "--project", a.id])).data.task.title,
    task.title,
  );
  assert.deepEqual(await contents(), before);
});

test("today, search, task details and resume filter scope, dates and private fields", async (t) => {
  const { store, task, run, contents, a } = await fixture(t);
  await store.create({ ...capture("已逾期", a.id), dueAt: "2001-01-01" });
  await store.create({ ...capture("以后", a.id), dueAt: "2099-12-31" });
  await store.create({
    ...capture("完成", a.id),
    dueAt: today,
    status: "done",
  });
  await store.create({
    ...capture("不应出现", a.id),
    deletedAt: new Date().toISOString(),
  });
  const before = await contents();
  const daily = (await run(["today"])).data;
  assert.equal(daily.date, today);
  assert.deepEqual(
    daily.tasks.map((v: { title: string }) => v.title),
    ["已逾期", task.title],
  );
  assert.equal((await run(["task", "list"])).data.tasks.length, 3);
  const match = (await run(["search", "第一行"])).data.tasks[0];
  assert.equal(match.id, task.id);
  assert.ok(!("notes" in match));
  const current = (await run(["resume"])).data;
  assert.equal(current.nextStep.task.id, task.id);
  assert.equal(current.blockers, "等待验收");
  assert.ok(!("notes" in (await run(["task", "get", "cli-1"])).data.task));
  const detail = (await run(["task", "get", "cli-1", "--include-notes"])).data;
  assert.equal(detail.task.notes, task.notes);
  assert.match(detail.etag, /^[a-f0-9]{64}$/);
  assert.deepEqual(await contents(), before);
});

test("create and preview obey project scope, inbox and schema validation", async (t) => {
  const { store, run, contents, a } = await fixture(t);
  const before = await contents();
  const add = [
    "task",
    "add",
    "新任务",
    "--due",
    today,
    "--notes",
    "注释",
    "--priority",
    "high",
  ];
  assert.equal((await run([...add, "--dry-run"])).data.dryRun, true);
  await run(["task", "add", "错误", "--due", "2026-02-30"], 2);
  await run(["task", "add", "错误", "--priority", "invalid"], 2);
  await run(["task", "add", "错误", "--inbx"], 2);
  await run(["task", "add", "错误", "--project", a.id, "--project", a.id], 2);
  await run(["task", "add", "错误", "--inbox", "--project", a.id], 2);
  await run(["task", "add", "错误", "--project", "unknown"], 3);
  await run(["task", "add", " "], 2);
  assert.deepEqual(await contents(), before);
  const { task: created, etag } = (await run(add)).data;
  assert.equal(created.shortCode, "CLI-2");
  assert.equal(created.workspaceId, a.id);
  assert.equal(created.priority, "high");
  assert.equal(created.dueAt, today);
  const data = await store.load();
  const read = data.items.find((i) => i.id === created.id)!;
  assert.equal(read.lastModifiedBy, "cli");
  assert.equal(read.notes, "注释");
  assert.equal(store.baselineOf(read).hash, etag);
  const inbox = (await run(["task", "add", "待归类", "--inbox"])).data.task;
  assert.equal(inbox.workspaceId, null);
  assert.equal(inbox.status, "inbox");
  await run(["task", "get", inbox.id], 3);
});

test("parallel CLI creates allocate different codes and competing progress appends cannot overwrite", async (t) => {
  const { invoke, run, contents, store, task } = await fixture(t);
  const adds = await Promise.all(
    ["A", "B", "C"].map((name) => run(["task", "add", name])),
  );
  assert.deepEqual(adds.map((r) => r.data.task.shortCode).sort(), [
    "CLI-2",
    "CLI-3",
    "CLI-4",
  ]);
  const { etag } = (await run(["task", "get", task.id])).data;
  const append = ["progress", "CLI-1", "--if-match", etag, "--message"];
  const before = await contents();
  await run(["progress", "CLI-1", "--message", "无基线"], 2);
  await run([...append, "预览", "--dry-run"]);
  assert.deepEqual(await contents(), before);
  const attempts = await Promise.all(
    ["进展甲", "进展乙"].map((m) => invoke([...append, m, "--json"])),
  );
  assert.deepEqual(attempts.map((r) => r.code).sort(), [0, 5]);
  const win = JSON.parse(attempts.find((r) => r.code === 0)!.stdout);
  const read = (await store.load()).items.find((i) => i.id === task.id)!;
  assert.equal(read.status, task.status);
  assert.equal(read.revision, task.revision + 1);
  assert.deepEqual(read.links, task.links);
  assert.ok(read.notes.startsWith(task.notes + "\n"));
  assert.equal(read.notes.match(/进展[甲乙]/g)?.length, 1);
  assert.equal(store.baselineOf(read).hash, win.data.etag);
  await run([...append, "过期"], 5);
});

test("a same-revision edit, archived project or completed task blocks progress", async (t) => {
  const { taskFile, run, contents, store, task, a } = await fixture(t);
  const { etag } = (await run(["task", "get", task.id])).data;
  await writeFile(taskFile, JSON.stringify({ ...task, notes: "另一端编辑" }));
  const before = await contents();
  const args = ["progress", task.id, "--message", "修改", "--if-match"];
  await run([...args, etag], 5);
  assert.deepEqual(await contents(), before);
  await writeFile(taskFile, JSON.stringify({ ...task, status: "done" }));
  const done = await run(["task", "get", task.id]);
  await run([...args, done.data.etag], 5);
  assert.equal((await run(["resume"])).data.nextStep.kind, "completed");
  await store.update(store.baselineOf(a), {
    ...a,
    archivedAt: new Date().toISOString(),
  });
  await run(["task", "add", "归档后"], 4);
  await run(["project", "current", "--project", a.id], 3);
});

test("CLI reads do not reconcile conflicts or initialize an absent store", async (t) => {
  const { run, taskFile, contents, tmp, task, root, a } = await fixture(t);
  const missing = join(tmp, "missing");
  await run(["today", "--root", missing], 6);
  await run(["task", "add", "禁止初始化", "--root", missing], 6);
  assert.ok(!(await readdir(tmp)).includes("missing"));
  const conflict = taskFile.replace(".json", ".sync-conflict-xyz.json");
  await writeFile(conflict, JSON.stringify({ ...task, tags: ["conflict"] }));
  const before = await contents();
  assert.match((await run(["today"])).warning, /冲突/);
  const detail = await run(["task", "get", task.id]);
  await run(
    [
      "progress",
      task.id,
      "--message",
      "禁止写入",
      "--if-match",
      detail.data.etag,
    ],
    5,
  );
  assert.deepEqual(await contents(), before);
  await writeFile(
    join(root, "workspaces", a.id + ".sync-conflict-xyz.json"),
    JSON.stringify(a),
  );
  const attached = await contents();
  await run(["task", "add", "禁止写入"], 5);
  assert.deepEqual(await contents(), attached);
  await writeFile(taskFile, "HIDDEN_MALFORMED_INPUT");
  const broken = await contents();
  await run(["today"], 6);
  assert.deepEqual(await contents(), broken);
});

test("a script can pin a project and preview changes in a read-only session", async (t) => {
  const { a, contents, invoke, task } = await fixture(t);
  const before = await contents();
  const readOnly = (...args: string[]) =>
    invoke([...args, "--json"], a.id, undefined, true);
  const read = await readOnly("task", "get", task.id);
  assert.equal(read.code, 0);
  const etag = JSON.parse(read.stdout).data.etag;
  const progress = [
    "progress",
    task.id,
    "--message",
    "请求",
    "--if-match",
    etag,
  ];
  for (const args of [["task", "add", "请求"], progress]) {
    const blocked = await readOnly(...args);
    assert.equal(blocked.code, 4);
    assert.equal(JSON.parse(blocked.stdout).error.code, "SCOPE");
    const preview = await readOnly(...args, "--dry-run");
    assert.equal(JSON.parse(preview.stdout).data.dryRun, true);
  }
  assert.deepEqual(await contents(), before);
});

test("--root takes precedence over the environment and leaves absent shard folders alone", async (t) => {
  const { run, tmp, root } = await fixture(t);
  const alternate = join(tmp, "备用目录");
  await mkdir(alternate);
  await writeFile(
    join(alternate, "meta.json"),
    await readFile(join(root, "meta.json")),
  );
  assert.deepEqual(
    (await run(["--root", alternate, "project", "list"])).data.projects,
    [],
  );
  await run([
    "--root",
    alternate,
    "task",
    "add",
    "预览",
    "--inbox",
    "--dry-run",
  ]);
  assert.deepEqual(await readdir(alternate), ["meta.json"]);
  await run(["--root", "relative", "project", "list"], 2);
});

test("project operations and exact lookups ignore unrelated conflicts and damaged records", async (t) => {
  const { a, b, root, task, other, run, contents } = await fixture(t);
  const path = join(root, "items", other.id + ".json");
  await writeFile(
    path.replace(".json", ".sync-conflict-test.json"),
    JSON.stringify(other),
  );
  assert.equal((await run(["today"], 0, a.id)).warning, undefined);
  await writeFile(path, "{");
  await writeFile(join(root, "workspaces", b.id + ".json"), "{");
  const before = await contents();
  for (const cmd of [
    ["project", "current"],
    ["project", "list"],
    ["task", "get", task.id],
    ["resume"],
  ]) {
    assert.equal((await run(cmd, 0, a.id)).warning, undefined);
  }
  const partial = await run(["task", "list"], 0, a.id);
  assert.match(partial.warning, /不完整/);
  assert.deepEqual(
    partial.data.tasks.map((v: { id: string }) => v.id),
    [task.id],
  );
  assert.deepEqual(await contents(), before);
});

test("private stdin supports JSON creation and plain progress without echo", async (t) => {
  const { invoke, store, contents } = await fixture(t);
  const pipe = async (args: string[], input: string, code = 0) => {
    const r = await invoke(
      [...args, "--json"],
      undefined,
      undefined,
      false,
      input,
    );
    assert.equal(r.code, code, r.stdout + r.stderr);
    assert.doesNotMatch(r.stdout + r.stderr, /HIDDEN_/);
    return JSON.parse(r.stdout);
  };
  const add = ["task", "add", "--stdin-json"];
  const body = JSON.stringify({
    title: "HIDDEN_TITLE_甲",
    notes: "HIDDEN_BODY",
  });
  const before = await contents();
  await pipe([...add, "--dry-run"], body);
  await pipe(
    add,
    JSON.stringify({ title: "HIDDEN_TITLE", workspaceId: "other" }),
    2,
  );
  await pipe(add, "{", 2);
  await pipe(add, "", 2);
  await pipe(["task", "add", "--stdin"], "x".repeat(65537), 2);
  assert.deepEqual(await contents(), before);
  const created = (await pipe(add, body)).data;
  const args = [
    "progress",
    created.task.id,
    "--if-match",
    created.etag,
    "--stdin",
  ];
  await pipe([...args, "--dry-run"], "HIDDEN_CHANGE");
  await pipe(args, "HIDDEN_CHANGE");
  const task = (await store.load()).items.find(
    (t) => t.id === created.task.id,
  )!;
  assert.equal(task.title, "HIDDEN_TITLE_甲");
  assert.match(task.notes, /HIDDEN_BODY.*HIDDEN_CHANGE/s);
});

test("a request ID survives concurrent retries, edits and logical deletion", async (t) => {
  const { a, b, store, run, invoke, contents } = await fixture(t);
  const args = ["task", "add", "一次提交", "--request-id", "ci.42"];
  const responses = await Promise.all([run(args), run(args), run(args)]);
  const id = responses[0].data.task.id;
  assert.ok(responses.every((r) => r.data.task.id === id));
  assert.equal(responses.filter((r) => !r.data.replayed).length, 1);
  const before = await contents();
  await run(["task", "add", "内容不同", "--request-id", "ci.42"], 5);
  await run([...args, "--priority", "urgent"], 5);
  await run(["task", "add", "新建", "--request-id", "bad id"], 2);
  assert.deepEqual(await contents(), before);
  const retry = await invoke([...args, "--project", b.id, "--json"]);
  assert.equal(retry.code, 0);
  assert.notEqual(JSON.parse(retry.stdout).data.task.id, id);
  const item = (await store.load()).items.find((t) => t.id === id)!;
  const saved = (
    await store.update(store.baselineOf(item), { ...item, title: "已修改" })
  ).record;
  assert.equal((await run(args, 0, a.id)).data.task.title, "已修改");
  await store.update(store.baselineOf(saved), {
    ...saved,
    deletedAt: new Date().toISOString(),
  });
  const after = await contents();
  await run(args, 5);
  assert.deepEqual(await contents(), after);
});

test("missing stored revision blocks both preview and actual append", async (t) => {
  const { taskFile, task, run, contents } = await fixture(t);
  const { revision, ...legacy } = task;
  await writeFile(taskFile, JSON.stringify(legacy));
  const before = await contents();
  const detail = await run(["task", "get", task.id]);
  assert.match(detail.warning, /修订号/);
  const args = [
    "progress",
    task.id,
    "--message",
    "追加",
    "--if-match",
    detail.data.etag,
  ];
  for (const flags of [[], ["--dry-run"]]) {
    const failure = await run([...args, ...flags], 6);
    assert.match(failure.error.message, /修订号/);
  }
  assert.deepEqual(await contents(), before);
});
