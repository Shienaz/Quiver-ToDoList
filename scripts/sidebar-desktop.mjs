// node --import tsx scripts/sidebar-desktop.mjs (after pnpm build)
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import {
  MemoryStorageAdapter,
  Store,
  capture,
  obsidianSource,
  resourceRef,
  space,
  toObsidianNoteLink,
} from "../packages/core/index.ts";

const screenshotDir = process.env.QUIVER_SCREENSHOT_DIR || "";
if (screenshotDir) mkdirSync(screenshotDir, { recursive: true });

const browser = await chromium.launch({ channel: "chrome", headless: true });
const errors = [];

try {
  // 1. Verify Orca sidebar stays 100% isolated from Desktop Liquid Glass UI
  {
    const fs = new MemoryStorageAdapter();
    const page = await browser.newPage({
      viewport: { width: 348, height: 620 },
      reducedMotion: "reduce",
    });
    page.on("pageerror", (e) => errors.push(e.message));
    await page.exposeFunction("rpc", async ({ op, path, value, expect }) => {
      if (op === "watch" || op === "recall" || op === "takePendingCommand")
        return "";
      if (op === "context") return { spaces: [], active: "" };
      if (op === "readAll") return fs.readAll();
      return fs[op](path, value, expect);
    });
    await page.addInitScript(() => {
      window.orca = {
        on: () => {},
        plugin: {
          on: () => ({ dispose() {} }),
          request: (_, v) => window.rpc(v),
        },
      };
    });
    await page.goto(
      pathToFileURL(resolve("apps/orca-plugin/panel/index.html")).href,
    );
    await page.waitForSelector("#add-task:enabled");
    assert.equal(await page.locator(".lg-shell").count(), 0);
    assert.equal(await page.locator(".cfg-shell").count(), 0);
    assert.equal(await page.locator('[aria-label="番茄专注"]').count(), 0);
    await page.close();
  }

  // Shared mock store & Desktop state for Widget + Settings full-flow E2E
  const fs = new MemoryStorageAdapter();
  const store = new Store(fs, "desktop");
  const fixtureTime = new Date(2026, 11, 27, 9, 41);
  const today = fixtureTime.toLocaleDateString("sv-SE");

  const srcCfg = obsidianSource("研究笔记", "E:\\Vault\\Research", {
    excludeDirs: ["Private"],
    vaultName: "Vault",
  });
  await store.updateMeta((m) => ({
    ...m,
    preferences: { ...m.preferences, obsidianSources: [srcCfg] },
  }));

  const repoEntry = resourceRef("repo", "实验代码仓", "E:\\Code\\PaperRepo", "main");
  const research = {
    ...space("大论文"),
    domainId: "research",
    codePrefix: "PAPER",
    goal: "完成检索消融实验与图表复核",
  };
  const task1 = {
    ...capture("核对检索实验表格", research.id),
    shortCode: "PAPER-1",
    dueAt: today,
    estimatedMinutes: 30,
    energyLevel: "medium",
    cooldownFriendly: true,
    remindAt: new Date(fixtureTime.getTime() + 3600_000).toISOString(),
    links: [
      toObsidianNoteLink(srcCfg, {
        sourceId: srcCfg.id,
        relativePath: "experiments/table.md",
        line: 12,
        heading: "消融实验",
        rawLine: "- [ ] 核对检索实验表格",
        title: "核对检索实验表格",
        status: "todo",
        isSubtask: false,
        tags: [],
        dueAt: today,
        lineHash: "lh1",
        textHash: "th1",
        contextHash: "ch1",
        fileHash: "fh1",
        vaultName: "Vault",
        vaultRelPath: "Research/experiments/table.md",
      }),
    ],
  };
  const task2 = {
    ...capture("给组会准备一页结论图", null),
    shortCode: "INB-1",
    estimatedMinutes: 15,
    energyLevel: "low",
  };
  const deletedTask = {
    ...capture("已删草稿任务", null),
    shortCode: "INB-2",
    deletedAt: new Date().toISOString(),
  };
  research.recentContext = {
    doneSummary: "完成初版检索对比脚本",
    blockers: "等待 128 维索引结果核验",
    nextStepTaskId: task1.id,
    nextStepText: "",
    resources: [repoEntry],
    updatedAt: new Date().toISOString(),
    updatedBy: "desktop",
  };
  await store.create(research);
  await store.create(task1);
  await store.create(task2);
  await store.create(deletedTask);

  const sharedPrefs = {
    liubai: false,
    liubaiMonitor: "",
    liubaiScreens: [
      {id:"main",primary:true,label:"显示器 2 · 主屏 · 2560 × 1440",width:2560,height:1392,scale:1},
      {id:"left",primary:false,label:"显示器 1 · 左侧 · 2560 × 1600",width:2560,height:1528,scale:1.5},
    ],
    liubaiCompatibility: true,
    liubaiAvailable: true,
    liubaiLayout: [94, 8, 95, 57, 14, 92],
    miniPill: false,
    pinned: true,
    windowLayer: "top",
    clickThrough: false,
    privacyBlur: false,
    ink: "light",
    glassOpacity: 18,
    material: "glass",
  };
  const trayUpdates = [];
  const notifications = [];
  const openedSettings = [];
  const openedResources = [];
  const openedNotes = [];
  const dockCalls = [];
  let dragStarted = 0;
  let resetCalls = 0;
  let hideCalls = 0;
  let focusWidgetCalls = 0;
  let failNextCapture = false;

  function stateFor(surface) {
    return {
      surface,
      widgetMode: surface === "widget",
      ...sharedPrefs,
    };
  }

  async function installDesktopMocks(page, surface) {
    await page.exposeFunction(
      "rpc",
      async ({ cmd, op, path, value, expect, body, title }) => {
        if (cmd === "notify_reminder") {
          notifications.push({ title, body });
          return null;
        }
        if (cmd === "pick_folder") return "E:\\Vault\\Picked";
        if (cmd === "pick_file") return "E:\\Vault\\Picked\\note.md";
        if (op === "desktopState") return stateFor(surface);
        if (op === "setLiubai") {
          sharedPrefs.liubai = path === "true";
          return stateFor(surface);
        }
        if (op === "setLiubaiMonitor") {
          sharedPrefs.liubaiMonitor = path;
          return stateFor(surface);
        }
        if (op === "setLiubaiLayout") {
          sharedPrefs.liubaiLayout = JSON.parse(path);
          return stateFor(surface);
        }
        if (op === "setLiubaiCompatibility") {
          sharedPrefs.liubaiCompatibility = path === "true";
          return stateFor(surface);
        }
        if (op === "focusWidget") {
          focusWidgetCalls++;
          return null;
        }
        if (op === "openSettings") {
          openedSettings.push(path || "appearance");
          return null;
        }
        if (op === "setMiniPill") {
          sharedPrefs.miniPill = path === "true";
          return stateFor(surface);
        }
        if (op === "setWindowLayer") {
          sharedPrefs.windowLayer =
            path === "bottom" ? "bottom" : path === "normal" ? "normal" : "top";
          sharedPrefs.pinned = sharedPrefs.windowLayer === "top";
          return stateFor(surface);
        }
        if (op === "setInk") {
          sharedPrefs.ink = path === "dark" ? "dark" : "light";
          return stateFor(surface);
        }
        if (op === "setGlassOpacity") {
          sharedPrefs.glassOpacity = Number(path);
          return stateFor(surface);
        }
        if (op === "setMaterial") {
          sharedPrefs.material = path;
          return stateFor(surface);
        }
        if (op === "setClickThrough") {
          sharedPrefs.clickThrough = path === "true";
          return stateFor(surface);
        }
        if (op === "setPrivacyBlur") {
          sharedPrefs.privacyBlur = path === "true";
          return stateFor(surface);
        }
        if (op === "dockWindow") {
          dockCalls.push(path);
          return stateFor(surface);
        }
        if (op === "pin") {
          sharedPrefs.pinned = !sharedPrefs.pinned;
          sharedPrefs.windowLayer = sharedPrefs.pinned ? "top" : "normal";
          return sharedPrefs.pinned;
        }
        if (op === "resetPosition") {
          resetCalls++;
          sharedPrefs.clickThrough = false;
          sharedPrefs.miniPill = false;
          return stateFor(surface);
        }
        if (op === "startDrag") {
          dragStarted++;
          return null;
        }
        if (op === "hideWindow") {
          hideCalls++;
          return null;
        }
        if (op === "setTrayStatus") {
          trayUpdates.push(path);
          return null;
        }
        if (op === "settings")
          return { root: "C:\\QuiverTasks", shortcut: "Alt+Shift+Q" };
        if (op === "configure") return null;
        if (op === "checkResources") {
          const arr = JSON.parse(value);
          return arr.map((r) => ({
            exists: true,
            kind: "dir",
            branch: "exp-ablation",
            branchChanged: r.recordedBranch === "main",
            canOpen: true,
          }));
        }
        if (op === "openResource") {
          openedResources.push(JSON.parse(value));
          return { ok: true };
        }
        if (op === "scanObsidianSource") {
          return {
            sourceId: srcCfg.id,
            scannedFiles: 3,
            excludedEntries: 1,
            skippedSymlinks: 0,
            truncated: false,
            vaultName: "Vault",
            tasks: [
              {
                sourceId: srcCfg.id,
                relativePath: "experiments/new.md",
                line: 4,
                heading: "待办",
                rawLine: "- [ ] 补跑基线对比",
                title: "补跑基线对比",
                status: "todo",
                isSubtask: false,
                tags: ["实验"],
                dueAt: today,
                lineHash: "lh-new",
                textHash: "th-new",
                contextHash: "ch-new",
                fileHash: "fh-new",
                vaultName: "Vault",
                vaultRelPath: "Research/experiments/new.md",
              },
            ],
          };
        }
        if (op === "verifyObsidianNote") {
          return {
            status: "exact",
            fileChanged: false,
            currentPath: "experiments/table.md",
            currentLine: 12,
            currentHeading: "消融实验",
            vaultName: "Vault",
            vaultRelPath: "Research/experiments/table.md",
          };
        }
        if (op === "openObsidianNote") {
          openedNotes.push(JSON.parse(value));
          return { ok: true, via: "obsidian" };
        }
        if (op === "readAll") return fs.readAll();
        if (failNextCapture && op === "conditionalWrite" && expect?.mode === "create") {
          failNextCapture = false;
          throw Error("simulated write failure");
        }
        return fs[op](path, value, expect);
      },
    );

    await page.addInitScript(() => {
      window.__listeners = {};
      window.__taskReads = 0;
      window.__TAURI__ = {
        core: {
          invoke: async (cmd, args) => {
            if (cmd === "liubai_frame") {
              window.__pixels = args;
              window.__frames = (window.__frames || 0) + 1;
              return;
            }
            const result = await window.rpc({ cmd, ...(args || {}) });
            if (args?.op === "readAll") window.__taskReads++;
            return result;
          },
        },
        event: {
          listen: async (k, f) => {
            window.__listeners[k] = f;
            return () => {};
          },
        },
      };
    });
  }

  async function checkOverflow(page, label, viewports, selectors) {
    for (const [width, height] of viewports) {
      await page.setViewportSize({ width, height });
      const overflow = await page.evaluate(
        (sel) =>
          Array.from(document.querySelectorAll(sel))
            .filter((n) => n.clientWidth && n.scrollWidth > n.clientWidth + 1)
            .map((n) => [n.tagName, n.className, n.clientWidth, n.scrollWidth]),
        selectors,
      );
      assert.deepEqual(
        overflow,
        [],
        `${label} ${width}x${height} overflow=${JSON.stringify(overflow)}`,
      );
    }
  }

  async function shoot(page, filename, wallpaperCss) {
    if (!screenshotDir) return;
    if (wallpaperCss) {
      await page.evaluate((bg) => {
        document.documentElement.style.setProperty("background", bg, "important");
      }, wallpaperCss);
    }
    await page.screenshot({ path: resolve(screenshotDir, filename) });
    if (wallpaperCss) {
      await page.evaluate(() => {
        document.documentElement.style.removeProperty("background");
      });
    }
  }

  // 2. Primary Window: Unified Transparent Apple Liquid Glass Widget + ALL 6 Fused Modules
  {
    const page = await browser.newPage({
      viewport: { width: 360, height: 580 },
      screen: { width: 1440, height: 900 },
      reducedMotion: "reduce",
    });
    page.on("pageerror", (e) => errors.push(e.message));
    page.setDefaultTimeout(5000);
    await page.clock.install({ time: fixtureTime });
    await installDesktopMocks(page, "widget");

    await page.goto(
      pathToFileURL(resolve("apps/desktop/dist/index.html")).href,
    );
    await page.waitForSelector(".lg-shell");
    await page.waitForSelector(".lg-row-title:has-text('核对检索实验表格')");

    // Decode exactly the RGBA message consumed by the Windows shell, with no
    // filesystem access or changes to the user's wallpaper.
    const frames = await page.evaluate(() => {
      const state = (patch) => window.__listeners["desktop-state"]({ payload: { surface: "widget", ...patch } });
      state({ liubai: true });
      const message = window.__pixels;
      const header = new DataView(message.buffer);
      const preview = document.createElement("div");
      preview.id = "liubai-fixture";
      preview.style.cssText = "position:fixed;inset:0;z-index:99999;background:linear-gradient(135deg,#2b383d,#596853)";
      document.body.append(preview);
      let offset = 4;
      const lengths = [];
      for (const [x,y] of [[94,8],[95,57],[14,92]]) {
        const canvas = document.createElement("canvas");
        canvas.width = header.getUint32(offset, true);
        canvas.height = header.getUint32(offset + 4, true);
        offset += 8;
        const pixels = new Uint8ClampedArray(message.buffer, offset, canvas.width * canvas.height * 4);
        lengths.push(pixels.some((b,i) => (i % 4 === 3) && b > 0));
        canvas.getContext("2d").putImageData(new ImageData(pixels, canvas.width, canvas.height), 0, 0);
        canvas.style.cssText = `position:absolute;left:${x}%;top:${y}%;transform:translate(-${x}%,-${y}%)`;
        preview.append(canvas);
        offset += pixels.length;
      }
      const count = window.__frames;
      window.__listeners["liubai-tick"]({});
      const unchanged = count === window.__frames;
      state({ liubaiMonitor: "left" });
      const scaled = new DataView(window.__pixels.buffer).getUint32(4, true);
      if (scaled !== Math.round(header.getUint32(4, true) * 1.5)) throw new Error("wrong monitor DPI");
      state({ liubaiMonitor: "" });
      state({ privacyBlur: true });
      const privatePixels = window.__pixels;
      const meta = new DataView(privatePixels.buffer);
      const privateOk = meta.getUint32(0, true) === 1 &&
        privatePixels.length === 12 + 4 * meta.getUint32(4, true) * meta.getUint32(8, true);
      state({ privacyBlur: false, liubai: false });
      return [lengths, offset === message.byteLength, unchanged, privateOk];
    });
    assert.deepEqual(frames, [[true,true,true],true,true,true]);
    if (screenshotDir) {
      await page.setViewportSize({ width: 1440, height: 900 });
      await shoot(page, "liubai.png");
      await page.setViewportSize({ width: 360, height: 580 });
    }
    await page.evaluate(() => document.getElementById("liubai-fixture").remove());
    await page.evaluate(() => window.__listeners["desktop-state"]({ payload: { surface: "widget", liubai: true } }));
    await page.keyboard.press("Escape");
    await page.waitForTimeout(50);
    assert.equal(hideCalls, 1);
    hideCalls = 0;
    await page.evaluate(() => window.__listeners["desktop-state"]({ payload: { surface: "widget", liubai: false } }));

    // Verify valid Apple Liquid Glass CSS optical layers (zero silently dropped light-dark gradients!)
    const optics = await page.evaluate(() => {
      const s = document.querySelector(".lg-shell");
      return {
        surface: document.documentElement.dataset.surface,
        ink: document.documentElement.dataset.ink,
        material: document.documentElement.dataset.material,
        veil: getComputedStyle(document.documentElement)
          .getPropertyValue("--lg-veil")
          .trim(),
        bg: getComputedStyle(s).backgroundImage,
        before: getComputedStyle(s, "::before").backgroundImage,
        after: getComputedStyle(s, "::after").backgroundImage,
      };
    });
    assert.equal(optics.surface, "widget");
    assert.equal(optics.ink, "light");
    assert.equal(optics.material, "glass");
    assert.equal(optics.veil, "0.18");
    assert.match(optics.bg, /linear-gradient/);
    assert.match(optics.before, /radial-gradient/);
    assert.match(optics.after, /radial-gradient/);

    // Verify stray settings-window desktop-state event NEVER corrupts widget mode!
    await page.evaluate(() => {
      window.__listeners["desktop-state"]?.({
        payload: {
          surface: "settings",
          widgetMode: false,
          miniPill: false,
          pinned: false,
          clickThrough: false,
          privacyBlur: false,
          ink: "dark",
          glassOpacity: 40,
          material: "solid",
        },
      });
    });
    assert.equal(
      await page.evaluate(() => document.documentElement.dataset.ink),
      "light",
    );
    assert.equal(
      await page.evaluate(() => document.documentElement.dataset.material),
      "glass",
    );

    // Multi-wallpaper visual captures (Dark, Colorful, Bright White + Ink Inversion, Solid Fallback)
    await shoot(
      page,
      "01-dark-wallpaper-white-ink.png",
      "radial-gradient(circle at 20% 20%, #2c3e75 0%, #171c30 48%, #0b0e17 100%)",
    );
    await shoot(
      page,
      "02-colorful-wallpaper-white-ink.png",
      "linear-gradient(135deg, #ff6b6b 0%, #7c3aed 48%, #06b6d4 100%)",
    );

    // Click Ink Inversion -> deep obsidian ink for bright white wallpaper
    await page
      .getByRole("button", { name: "切换深色墨字（适配亮色壁纸）" })
      .click();
    assert.equal(sharedPrefs.ink, "dark");
    assert.equal(
      await page.evaluate(() => document.documentElement.dataset.ink),
      "dark",
    );
    await shoot(
      page,
      "03-bright-white-wallpaper-dark-ink.png",
      "radial-gradient(circle at 18% 18%, #ffffff 0%, #eef5ff 55%, #f8f0ff 100%)",
    );

    // Verify zero overflow in dark-ink mode across compact..wide sizes
    await checkOverflow(
      page,
      "widget-dark-ink",
      [
        [300, 480],
        [320, 520],
        [360, 580],
        [420, 660],
      ],
      ".lg-shell, .lg-topbar, .lg-context-strip, .lg-tool-pills, .lg-capture, .lg-dock",
    );

    // Switch back to default light-ink
    await page.setViewportSize({ width: 360, height: 580 });
    await page.getByRole("button", { name: "切换浅色白字" }).click();
    assert.equal(sharedPrefs.ink, "light");

    // Capture Solid Fallback screenshot via state broadcast
    await page.evaluate(() => {
      window.__listeners["desktop-state"]?.({
        payload: {
          surface: "widget",
          widgetMode: true,
          miniPill: false,
          pinned: true,
          clickThrough: false,
          privacyBlur: false,
          ink: "light",
          glassOpacity: 18,
          material: "solid",
        },
      });
    });
    assert.equal(
      await page.evaluate(() => document.documentElement.dataset.material),
      "solid",
    );
    await shoot(page, "04-solid-fallback.png");
    await page.evaluate(() => {
      window.__listeners["desktop-state"]?.({
        payload: {
          surface: "widget",
          widgetMode: true,
          miniPill: false,
          pinned: true,
          clickThrough: false,
          privacyBlur: false,
          ink: "light",
          glassOpacity: 18,
          material: "glass",
        },
      });
    });

    // Drag header invokes startDrag
    await page.locator(".lg-clock").dispatchEvent("mousedown", { button: 0 });
    assert.equal(dragStarted, 1);

    // Expand compact week calendar drawer & capture screenshot
    await page.getByRole("button", { name: "周历", exact: true }).click();
    await page.waitForSelector(".lg-cal-wrap .dates button");
    await shoot(
      page,
      "06-calendar-expanded.png",
      "radial-gradient(circle at 22% 18%, #3551a8 0%, #1a2140 55%, #0e1120 100%)",
    );
    await page.getByRole("button", { name: "周历", exact: true }).click();

    // Expand Manual Focus recommender & verify recommendation appears
    await page.getByRole("button", { name: "专注推荐", exact: true }).click();
    await page.waitForSelector(".focus-list button");
    assert.match(await page.innerText(".focus-list"), /核对检索实验表格/);
    await page.getByRole("button", { name: "专注推荐", exact: true }).click();

    // Expand Search & filter by short code PAPER-1
    await page.getByRole("button", { name: "搜索", exact: true }).click();
    await page.fill("#widget-search-input", "PAPER-1");
    assert.match(await page.innerText(".lg-body"), /核对检索实验表格/);
    await page.getByRole("button", { name: "清空搜索" }).click();
    await page.getByRole("button", { name: "搜索", exact: true }).click();

    // Obsidian verified note jump directly from widget row
    await page.locator(".lg-mini-chip:has-text('笔记')").click();
    assert.equal(openedNotes.length, 1);
    assert.equal(openedNotes[0].relativePath, "experiments/table.md");

    // Snooze reminder directly from widget row
    await page.locator(".lg-mini-chip:has-text('提醒')").click();
    await page.waitForSelector(".lg-modal");
    await page.getByRole("button", { name: "延后 30 分钟", exact: true }).click();
    await page.waitForSelector(".lg-overlay", { state: "hidden" });

    // Open In-Place Task Editor Subpage (replaces top bar!) & capture screenshot
    await page.locator(".lg-row-title:has-text('核对检索实验表格')").click();
    await page.waitForSelector(".lg-subpage");
    assert.match(await page.innerText(".lg-topbar"), /PAPER-1/);
    await page.click(".lg-subpage details summary");
    await shoot(
      page,
      "07-task-editor-subpage.png",
      "radial-gradient(circle at 22% 18%, #3551a8 0%, #1a2140 55%, #0e1120 100%)",
    );

    // Test 3-way conflict merge overlay inside Task Editor Subpage!
    const titleField = page.locator('.lg-subpage input[aria-label="标题"]');
    const draft = "核对检索实验表格（桌面更新）";
    await titleField.fill(draft);
    await page.evaluate(() => {
      for (const patch of [{ material: "ink" }, { miniPill: true }, { miniPill: false }, { material: "glass" }]) {
        window.__listeners["desktop-state"]({ payload: { surface: "widget", ...patch } });
      }
    });
    assert.equal(await titleField.inputValue(), draft);
    const remoteClient = new Store(fs, "orca");
    const remoteCurrent = (await remoteClient.load()).items.find(
      (i) => i.id === task1.id,
    );
    await remoteClient.update(remoteClient.baselineOf(remoteCurrent), {
      ...remoteCurrent,
      notes: "Orca 并发补充了备注",
    });
    const prevReads = await page.evaluate(() => {
      window.__listeners.changed({});
      return window.__taskReads;
    });
    await page.clock.runFor(300);
    await page.waitForFunction((count) => window.__taskReads > count, prevReads);
    assert.equal(await titleField.inputValue(), draft);
    await page.getByRole("button", { name: "保存", exact: true }).click();
    await page.waitForSelector(".lg-modal:has-text('检测到双端版本冲突')");
    await page
      .getByRole("button", { name: "合并保存（保留非冲突改动）", exact: true })
      .click();
    await page.waitForSelector(".lg-dock");
    const mergedTask = (await store.load()).items.find((i) => i.id === task1.id);
    assert.equal(mergedTask.title, "核对检索实验表格（桌面更新）");
    assert.equal(mergedTask.notes, "Orca 并发补充了备注");

    // Projects Tab -> In-Place Project Detail & "Resume Last Work" + Git Branch Drift Overlay!
    const dock = page.locator(".lg-dock");
    await dock.getByRole("button", { name: "项目", exact: true }).click();
    await page.locator(".lg-proj-main:has-text('大论文')").click();
    await page.waitForSelector(".lg-subpage");
    assert.match(await page.innerText(".lg-subpage"), /完成初版检索对比脚本/);
    assert.match(await page.innerText(".lg-subpage"), /实验代码仓/);
    await shoot(
      page,
      "08-project-resume-subpage.png",
      "radial-gradient(circle at 22% 18%, #3551a8 0%, #1a2140 55%, #0e1120 100%)",
    );

    // Click repo with drifted branch -> shows safe branch-drift overlay (never auto-checkout)
    await page.locator(".lg-resource-btn:has-text('实验代码仓')").click();
    await page.waitForSelector(".lg-modal:has-text('Git 分支已变化')");
    await page
      .getByRole("button", { name: /保持当前分支/ })
      .click();
    assert.equal(openedResources.length, 1);

    // Return to projects -> Inbox triage
    await page.getByRole("button", { name: "返回项目列表" }).click();
    await dock.getByRole("button", { name: /^收集箱/ }).click();
    assert.match(await page.innerText(".lg-body"), /给组会准备一页结论图/);

    // Quick-capture inside Today view
    await dock.getByRole("button", { name: "今日", exact: true }).click();
    await page.fill("#widget-quick-input", "苹果液态玻璃速记");
    failNextCapture = true;
    await page.press("#widget-quick-input", "Enter");
    await page.waitForSelector(".lg-toast:has-text('添加失败')");
    assert.equal(await page.inputValue("#widget-quick-input"), "苹果液态玻璃速记");
    await page.press("#widget-quick-input", "Enter");
    await page.waitForSelector(".lg-row-title:has-text('苹果液态玻璃速记')");
    assert.equal(await page.inputValue("#widget-quick-input"), "");

    // Embedded Pomodoro Studio -> Mini Floating Pill -> Complete 15m sprint -> actualMinutes persisted!
    await dock.getByRole("button", { name: "番茄", exact: true }).click();
    await page.getByRole("button", { name: "碎片冲刺 15/3", exact: true }).click();
    await page.locator('select[aria-label="番茄钟关联任务"]').selectOption(task1.id);
    await page.getByRole("button", { name: "开始专注", exact: true }).click();
    await page.clock.runFor(1000);
    assert.ok(trayUpdates.some((t) => t.startsWith("Quiver · 专注")));

    // Collapse to Mini Floating Pill (328x58) & capture screenshot
    await page.getByRole("button", { name: "折叠为极简胶囊条 (M)" }).click();
    assert.equal(sharedPrefs.miniPill, true);
    await page.waitForSelector(".lg-pill-bar");
    await checkOverflow(page, "mini-pill", [[328, 58]], ".lg-shell, .lg-pill-bar");
    await shoot(
      page,
      "05-mini-pill-capsule.png",
      "linear-gradient(125deg, #2c3e75 0%, #171c30 60%, #0b0e17 100%)",
    );

    // Expand back from Mini Pill
    await page.setViewportSize({ width: 360, height: 580 });
    await page.getByRole("button", { name: "展开桌面挂件 (M)" }).click();
    assert.equal(sharedPrefs.miniPill, false);

    // Fast-forward 15 minutes -> Pomodoro completes, records actualMinutes & private notification!
    await page.clock.runFor(15 * 60_000 + 500);
    await page.waitForSelector(".lg-pomo-complete");
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].title, "Quiver · 番茄钟");
    assert.ok(!notifications[0].body.includes("核对检索实验表格"));
    const afterPomo = (await store.load()).items.find((i) => i.id === task1.id);
    assert.equal(afterPomo.actualMinutes, 15);
    assert.equal(afterPomo.focusSessions.length, 1);

    // Settings icon opens lightweight Settings window; Hide button invokes hideWindow
    await page.getByRole("button", { name: "打开设置" }).click();
    assert.equal(openedSettings.at(-1), "appearance");
    await page.getByRole("button", { name: "隐藏挂件到托盘" }).click();
    assert.equal(hideCalls, 1);

    await page.close();
  }

  // 3. Lightweight Native Settings Utility Window (?window=settings — ZERO task workbench!)
  {
    const page = await browser.newPage({
      viewport: { width: 420, height: 600 },
      reducedMotion: "reduce",
    });
    page.on("pageerror", (e) => errors.push(e.message));
    page.setDefaultTimeout(5000);
    await installDesktopMocks(page, "settings");

    await page.goto(
      pathToFileURL(resolve("apps/desktop/dist/index.html")).href +
        "?window=settings&section=appearance",
    );
    await page.waitForSelector(".cfg-shell");
    assert.equal(await page.locator(".lg-shell").count(), 0);
    assert.equal(await page.locator("#add-task").count(), 0);

    // Tab 1: Appearance & Docking controls
    await page.getByRole("button", { name: "留白桌面", exact: true }).click();
    await page.waitForSelector(".cfg-scene");
    const monitor = page.getByRole("combobox", {name:"留白显示器"});
    assert.equal(await monitor.inputValue(), "");
    assert.equal(await monitor.locator("option").count(), 3);
    await monitor.selectOption("left");
    await page.waitForFunction(() => document.querySelector(".cfg-screen select").value === "left");
    assert.equal(sharedPrefs.liubaiMonitor, "left");
    await page.evaluate((screens) => window.__listeners["desktop-state"]({
      payload: {surface:"settings",liubaiScreens:screens},
    }), sharedPrefs.liubaiScreens.slice(0,1));
    await page.waitForSelector(".cfg-group small:has-text('重新连接')");
    assert.equal(await monitor.inputValue(), "left");
    await page.evaluate((screens) => window.__listeners["desktop-state"]({
      payload: {surface:"settings",liubaiScreens:screens},
    }), sharedPrefs.liubaiScreens);
    assert.equal(await monitor.inputValue(), "left");
    assert.match(await monitor.locator("option:checked").innerText(), /左侧/);
    await checkOverflow(page, "liubai-displays", [[360,540],[460,650]], ".cfg-screen,.cfg-scene,.cfg-body");
    await page.getByRole("button", { name: "图标下方", exact: true }).click();
    await page.waitForSelector('button[aria-pressed="true"]:has-text("图标下方")');
    assert.equal(sharedPrefs.liubaiCompatibility, false);
    await page.getByRole("button", { name: "兼容显示", exact: true }).click();
    await page.waitForSelector('button[aria-pressed="true"]:has-text("兼容显示")');
    assert.equal(sharedPrefs.liubaiCompatibility, true);
    await shoot(page, "liubai-settings.png");
    const clockMarker = page.locator('[data-tile="0"]');
    await clockMarker.press("ArrowLeft");
    await page.waitForFunction(() => document.querySelector('[data-tile="0"]').style.left === "92%");
    assert.equal(sharedPrefs.liubaiLayout[0], 92);
    const rect = await clockMarker.boundingBox();
    await page.mouse.move(rect.x + 10, rect.y + 10);
    await page.mouse.down();
    await page.mouse.move(rect.x - 50, rect.y + 35, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(100);
    assert.ok(sharedPrefs.liubaiLayout[0] < 90);
    await page.getByRole("button", { name: "仅显示时钟" }).click();
    await page.waitForSelector('[data-tile="1"]', {state: "detached"});
    await page.getByRole("button", { name: "恢复内容" }).click();
    await page.waitForSelector('[data-tile="2"]');
    await page.getByRole("button", { name: "默认布局" }).click();
    await page.getByRole("button", { name: "桌面挂件", exact: true }).click();
    await page.waitForSelector(".cfg-scene", {state: "detached"});
    assert.equal(sharedPrefs.liubai, false);
    await page.locator('input[aria-label="玻璃雾度"]').fill("26");
    await page.locator('input[aria-label="玻璃雾度"]').dispatchEvent("change");
    assert.equal(sharedPrefs.glassOpacity, 26);
    await page.getByRole("button", { name: "深色墨字（亮/白壁纸）", exact: true }).click();
    assert.equal(sharedPrefs.ink, "dark");
    await page.getByRole("button", { name: "浮墨", exact: true }).click();
    assert.equal(sharedPrefs.material, "ink");
    await page.waitForSelector('[data-material="ink"][aria-pressed="true"]');
    assert.equal(await page.inputValue('input[aria-label="浮墨衬底浓度"]'), "26");
    await shoot(page, "11-ink-settings.png");

    await store.create({
      ...capture("待整理 " + "LongUnbrokenTaskTitle".repeat(4), research.id),
      dueAt: today,
      shortCode: "PAPER-9",
    });
    // Simulate a cold widget startup with the saved setting. Keep the real
    // task operations and native bridge mocked, including cross-window events.
    const widget = await browser.newPage({ viewport: { width: 392, height: 620 }, reducedMotion: "reduce" });
    widget.on("pageerror", (e) => errors.push(e.message));
    widget.setDefaultTimeout(5000);
    await widget.clock.install({ time: fixtureTime });
    await installDesktopMocks(widget, "widget");
    await widget.goto(pathToFileURL(resolve("apps/desktop/dist/index.html")).href);
    await widget.waitForSelector('html[data-material="ink"] .lg-row-title');
    const setWidget = (patch) => widget.evaluate((payload) => {
      window.__listeners["desktop-state"]({ payload: { surface: "widget", ...payload } });
    }, patch);
    for (const ink of ["light", "dark"]) {
      await setWidget({ ink });
      assert.equal(await widget.locator(".lg-shell").evaluate((s) => getComputedStyle(s).backdropFilter), "none");
      for (const [width, height] of [[300,360], [320,480], [348,620], [360,580], [392,620], [420,700]]) {
        await checkOverflow(widget, "ink " + ink, [[width, height]],
          ".lg-shell,.lg-topbar,.lg-tool-pills,.lg-capture,.lg-dock,.lg-row,.lg-row-body");
        assert.ok(await widget.evaluate(() => {
          const rect = (s) => document.querySelector(s).getBoundingClientRect();
          return rect(".lg-date").right <= rect(".lg-bar-actions").left &&
            rect(".lg-dock").bottom <= innerHeight && rect(".lg-body").height >= 56;
        }), "ink layout " + width);
        if ([300, 392].includes(width)) await shoot(widget, `ink-${ink}-${width}.png`, ink === "light"
          ? "linear-gradient(135deg, #495669, #222e3b 55%, #0f1e24)"
          : "linear-gradient(135deg, #f6faf9, #d5e3e1 60%, #9fb6c3)");
      }
    }
    const dot = widget.locator(".ink-sun");
    const cx = Number(await dot.getAttribute("cx"));
    await widget.clock.fastForward(60_000);
    assert.ok(Number(await dot.getAttribute("cx")) > cx);
    await widget.setViewportSize({ width: 392, height: 620 });
    await widget.getByRole("button", { name: "周历", exact: true }).click();
    await widget.waitForSelector(".lg-cal-wrap .dates button");
    await shoot(widget, "ink-calendar.png", "#dae5f0");
    await widget.getByRole("button", { name: "周历", exact: true }).click();
    await widget.clock.fastForward(15 * 3600_000);
    assert.match(await widget.innerText(".lg-date"), /12月28日/);
    assert.match(await widget.innerText(".lg-body"), /逾期1天/);
    assert.ok(Number(await dot.getAttribute("cx")) < cx);
    await setWidget({ privacyBlur: true });
    assert.match(await widget.locator(".lg-row-title").first().evaluate((n) => getComputedStyle(n).filter), /blur/);
    await setWidget({ privacyBlur: false, miniPill: true });
    await checkOverflow(widget, "ink pill", [[328, 58]], ".lg-shell, .lg-pill-bar");
    await shoot(widget, "ink-pill.png", "#dae5f0");
    await setWidget({ miniPill: false, material: "glass" });
    assert.equal(await widget.locator(".ink-horizon").count(), 0);
    await widget.close();
    await page.getByRole("button", { name: "高对比纯色", exact: true }).click();
    assert.equal(sharedPrefs.material, "solid");
    await page.getByRole("button", { name: "液态玻璃", exact: true }).click();
    assert.equal(sharedPrefs.material, "glass");
    await page.getByRole("button", { name: "始终置于最底端", exact: true }).click();
    assert.equal(sharedPrefs.windowLayer, "bottom");
    assert.equal(sharedPrefs.pinned, false);
    await page.getByRole("button", { name: "始终置顶", exact: true }).click();
    assert.equal(sharedPrefs.windowLayer, "top");
    assert.equal(sharedPrefs.pinned, true);
    await page.getByRole("button", { name: "右下角", exact: true }).click();
    assert.equal(dockCalls.at(-1), "bottom-right");
    await page.getByRole("button", { name: "重置挂件到主屏右上角", exact: true }).click();
    assert.equal(resetCalls, 1);
    await shoot(page, "09-settings-appearance.png");

    // Verify ZERO leakage of widget classes onto Settings window
    assert.deepEqual(
      await page.evaluate(() => ({
        surface: document.documentElement.dataset.surface,
        miniPill: document.body.classList.contains("mini-pill"),
        privacyBlur: document.body.classList.contains("privacy-blur"),
      })),
      { surface: "settings", miniPill: false, privacyBlur: false },
    );

    // Tab 2: Obsidian Read-Only Index & Scan Import
    await page.getByRole("button", { name: "Obsidian", exact: true }).click();
    await page.waitForSelector(".cfg-row strong:has-text('研究笔记')");
    await page.getByRole("button", { name: "扫描", exact: true }).click();
    await page.waitForSelector(".obsidian-scan");
    await shoot(page, "10-settings-obsidian.png");
    await page.getByRole("button", { name: "全选可导入", exact: true }).click();
    await page.getByRole("button", { name: /导入所选 \(1\)/ }).click();
    await page.waitForSelector(".cfg-row strong:has-text('研究笔记')");
    assert.ok((await store.load()).items.some((t) => t.title === "补跑基线对比"));

    // Tab 3: Reminders & DND
    await page.getByRole("button", { name: "提醒免打扰", exact: true }).click();
    await page.waitForSelector(".cfg-group h3:has-text('提醒接收端与免打扰')");
    await page.getByRole("button", { name: "保存提醒设置", exact: true }).click();

    // Tab 4: Data, Shortcut, Domains & Trash Recovery
    await page.getByRole("button", { name: "数据与系统", exact: true }).click();
    await page.waitForSelector('input[aria-label="数据目录"]');
    await page.getByRole("button", { name: "选择…", exact: true }).click();
    assert.equal(
      await page.inputValue('input[aria-label="数据目录"]'),
      "E:\\Vault\\Picked",
    );
    await page.getByRole("button", { name: "还原", exact: true }).click();
    await page.waitForTimeout(100);
    assert.equal(
      (await store.load()).items.find((t) => t.id === deletedTask.id).deletedAt,
      null,
    );

    await page.getByRole("button", { name: "回到桌面挂件", exact: true }).click();
    assert.equal(focusWidgetCalls, 1);

    await checkOverflow(
      page,
      "settings-window",
      [
        [360, 540],
        [420, 600],
      ],
      ".cfg-shell, .cfg-header, .cfg-tabs, .cfg-body",
    );
    await page.close();
  }

  assert.deepEqual(errors, []);
  console.log(
    "PASS: Liubai pixels, privacy, layout and Escape, Orca isolation, glass/ink/solid widget, ink layouts, calendar, focus, search, draft retention, conflict merge, project resume, Git drift, Obsidian, quick capture, Pomodoro, mini pill & settings",
  );
} finally {
  await browser.close();
}
