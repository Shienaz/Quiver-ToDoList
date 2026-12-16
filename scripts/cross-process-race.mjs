import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeFsAdapter } from "../packages/core/node.ts";
import { capture, sha256Hex } from "../packages/core/index.ts";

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
        return nodeFs.conditionalWrite(relPath, JSON.stringify(nodeNext), expect);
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
  assert.ok(nodeWins > 0 && rustWins > 0, `Both Node (${nodeWins}) and Rust (${rustWins}) should win races`);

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
      return nodeFs.conditionalWrite(relPath, burstPayload("node-1"), burstExpect);
    })(),
    (async () => {
      await new Promise((r) => setTimeout(r, 95));
      return nodeFs.conditionalWrite(relPath, burstPayload("node-2"), burstExpect);
    })(),
  ]);
  const burstWinners = burstResults.filter((r) => r.ok);
  const burstConflicts = burstResults.filter((r) => !r.ok && r.reason === "conflict");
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

  // 4. Verify no leftover .lock or .tmp files
  const entries = await readdir(join(root, "items"));
  assert.deepEqual(entries, [`${seed.id}.json`]);

  console.log(
    `CROSS-PROCESS RACE PASS (12 rounds: nodeWins=${nodeWins}, rustWins=${rustWins}, finalRev=${afterNodeReclaim.revision})`,
  );
} finally {
  await rm(root, { recursive: true, force: true });
}
