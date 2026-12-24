import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeFsAdapter } from "../packages/core/node.ts";
import {
  Store,
  capture,
  deliverReminders,
  snooze,
  space,
  sha256Hex,
} from "../packages/core/index.ts";

const binName = process.platform === "win32" ? "quiver.exe" : "quiver";
const rustBin = join(
  process.cwd(),
  "apps",
  "desktop",
  "src-tauri",
  "target",
  "debug",
  binName,
);

if (!existsSync(rustBin)) {
  throw new Error(
    `Rust binary not found at ${rustBin}. Build it first with: cargo build --manifest-path apps/desktop/src-tauri/Cargo.toml --locked`,
  );
}

function runRust(req, envExtra = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(rustBin, ["--quiver-storage-cli"], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, ...envExtra },
    });
    let out = "",
      err = "";
    child.stdout.on("data", (d) => (out += d.toString("utf8")));
    child.stderr.on("data", (d) => (err += d.toString("utf8")));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0)
        return reject(new Error(`Rust CLI exited ${code}: ${err}`));
      try {
        resolve(JSON.parse(out.trim()));
      } catch (e) {
        reject(new Error(`Invalid Rust JSON (${out}): ${e}`));
      }
    });
    child.stdin.end(JSON.stringify(req));
  });
}

function toggleDriveCase(p) {
  if (process.platform !== "win32" || !/^[A-Za-z]:/.test(p)) return p;
  const first = p[0];
  const toggled =
    first === first.toUpperCase() ? first.toLowerCase() : first.toUpperCase();
  return toggled + p.slice(1);
}

const root = await mkdtemp(join(tmpdir(), "quiver-xproc-"));
const rustRoot = toggleDriveCase(root);
const nodeFs = new NodeFsAdapter(root, {
  lockTimeoutMs: 4000,
  staleLockMs: 250,
});

