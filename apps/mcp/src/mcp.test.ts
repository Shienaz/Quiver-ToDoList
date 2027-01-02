import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import {
  mkdtemp,
  realpath,
  mkdir,
  readFile,
  writeFile,
  readdir,
  rm,
  copyFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  CallToolResultSchema,
  ElicitRequestSchema,
  type ElicitResult,
} from "@modelcontextprotocol/sdk/types.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { capture, localDayFromIso, space, Store } from "@quiver/core";
import { NodeFsAdapter, withFileLock } from "@quiver/core/node";
import { setTimeout as sleep } from "node:timers/promises";

const exec = promisify(execFile);
async function fixture(t: TestContext) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "quiver-mcp-")));
  const root = join(home, "测试 data"),
    nested = join(home, "repo", "sub");
  await mkdir(nested, { recursive: true });
  const bin = join(home, "quiver-mcp.cjs");
  await copyFile(new URL("../dist/quiver-mcp.cjs", import.meta.url), bin);
  const store = new Store(new NodeFsAdapter(root), "fixture");
  await store.load();
  const a = space("已授权"),
    b = space("其他项目");
  a.codePrefix = "QA";
  a.bindings = [{ type: "path", path: join(home, "repo") }];
  b.bindings = [{ type: "path", path: nested }];
  const task = capture("任务甲", a.id),
    other = capture("其他项目私密", b.id),
    inbox = capture("收集箱私密");
  task.notes = "备注私密";
  task.shortCode = "QA-1";
  task.dueAt = localDayFromIso(new Date().toISOString());
  task.links = [{ type: "obsidian-note", rootPath: root, rawLine: "原文私密" }];
  a.recentContext = {
    doneSummary: "已立项",
    blockers: "",
    nextStepTaskId: task.id,
    nextStepText: "回退",
    resources: [{ id: "r", label: "资源私密", target: root, kind: "note" }],
  };
  await store.create(a);
  await store.create(b);
  for (const item of [task, other, inbox]) await store.create(item);
  const env = {
    USERPROFILE: home,
    HOME: home,
    QUIVER_PROJECT_ID: b.id,
    QUIVER_READ_ONLY: "0",
    QUIVER_ROOT: nested,
    QUIVER_LOCK_TIMEOUT_MS: "12000",
  };
  const host = async (...args: string[]) =>
    (
      await exec(process.execPath, [bin, ...args], {
        cwd: nested,
        env: { ...process.env, ...env },
        encoding: "utf8",
        timeout: 16000,
      })
    ).stdout.trim();
  const grant = async (...flags: string[]) =>
    JSON.parse(await host("grant", "--root", root, "--project", a.id, ...flags))
      .grant as string;
  const clients: Client[] = [];
  t.after(async () => {
    await Promise.all(clients.map((client) => client.close()));
    await rm(home, { recursive: true, force: true, maxRetries: 4 });
  });
  async function connect(
    id: string,
    decide?: (message: string) => Promise<ElicitResult>,
  ) {
    const client = new Client(
      { name: "quiver-test", version: "1.0.0" },
      decide ? { capabilities: { elicitation: { form: {} } } } : {},
    );
    if (decide)
      client.setRequestHandler(ElicitRequestSchema, ({ params }) =>
        decide(params.message),
      );
    clients.push(client);
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [bin, "serve", "--grant", id],
      env,
      cwd: nested,
      stderr: "pipe",
    });
    await client.connect(transport);
    async function call(
      name: string,
      args: Record<string, unknown> = {},
      error?: string,
    ) {
      const response = await client.callTool({
        name: "quiver_" + name,
        arguments: args,
      });
      const serialized = JSON.stringify(response);
      assert(Buffer.byteLength(serialized) <= 48 * 1024);
      assert.doesNotMatch(serialized, /私密|quiver-mcp-/);
      assert.equal(!!response.isError, !!error, serialized.slice(0, 250));
      const data = JSON.parse((response.content as { text: string }[])[0].text);
      assert.deepEqual(response.structuredContent, data);
      if (error) assert.equal(data.error, error);
      else assert.equal(data.project.id, a.id);
      return data;
    }
    return {
      client,
      call,
      tools: async () => (await client.listTools()).tools.map((t) => t.name),
    };
  }
  const item = (id: string) => join(root, "items", id + ".json");
  const read = async (id: string) =>
    JSON.parse(await readFile(item(id), "utf8"));
  return {
    grant,
    host,
    connect,
    root,
    home,
    store,
    a,
    b,
    task,
    other,
    inbox,
    item,
    read,
  };
}
const create = {
  title: "新建任务",
  notes: "正文私密",
  requestId: "private-id-1",
};

