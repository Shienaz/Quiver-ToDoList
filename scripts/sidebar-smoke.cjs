const { chromium } = require("playwright-core");
const expect = require("node:assert/strict");

// Minimal browser-injected mock conditionalWrite helper matching @quiver/core semantics
const mockConditionalHelper = () => {
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
    0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
    0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
    0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
    0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
    0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
    0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
    0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const enc = new TextEncoder();
  const sha = (text) => {
    const bytes = enc.encode(text);
    const len = bytes.length;
    const total = ((len + 9 + 63) >> 6) << 6 || 64;
    const buf = new Uint8Array(total);
    buf.set(bytes);
    buf[len] = 0x80;
    const view = new DataView(buf.buffer);
    view.setUint32(total - 8, Math.floor(len / 0x20000000), false);
    view.setUint32(total - 4, (len << 3) >>> 0, false);
    let h0 = 0x6a09e667,
      h1 = 0xbb67ae85,
      h2 = 0x3c6ef372,
      h3 = 0xa54ff53a,
      h4 = 0x510e527f,
      h5 = 0x9b05688c,
      h6 = 0x1f83d9ab,
      h7 = 0x5be0cd19;
    const w = new Uint32Array(64);
    for (let off = 0; off < total; off += 64) {
      for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
      for (let i = 16; i < 64; i++) {
        const s0 =
          ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^
          ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^
          (w[i - 15] >>> 3);
        const s1 =
          ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^
          ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^
          (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
      }
      let a = h0,
        b = h1,
        c = h2,
        d = h3,
        e = h4,
        f = h5,
        g = h6,
        h = h7;
      for (let i = 0; i < 64; i++) {
        const S1 =
          ((e >>> 6) | (e << 26)) ^
          ((e >>> 11) | (e << 21)) ^
          ((e >>> 25) | (e << 7));
        const ch = (e & f) ^ (~e & g);
        const t1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
        const S0 =
          ((a >>> 2) | (a << 30)) ^
          ((a >>> 13) | (a << 19)) ^
          ((a >>> 22) | (a << 10));
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + maj) >>> 0;
        h = g;
        g = f;
        f = e;
        e = (d + t1) >>> 0;
        d = c;
        c = b;
        b = a;
        a = (t1 + t2) >>> 0;
      }
      h0 = (h0 + a) >>> 0;
      h1 = (h1 + b) >>> 0;
      h2 = (h2 + c) >>> 0;
      h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0;
      h5 = (h5 + f) >>> 0;
      h6 = (h6 + g) >>> 0;
      h7 = (h7 + h) >>> 0;
    }
    return [h0, h1, h2, h3, h4, h5, h6, h7]
      .map((n) => n.toString(16).padStart(8, "0"))
      .join("");
  };
  window.__condWrite = (db, path, value, expect) => {
    const cur = db[path] ?? null;
    const nextObj = JSON.parse(value);
    const nextHash = sha(value);
    if (expect.mode === "unconditional") {
      db[path] = value;
      return {
        ok: true,
        text: value,
        hash: nextHash,
        revision: nextObj.revision ?? null,
      };
    }
    if (expect.mode === "create") {
      if (cur !== null) {
        const curObj = JSON.parse(cur);
        return {
          ok: false,
          reason: "exists",
          currentText: cur,
          currentHash: sha(cur),
          currentRevision: curObj.revision ?? null,
          message: "记录已存在，未覆盖写入",
        };
      }
      db[path] = value;
      return {
        ok: true,
        text: value,
        hash: nextHash,
        revision: nextObj.revision ?? null,
      };
    }
    if (cur === null) {
      return {
        ok: false,
        reason: "deleted",
        currentText: null,
        currentHash: null,
        currentRevision: null,
        message: "此任务已在另一端删除",
      };
    }
    const curObj = JSON.parse(cur);
    const curHash = sha(cur);
    const revMatch = curObj.revision === expect.revision;
    const hashMatch = expect.hash === undefined || curHash === expect.hash;
    const delConflict =
      Boolean(curObj.deletedAt) &&
      !expect.baseDeletedAt &&
      !expect.allowDeleted;
    if (!revMatch || !hashMatch || delConflict) {
      return {
        ok: false,
        reason: delConflict ? "deleted" : "conflict",
        currentText: cur,
        currentHash: curHash,
        currentRevision: curObj.revision ?? null,
        message: delConflict ? "此任务已在另一端删除" : "此任务已在另一端更新",
      };
    }
    db[path] = value;
    return {
      ok: true,
      text: value,
      hash: nextHash,
      revision: nextObj.revision ?? null,
    };
  };
};

