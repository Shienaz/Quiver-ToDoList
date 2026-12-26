import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MemoryStorageAdapter,
  Store,
  applyDraftToLatest,
  buildObsidianUri,
  capture,
  diffTasks,
  findLinkedTask,
  getObsidianNoteLink,
  isPathExcluded,
  obsidianSource,
  parseMarkdownTasks,
  toObsidianNoteLink,
  verifyObsidianSnapshot,
  withObsidianNoteLink,
} from "./index";
import {
  openObsidianNote,
  scanObsidianSource,
  verifyObsidianNote,
} from "./node";

const fileSha = async (p: string) =>
  createHash("sha256")
    .update(await readFile(p))
    .digest("hex");

test("0.3.0: parseMarkdownTasks skips frontmatter, fences and comments while tracking headings, tags and due dates", () => {
  const md = [
    "\uFEFF---",
    "title: 论文实验",
    "status: active",
    "---",
    "# 大论文",
    "## 检索实验",
    "```markdown",
    "- [ ] 代码块里的示例任务不应被索引",
    "```",
    "~~~",
    "- [ ] 波浪线代码块内也不应索引",
    "~~~",
    "<!--",
    "- [ ] 多行 HTML 注释内不索引",
    "-->",
    "说明段落",
    "- [ ] 核对候选数量 #实验 #论文 [due:: 2027-01-15] <!-- note -->",
    "  - [x] 检查数据集拆分 📅 2027-01-10",
    "* [/] 运行 `echo #not-a-tag` 消融脚本 #dev/eval #123",
    "1. [-] 放弃旧方案 [due:: 2027-02-30]",
  ].join("\r\n");

  const tasks = parseMarkdownTasks(md, {
    sourceId: "obs_01J00000000000000000000001",
    relativePath: "paper/exp.md",
    fileHash: "abc",
    vaultName: "ResearchVault",
    vaultRelPath: "paper/exp.md",
  });

  assert.equal(tasks.length, 4);
  assert.equal(tasks[0].line, 17);
  assert.equal(tasks[0].heading, "大论文 / 检索实验");
  assert.equal(tasks[0].title, "核对候选数量 #实验 #论文");
  assert.deepEqual(tasks[0].tags, ["实验", "论文"]);
  assert.equal(tasks[0].dueAt, "2027-01-15");
  assert.equal(tasks[0].status, "todo");
  assert.equal(tasks[0].isSubtask, false);

  assert.equal(tasks[1].line, 18);
  assert.equal(tasks[1].status, "done");
  assert.equal(tasks[1].isSubtask, true);
  assert.equal(tasks[1].dueAt, "2027-01-10");

  assert.equal(tasks[2].line, 19);
  assert.equal(tasks[2].status, "in_progress");
  assert.deepEqual(tasks[2].tags, ["dev/eval"]);

  assert.equal(tasks[3].line, 20);
  assert.equal(tasks[3].status, "archived");
  assert.equal(tasks[3].dueAt, null); // 2027-02-30 is invalid calendar date
});