const reviewName = "review_action";
test("回收站预览、表单确认、重试保护和回收站恢复凭据", async (t) => {
  const f = await fixture(t);
  const id = await f.grant("--allow-review");
  let prompts = 0;
  const { call } = await f.connect(id, async (message) => {
    prompts++;
    assert.match(message, /移入回收站/);
    assert(message.includes(f.task.id) && message.includes(f.a.id));
    assert.doesNotMatch(message, /私密/);
    return { action: "accept", content: { confirm: true } };
  });
  const requestId = "single.trash";
  const input = {
    phase: "preview",
    action: "trash",
    requestId,
    taskIds: [f.task.id],
  };
  const preview = await call(reviewName, input);
  assert.equal((await call(reviewName, input)).previewId, preview.previewId);
  assert.equal(prompts, 0);
  assert.equal((await f.read(f.task.id)).deletedAt, null);
  const submit = { phase: "submit", requestId, previewId: preview.previewId };
  await call(reviewName, { ...submit, confirm: true }, "USAGE");
  await call(reviewName, { ...submit, taskIds: [f.other.id] }, "USAGE");
  assert.deepEqual((await call(reviewName, submit)).applied, [f.task.id]);
  await call(reviewName, submit, "CONFLICT");
  const saved = await f.read(f.task.id);
  assert(saved.deletedAt && saved.revision === 2);
  assert.equal((await f.read(f.other.id)).revision, 1);
  assert.equal(prompts, 1);
  const log = await f.host("audit", "--grant", id);
  assert(
    log.includes('"result":"confirmed"') && log.includes('"action":"trash"'),
  );
  assert(!log.includes(requestId) && !log.includes(f.task.title));
});

test("没有单独授权或表单、取消、拒绝、空确认时均不执行", async (t) => {
  const f = await fixture(t);
  const id = await f.grant("--allow-review");
  const input = {
    phase: "preview",
    action: "trash",
    requestId: "cancel",
    taskIds: [f.task.id],
  };
  const limited = await f.connect(
    await f.grant("--allow-progress", "--allow-create"),
  );
  await limited.call(reviewName, input, "DENIED");
  const noForm = await f.connect(id);
  for (const action of ["send", "publish", "schedule", "exec"])
    await noForm.call(reviewName, { ...input, action }, "USAGE");
  for (const other of [f.other, f.inbox])
    await noForm.call(
      reviewName,
      { ...input, taskIds: [other.id] },
      "NOT_FOUND",
    );
  const { previewId } = await noForm.call(reviewName, input);
  const submit = { phase: "submit", requestId: input.requestId, previewId };
  await noForm.call(reviewName, submit, "CONFIRMATION_REQUIRED");
  let prompts = 0;
  const { call } = await f.connect(id, async () => {
    prompts++;
    if (prompts === 1) return { action: "decline" };
    if (prompts === 2) return { action: "cancel" };
    return { action: "accept", content: { confirm: false } };
  });
  const candidate = await call(reviewName, input);
  await call(reviewName, {
    ...submit,
    previewId: candidate.previewId,
    phase: "cancel",
  });
  await call(
    reviewName,
    { ...submit, previewId: candidate.previewId },
    "CONFLICT",
  );
  for (const requestId of ["denied", "dismissed", "false"]) {
    const { previewId } = await call(reviewName, { ...input, requestId });
    await call(
      reviewName,
      { phase: "submit", previewId, requestId },
      "CANCELLED",
    );
  }
  assert.equal(prompts, 3);
  assert.equal((await f.read(f.task.id)).revision, 1);
});

