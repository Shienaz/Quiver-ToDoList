const { chromium } = require("playwright-core");
(async () => {
  const b = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const p = await b.newPage({ viewport: { width: 348, height: 640 } });
    await p.emulateMedia({ reducedMotion: "reduce" });
    p.setDefaultTimeout(3000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.addInitScript(() => {
      const db = {};
      window.orca = {
        on: (k, fn) => (window[k] = fn),
        plugin: {
          on() {},
          async request(name, { op, path, value }) {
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
            if (op === "write") {
              if (window.fail && path.startsWith("items/"))
                throw Error("test write failed");
              db[path] = value;
            }
          },
        },
      };
    });
    await p.clock.setFixedTime(new Date(2026, 11, 12, 12));
    await p.goto(
      require("url").pathToFileURL(
        process.cwd() + "/apps/orca-plugin/panel/index.html",
      ).href,
    );
    await p.waitForSelector("details.active");
    const expect = require("node:assert/strict");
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
        .locator("summary")
        .first()
        .evaluate((n) => getComputedStyle(n).fontFamily),
      "Arial",
    );
    await p.evaluate(() => {
      const css = document.documentElement.style;
      css.removeProperty("--font-sans");
      css.removeProperty("--orca-ui-font-size");
    });
    const add = async (title, day, cold = false) => {
      await p.click("#add-task");
      await p.fill("dialog input[aria-label=标题]", title);
      await p.press("dialog input[aria-label=标题]", "Enter");
      expect.ok(await p.isVisible("dialog"));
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
    await p.evaluate(() => (window.fail = false));
    await p.click("dialog .primary");
    await p.waitForSelector(".rank.high");
    expect.equal(await p.locator("article").count(), 1);
    expect.equal(await p.locator(".task svg").count(), 1);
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
    await d.click();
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
    await p.click("nav button:nth-child(3)");
    expect.equal(await p.locator("article").count(), 2);
    await p.click("nav button:first-child");
    await p.click('[data-date="2026-12-15"]');
    await p.selectOption("[aria-label=日]", "12");
    await p.click("dialog .primary");
    await p.click("[aria-current=date]");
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
        throw Error("overflow");
      const height = await p.locator("main").evaluate((n) => n.clientHeight);
      console.log("List height", height);
      expect.ok(height > h * 0.5);
      console.log(
        w,
        await p
          .locator(".active summary")
          .evaluate((e) => getComputedStyle(e).backgroundColor),
        await p.evaluate(() => [
          document.body.scrollWidth,
          getComputedStyle(document.documentElement).backgroundColor,
          document.querySelector("nav").scrollWidth,
          document.querySelector("nav").clientWidth,
        ]),
      );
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
          "quiver014-" + w + "-" + colorScheme + ".png",
        ),
      });
    }
    await p.getByText("冷却期", { exact: true }).first().click();
    if ((await p.locator("article").count()) !== 1) throw Error("filter");
    await p.locator("nav button").last().click();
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
    await p.click("nav button:first-child");
    expect.equal(await p.locator(".completed:not([open]) article").count(), 1);
    await p.click("article:visible [aria-label=删除任务]");
    await p.click("[aria-label=更多操作]");
    await p.getByText("回收站", { exact: true }).click();
    await p.click(".deleted button");
    await p.waitForSelector(".deleted", { state: "hidden" });
    await p.click("nav button:first-child");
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
    const desktop = await b.newPage({ viewport: { width: 370, height: 700 } });
    desktop.setDefaultTimeout(3000);
    desktop.on("pageerror", (e) => errors.push(e.message));
    await desktop.addInitScript(() => {
      const db = {};
      window.__TAURI__ = {
        event: {
          listen: async (key, fn) => {
            window[key] = fn;
          },
        },
        core: {
          invoke: async (cmd, { op, path, value }) => {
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
    expect.equal(await desktop.isVisible("dialog"), false);
    await desktop.evaluate(() => (window.failRead = false));
    await desktop.click("[aria-label=刷新]");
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
