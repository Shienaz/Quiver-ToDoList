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
        on: (_, fn) => (window.theme = fn),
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
    await p.goto(
      require("url").pathToFileURL(
        process.cwd() + "/apps/orca-plugin/panel/index.html",
      ).href,
    );
    await p.waitForSelector("details.active");
    for (const title of [
      "整理本周的读书笔记 #阅读 !today",
      "核对发布清单 @Quiver-ToDoList / orca-and-desktop !3d #cooldown",
      "更新项目说明文档 @Quiver-ToDoList / orca-and-desktop",
    ]) {
      await p.fill("#inbox", title);
      await p.press("#inbox", "Enter");
      await p.waitForFunction(() => !document.querySelector("#inbox").value);
    }
    for (const [w, colorScheme] of [
      [348, "dark"],
      [280, "light"],
      [420, "light"],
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
      await p.screenshot({
        path: require("node:path").join(
          require("node:os").tmpdir(),
          "quiver011-" + w + ".png",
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
      () => document.querySelectorAll("article").length === 1,
    );
    await p.locator('article button[aria-label="删除任务"]').click();
    await p.getByText("撤销").click();
    await p.waitForSelector("article");
    console.log("PASS");
  } finally {
    await b.close();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
