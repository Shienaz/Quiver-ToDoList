// node --import tsx scripts/sidebar-obsidian.mjs (after pnpm build)
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import {
  MemoryStorageAdapter,
  Store,
  getObsidianNoteLink,
  space,
} from "../packages/core/index.ts";
import {
  scanObsidianSource,
  verifyObsidianNote,
} from "../packages/core/node.ts";

const fileSha = async (p) =>
  createHash("sha256")
    .update(await readFile(p))
    .digest("hex");

const browser = await chromium.launch({ channel: "chrome", headless: true });
const errors = [];
try {
  // Orca sidebar regression (Desktop Obsidian Scan/Import/Verify/Jump are tested in sidebar-desktop.mjs)
  for (const desktop of [false]) {
    const vaultTmp = await mkdtemp(join(tmpdir(), "quiver-030-ui-"));
    try {
      const vault = join(vaultTmp, "PaperVault");
      const research = join(vault, "Research");
      const priv = join(research, "Private");
      await mkdir(join(vault, ".obsidian"), { recursive: true });
      await mkdir(priv, { recursive: true });

      const expPath = join(research, "exp.md");
      const expContent = [
        "# 大论文",
        "## 检索实验",
        "- [ ] 核对候选数量 #实验 [due:: 2027-01-15]",
        "- [x] 已完成基线复现",
      ].join("\n");
      await writeFile(expPath, expContent, "utf8");
      await writeFile(join(priv, "diary.md"), "- [ ] 私人日记绝不出现\n", "utf8");
      const beforeHash = await fileSha(expPath);

      const fs = new MemoryStorageAdapter();
      const store = new Store(fs, "test");
      const proj = space("大论文");
      await store.create(proj);

      const openedRequests = [];
      const page = await browser.newPage({
        viewport: { width: 348, height: 620 },
        reducedMotion: "reduce",
      });
      page.on("pageerror", (e) => errors.push(e.message));
      page.setDefaultTimeout(5000);

      await page.exposeFunction("rpc", async ({ op, path, value, expect }) => {
        if (op === "watch" || op === "recall" || op === "takePendingCommand")
          return "";
        if (op === "context") return { spaces: [], active: "" };
        if (op === "settings") return { root: vaultTmp };
        if (op === "pick_folder") return research;
        if (op === "readAll") return fs.readAll();
        if (op === "scanObsidianSource") {
          return scanObsidianSource(JSON.parse(value));
        }
        if (op === "verifyObsidianNote") {
          const parsed = JSON.parse(value);
          return verifyObsidianNote(parsed.source, parsed.link);
        }
        if (op === "openObsidianNote") {
          const req = JSON.parse(value);
          openedRequests.push(req);
          return { ok: true, via: req.mode };
        }
        return fs[op](path, value, expect);
      });

      await page.addInitScript((desktop) => {
        function listen(k, fn) {
          window[k] = fn;
          return { dispose() {} };
        }
        if (desktop) {
          window.__TAURI__ = {
            core: {
              invoke: (cmd, args) =>
                window.rpc(
                  cmd === "pick_folder" ? { op: "pick_folder" } : args,
                ),
            },
            event: { listen: async (k, f) => listen(k, f) },
          };
        } else {
          window.orca = {
            on: listen,
            plugin: { on: listen, request: (_, v) => window.rpc(v) },
          };
        }
      }, desktop);

      await page.goto(
        pathToFileURL(
          resolve(
            desktop
              ? "apps/desktop/dist/index.html"
              : "apps/orca-plugin/panel/index.html",
          ),
        ).href,
      );
      await page.waitForSelector("#add-task:enabled");

      const btn = (name) => page.getByRole("button", { name, exact: true });
      const field = (name) => page.locator('dialog [aria-label="' + name + '"]');

      async function layouts(mode) {
        for (const [width, height] of [
          [280, 500],
          [348, 620],
          [370, 700],
          [420, 900],
        ]) {
          for (const colorScheme of ["dark", "light"]) {
            await page.setViewportSize({ width, height });
            await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
            if (!desktop) {
              await page.evaluate(
                (cs) => window.theme({ colorScheme: cs }),
                colorScheme,
              );
            }
            const overflow = await page.evaluate(() =>
              Array.from(
                document.querySelectorAll(
                  "body, .scope, dialog, .obsidian-scan, .obsidian-list, .obsidian-source-row, .obsidian-link-box, .plan-actions, form",
                ),
              )
                .filter(
                  (n) => n.clientWidth && n.scrollWidth > n.clientWidth + 1,
                )
                .map((n) => [
                  n.tagName,
                  n.className,
                  n.clientWidth,
                  n.scrollWidth,
                ]),
            );
            assert.deepEqual(
              overflow,
              [],
              `${desktop ? "desktop" : "orca"} ${mode} ${width} ${colorScheme} ${JSON.stringify(overflow)}`,
            );
          }
        }
      }

      // 1. Add Obsidian read-only source via More Actions
      await btn("更多操作").click();
      await btn("Obsidian 笔记索引").click();
      await layouts("manager-empty");
      await btn("＋ 添加 Obsidian 目录").click();
      await field("索引名称").fill("研究笔记");
      await field("Obsidian 目录路径").fill(research);
      await field("默认归属项目").selectOption(proj.id);
      await field("排除子目录").fill("Private");
      await layouts("source-form");
      await page.click("dialog .primary");
      await page.waitForSelector("dialog", { state: "hidden" });

      const afterAdd = await store.load();
      assert.equal(afterAdd.meta.preferences.obsidianSources?.length, 1);
      assert.deepEqual(
        afterAdd.meta.preferences.obsidianSources?.[0]?.excludeDirs,
        ["Private"],
      );

      // 2. Open project detail and verify Obsidian section appears
      await btn("显示空项目 · 1").click();
      await page.click('.project-name:has-text("大论文")');
      await page.waitForSelector(".project-detail:not([hidden])");
      assert.match(
        await page.innerText(".project-detail"),
        /Obsidian 索引目录 · 1/,
      );
      await btn("扫描").click();
      await page.waitForSelector(".obsidian-task-row");

      const scanText = await page.innerText("dialog");
      assert.match(scanText, /已扫描 1 篇笔记/);
      assert.match(scanText, /已隔离排除 1 项/);
      assert.match(scanText, /Vault: PaperVault/);
      assert.doesNotMatch(scanText, /私人日记绝不出现/);
      await layouts("scan-preview");

      // 3. Import open task selectively
      await btn("全选可导入").click();
      await page.click("dialog .obsidian-import-bar .primary");
      await page.waitForSelector("dialog", { state: "hidden" });

      const afterImport = await store.load();
      assert.equal(afterImport.items.length, 1);
      const imported = afterImport.items[0];
      assert.equal(imported.title, "核对候选数量 #实验");
      assert.equal(imported.dueAt, "2027-01-15");
      assert.deepEqual(imported.tags, ["实验"]);
      assert.equal(imported.workspaceId, proj.id);
      assert.equal(getObsidianNoteLink(imported)?.relativePath, "exp.md");
      assert.equal(getObsidianNoteLink(imported)?.line, 3);

      // Original note content hash untouched!
      assert.equal(await fileSha(expPath), beforeHash);

      // 4. Close project detail, check task row badge & exact jump
      await btn("← 返回").click();
      await page.waitForSelector("article .plan-actions button:has-text('笔记 · exp.md:3')");
      await layouts("task-row");
      await page.click("article .plan-actions button:has-text('笔记 · exp.md:3')");
      await page.waitForTimeout(150);
      assert.equal(openedRequests.length, 1);
      assert.equal(openedRequests[0].relativePath, "exp.md");
      assert.equal(openedRequests[0].mode, "obsidian");

      // 5. Open task editor -> verify Obsidian card layout
      await page.click("article .task");
      await page.waitForSelector(".obsidian-link-box");
      await layouts("task-editor");
      await btn("取消").click();

      // 6. Move & rename note + plant same-name decoy -> must show relocation confirmation (NO auto-open!)
      const movedDir = join(research, "archive");
      const decoyDir = join(research, "decoy");
      await mkdir(movedDir, { recursive: true });
      await mkdir(decoyDir, { recursive: true });
      const movedPath = join(movedDir, "exp-moved.md");
      await rename(expPath, movedPath);
      await writeFile(join(decoyDir, "exp.md"), "# 同名文件\n- [ ] 干扰项\n", "utf8");

      await page.click("article .plan-actions button:has-text('笔记 · exp.md:3')");
      await page.waitForSelector("dialog h3:has-text('检测到笔记移动或重命名')");
      assert.equal(openedRequests.length, 1); // Did NOT auto-open before confirm
      await layouts("relocated-dialog");
      await btn("确认新位置并打开").click();
      await page.waitForSelector("dialog", { state: "hidden" });
      assert.equal(openedRequests.length, 2);
      assert.equal(openedRequests[1].relativePath, "archive/exp-moved.md");
      assert.equal(
        getObsidianNoteLink((await store.load()).items[0])?.relativePath,
        "archive/exp-moved.md",
      );

      // 7. Duplicate file -> ambiguous dialog, NO auto-open
      await writeFile(join(research, "exp-dup.md"), expContent, "utf8");
      await rm(movedPath);
      await writeFile(join(research, "exp-dup2.md"), expContent, "utf8");
      await page.click("article .plan-actions button");
      await page.waitForSelector("dialog h3:has-text('存在多处匹配')");
      assert.equal(openedRequests.length, 2); // Still NO auto-open!
      await btn("保留任务，暂不跳转").click();

      // 8. Delete duplicates leaving only same-name decoy -> missing dialog, task preserved!
      await rm(join(research, "exp-dup.md"));
      await rm(join(research, "exp-dup2.md"));
      await page.click("article .plan-actions button");
      await page.waitForSelector("dialog h3:has-text('原笔记无法定位')");
      assert.equal(openedRequests.length, 2); // Never misjumped to decoy!
      assert.equal((await store.load()).items.length, 1);
      await btn("关闭").click();

      await page.close();
    } finally {
      await rm(vaultTmp, { recursive: true, force: true });
    }
  }
  assert.deepEqual(errors, []);
  console.log(
    "PASS: two hosts, 96 Obsidian layout checks, read-only hash invariant, private exclusion, selective import, exact jump, relocation confirm, ambiguity stop and decoy protection",
  );
} finally {
  await browser.close();
}
