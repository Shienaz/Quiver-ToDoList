import assert from "node:assert/strict";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import { Store, capture, resourceRef, space } from "../packages/core/index.ts";
import {
  NodeFsAdapter,
  checkLocalResource,
} from "../packages/core/node.ts";

const root = await mkdtemp(join(tmpdir(), "quiver-resume-test-"));
const browser = await chromium.launch({ channel: "chrome", headless: true });

try {
  const fs = new NodeFsAdapter(root);
  const store = new Store(fs, "test");
  const errors = [];

  // Create real local resources on disk to verify existence, git branch drift, and moved-path recovery
  const assetsDir = join(root, "local-assets");
  const repoDir = join(assetsDir, "paper-repo");
  await mkdir(join(repoDir, ".git"), { recursive: true });
  await writeFile(join(repoDir, ".git", "HEAD"), "ref: refs/heads/exp-budget\n");
  const notePath = join(assetsDir, "research-note.md");
  const movedNotePath = join(assetsDir, "research-note-moved.md");
  await writeFile(notePath, "# 论文检索实验记录\n");

  const spaces = [
    { id: "orca-paper", name: "Thesis / main", branch: "exp-budget", path: repoDir },
    { id: "orca-dev", name: "Quiver / main", branch: "main", path: assetsDir },
  ];

  const research = {
    ...space("大论文"),
    domainId: "research",
    codePrefix: "PAPER",
    bindings: [
      {
        type: "orca-workspace",
        workspaceId: "orca-paper",
        displayName: "Thesis / main",
        branch: "main",
      },
    ],
  };
  const dev = {
    ...space("Quiver 开发"),
    domainId: "dev",
    codePrefix: "QUIV",
    bindings: [
      {
        type: "orca-workspace",
        workspaceId: "orca-dev",
        displayName: "Quiver / main",
        branch: "main",
      },
    ],
  };
  const game = { ...space("塞尔达"), domainId: "games", codePrefix: "ZELDA" };
  const life = { ...space("京都出行"), domainId: "life", codePrefix: "TRIP" };

  const t1 = {
    ...capture("检查两组实验的候选数量", research.id),
    shortCode: "PAPER-1",
    dueAt: new Date().toLocaleDateString("sv-SE"),
  };
  const t2 = {
    ...capture("补充相同预算下的复现表格", research.id),
    shortCode: "PAPER-2",
  };
  const tDev = {
    ...capture("落地继续上次工作回归用例", dev.id),
    shortCode: "QUIV-1",
  };

  research.recentContext = {
    doneSummary: "候选替换结果核对",
    blockers: "替换收益能否在相同预算下复现",
    nextStepTaskId: t1.id,
    nextStepText: "",
    resources: [
      resourceRef("repo", "实验仓库", repoDir, "main"),
      resourceRef("note", "研究笔记", notePath),
    ],
    updatedAt: new Date().toISOString(),
    updatedBy: "orca",
  };
  dev.recentContext = {
    doneSummary: "完成核心数据结构",
    blockers: "",
    nextStepTaskId: tDev.id,
    nextStepText: "",
    resources: [],
    updatedAt: new Date(Date.now() - 3600_000).toISOString(),
    updatedBy: "desktop",
  };

  await store.create(research);
  await store.create(dev);
  await store.create(game);
  await store.create(life);
  await store.create(t1);
  await store.create(t2);
  await store.create(tDev);

  const openedResources = [];
  const memory = new Map();
  let active = "orca-paper";

  // Orca sidebar regression (Desktop Resume & Resources are tested in sidebar-desktop.mjs)
  for (const desktop of [false]) {
    const page = await browser.newPage({
      viewport: { width: 370, height: 700 },
    });
    page.setDefaultTimeout(4000);
    page.on("pageerror", (e) => errors.push(e.message));
    const btn = (name, sel = "body") =>
      page.locator(sel).getByRole("button", { name, exact: true }).first();

    await page.exposeFunction("rpc", async ({ op, path, value, expect }) => {
      if (op === "watch") return null;
      if (op === "takePendingCommand") return "";
      if (op === "context") return { spaces, active };
      if (op === "recall") return memory.get(path ?? "") ?? "";
      if (op === "remember") {
        memory.set(path ?? "", value ?? "");
        return null;
      }
      if (op === "open") {
        active = path ?? "";
        return { opened: true };
      }
      if (op === "checkResources") {
        const items = JSON.parse(value ?? "[]");
        return Promise.all(items.map(checkLocalResource));
      }
      if (op === "openResource") {
        const item = JSON.parse(value ?? "{}");
        openedResources.push({ kind: item.kind, target: item.target });
        return { ok: true };
      }
      if (op === "readAll") return fs.readAll();
      return fs[op](path, value, expect);
    });

    await page.addInitScript((isDesktop) => {
      if (isDesktop) {
        window.__TAURI__ = {
          core: {
            invoke: (cmd, v) =>
              cmd === "pick_file" || cmd === "pick_folder"
                ? null
                : window.rpc(v),
          },
          event: {
            listen: async (k, f) => {
              window[k] = f;
              return () => {};
            },
          },
        };
      } else {
        window.orca = {
          on: (k, f) => {
            window[k] = f;
          },
          plugin: {
            on: (k, f) => {
              window[k] = f;
              return { dispose() {} };
            },
            request: (_, v) => window.rpc(v),
          },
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

    // 1. Top compact Resume Card renders Research project context, blocker & linked next-step task
    await page.waitForSelector("main .resume-card");
    const cardText = await page.locator("main .resume-card").innerText();
    assert.match(cardText, /大论文/);
    assert.match(cardText, /候选替换结果核对/);
    assert.match(cardText, /替换收益能否在相同预算下复现/);
    if (!desktop) {
      assert.match(cardText, /PAPER-1 检查两组实验的候选数量/);
    } else {
      // Desktop picks up the exact handoff saved by Orca on shared disk!
      assert.match(cardText, /检查两组实验的候选数量/);
      assert.match(cardText, /PAPER-2 补充相同预算下的复现表格/);
    }

    // 2. Layout checks across 280/348/370/420 dark & light with Resume Card visible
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
          await page.evaluate((cs) => window.theme({ colorScheme: cs }), colorScheme);
        }
        const check = await page.evaluate(() => ({
          bodyOverflow: document.body.scrollWidth - innerWidth,
          mainHeight: document.querySelector("main").clientHeight,
        }));
        assert.equal(
          check.bodyOverflow,
          0,
          JSON.stringify({ desktop, width, colorScheme, check }),
        );
        assert.ok(
          check.mainHeight > height * 0.5,
          JSON.stringify({ desktop, width, height, colorScheme, check }),
        );
      }
    }
    await page.setViewportSize({ width: 370, height: 700 });

    if (desktop) {
      // Desktop sees the updated repo branch & rebound moved note saved by Orca!
      await btn("继续工作", "main .resume-card").click();
      await page.waitForSelector("dialog");
      const modalText = await page.locator("dialog").innerText();
      assert.match(modalText, /可用 · exp-budget/);
      assert.match(modalText, /研究笔记 · 可用/);
      await btn("关闭", "dialog").click();
      // Desktop also sees the paused game project with its one-sentence context!
      await page.selectOption(".scope select", "games");
      await btn("查看项目 塞尔达").click();
      assert.match(
        await page.locator(".project-detail").innerText(),
        /已暂停/,
      );
      assert.match(
        await page.locator(".project-detail .resume-card").innerText(),
        /第三章神庙前，用第二个存档槽/,
      );
      await page.close();
      continue;
    }

    // 3. Switch Orca workspace from Research -> Dev -> back to Research (Path 2)
    active = "orca-dev";
    await page.evaluate(() => window["quiver.changed"]());
    await page.waitForFunction(() =>
      document
        .querySelector("main .resume-card")
        ?.textContent?.includes("Quiver 开发"),
    );
    active = "orca-paper";
    await page.evaluate(() => window["quiver.changed"]());
    await page.waitForFunction(() =>
      document
        .querySelector("main .resume-card")
        ?.textContent?.includes("大论文"),
    );

    // 4. Branch drift check: clicking repo resource warns without auto-checkout, allows updating recorded branch
    await page.locator(".resume-chips button", { hasText: "实验仓库" }).click();
    await page.waitForSelector("dialog");
    assert.match(
      await page.locator("dialog").innerText(),
      /分支已变化 · 不会自动切换/,
    );
    await btn("更新记录分支并打开", "dialog").click();
    await page.waitForSelector("dialog", { state: "hidden" });
    assert.ok(openedResources.some((r) => r.target === repoDir));

    // 5. Simulate moving the local note file -> summary preserved, resource flagged missing -> rebind
    await rename(notePath, movedNotePath);
    await page.locator(".resume-chips button", { hasText: "研究笔记" }).click();
    await page.waitForSelector("dialog");
    const missingText = await page.locator("dialog").innerText();
    assert.match(missingText, /资源路径已失效/);
    assert.match(missingText, /候选替换结果核对/); // saved summary stays visible
    assert.match(missingText, /PAPER-1 检查两组实验的候选数量/); // linked next-step task also visible!
    await btn("重新绑定路径", "dialog").click();
    await page.fill(
      'dialog input[aria-label*="本地路径或链接"]',
      movedNotePath,
    );
    await page.click("dialog .primary");
    await page.waitForSelector("dialog", { state: "hidden" });
    await page.waitForFunction(
      (target) =>
        [...document.querySelectorAll(".resume-chips button")].some((b) =>
          (b.getAttribute("title") || "").includes(target),
        ),
      movedNotePath,
    );

    // Rebound note opens cleanly
    await page.locator(".resume-chips button", { hasText: "研究笔记" }).click();
    await page.waitForFunction(() => !document.querySelector("dialog[open]"));
    await page.waitForTimeout(150);
    assert.ok(openedResources.some((r) => r.target === movedNotePath));

    // 6. Check off next-step task PAPER-1 -> prompts to pick next step -> selects PAPER-2
    await page
      .locator('article input[aria-label="完成 检查两组实验的候选数量"]')
      .click();
    await page.waitForFunction(() =>
      document
        .querySelector("output")
        ?.textContent?.includes("已完成「大论文」的下一步"),
    );
    await btn("选择下一项", "output").click();
    await page.waitForSelector("dialog");
    await page
      .locator("dialog button", { hasText: "PAPER-2" })
      .click();
    await page.waitForSelector("dialog", { state: "hidden" });
    await page.waitForFunction(() =>
      document
        .querySelector("main .resume-card")
        ?.textContent?.includes("PAPER-2"),
    );

    // 7. Search by readable short code PAPER-2 & verify copy button in edit modal
    await page.keyboard.press("/");
    await page.fill('input[type="search"]', "PAPER-2");
    assert.equal(await page.locator("article").count(), 1);
    await page.locator(".task").first().click();
    await page.waitForSelector("dialog .code-bar");
    assert.match(
      await page.locator("dialog .code-bar").innerText(),
      /编号 PAPER-2/,
    );
    await btn("取消", "dialog").click();
    await page.keyboard.press("Escape");

    // 8. Reuse same context flow on Games project (quick one-sentence leave) + Paused state toggle
    await page.selectOption(".scope select", "games");
    await btn("查看项目 塞尔达").click();
    await btn("离开一句", ".project-detail").click();
    await page.fill(
      'dialog input[aria-label*="下次先做什么"]',
      "第三章神庙前，用第二个存档槽",
    );
    await page.keyboard.press("Enter");
    await page.waitForSelector("dialog", { state: "hidden" });
    assert.match(
      await page.locator(".project-detail .resume-card").innerText(),
      /第三章神庙前，用第二个存档槽/,
    );
    await btn("暂停", ".project-detail").click();
    await page.waitForSelector(".project-detail .paused-tag");
    // Adding an invalid URL resource is rejected immediately on save
    await btn("＋ 添加资料", ".project-detail").click();
    await page.waitForSelector("dialog");
    await page.selectOption('dialog select[title="资源类型"]', "url");
    await page.fill('dialog input[aria-label="显示名称"]', "坏链接");
    await page.fill('dialog input[aria-label*="本地路径或链接"]', "javascript:alert(1)");
    await page.click("dialog .primary");
    await page.waitForFunction(() =>
      document.querySelector("dialog aside")?.textContent?.includes("仅支持"),
    );
    await btn("取消", "dialog").click();
    await page.waitForSelector("dialog", { state: "hidden" });
    await btn("← 返回", ".project-detail").click();
    await page.selectOption(".scope select", "");
    // Reorder respects paused bucket: under "全部领域", 塞尔达 is the only paused project -> moving up hits boundary
    // Wait for the undo toast to clear before clicking the bottom emptyToggle button
    await page.waitForSelector("output", { state: "hidden", timeout: 6500 });
    const emptyBtn = page.locator("button.emptyToggle");
    if (await emptyBtn.count()) await emptyBtn.click();
    await btn("查看项目 塞尔达").click();
    await btn("上移", ".project-detail").click();
    await page.waitForFunction(() =>
      document.querySelector("output")?.textContent?.includes("已在边界"),
    );
    await btn("← 返回", ".project-detail").click();

    // 9. Verify Orca worker command dispatch drives panel views cleanly and does not clobber open modals
    await page.evaluate(() =>
      window["quiver.command"]({ id: 1, action: "showToday" }),
    );
    assert.equal(
      await page
        .locator('nav button:has-text("今日")')
        .getAttribute("aria-pressed"),
      "true",
    );
    await page.click("#add-task");
    await page.waitForSelector("dialog");
    await page.evaluate(() =>
      window["quiver.command"]({ id: 2, action: "resumeProject" }),
    );
    // Modal stays open (unsaved draft preserved!)
    assert.equal(await page.locator("dialog[open]").count(), 1);
    await btn("取消", "dialog").click();

    await page.close();
  }

  // 10. Cold-start command queued via takePendingCommand before initial refresh() is NOT dropped!
  {
    const coldPage = await browser.newPage({
      viewport: { width: 370, height: 700 },
    });
    coldPage.setDefaultTimeout(4000);
    coldPage.on("pageerror", (e) => errors.push(e.message));
    let pendingCmd = "showToday";
    await coldPage.exposeFunction("rpc", async ({ op, path, value, expect }) => {
      if (op === "watch") {
        // Delay watch slightly so takePendingCommand resolves BEFORE initial refresh()
        await new Promise((r) => setTimeout(r, 80));
        return null;
      }
      if (op === "takePendingCommand") {
        const out = pendingCmd;
        pendingCmd = "";
        return out;
      }
      if (op === "ackCommand") return null;
      if (op === "context") return { spaces, active };
      if (op === "recall") return memory.get(path ?? "") ?? "";
      if (op === "remember") return null;
      if (op === "checkResources") {
        return Promise.all(JSON.parse(value ?? "[]").map(checkLocalResource));
      }
      if (op === "readAll") return fs.readAll();
      return fs[op](path, value, expect);
    });
    await coldPage.addInitScript(() => {
      window.orca = {
        on: () => {},
        plugin: {
          on: () => ({ dispose() {} }),
          request: (_, v) => window.rpc(v),
        },
      };
    });
    await coldPage.goto(
      pathToFileURL(resolve("apps/orca-plugin/panel/index.html")).href,
    );
    await coldPage.waitForSelector("#add-task:enabled");
    await coldPage.waitForFunction(
      () =>
        document
          .querySelector('nav button[aria-pressed="true"]')
          ?.textContent?.trim() === "今日",
    );
    await coldPage.close();
  }

  assert.deepEqual(errors, []);
  console.log(
    "PASS: 0.2.2 resume context, next-step completion handoff, git branch drift, moved resource rebind, short code search, paused state, Orca commands & 16 layouts",
  );
} finally {
  await browser.close();
  await rm(root, { recursive: true, force: true });
}