test("批量优先级按预览版本复核，跨连接同一请求仅执行一次", async (t) => {
  const f = await fixture(t);
  const second = capture("任务乙", f.a.id);
  await f.store.create(second);
  const id = await f.grant("--allow-review");
  let prompts = 0;
  const yes = async (): Promise<ElicitResult> => {
    prompts++;
    return { action: "accept", content: { confirm: true } };
  };
  const a = await f.connect(id, yes),
    b = await f.connect(id, yes);
  const input = {
    phase: "preview",
    action: "set_priority",
    requestId: "batch",
    priority: "high",
    taskIds: [f.task.id, second.id],
  };
  const submit = { phase: "submit", requestId: "batch" };
  const original = await a.call(reviewName, input);
  await b.call(
    reviewName,
    { ...submit, previewId: original.previewId },
    "CONFLICT",
  );
  await writeFile(
    f.item(second.id),
    JSON.stringify({ ...second, title: "编辑过" }),
  );
  await a.call(
    reviewName,
    { ...submit, previewId: original.previewId },
    "CONFLICT",
  );
  assert.equal((await f.read(f.task.id)).revision, 1);
  const next = { ...input, requestId: "batch.2" };
  const x = await a.call(reviewName, next),
    y = await b.call(reviewName, next);
  const sent = { ...submit, requestId: next.requestId };
  assert.deepEqual(
    (await a.call(reviewName, { ...sent, previewId: x.previewId })).applied,
    input.taskIds,
  );
  await b.call(reviewName, { ...sent, previewId: y.previewId }, "CONFLICT");
  for (const taskId of input.taskIds)
    assert.equal((await f.read(taskId)).priority, "high");
  assert.equal(prompts, 2);
});

test("确认期间撤销授权或断开连接，迟到的同意无效", async (t) => {
  const f = await fixture(t);
  function latch() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  }
  for (const requestId of ["revoke", "disconnect"]) {
    const id = await f.grant("--allow-review");
    const seen = latch(),
      release = latch();
    const { client, call } = await f.connect(id, async () => {
      seen.resolve();
      await release.promise;
      return { action: "accept", content: { confirm: true } };
    });
    const { previewId } = await call(reviewName, {
      phase: "preview",
      action: "trash",
      taskIds: [f.task.id],
      requestId,
    });
    const wait = client
      .callTool({
        name: "quiver_review_action",
        arguments: { phase: "submit", requestId, previewId },
      })
      .catch(() => null);
    await seen.promise;
    if (requestId === "revoke") await f.host("revoke", "--grant", id);
    else await client.close();
    release.resolve();
    const reply = await wait;
    if (requestId === "revoke") assert.equal(reply?.isError, true);
    assert.equal((await f.read(f.task.id)).revision, 1);
  }
});

test("敏感字段分别授权，备注仅按完整 ID 读取，资源只给标签和类型", async (t) => {
  const f = await fixture(t);
  const id = await f.grant("--allow-notes");
  const notes = await f.connect(id);
  await notes.call("search", { query: f.task.id });
  await notes.call("search", { query: "QA-1", includeNotes: true }, "USAGE");
  await notes.call(
    "search",
    { query: f.other.id, includeNotes: true },
    "NOT_FOUND",
  );
  await notes.call("project_context", { includeResources: true }, "DENIED");
  const found = await notes.client.callTool({
    name: "quiver_search",
    arguments: { query: f.task.id, includeNotes: true },
  });
  const data = JSON.parse((found.content as { text: string }[])[0].text);
  assert.equal(data.tasks.length, 1);
  assert.equal(data.tasks[0].notes, f.task.notes);
  assert.doesNotMatch(JSON.stringify(found), /资源私密|原文私密|quiver-mcp-/);
  const refs = await f.connect(await f.grant("--allow-resources"));
  await refs.call("project_context");
  await refs.call("search", { query: f.task.id, includeNotes: true }, "DENIED");
  const info = await refs.client.callTool({
    name: "quiver_project_context",
    arguments: { includeResources: true },
  });
  assert.deepEqual(
    CallToolResultSchema.parse(info).structuredContent?.resources,
    [{ kind: "note", label: "资源私密" }],
  );
  assert.doesNotMatch(JSON.stringify(info), /备注私密|原文私密|quiver-mcp-/);
  assert.doesNotMatch(await f.host("audit", "--grant", id), /私密|quiver-mcp-/);
});

