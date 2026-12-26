// node --import tsx scripts/obsidian-parity.mjs (after cargo build --manifest-path apps/desktop/src-tauri/Cargo.toml)
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { obsidianSource, toObsidianNoteLink } from "../packages/core/index.ts";
import { scanObsidianSource, verifyObsidianNote } from "../packages/core/node.ts";

const bin = resolve(
  "apps/desktop/src-tauri/target/debug",
  process.platform === "win32" ? "quiver.exe" : "quiver",
);
if (!existsSync(bin)) {
  throw Error(`Rust binary not found at ${bin}; run cargo build first`);
}

function callRust(root, op, value) {
  const res = spawnSync(bin, ["--quiver-storage-cli"], {
    input: JSON.stringify({
      root,
      op,
      path: "",
      value: JSON.stringify(value),
    }),
    encoding: "utf8",
  });
  if (res.status !== 0) {
    throw Error(`Rust CLI ${op} failed (${res.status}): ${res.stderr}`);
  }
  return JSON.parse(res.stdout);
}

const tmp = await mkdtemp(join(tmpdir(), "quiver-obs-parity-"));
try {
  const vault = join(tmp, "ParityVault");
  const research = join(vault, "Research");
  const priv = join(research, "Private");
  const sub = join(research, "Sub");
  await mkdir(join(vault, ".obsidian"), { recursive: true });
  await mkdir(priv, { recursive: true });
  await mkdir(sub, { recursive: true });

  const md1 = [
    "\uFEFF---",
    "topic: parity",
    "---",
    "# 大论文",
    "## 检索实验",
    "```md",
    "- [ ] 忽略代码块",
    "```",
    "- [ ] 核对候选数量 #实验 #论文 [due:: 2027-01-15]",
    "  - [x] 子任务完成 📅 2027-01-12",
    "* [/] 检查 `code #ignored` 脚本 #dev/eval",
  ].join("\r\n");
  const md2 = "# 其他\n- [ ] 第二篇待办\n";

  await writeFile(join(research, "exp.md"), md1, "utf8");
  await writeFile(join(sub, "other.md"), md2, "utf8");
  await writeFile(join(priv, "diary.md"), "- [ ] 私人日记\n", "utf8");

  const src = obsidianSource("研究笔记", research, {
    excludeDirs: ["Private"],
  });

  const nodeScan = await scanObsidianSource(src);
  const rustScan = callRust(tmp, "scanObsidianSource", src);

  assert.equal(rustScan.vaultName, nodeScan.vaultName);
  assert.equal(rustScan.scannedFiles, nodeScan.scannedFiles);
  assert.equal(rustScan.excludedEntries, nodeScan.excludedEntries);
  assert.equal(rustScan.truncated, nodeScan.truncated);
  assert.deepEqual(rustScan.tasks, nodeScan.tasks);

  const link = toObsidianNoteLink(src, nodeScan.tasks[0]);

  // Verify parity on exact, moved/relocated, ambiguous, and decoy-missing
  const compareVerify = async (label) => {
    const n = await verifyObsidianNote(src, link);
    const r = callRust(tmp, "verifyObsidianNote", { source: src, link });
    assert.equal(r.status, n.status, label + " status");
    assert.equal(r.canOpen, n.canOpen, label + " canOpen");
    assert.equal(r.fileChanged, n.fileChanged, label + " fileChanged");
    assert.equal(r.lineMoved, n.lineMoved, label + " lineMoved");
    assert.equal(r.matchKind, n.matchKind, label + " matchKind");
    assert.equal(r.currentPath, n.currentPath, label + " currentPath");
    assert.equal(r.currentLine, n.currentLine, label + " currentLine");
    assert.equal(r.currentFileHash, n.currentFileHash, label + " fileHash");
    assert.equal(
      r.candidates?.map((c) => `${c.relativePath}:${c.line}`).join(","),
      n.candidates?.map((c) => `${c.relativePath}:${c.line}`).join(","),
      label + " candidates",
    );
  };

  await compareVerify("exact");

  await rename(join(research, "exp.md"), join(sub, "exp-renamed.md"));
  await writeFile(join(research, "exp-decoy.md"), "- [ ] 无关\n", "utf8");
  await compareVerify("relocated");

  await writeFile(join(research, "exp-copy.md"), md1, "utf8");
  await compareVerify("ambiguous");

  await rm(join(sub, "exp-renamed.md"));
  await rm(join(research, "exp-copy.md"));
  await mkdir(join(research, "decoy"), { recursive: true });
  await writeFile(join(research, "decoy", "exp.md"), "- [ ] 同名干扰\n", "utf8");
  await compareVerify("missing-with-decoy");

  console.log(
    "PASS: Node and Rust Obsidian scanners & verifiers match byte-for-byte across scan, exact, relocate, ambiguous and decoy cases",
  );
} finally {
  await rm(tmp, { recursive: true, force: true });
}