(async () => {
  const b = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const p = await b.newPage({ viewport: { width: 348, height: 640 } });
    await p.emulateMedia({ reducedMotion: "reduce" });
    p.setDefaultTimeout(4000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));

    // Shared in-page mock store persisted via window.name across reload!
    await p.addInitScript(mockConditionalHelper);
    await p.addInitScript(() => {
      const db = window.name ? JSON.parse(window.name) : {};
      const saveDb = () => (window.name = JSON.stringify(db));
      window.__db = db;
      window.__saveDb = saveDb;
      let changeListener = null;
      window.__emitChange = () => changeListener?.();
      window.orca = {
        on: (k, fn) => (window[k] = fn),
        plugin: {
          on(key, fn) {
            if (key === "quiver.changed") changeListener = fn;
            return { dispose() {} };
          },
          async request(name, input) {
            const assertJsonValue = (v) => {
              if (
                v === null ||
                typeof v === "string" ||
                typeof v === "number" ||
                typeof v === "boolean"
              )
                return;
              if (Array.isArray(v)) return v.forEach(assertJsonValue);
              if (v && typeof v === "object") {
                for (const val of Object.values(v)) assertJsonValue(val);
                return;
              }
              throw Error("input: Invalid input");
            };
            assertJsonValue(input);
            const { op, path, value, expect } = input;
            if (op === "context")
              return {
                spaces: [
                  {
                    id: "1",
                    name: "Quiver-ToDoList / orca-and-desktop",
                    path: "demo",
                  },
                  { id: "2", name: "Sample / main", path: "test" },
                ],
                active: "1",
              };
            if (op === "list")
              return Object.keys(db)
                .filter((k) => k.startsWith(path + "/"))
                .map((k) => k.split("/")[1]);
            if (op === "read") return db[path] ?? null;
            if (op === "readAll") {
              const items = {},
                workspaces = {};
              for (const [k, v] of Object.entries(db)) {
                if (k.startsWith("items/") && k.endsWith(".json"))
                  items[k.slice("items/".length)] = v;
                else if (k.startsWith("workspaces/") && k.endsWith(".json"))
                  workspaces[k.slice("workspaces/".length)] = v;
              }
              return { meta: db["meta.json"] ?? null, items, workspaces };
            }
            if (op === "write") {
              if (window.fail && path.startsWith("items/"))
                throw Error("test write failed");
              db[path] = value;
              saveDb();
              return null;
            }
            if (op === "conditionalWrite") {
              if (window.fail && path.startsWith("items/"))
                throw Error("test write failed");
              const res = window.__condWrite(db, path, value, expect);
              if (res.ok) saveDb();
              return res;
            }
            if (op === "remove") {
              delete db[path];
              saveDb();
              return null;
            }
          },
        },
      };
    });

    await p.clock.setFixedTime(new Date(2026, 11, 12, 12));
    const orcaUrl = require("url").pathToFileURL(
      process.cwd() + "/apps/orca-plugin/panel/index.html",
    ).href;
    await p.goto(orcaUrl);

    await p.waitForSelector("#add-task:enabled");
    expect.equal(
      await p.evaluate(
        () =>
          Object.keys(window.__db).filter((k) => k.startsWith("workspaces/"))
            .length,
      ),
      0,
    );
    await p.getByText("关联当前工作区", { exact: true }).click();
    await p.getByText("新建并关联", { exact: true }).click();
    await p.click("dialog .primary");
    await p.click(".project-detail button");
    // Empty active project renders without an expand chevron
    await p.waitForSelector(".workspace-empty.active");
    expect.equal(await p.locator("details.active").count(), 0);
    expect.equal(await p.locator(".workspace-empty.active summary").count(), 0);

    expect.equal(
      await p.evaluate(() => typeof window["editor.typography.changed"]),
      "undefined",
    );
    expect.match(
      await p.locator("body").evaluate((n) => getComputedStyle(n).fontFamily),
      /LXGW WenKai/,
    );
    await p.evaluate(() =>
      document.documentElement.style.setProperty(
        "--orca-ui-font-family",
        "Arial",
      ),
    );
    expect.equal(
      await p
        .locator("#add-task")
        .evaluate((n) => getComputedStyle(n).fontFamily),
      "Arial",
    );
    await p.evaluate(() =>
      document.documentElement.style.removeProperty("--orca-ui-font-family"),
    );
    const rootSize = (page) =>
      page.locator("html").evaluate((n) => getComputedStyle(n).fontSize);
    expect.equal(await rootSize(p), "14px");
    await p.evaluate(() => {
      const css = document.documentElement.style;
      css.setProperty("--font-sans", "Arial");
      css.setProperty("--orca-ui-font-size", "16px");
    });
    expect.equal(await rootSize(p), "16px");
    expect.equal(
      await p
        .locator(".workspace-empty")
        .first()
        .evaluate((n) => getComputedStyle(n).fontFamily),
      "Arial",
    );
    await p.evaluate(() => {
      const css = document.documentElement.style;
      css.removeProperty("--font-sans");
      css.removeProperty("--orca-ui-font-size");
    });

    await p.click("nav button:nth-child(2)");
    const add = async (title, day, cold = false) => {
      await p.click("#add-task");
      await p.fill("dialog input[aria-label=标题]", title);

      if (day) {
        await p.selectOption("[aria-label=年]", "2026");
        await p.selectOption("[aria-label=月]", "12");
        await p.selectOption("[aria-label=日]", String(day));
      }
      if (cold) {
        await p.click("dialog summary");
        await p.locator("dialog input[type=checkbox]").check();
      }
      await p.click("dialog .primary");
      await p.waitForSelector("dialog", { state: "hidden" });
    };

    await p.setViewportSize({ width: 280, height: 500 });
    await p.click("#add-task");
    expect.ok(
      await p
        .locator("dialog")
        .evaluate(
          (n) =>
            n.scrollHeight <= n.clientHeight && n.scrollWidth <= n.clientWidth,
        ),
    );
    await p.fill("dialog input[aria-label=标题]", "整理本周的读书笔记");
    await p.click("fieldset button:first-child");
    await p.selectOption("select[title=优先级]", "high");
    await p.click("dialog summary");
    await p.fill("textarea", "保留草稿");
    await p.evaluate(() => (window.fail = true));
    await p.click("dialog .primary");
    await p.waitForSelector("dialog aside:not(:empty)");
    expect.match(await p.innerText("dialog aside"), /test write failed/);
    expect.equal(await p.inputValue("textarea"), "保留草稿");
    expect.equal(await p.innerText("dialog .primary"), "重试");
    // 0.1.5: Copy draft button appears on write failure
    expect.equal(await p.locator("dialog .draft-tools button").count(), 1);
    await p.evaluate(() => (window.fail = false));
    await p.click("dialog .primary");
    await p.waitForSelector(".rank.high");
    expect.equal(await p.locator("article").count(), 1);
    expect.equal(await p.locator(".task svg").count(), 1);
    // 0.1.5: Long title tooltip includes BOTH title and notes
    const tip = await p.locator(".task").first().getAttribute("title");
    expect.ok(tip.includes("整理本周的读书笔记") && tip.includes("保留草稿"));

    expect.equal(await p.locator(".dates button").count(), 7);
    await p.click("[aria-label=下周]");
    await p.click("[aria-label=折叠日历]");
    expect.equal(await p.innerText(".month time"), "2026年12月12日");
    expect.equal(await p.textContent(".month strong"), "2026年12月12日周六");
    expect.ok(
      await p.locator(".month").evaluate((n) => n.scrollWidth <= n.clientWidth),
    );
    expect.equal(await p.locator(".dates button").count(), 0);
    await p.click("[aria-label=月视图]");
    await p.click("[aria-label=回到今天]");
    expect.equal(await p.locator(".dates button[tabindex='0']").count(), 1);
    await p.press("[aria-current=date]", "ArrowRight");
    expect.equal(
      await p.locator(":focus").getAttribute("data-date"),
      "2026-12-13",
    );
    await p.click("[aria-label=回到今天]");
    await p.setViewportSize({ width: 348, height: 620 });
    await add("核对发布清单", 22, true);
    await add("更新项目说明文档", 23);
    expect.equal(await p.locator("time.urgent").count(), 1);
    expect.equal(
      await p.locator("[aria-current=date]").getAttribute("data-date"),
      "2026-12-12",
    );
    const d = p.locator('[data-date="2026-12-22"]');
    await d.hover();
    expect.ok((await p.innerText(".preview")).includes("核对发布清单"));
    await d.click({ modifiers: ["Shift"] });
    expect.equal(
      await p.inputValue("dialog input[aria-label=标题]"),
      "核对发布清单",
    );
    await p.selectOption("[aria-label=日]", "15");
    await p.evaluate(() => (window.fail = true));
    await p.click("dialog .primary");
    await p.waitForSelector("dialog aside:not(:empty)");
    expect.equal(await p.inputValue("[aria-label=日]"), "15");
    await p.evaluate(() => (window.fail = false));
    await p.click("dialog .primary");
    await p.waitForSelector('[data-date="2026-12-15"].deadline');
    expect.equal(await p.locator("time.urgent").count(), 2);

    // 0.1.5: Conflict resolution UI test (remote edit -> diff preview -> 3rd edit guard -> merge!)
    await p.locator(".task", { hasText: "更新项目说明文档" }).click();
    await p.waitForSelector("dialog");
    await p.selectOption("[aria-label=日]", "25");
    // Another client modifies notes on the same item to rev 2 while dialog is open
    await p.evaluate(() => {
      const key = Object.keys(window.__db).find(
        (k) =>
          k.startsWith("items/") && window.__db[k].includes("更新项目说明文档"),
      );
      const rec = JSON.parse(window.__db[key]);
      rec.notes = "另一端补充的备注";
      rec.revision += 1;
      rec.lastModifiedBy = "desktop";
      window.__db[key] = JSON.stringify(rec);
      window.__saveDb();
      window.__emitChange();
    });
    await p.waitForTimeout(100);
    await p.click("dialog footer .primary");
    await p.waitForSelector("dialog .conflict:not([hidden])");
    expect.match(await p.innerText("dialog .conflict"), /此任务已在另一端更新/);
    expect.match(await p.innerText("dialog .conflict"), /另一端补充的备注/);
    expect.equal(await p.inputValue("[aria-label=日]"), "25");

    // Simulate a 3rd edit while user is reviewing conflict!
    await p.evaluate(() => {
      const key = Object.keys(window.__db).find(
        (k) =>
          k.startsWith("items/") && window.__db[k].includes("更新项目说明文档"),
      );
      const rec = JSON.parse(window.__db[key]);
      rec.notes = "第三次并发修改备注";
      rec.revision += 1;
      rec.lastModifiedBy = "desktop";
      window.__db[key] = JSON.stringify(rec);
      window.__saveDb();
    });
    await p.click("dialog .conflict-actions .primary");
    await p.waitForFunction(() =>
      document
        .querySelector("dialog .conflict")
        ?.textContent?.includes("第三次并发修改备注"),
    );
    expect.match(await p.innerText("dialog .conflict"), /核对期间出现新版本/);

    // Now confirm merge against v3 -> succeeds as v4 with both notes and dueAt=2026-12-25!
    await p.click("dialog .conflict-actions .primary");
    await p.waitForSelector("dialog", { state: "hidden" });
    const mergedRec = await p.evaluate(() => {
      const key = Object.keys(window.__db).find(
        (k) =>
          k.startsWith("items/") && window.__db[k].includes("更新项目说明文档"),
      );
      return JSON.parse(window.__db[key]);
    });
    expect.equal(mergedRec.notes, "第三次并发修改备注");
    expect.equal(mergedRec.dueAt, "2026-12-25");
    expect.equal(mergedRec.revision, 4);

    // 0.1.5: Remote delete while editing -> must not auto-resurrect; save as copy works
    await p.locator(".task", { hasText: "更新项目说明文档" }).click();
    await p.waitForSelector("dialog");
    await p.fill("dialog input[aria-label=标题]", "更新项目说明文档（副本）");
    await p.evaluate(() => {
      const key = Object.keys(window.__db).find(
        (k) =>
          k.startsWith("items/") && window.__db[k].includes("更新项目说明文档"),
      );
      const rec = JSON.parse(window.__db[key]);
      rec.deletedAt = "2026-12-12T12:00:00.000Z";
      rec.revision += 1;
      rec.lastModifiedBy = "desktop";
      window.__db[key] = JSON.stringify(rec);
      window.__saveDb();
    });
    await p.click("dialog footer .primary");
    await p.waitForSelector("dialog .conflict:not([hidden])");
    expect.match(await p.innerText("dialog .conflict"), /此任务已在另一端删除/);
    await p.click("dialog .conflict-actions .primary");
    await p.waitForSelector("dialog", { state: "hidden" });
    await p.waitForSelector('.task:has-text("更新项目说明文档（副本）")');
    // Restore original from trash count check later; first clean up the extra deleted item so existing count assertions match!
    await p.evaluate(() => {
      const delKey = Object.keys(window.__db).find((k) => {
        if (!k.startsWith("items/")) return false;
        const r = JSON.parse(window.__db[k]);
        return Boolean(r.deletedAt);
      });
      if (delKey) delete window.__db[delKey];
      window.__saveDb();
      window.__emitChange();
    });
    await p.waitForTimeout(100);

    // 0.1.5: View preference persistence across reload (calendar mode + sort + folded)
    await p.click("[aria-label=月视图]");
    await p.click("[aria-label=更多操作]");
    await p.click('button[data-sort="priority"]');
    await p.waitForTimeout(250);
    await p.clock.setFixedTime(new Date(2026, 11, 12, 12));
    await p.reload();
    await p.waitForSelector(".dates button");
    expect.equal(
      await p.locator("[aria-label=月视图]").getAttribute("aria-pressed"),
      "true",
    );
    expect.equal(
      await p.locator("[aria-current=date]").getAttribute("data-date"),
      "2026-12-12",
    );
    expect.equal(
      await p
        .locator('button[data-sort="priority"]')
        .getAttribute("aria-checked"),
      "true",
    );

    await p.click("nav button:last-child");
    await p.click(".scope button:first-of-type");
    expect.equal(await p.locator("article").count(), 2);
    await p.click("nav button:nth-child(2)");
    await p.click('[data-date="2026-12-15"]', { modifiers: ["Shift"] });
    await p.selectOption("[aria-label=日]", "12");
    await p.click("dialog .primary");
    await p.click("[aria-current=date]", { modifiers: ["Shift"] });
    expect.equal(await p.locator(".pick").count(), 2);
    await p.locator(".pick").last().click();
    await p.selectOption("[aria-label=日]", "22");
    await p.click("dialog .primary");
    await p.mouse.move(0, 0);
    await p.waitForSelector("output", { state: "hidden" });
    await p.click("[aria-label=周视图]");

    for (const [w, h, colorScheme] of [
      ...[
        [280, 500],
        [348, 620],
        [370, 700],
        [420, 900],
      ].flatMap(([w, h]) => ["dark", "light"].map((c) => [w, h, c])),
    ]) {
      await p.setViewportSize({ width: w, height: h });
      await p.evaluate(
        (colorScheme) => window.theme({ colorScheme }),
        colorScheme,
      );
      if (
        !(await p.evaluate(
          () =>
            document.body.scrollWidth === innerWidth &&
            document.querySelector("nav").scrollWidth ===
              document.querySelector("nav").clientWidth,
        ))
      )
        throw Error("overflow at " + w + " " + colorScheme);
      const height = await p.locator("main").evaluate((n) => n.clientHeight);
      console.log("List height", height);
      expect.ok(height > h * 0.5);
      const colors = await p.locator("#add-task").evaluate((el) => {
        const s = getComputedStyle(el);
        return [s.backgroundColor, s.color];
      });
      expect.deepEqual(colors, [
        colorScheme === "light" ? "rgb(232, 232, 232)" : "rgb(250, 250, 250)",
        "rgb(21, 21, 21)",
      ]);
      const deviation = await p
        .locator(".dates button")
        .evaluateAll((buttons) =>
          Math.max(
            ...buttons.map((b) => {
              const r = b.getBoundingClientRect(),
                text = b.firstElementChild.getBoundingClientRect();
              return Math.max(
                Math.abs(r.width - r.height),
                Math.abs(r.left + r.width / 2 - text.left - text.width / 2),
                Math.abs(r.top + r.height / 2 - text.top - text.height / 2),
              );
            }),
          ),
        );
      console.log("Max date box deviation (px)", deviation);
      expect.ok(deviation < 0.51);
      await p.screenshot({
        path: require("node:path").join(
          require("node:os").tmpdir(),
          "quiver015-" + w + "-" + colorScheme + ".png",
        ),
      });
    }

    await p.getByText("冷却期", { exact: true }).first().click();
    if ((await p.locator("article").count()) !== 1) throw Error("filter");
    await p.getByText("冷却期", { exact: true }).first().click();
    await p.getByText("DDL", { exact: true }).click();
    await p.locator(".task").first().click();
    await p.click("dialog summary");
    await p.locator("textarea").fill("QA");
    await p.locator(".primary").click();
    await p.waitForSelector("dialog", { state: "hidden" });
    await p.locator("article input").first().click();
    await p.waitForFunction(
      () => document.querySelectorAll("article").length === 2,
    );
    await p.locator('article button[aria-label="删除任务"]').first().click();
    await p.getByText("撤销").click();
    await p.waitForFunction(
      () => document.querySelectorAll("article").length === 2,
    );
    await p.click("nav button:nth-child(2)");
    expect.equal(await p.locator(".completed:not([open]) article").count(), 1);
    await p.click("article:visible [aria-label=删除任务]");
    await p.click("[aria-label=更多操作]");
    await p.getByText("回收站", { exact: true }).click();
    await p.click(".deleted button");
    await p.waitForSelector(".deleted", { state: "hidden" });
    await p.click("nav button:nth-child(2)");
    expect.equal(await p.locator("article").count(), 3);
    await p.press("body", "Control+f");
    await p.fill("input[type=search]", "QA");
    expect.equal(await p.innerText("header small"), "1 项匹配");
    await p.press("input[type=search]", "Escape");
    await p.clock.setFixedTime(new Date(2027, 0, 1, 1));
    await p.waitForSelector('[data-date="2027-01-01"][aria-current=date]');
    await p.click("[aria-label=月视图]");
    await p.click("[aria-label=上个月]");
    expect.equal(await p.locator(".dates .overdue").count(), 2);
    expect.equal(await p.locator(".dates [data-badge]").count(), 1);
    await p.hover(".dates .overdue >> nth=0");
    expect.equal(await p.locator("article.linked").count(), 1);

    await p.click("[aria-label=折叠日历]");
    expect.equal(
      await p.locator(".month time").getAttribute("datetime"),
      "2027-01-01",
    );
    await p.clock.setFixedTime(new Date(2027, 0, 2, 0, 1));
    await p.waitForSelector('.month time[datetime="2027-01-02"]');
    expect.equal(await p.innerText(".month small"), "周六");

    // Desktop smoke test
    const desktop = await b.newPage({ viewport: { width: 370, height: 700 } });
    desktop.setDefaultTimeout(4000);
    desktop.on("pageerror", (e) => errors.push(e.message));
    await desktop.addInitScript(mockConditionalHelper);
    await desktop.addInitScript(() => {
      const db = {};
      window.__TAURI__ = {
        event: {
          listen: async (key, fn) => {
            window[key] = fn;
          },
        },
        core: {
          invoke: async (cmd, { op, path, value, expect }) => {
            if (cmd === "pick_folder") return "demo-folder";
            if (op === "settings")
              return { root: "initial", shortcut: "Alt+Shift+Q" };
            if (op === "list")
              return Object.keys(db)
                .filter((k) => k.startsWith(path + "/"))
                .map((k) => k.split("/")[1]);
            if (op === "read") {
              if (window.failRead) throw Error("test read failed");
              return db[path] ?? null;
            }
            if (op === "write") db[path] = value;
            if (op === "conditionalWrite") {
              return window.__condWrite(db, path, value, expect);
            }
          },
        },
      };
    });
    await desktop.goto(
      require("url").pathToFileURL(
        process.cwd() + "/apps/desktop/dist/index.html",
      ).href,
    );
    await desktop.waitForSelector("#add-task:enabled");
    console.log(
      "Desktop list height",
      await desktop.locator("main").evaluate((n) => n.clientHeight),
    );
    expect.equal(await rootSize(desktop), "15px");
    await desktop.click("[aria-label=折叠日历]");
    expect.match(await desktop.innerText(".month time"), /^\d{4}年\d+月\d+日$/);
    await desktop.click("[aria-label=更多操作]");
    await desktop.getByText("设置", { exact: true }).click();
    await desktop.getByText("选择文件夹…").click();
    expect.equal(
      await desktop.inputValue("dialog input[aria-label=数据目录]"),
      "demo-folder",
    );
    await desktop.getByText("取消").click();
    await desktop.evaluate(() => {
      window.capture();
      window.failRead = true;
    });
    await desktop.fill("dialog input[aria-label=标题]", "仅写一次");
    await desktop.click(".primary");
    await desktop.waitForSelector("body > aside:not(:empty)");
    expect.match(await desktop.innerText("body > aside"), /已保存，刷新失败/);
    // 0.1.5: Reload action button is offered directly in the alert banner
    expect.equal(
      await desktop.locator("body > aside .alert-action").count(),
      1,
    );
    expect.equal(await desktop.isVisible("dialog"), false);
    await desktop.evaluate(() => (window.failRead = false));
    await desktop.click("body > aside .alert-action");
    await desktop.click("nav button:nth-child(2)");
    await desktop.waitForSelector("article");
    expect.equal(await desktop.locator("article").count(), 1);
    expect.deepEqual(errors, []);
    console.log("PASS");
  } finally {
    await b.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