test("stdio 只读授权绑定项目，拒绝跨项目、嵌套目录、收集箱及额外字段", async (t) => {
  const f = await fixture(t);
  const id = await f.grant();
  const { tools, call } = await f.connect(id);
  assert.deepEqual((await tools()).sort(), [
    "quiver_project_context",
    "quiver_resume",
    "quiver_search",
    "quiver_today",
  ]);
  assert.deepEqual((await call("project_context")).permissions, {
    create: false,
    progress: false,
    review: false,
    notes: false,
    resources: false,
  });
  await call("project_context", { includeResources: true }, "DENIED");
  await call("search", { includeNotes: true, query: f.task.id }, "DENIED");
  assert.equal((await call("resume")).nextStep.task.id, f.task.id);
  assert.equal((await call("today")).tasks.length, 1);
  assert.equal((await call("search", { query: "私密" })).tasks.length, 0);
  const rows = (await call("search")).tasks;
  assert.equal(rows.length, 1);
  assert(!("notes" in rows[0]) && !("etag" in rows[0]));
  for (const extra of [
    { project: f.b.id },
    { cwd: f.root },
    { root: f.root },
    { inbox: true },
    { includeNotes: true },
    { limit: 26 },
    { offset: -1 },
  ]) {
    await call("search", extra, "USAGE");
  }
  await call("create_task", create, "DENIED");
  await call("update_progress", {}, "DENIED");
  await call("delete_task", {}, "DENIED");
  assert.equal((await readdir(join(f.root, "items"))).length, 3);
  await assert.rejects(f.host("grant", "--root", f.root, "--project", "inbox"));
  await assert.rejects(f.host("serve", "--grant", id, "--allow-create"));
});

test("创建授权独立生效，预览、并发重放、内容冲突和撤销后重连", async (t) => {
  const f = await fixture(t);
  const id = await f.grant("--allow-create");
  const a = await f.connect(id),
    b = await f.connect(await f.grant("--allow-create"));
  assert.equal((await a.tools()).length, 5);
  assert((await a.call("create_task", { ...create, dryRun: true })).dryRun);
  assert.equal(
    (await a.call("search", { query: create.title })).tasks.length,
    0,
  );
  const calls = await Promise.all([
    a.call("create_task", create),
    b.call("create_task", create),
  ]);
  assert.equal(calls[0].task.id, calls[1].task.id);
  assert.equal(calls.filter((x) => x.replayed).length, 1);
  assert.equal((await f.read(calls[0].task.id)).workspaceId, f.a.id);
  await a.call("create_task", { ...create, title: "冲突" }, "CONFLICT");
  await a.call("update_progress", {}, "DENIED");
  await f.host("revoke", "--grant", id);
  assert.deepEqual(await a.tools(), []);
  await a.call("resume", {}, "DENIED");
  await a.call("create_task", create, "DENIED");
  await assert.rejects(f.connect(id));
  assert.equal(
    (await b.call("search", { query: create.title })).tasks.length,
    1,
  );
});

test("仅追加进度，要求有效版本，预览与拒绝写入不修改数据", async (t) => {
  const f = await fixture(t);
  const id = await f.grant("--allow-progress");
  const { call } = await f.connect(id);
  const task = (await call("search", { query: "QA-1" })).tasks[0];
  assert.match(task.etag, /^[a-f0-9]{64}$/);
  const input = { taskId: task.id, ifMatch: task.etag, message: "进度私密" };
  await call("create_task", create, "DENIED");
  for (const other of [f.other, f.inbox])
    await call("update_progress", { ...input, taskId: other.id }, "NOT_FOUND");
  await call("update_progress", { ...input, ifMatch: "" }, "USAGE");
  await call("update_progress", { ...input, dryRun: true });
  assert.equal((await f.read(task.id)).revision, 1);
  const r = await call("update_progress", input);
  assert.equal(r.task.revision, 2);
  await call("update_progress", input, "CONFLICT");
  const saved = await f.read(task.id);
  assert.equal(saved.revision, 2);
  assert(
    saved.notes.startsWith("备注私密\n") && saved.notes.endsWith(input.message),
  );
  const lines = (await f.host("audit", "--grant", id))
    .split("\n")
    .map((x) => JSON.parse(x));
  assert(
    lines.some(
      (x) =>
        x.taskId === task.id &&
        x.before === 1 &&
        x.after === 2 &&
        x.result === "ok",
    ),
  );
  assert(lines.some((x) => x.result === "CONFLICT"));
  assert.doesNotMatch(
    JSON.stringify(lines),
    /私密|新建任务|private-id|quiver-mcp-|QA-1/,
  );
});

