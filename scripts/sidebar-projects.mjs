import assert from "node:assert/strict";
import { mkdtemp, rm, readdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import { Store, space, capture } from "../packages/core/index.ts";
import { NodeFsAdapter } from "../packages/core/node.ts";
const root = await mkdtemp(join(tmpdir(), "quiver-project-test-"));
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const fs = new NodeFsAdapter(root),
    store = new Store(fs, "test"),
    errors = [];
  const spaces = ["主仓库", "消融实验", "论文写作", "可视化", "空白环境"].map(
    (name, i) => ({
      id: "host" + i,
      name: "Atlas / " + name,
      branch: ["main", "experiment", "paper", "viz", "none"][i],
      path: "demo",
    }),
  );
  const w = space("图检索实验");
  w.bindings = spaces.slice(0, 3).map((s) => ({
    type: "orca-workspace",
    workspaceId: s.id,
    displayName: s.name,
    branch: s.branch,
  }));
  await store.create(w);
  const v = space("游戏约定");
  v.domainId = "games";
  await store.create(v);
  const a = capture("归档前的任务", w.id),
    b = capture("今日收集"),
    c = capture("未归类链接");
  a.dueAt = b.dueAt = new Date().toLocaleDateString("sv-SE");
  c.notes = "保留备注";
  await store.create(a);
  await store.create(b);
  await store.create(c);
  const raw = () => readFile(join(root, "workspaces", w.id + ".json"), "utf8");
  const initial = await raw();
  const memory = new Map();
  let active = "host0";
  // Orca sidebar regression (Desktop now lives in Apple Liquid Glass Widget, tested by sidebar-desktop.mjs)
  for (const desktop of [false]) {
    const page = await browser.newPage({
      viewport: { width: 370, height: 700 },
    });
    page.setDefaultTimeout(3200);
    page.on("pageerror", (e) => errors.push(e.message));
    const btn = (name, sel = "body") =>
      page.locator(sel).getByRole("button", { name, exact: true }).first();
    const click = async (name, sel) => btn(name, sel).click();
    await page.exposeFunction("rpc", async ({ op, path, value, expect }) => {
      if (op === "watch") return null;
      if (op === "context") return { spaces, active };
      if (op === "recall") return memory.get(path) ?? "";
      if (op === "remember") {
        memory.set(path, value);
        return null;
      }
      if (op === "open") {
        active = path;
        return { opened: true };
      }
      return fs[op](path, value, expect);
    });
    await page.addInitScript((desktop) => {
      if (desktop)
        window.__TAURI__ = {
          core: { invoke: (_, v) => window.rpc(v) },
          event: {
            listen: async (k, f) => {
              window[k] = f;
            },
          },
        };
      else
        window.orca = {
          on: (k, f) => (window[k] = f),
          plugin: {
            on: (k, f) => {
              window.changed = f;
              return { dispose() {} };
            },
            request: (_, v) => window.rpc(v),
          },
        };
    }, desktop);
    await page.goto(
      pathToFileURL(
        resolve(
          desktop
            ? "apps/desktop/dist/index.html"
            : process.env.QUIVER_TEST_ORCA_PANEL ||
                "apps/orca-plugin/panel/index.html",
        ),
      ).href,
    );
    await page.waitForSelector("#add-task:enabled");
    assert.equal(
      (await readdir(join(root, "workspaces"))).filter((p) =>
        p.endsWith(".json"),
      ).length,
      2,
    );
    if (!desktop) assert.equal(await raw(), initial);
    await click("项目", "nav");
    await click("查看项目 图检索实验");
    assert.equal(await page.locator(".binding").count(), 3);
    for (const [width, height] of [
      [280, 500],
      [348, 620],
      [370, 700],
      [420, 900],
    ])
      for (const colorScheme of ["dark", "light"]) {
        await page.setViewportSize({ width, height });
        await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
        if (!desktop)
          await page.evaluate(
            (colorScheme) => window.theme({ colorScheme }),
            colorScheme,
          );
        const dims = await page.evaluate(() => {
          const d = document.querySelector(".project-detail");
          return [
            d.scrollWidth - d.clientWidth,
            document.body.scrollWidth - innerWidth,
            document.querySelectorAll(".binding")[2].getBoundingClientRect()
              .bottom <= innerHeight,
          ];
        });
        assert.deepEqual(
          dims,
          [0, 0, true],
          JSON.stringify({ desktop, width, colorScheme, dims }),
        );
        if (width === 280 && colorScheme === "light")
          await page.screenshot({
            path: join(tmpdir(), "quiver020-detail-" + desktop + ".png"),
          });
      }
    if (desktop) {
      assert.equal(await page.locator(".binding button:enabled").count(), 0);
      await page.close();
      continue;
    }
    await page.locator(".binding").nth(1).locator("button").first().click();
    await page.locator(".binding").nth(1).getByText("● 当前").waitFor();
    assert.equal(active, "host1");
    assert.equal(await raw(), initial);
    await click("解绑", ".binding");
    await click("解除关联", "dialog");
    await page.waitForFunction(
      () => document.querySelectorAll(".binding").length === 2,
    );
    assert.equal((await store.load()).items.length, 3);
    await click("撤销", "output");
    await page.waitForFunction(
      () => document.querySelectorAll(".binding").length === 3,
    );
    await click("＋ 关联");
    await page.locator("dialog button", { hasText: "可视化" }).click();
    await click("关联", "dialog");
    await page.waitForFunction(
      () => document.querySelectorAll(".binding").length === 4,
    );
    await click("← 返回");
    await page.locator("nav button").nth(1).click();
    await click("批量整理");
    await click("全选");
    await click("移入项目", ".scope");
    await page.selectOption("dialog select", w.id);
    await click("移入项目", "dialog");
    await page.getByText("收集箱已清空", { exact: true }).waitFor();
    assert.equal(
      (await store.load()).items.filter((t) => t.workspaceId === w.id).length,
      3,
    );
    await click("撤销", "output");
    await page.locator("article").first().waitFor();
    const movedBack = (await store.load()).items.find((t) => t.id === c.id);
    assert.equal(movedBack.notes, c.notes);
    assert.equal(movedBack.workspaceId, null);
    await page.keyboard.press("n");
    await page.fill("dialog input[aria-label=标题]", "快速收集");
    await page.keyboard.press("Enter");
    await page.locator(".task", { hasText: "快速收集" }).waitFor();
    await click("项目", "nav");
    await page.selectOption(".scope select", "games");
    await click("查看项目 游戏约定");
    await click("← 返回");
    await page.selectOption(".scope select", "");
    await page.locator(".dates [aria-current=date]").click();
    assert.equal(await page.locator("article").count(), 2);
    await page.keyboard.press("Escape");
    await click("查看项目 图检索实验");
    await click("归档", ".project-detail");
    await click("归档", "dialog");
    await click("恢复项目");
    await page.locator(".binding").first().getByText("解绑").waitFor();
    await click("解绑", ".binding");
    await click("解除关联", "dialog");
    await page.waitForFunction(
      () => document.querySelectorAll(".binding").length === 3,
    );
    await click("← 返回");
    active = "host4";
    await page.evaluate(() => window.changed());
    await click("关联当前工作区");
    await click("暂不关联", "dialog");
    await page.reload();
    await page.waitForSelector("#add-task:enabled");
    assert.equal(await btn("关联当前工作区").count(), 0);
    await page.close();
  }
  assert.deepEqual(errors, []);
  console.log(
    "PASS: project selection, link/unlink, move/undo, archive, domain, enter, 16 detail layouts",
  );
} finally {
  await browser.close();
  await rm(root, { recursive: true, force: true });
}
