const { chromium } = require("playwright-core");
(async () => {
  const b = await chromium.launch({ channel: "chrome", headless: true });
  try {
    const p = await b.newPage({ viewport: { width: 348, height: 640 } });
    p.setDefaultTimeout(3000);
    p.on("pageerror", (e) => console.error(e.message));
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
            if (op === "write") db[path] = value;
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
      if (cold) await p.locator("dialog input[type=checkbox]").check();
      await p.click("dialog .primary");
      await p.waitForSelector("dialog", { state: "hidden" });
    };
    await add("整理本周的读书笔记", 12);
    await add("核对发布清单", 22, true);
    await add("更新项目说明文档", 23);
    expect.equal(await p.locator(".urgent").count(), 2);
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
    await p.selectOption("[aria-label=日]", "12");
    await p.click("dialog .primary");
    await p.click("[aria-current=date]");
    expect.equal(await p.locator(".pick").count(), 2);
    await p.locator(".pick").last().click();
    await p.selectOption("[aria-label=日]", "22");
    await p.click("dialog .primary");
    await p.mouse.move(0, 0);
    await p.waitForSelector("output", { state: "hidden" });
    for (const [w, colorScheme] of [
      [348, "dark"],
      [280, "light"],
      [420, "light"],
      [280, "dark"],
      [420, "dark"],
      [348, "light"],
    ]) {
      await p.setViewportSize({ width: w, height: 620 });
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
          "quiver013-" + w + "-" + colorScheme + ".png",
        ),
      });
    }
    await p.getByText("冷却期", { exact: true }).first().click();
    if ((await p.locator("article").count()) !== 1) throw Error("filter");
    await p.locator("nav button").last().click();
    await p.getByText("DDL", { exact: true }).click();
    await p.locator(".task").first().click();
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
    await p.clock.setFixedTime(new Date(2027, 0, 1, 1));
    await p.waitForSelector('[data-date="2027-01-01"][aria-current=date]');
    console.log("PASS");
  } finally {
    await b.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