test("分页与字节上限，审计按保留期清理并可手动清空", async (t) => {
  const f = await fixture(t);
  const id = await f.grant("--retention-days", "2", "--allow-create");
  const dir = join(f.home, ".quiver", "mcp", id);
  await writeFile(join(dir, "2000-01-01.jsonl"), "expired\n");
  for (let i = 0; i < 26; i++) {
    const row = capture("大文本" + "\x01".repeat(5000) + i, f.a.id);
    row.shortCode = "QA-" + (i + 2);
    await f.store.create(row);
  }
  const { call } = await f.connect(id);
  let offset: number | null = 0;
  const ids = new Set();
  while (offset !== null) {
    const page = await call("search", { query: "大文本", offset, limit: 25 });
    for (const t of page.tasks) {
      assert(!ids.has(t.id));
      ids.add(t.id);
    }
    assert(page.nextOffset === null || page.nextOffset > offset);
    offset = page.nextOffset;
  }
  assert.equal(ids.size, 26);
  await call("create_task", create);
  const log = await f.host("audit", "--grant", id);
  assert.doesNotMatch(log, /expired|private-id|新建任务|私密|大文本/);
  assert.match(log, /"requestHash":"[a-f0-9]{64}"/);
  await f.host("audit", "--grant", id, "--clear");
  assert.equal(await f.host("audit", "--grant", id), "");
});

test("取消等待数据锁的写入后，不会在锁释放时继续提交", async (t) => {
  const f = await fixture(t);
  const { client, call } = await f.connect(await f.grant("--allow-progress"));
  const task = (await call("resume")).nextStep.task;
  await withFileLock(f.item(task.id), 5000, 10000, async () => {
    const pending = client.callTool(
      {
        name: "quiver_update_progress",
        arguments: { taskId: task.id, ifMatch: task.etag, message: "取消" },
      },
      undefined,
      { timeout: 300 },
    );
    await assert.rejects(pending);
    await sleep(100);
  });
  await call("project_context");
  assert.equal((await f.read(task.id)).revision, 1);
});

test("会话不能换绑项目，归档后不得继续访问，危险动作不开放", async (t) => {
  const f = await fixture(t);
  const id = await f.grant("--allow-create", "--allow-progress");
  const { call, tools } = await f.connect(id);
  assert.equal((await tools()).length, 6);
  for (const name of [
    "delete",
    "batch",
    "publish",
    "send",
    "run_command",
    "write",
    "revoke",
    "grant",
  ]) {
    await call(name, { confirmed: true }, "DENIED");
  }
  await call("create_task", { ...create, workspaceId: f.b.id }, "USAGE");
  await call("create_task", { ...create, requestId: "" }, "USAGE");
  const file = join(f.home, ".quiver", "mcp", id, "grant.json");
  const p = JSON.parse(await readFile(file, "utf8"));
  await writeFile(file, JSON.stringify({ ...p, projectId: f.b.id }));
  await call("resume", {}, "DENIED");
  const other = await f.connect(await f.grant("--allow-create"));
  const original = (await f.store.load()).workspaces.find(
    (w) => w.id === f.a.id,
  )!;
  await f.store.update(f.store.baselineOf(original), {
    ...original,
    archivedAt: new Date().toISOString(),
  });
  await other.call("search", {}, "SCOPE");
  await other.call("create_task", create, "SCOPE");
  assert.equal((await readdir(join(f.root, "items"))).length, 3);
});

test("旧记录可查但不签发写入凭据，冲突副本阻止更新", async (t) => {
  const f = await fixture(t);
  const { call } = await f.connect(await f.grant("--allow-progress"));
  const task = (await call("resume")).nextStep.task;
  const input = { taskId: task.id, ifMatch: task.etag, message: "追加" };
  const file = f.item(task.id),
    original = await readFile(file, "utf8");
  const old = JSON.parse(original);
  delete old.revision;
  await writeFile(file, JSON.stringify(old));
  const found = await call("search");
  assert.equal(found.tasks[0].etag, undefined);
  assert(found.warning);
  await call("update_progress", { ...input, dryRun: true }, "STORAGE");
  await call("update_progress", input, "STORAGE");
  assert.equal((await f.read(task.id)).revision, undefined);
  await writeFile(file, original);
  await writeFile(f.item(task.id + ".sync-conflict-test"), original);
  await call("update_progress", input, "CONFLICT");
  assert.equal(await readFile(file, "utf8"), original);
});

test("工具服务端超时后释放锁也不能产生延迟写入", async (t) => {
  const f = await fixture(t);
  const { call } = await f.connect(await f.grant("--allow-progress"));
  const task = (await call("resume")).nextStep.task;
  await withFileLock(f.item(task.id), 5000, 20000, async () => {
    await call(
      "update_progress",
      { taskId: task.id, ifMatch: task.etag, message: "超时" },
      "TIMEOUT",
    );
  });
  await call("project_context");
  assert.equal((await f.read(task.id)).revision, 1);
});