try {
  const seed = capture("跨进程任务 · 中文校验");
  const relPath = `items/${seed.id}.json`;
  const seedText = JSON.stringify(seed);

  // 1. Create via Rust, verify SHA-256 parity with Node/core
  const created = await runRust({
    root: rustRoot,
    op: "conditionalWrite",
    path: relPath,
    value: seedText,
    expect: { mode: "create" },
  });
  assert.equal(created.ok, true);
  assert.equal(created.hash, sha256Hex(seedText));

  let current = seed;
  let currentHash = created.hash;

  // 2. 12 rounds of true simultaneous Node vs Rust conditionalWrite race
  // Stagger Node slightly on even rounds to compensate for Rust process spawn time so both sides win races.
  let nodeWins = 0;
  let rustWins = 0;
  for (let round = 1; round <= 12; round++) {
    const baseRev = current.revision;
    const baseHash = currentHash;

    const nodeNext = {
      ...current,
      revision: baseRev + 1,
      notes: `node-round-${round}`,
      updatedAt: new Date().toISOString(),
      lastModifiedBy: "orca",
    };
    const rustNext = {
      ...current,
      revision: baseRev + 1,
      dueAt: `2027-01-${String(round).padStart(2, "0")}`,
      updatedAt: new Date().toISOString(),
      lastModifiedBy: "desktop",
    };
    const expect = {
      mode: "update",
      revision: baseRev,
      hash: baseHash,
      baseDeletedAt: null,
    };

    const nodeDelay = round % 2 === 0 ? 180 : 0;
    const [nodeRes, rustRes] = await Promise.all([
      (async () => {
        if (nodeDelay) await new Promise((r) => setTimeout(r, nodeDelay));
        return nodeFs.conditionalWrite(
          relPath,
          JSON.stringify(nodeNext),
          expect,
        );
      })(),
      runRust({
        root: rustRoot,
        op: "conditionalWrite",
        path: relPath,
        value: JSON.stringify(rustNext),
        expect,
      }),
    ]);

    const okCount = Number(nodeRes.ok) + Number(rustRes.ok);
    assert.equal(
      okCount,
      1,
      `Round ${round}: expected exactly 1 winner, got node=${JSON.stringify(nodeRes)} rust=${JSON.stringify(rustRes)}`,
    );

    const winner = nodeRes.ok ? "node" : "rust";
    const loserRes = nodeRes.ok ? rustRes : nodeRes;
    const winnerRes = nodeRes.ok ? nodeRes : rustRes;
    if (winner === "node") nodeWins++;
    else rustWins++;

    assert.equal(loserRes.ok, false);
    assert.equal(loserRes.reason, "conflict");
    assert.equal(loserRes.currentRevision, baseRev + 1);
    assert.equal(loserRes.currentHash, winnerRes.hash);

    // Loser replays its change onto the winner's version -> baseRev + 2
    const winnerRecord = JSON.parse(loserRes.currentText);
    const mergedRecord =
      winner === "node"
        ? {
            ...winnerRecord,
            revision: winnerRecord.revision + 1,
            dueAt: rustNext.dueAt,
            updatedAt: new Date().toISOString(),
            lastModifiedBy: "desktop",
          }
        : {
            ...winnerRecord,
            revision: winnerRecord.revision + 1,
            notes: nodeNext.notes,
            updatedAt: new Date().toISOString(),
            lastModifiedBy: "orca",
          };
    const mergeExpect = {
      mode: "update",
      revision: winnerRecord.revision,
      hash: loserRes.currentHash,
      baseDeletedAt: null,
    };
    const mergeRes =
      winner === "node"
        ? await runRust({
            root: rustRoot,
            op: "conditionalWrite",
            path: relPath,
            value: JSON.stringify(mergedRecord),
            expect: mergeExpect,
          })
        : await nodeFs.conditionalWrite(
            relPath,
            JSON.stringify(mergedRecord),
            mergeExpect,
          );
    assert.equal(mergeRes.ok, true);
    assert.equal(mergedRecord.notes, `node-round-${round}`);
    assert.equal(
      mergedRecord.dueAt,
      `2027-01-${String(round).padStart(2, "0")}`,
    );

    current = mergedRecord;
    currentHash = mergeRes.hash;
  }

  assert.equal(current.revision, 1 + 12 * 2);
  assert.ok(
    nodeWins > 0 && rustWins > 0,
    `Both Node (${nodeWins}) and Rust (${rustWins}) should win races`,
  );

  // 2b. Simultaneous 4-way burst (2 Rust processes + 2 Node writes) on same revision
  const burstExpect = {
    mode: "update",
    revision: current.revision,
    hash: currentHash,
    baseDeletedAt: null,
  };
  const burstPayload = (who) =>
    JSON.stringify({
      ...current,
      revision: current.revision + 1,
      notes: "burst-" + who,
      updatedAt: new Date().toISOString(),
      lastModifiedBy: who,
    });
  const burstResults = await Promise.all([
    runRust({
      root: rustRoot,
      op: "conditionalWrite",
      path: relPath,
      value: burstPayload("rust-1"),
      expect: burstExpect,
    }),
    runRust({
      root: rustRoot,
      op: "conditionalWrite",
      path: relPath,
      value: burstPayload("rust-2"),
      expect: burstExpect,
    }),
    (async () => {
      await new Promise((r) => setTimeout(r, 90));
      return nodeFs.conditionalWrite(
        relPath,
        burstPayload("node-1"),
        burstExpect,
      );
    })(),
    (async () => {
      await new Promise((r) => setTimeout(r, 95));
      return nodeFs.conditionalWrite(
        relPath,
        burstPayload("node-2"),
        burstExpect,
      );
    })(),
  ]);
  const burstWinners = burstResults.filter((r) => r.ok);
  const burstConflicts = burstResults.filter(
    (r) => !r.ok && r.reason === "conflict",
  );
  assert.equal(burstWinners.length, 1);
  assert.equal(burstConflicts.length, 3);
  current = JSON.parse(burstWinners[0].text);
  currentHash = burstWinners[0].hash;

  // 3. Cross-process stale lock recovery in both directions
  const lockFile = join(root, "items", `${seed.id}.json.lock`);
  await writeFile(
    lockFile,
    JSON.stringify({
      pid: 999999,
      owner: "dead-node",
      createdAt: Date.now() - 5000,
    }),
  );
  const afterRustReclaim = await runRust(
    {
      root: rustRoot,
      op: "conditionalWrite",
      path: relPath,
      value: JSON.stringify({
        ...current,
        revision: current.revision + 1,
        notes: "rust-reclaimed",
      }),
      expect: {
        mode: "update",
        revision: current.revision,
        hash: currentHash,
        baseDeletedAt: null,
      },
    },
    { QUIVER_LOCK_STALE_MS: "100" },
  );
  assert.equal(afterRustReclaim.ok, true);
  current = JSON.parse(afterRustReclaim.text);
  currentHash = afterRustReclaim.hash;

  await writeFile(
    lockFile,
    JSON.stringify({
      pid: 999999,
      owner: "dead-rust",
      createdAt: Date.now() - 5000,
    }),
  );
  const afterNodeReclaim = await nodeFs.conditionalWrite(
    relPath,
    JSON.stringify({
      ...current,
      revision: current.revision + 1,
      notes: "node-reclaimed",
    }),
    {
      mode: "update",
      revision: current.revision,
      hash: currentHash,
      baseDeletedAt: null,
    },
  );
  assert.equal(afterNodeReclaim.ok, true);

  // Suspend after validation and before publication, longer than the default
  // stale threshold. Neither a live lock nor a successor's token may be stolen.
  const paused = new NodeFsAdapter(root);
  const original = paused.writeAtomicLocked.bind(paused);
  let signal, resume;
  const entered = new Promise((resolve) => (signal = resolve));
  const release = new Promise((resolve) => (resume = resolve));
  paused.writeAtomicLocked = async (...args) => {
    signal();
    await release;
    await original(...args);
  };
  const prev = JSON.parse(afterNodeReclaim.text);
  const ex = {
    mode: "update",
    revision: prev.revision,
    hash: afterNodeReclaim.hash,
  };
  const next = JSON.stringify({
    ...prev,
    revision: prev.revision + 1,
    notes: "paused",
  });
  const pending = paused.conditionalWrite(relPath, next, ex);
  await entered;
  await new Promise((resolve) => setTimeout(resolve, 10500));
  const rustAttempt = await runRust(
    {
      root: rustRoot,
      op: "conditionalWrite",
      path: relPath,
      value: next,
      expect: ex,
    },
    { QUIVER_LOCK_TIMEOUT_MS: "120" },
  );
  const nodeAttempt = await new NodeFsAdapter(root, {
    lockTimeoutMs: 100,
  }).conditionalWrite(relPath, next, ex);
  resume();
  assert.equal((await pending).ok, true);
  assert.equal(rustAttempt.reason, "busy");
  assert.equal(nodeAttempt.reason, "busy");

  const heldPath = "items/held.json";
  const held = join(root, heldPath + ".lock");
  // Simulate a crashed process with a real orphaned lock and simultaneous reapers.
  const child = spawn(
    process.execPath,
    [
      "--import",
      "tsx",
      "--input-type=module",
      "-e",
      'import {withFileLock} from "./packages/core/file-lock.ts"; await withFileLock(process.argv[1],1000,100,async()=>process.exit(42))',
      join(root, heldPath),
    ],
    { stdio: "inherit" },
  );
  assert.equal(await new Promise((resolve) => child.on("exit", resolve)), 42);
  assert.ok(existsSync(held));
  await new Promise((resolve) => setTimeout(resolve, 300));
  const orphanResults = await Promise.all([
    ...Array.from({ length: 3 }, () =>
      nodeFs.conditionalWrite(heldPath, seedText, { mode: "create" }),
    ),
    ...Array.from({ length: 2 }, () =>
      runRust(
        {
          root: rustRoot,
          op: "conditionalWrite",
          path: heldPath,
          value: seedText,
          expect: { mode: "create" },
        },
        { QUIVER_LOCK_STALE_MS: "100" },
      ),
    ),
  ]);
  assert.equal(orphanResults.filter((r) => r.ok).length, 1);
  assert.equal(orphanResults.filter((r) => r.reason === "exists").length, 4);
  assert.ok(!existsSync(held));

  // A displaced writer must fail closed even after it has evaluated the condition.
  const displaced = new NodeFsAdapter(root);
  const commit = displaced.writeAtomicLocked.bind(displaced);
  displaced.writeAtomicLocked = async (...args) => {
    const [token] = await readdir(held);
    await rm(join(held, token));
    await writeFile(join(held, "successor"), "successor");
    await commit(...args);
  };
  assert.equal(
    (
      await displaced.conditionalWrite(heldPath, next, {
        mode: "update",
        revision: 1,
        hash: sha256Hex(seedText),
      })
    ).reason,
    "busy",
  );
  assert.equal(await nodeFs.read(heldPath), seedText);
  assert.deepEqual(await readdir(held), ["successor"]);
  await rm(held, { recursive: true });
  await rm(join(root, heldPath));

  const makeWorkspace = () => ({
    ...space("shared"),
    bindings: [{ type: "orca-workspace", workspaceId: "orca-shared" }],
  });
  const a = makeWorkspace(),
    b = makeWorkspace();
  const bindings = await Promise.all([
    runRust({
      root: rustRoot,
      op: "conditionalWrite",
      path: "workspaces/" + a.id + ".json",
      value: JSON.stringify(a),
      expect: { mode: "create" },
    }),
    nodeFs.conditionalWrite("workspaces/" + b.id + ".json", JSON.stringify(b), {
      mode: "create",
    }),
  ]);
  assert.equal(bindings.filter((r) => r.ok).length, 1);
  assert.equal(bindings.filter((r) => r.reason === "conflict").length, 1);
  const conflict = relPath.replace(".json", ".sync-conflict-test.json");
  await nodeFs.write(conflict, seedText);
  const archive = (value) =>
    runRust({ root: rustRoot, path: conflict, op: "remove", value });
  assert.equal(await archive(sha256Hex(next)), false);
  assert.equal(await nodeFs.read(conflict), seedText);
  assert.equal(await archive(sha256Hex(seedText)), true);
  assert.equal(await nodeFs.read(conflict), null);
  console.log(
    "PASS: live pause, crash recovery, simultaneous reapers, displaced writer, shared binding and conditional archive",
  );

  // 4. Verify no leftover .lock or .tmp files
  const entries = await readdir(join(root, "items"));
  assert.deepEqual(entries, [`${seed.id}.json`]);

  // The Rust CLI delegates to the same file operations as desktop IPC.
  // Use a separate folder so the race fixtures cannot trigger a reminder.
  const reminderRoot = join(root, "reminders");
  const rustStorage = {
    read: (path) => runRust({ root: reminderRoot, op: "read", path }),
    readAll: () => runRust({ root: reminderRoot, op: "readAll" }),
    conditionalWrite: (path, value, expect) =>
      runRust({
        root: reminderRoot,
        op: "conditionalWrite",
        path,
        value,
        expect,
      }),
  };
  const orca = new Store(new NodeFsAdapter(reminderRoot), "orca");
  const desktop = new Store(rustStorage, "desktop");
  const receiver = { host: "desktop", id: "local-desktop" };
  const worker = { host: "orca", id: "local-orca" };
  const select = (device) =>
    orca.updateMeta((m) => ({
      ...m,
      preferences: {
        ...m.preferences,
        reminders: { receiver: device, showTitle: false, quiet: null },
      },
    }));
  const wake = new Date("2026-12-25T00:05:00+08:00");
  const messages = [];
  const send = async (body) => !!messages.push(body);
  await select(receiver);
  await orca.create({
    ...capture("跨午夜提醒"),
    remindAt: "2026-12-24T23:59:00+08:00",
  });
  await Promise.all([
    deliverReminders(orca, worker, send, wake),
    deliverReminders(desktop, receiver, send, wake),
  ]);
  assert.equal(messages.length, 1);
  const [submitted] = (await orca.load()).items;
  assert.equal(submitted.reminder.delivery.host, "desktop");
  assert.equal(submitted.reminder.delivery.state, "sent");
  await select(worker);
  assert.equal(await deliverReminders(orca, worker, send, wake), 0);
  await desktop.update(orca.baselineOf(submitted), snooze(submitted, 10, wake));
  assert.equal(await deliverReminders(orca, worker, send, wake), 0);
  const later = new Date(wake.getTime() + 600000);
  assert.equal(await deliverReminders(orca, worker, send, later), 1);
  await select(receiver);
  assert.equal(await deliverReminders(desktop, receiver, send, later), 0);
  assert.equal(messages.length, 2);
  assert.equal((await desktop.load()).items[0].reminder.delivery.host, "orca");
  console.log(
    "PASS: Rust and Node share claims, snooze and receipts across device switches",
  );

  console.log(
    `CROSS-PROCESS RACE PASS (12 rounds: nodeWins=${nodeWins}, rustWins=${rustWins}, finalRev=${prev.revision + 1})`,
  );
} finally {
  await rm(root, { recursive: true, force: true });
}