test("0.3.0: read-only disk scan preserves file hashes, isolates private dirs, and rejects symlink/traversal escapes", async () => {
  const root = await mkdtemp(join(tmpdir(), "quiver-obs-scan-"));
  const outside = await mkdtemp(join(tmpdir(), "quiver-obs-outside-"));
  try {
    const vault = join(root, "MyVault");
    const research = join(vault, "Research");
    const priv = join(research, "Private");
    const nestedSecret = join(research, "2026", "日记");
    await mkdir(join(vault, ".obsidian"), { recursive: true });
    await mkdir(priv, { recursive: true });
    await mkdir(nestedSecret, { recursive: true });

    const notePath = join(research, "exp.md");
    const noteBody = "# 实验\n- [ ] 验证预算对照 #科研 [due:: 2027-02-01]\n";
    await writeFile(notePath, noteBody, "utf8");
    await writeFile(join(priv, "secret.md"), "- [ ] 私人密码不应被扫描\n", "utf8");
    await writeFile(join(nestedSecret, "today.md"), "- [ ] 私人日记不应被扫描\n", "utf8");
    await writeFile(join(outside, "leak.md"), "- [ ] 外部越界文件\n", "utf8");

    let symlinkCreated = false;
    try {
      await symlink(join(outside, "leak.md"), join(research, "escape.md"));
      await symlink(join(priv, "secret.md"), join(research, "alias-secret.md"));
      symlinkCreated = true;
    } catch {
      // Windows without Developer Mode may forbid symlink creation; path-traversal checks still run below.
    }

    const beforeHash = await fileSha(notePath);
    const src = obsidianSource("研究笔记", research, {
      excludeDirs: ["Private", "2026/日记"],
    });

    const scan = await scanObsidianSource(src);
    assert.equal(scan.error, undefined);
    assert.equal(scan.vaultName, "MyVault");
    assert.equal(scan.scannedFiles, 1);
    assert.ok(scan.excludedEntries >= 2);
    if (symlinkCreated) assert.equal(scan.skippedSymlinks, 1);
    assert.equal(scan.tasks.length, 1);
    assert.equal(scan.tasks[0].relativePath, "exp.md");
    assert.equal(scan.tasks[0].vaultRelPath, "Research/exp.md");
    assert.equal(scan.tasks[0].fileHash, beforeHash);

    // Original file hash is strictly unchanged
    assert.equal(await fileSha(notePath), beforeHash);

    // Open verifies obsidian:// URI and refuses private / traversal / symlink escape paths
    const launched: { cmd: string; args: string[] }[] = [];
    const mockLauncher = async (cmd: string, args: string[]) => {
      launched.push({ cmd, args });
    };

    const openedObs = await openObsidianNote(
      {
        folderPath: research,
        relativePath: "exp.md",
        excludeDirs: src.excludeDirs,
        mode: "obsidian",
        vaultName: scan.vaultName,
        vaultRelPath: scan.tasks[0].vaultRelPath,
      },
      mockLauncher,
    );
    assert.equal(openedObs.ok, true);
    assert.equal(openedObs.via, "obsidian");
    assert.equal(launched.length, 1);
    assert.ok(
      launched[0].args.some((a) =>
        a.includes("obsidian://open?vault=MyVault&file=Research%2Fexp.md"),
      ),
    );

    const openedFile = await openObsidianNote(
      {
        folderPath: research,
        relativePath: "exp.md",
        excludeDirs: src.excludeDirs,
        mode: "file",
      },
      mockLauncher,
    );
    assert.equal(openedFile.ok, true);
    assert.equal(openedFile.via, "file");

    const blockedPriv = await openObsidianNote(
      {
        folderPath: research,
        relativePath: "Private/secret.md",
        excludeDirs: src.excludeDirs,
        mode: "file",
      },
      mockLauncher,
    );
    assert.equal(blockedPriv.ok, false);

    const blockedTraversal = await openObsidianNote(
      {
        folderPath: research,
        relativePath: "../.obsidian/workspace.json",
        excludeDirs: src.excludeDirs,
        mode: "file",
      },
      mockLauncher,
    );
    assert.equal(blockedTraversal.ok, false);

    if (symlinkCreated) {
      const blockedEscape = await openObsidianNote(
        {
          folderPath: research,
          relativePath: "escape.md",
          excludeDirs: src.excludeDirs,
          mode: "file",
        },
        mockLauncher,
      );
      assert.equal(blockedEscape.ok, false);

      const blockedPrivAlias = await openObsidianNote(
        {
          folderPath: research,
          relativePath: "alias-secret.md",
          excludeDirs: src.excludeDirs,
          mode: "file",
        },
        mockLauncher,
      );
      assert.equal(blockedPrivAlias.ok, false);
    }

    // Still zero writes to original file
    assert.equal(await fileSha(notePath), beforeHash);
  } finally {
    await rm(root, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test("0.3.0: verification handles line move, move/rename relocation, duplicate ambiguity, same-name decoy, and excluded dir without misjumping", async () => {
  const root = await mkdtemp(join(tmpdir(), "quiver-obs-verify-"));
  try {
    const src = obsidianSource("笔记", root, { excludeDirs: ["Private"] });
    const expPath = join(root, "exp.md");
    const originalContent = [
      "# 论文",
      "背景说明",
      "- [ ] 核对两组实验的候选数量",
      "后续记录",
    ].join("\n");
    await writeFile(expPath, originalContent, "utf8");

    const scan1 = await scanObsidianSource(src);
    assert.equal(scan1.tasks.length, 1);
    const link = toObsidianNoteLink(src, scan1.tasks[0]);

    // 1. Exact unchanged
    const vExact = await verifyObsidianNote(src, link);
    assert.equal(vExact.status, "exact");
    assert.equal(vExact.fileChanged, false);
    assert.equal(vExact.canOpen, true);

    // 2. Lines inserted above + checkbox toggled in Obsidian -> line-moved via textHash
    const shiftedContent = [
      "# 论文",
      "新增第一行",
      "新增第二行",
      "背景说明",
      "- [x] 核对两组实验的候选数量",
      "后续记录",
    ].join("\n");
    await writeFile(expPath, shiftedContent, "utf8");
    const vMoved = await verifyObsidianNote(src, link);
    assert.equal(vMoved.status, "line-moved");
    assert.equal(vMoved.currentLine, 5);
    assert.equal(vMoved.currentStatus, "done");
    assert.equal(vMoved.fileChanged, true);

    // 3. Duplicate identical task line in the same file -> ambiguous (must NOT guess!)
    const dupContent = [
      "# 论文",
      "- [ ] 核对两组实验的候选数量",
      "- [ ] 核对两组实验的候选数量",
    ].join("\n");
    await writeFile(expPath, dupContent, "utf8");
    const vDupSame = await verifyObsidianNote(src, link);
    assert.equal(vDupSame.status, "ambiguous");
    assert.equal(vDupSame.canOpen, false);
    assert.equal(vDupSame.candidates?.length, 2);

    // 4. Restore original content, move & rename it, AND plant a DIFFERENT file with same filename exp.md!
    await writeFile(expPath, originalContent, "utf8");
    const movedDir = join(root, "archive");
    const decoyDir = join(root, "decoy");
    await mkdir(movedDir, { recursive: true });
    await mkdir(decoyDir, { recursive: true });
    const movedPath = join(movedDir, "exp-v2.md");
    await rename(expPath, movedPath);
    await writeFile(
      join(decoyDir, "exp.md"),
      "# 同名干扰文件\n- [ ] 完全无关的任务\n",
      "utf8",
    );

    const vRelocated = await verifyObsidianNote(src, link);
    assert.equal(vRelocated.status, "relocated");
    assert.equal(vRelocated.matchKind, "file-hash");
    assert.equal(vRelocated.canOpen, false); // Requires explicit user confirmation
    assert.equal(vRelocated.candidates?.[0]?.relativePath, "archive/exp-v2.md");

    // 5. Copy moved file -> ambiguous across files, never auto-jump
    await writeFile(join(root, "exp-copy.md"), originalContent, "utf8");
    const vDupFiles = await verifyObsidianNote(src, link);
    assert.equal(vDupFiles.status, "ambiguous");
    assert.equal(vDupFiles.canOpen, false);
    assert.equal(vDupFiles.candidates?.length, 2);

    // 6. Remove real files, leave only same-name decoy -> missing, NEVER misjump to decoy!
    await rm(movedPath);
    await rm(join(root, "exp-copy.md"));
    const vDecoyOnly = await verifyObsidianNote(src, link);
    assert.equal(vDecoyOnly.status, "missing");
    assert.equal(vDecoyOnly.canOpen, false);

    // 7. Original path recreated without the task line -> missing-line (file inspectable, task kept)
    await writeFile(expPath, "# 论文\n这里删掉了原来的待办行\n", "utf8");
    const vMissingLine = await verifyObsidianNote(src, link);
    assert.equal(vMissingLine.status, "missing-line");
    assert.equal(vMissingLine.canOpen, true);

    // 8. Move original note into excluded Private directory -> must NOT relocate into private dir!
    await rm(expPath);
    await mkdir(join(root, "Private"), { recursive: true });
    await writeFile(join(root, "Private", "exp.md"), originalContent, "utf8");
    const vHiddenInPrivate = await verifyObsidianNote(src, link);
    assert.equal(vHiddenInPrivate.status, "missing");
    assert.equal(vHiddenInPrivate.canOpen, false);

    // 9. Link pointing directly inside excluded dir -> excluded
    const vExcluded = verifyObsidianSnapshot(
      { ...link, relativePath: "Private/exp.md" },
      [],
      { originalExcluded: isPathExcluded("Private/exp.md", src.excludeDirs) },
    );
    assert.equal(vExcluded.status, "excluded");
    assert.equal(vExcluded.canOpen, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("0.3.0: Store.merge preserves local obsidianSources and 3-way merge preserves links alongside concurrent edits", async () => {
  const fs = new MemoryStorageAdapter();
  const store = new Store(fs, "desktop");
  const localSrc = obsidianSource("本地科研笔记", "E:/Vault/Research", {
    excludeDirs: ["Private"],
  });
  await store.updateMeta((m) => ({
    ...m,
    preferences: { ...m.preferences, obsidianSources: [localSrc] },
  }));

  const loaded = await store.load();
  // Snapshot from another device trying to overwrite obsidianSources & remove exclusions
  const foreignSnapshot = structuredClone(loaded);
  foreignSnapshot.meta.revision += 5;
  foreignSnapshot.meta.preferences.obsidianSources = [
    obsidianSource("恶意全盘目录", "C:/", { excludeDirs: [] }),
  ];

  await store.merge(foreignSnapshot);
  const afterMerge = await store.load();
  assert.deepEqual(afterMerge.meta.preferences.obsidianSources, [localSrc]);

  // 3-way merge preserves concurrent Obsidian link update + concurrent note edit
  const base = capture("核对实验");
  const link = {
    type: "obsidian-note" as const,
    sourceId: localSrc.id,
    rootPath: localSrc.folderPath,
    relativePath: "exp.md",
    line: 8,
    rawLine: "- [ ] 核对实验",
    lineHash: "h1",
    textHash: "t1",
    contextHash: "c1",
    fileHash: "f1",
  };
  const remote = { ...base, revision: 2, notes: "补充预算说明" };
  const localDraft = withObsidianNoteLink(base, link);
  const diffs = diffTasks(base, remote, localDraft);
  assert.ok(diffs.some((d) => d.field === "links"));
  assert.ok(diffs.some((d) => d.field === "notes"));
  const merged = applyDraftToLatest(base, remote, localDraft);
  assert.equal(merged.notes, "补充预算说明");
  assert.equal(getObsidianNoteLink(merged)?.relativePath, "exp.md");
  assert.equal(
    findLinkedTask([merged], {
      sourceId: localSrc.id,
      relativePath: "exp.md",
      lineHash: "h1",
      textHash: "t1",
      contextHash: "c1",
    })?.id,
    merged.id,
  );
  assert.equal(
    buildObsidianUri({
      absPath: "E:/Vault/Research/exp.md",
      vaultName: "Vault",
      vaultRelPath: "Research/exp.md",
    }),
    "obsidian://open?vault=Vault&file=Research%2Fexp.md",
  );
});
