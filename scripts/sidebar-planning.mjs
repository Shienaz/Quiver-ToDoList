// node --import tsx scripts/sidebar-planning.mjs (after pnpm build)
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import {
  Store,
  MemoryStorageAdapter,
  localInput,
} from "../packages/core/index.ts";

const browser = await chromium.launch({ channel: "chrome", headless: true });
const errors = [];
try {
  // Orca sidebar regression (Desktop Planning/Recurrence/Focus/Reminders are tested in sidebar-desktop.mjs)
  for (const desktop of [false]) {
    const fs = new MemoryStorageAdapter(),
      store = new Store(fs, "test");
    const page = await browser.newPage({
      viewport: { width: 348, height: 620 },
      reducedMotion: "reduce",
    });
    page.on("pageerror", (e) => errors.push(e.message));
    page.setDefaultTimeout(4500);
    const when = new Date(2026, 11, 24, 23, 55);
    await page.clock.setFixedTime(when);
    const notifications = [];
    await page.exposeFunction(
      "rpc",
      async ({ op, path, value, expect, body }) => {
        if (op === "notify") {
          notifications.push(body);
          return null;
        }
        if (op === "watch" || op === "recall" || op === "takePendingCommand")
          return "";
        if (op === "context") return { spaces: [], active: "" };
        if (op === "reminderDevice") return { host: "orca", id: "mock" };
        if (op === "readAll") return fs.readAll();
        return fs[op](path, value, expect);
      },
    );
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
                cmd === "notify_reminder" ? { ...args, op: "notify" } : args,
              ),
          },
          event: { listen: async (k, f) => listen(k, f) },
        };
      } else
        window.orca = {
          on: listen,
          plugin: { on: listen, request: (_, v) => window.rpc(v) },
        };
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
    const read = async () => (await store.load()).items[0];
    const save = async () => {
      await page.click("dialog .primary");
      await page.waitForSelector("dialog", { state: "hidden" });
    };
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
          if (!desktop)
            await page.evaluate(
              (colorScheme) => window.theme({ colorScheme }),
              colorScheme,
            );
          const overflow = await page.evaluate(() =>
            Array.from(
              document.querySelectorAll(
                "body, .scope, dialog, .plan-pair, .focus-picker,.plan-actions,form",
              ),
            )
              .filter((n) => n.clientWidth && n.scrollWidth > n.clientWidth + 1)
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
            mode +
              " " +
              width +
              " " +
              colorScheme +
              " " +
              JSON.stringify(overflow),
          );
          if (width === 280 && colorScheme === (desktop ? "dark" : "light")) {
            await page.screenshot({
              path: join(
                tmpdir(),
                "quiver024-" +
                  (desktop ? "desktop" : "orca") +
                  "-" +
                  mode +
                  ".png",
              ),
            });
          }
        }
      }
    }
    await btn("更多操作").click();
    await btn("提醒与免打扰").click();
    assert.equal(await field("提醒设备").inputValue(), "off");
    await field("提醒设备").selectOption("local");
    await field("免打扰").check();
    await field("开始").fill("01:00");
    await field("结束").fill("07:30");
    assert.doesNotMatch(await page.innerText("dialog"), /工作区/);
    await layouts("settings");
    await save();
    const prefs = (await store.load()).meta.preferences.reminders;
    assert.equal(prefs.receiver.host, desktop ? "desktop" : "orca");
    assert.equal(prefs.quiet.end, "07:30");
    await page.click("nav button:nth-child(2)");
    await page.click("#add-task");
    await field("标题").fill("本周工作回顾");
    await page.click("dialog summary");
    await field("预计分钟").fill("25");
    await field("所需精力").selectOption("low");
    await field("重复").selectOption("week");
    await field("间隔").fill("2");
    await field("提醒时间（本地）").fill("2026-12-24T23:50");
    await field("冷却期可做").check();
    await page.click("dialog .primary");
    await page.waitForSelector("dialog aside:not(:empty)");
    assert.match(await page.innerText("dialog aside"), /截止日期/);
    await btn("今天").last().click();
    await field("所需精力").focus();
    await layouts("editor");
    await save();
    await page.waitForSelector("article .task");
    assert.equal((await read()).recurrence.interval, 2);
    if (desktop) {
      await page.evaluate(() => window["reminder-tick"]());
      await page.evaluate(() => window["reminder-tick"]());
      assert.equal(notifications.length, 1);
      assert.ok(!notifications[0].includes("本周工作回顾"));
      assert.equal((await read()).reminder.delivery.state, "sent");
      await btn("刷新").click();
      await page.waitForSelector(".plan-actions button:has-text('已提交')");
    }
    await layouts("row");
    await btn("更多操作").click();
    await btn("任务提醒").click();
    await page.click(".reminder-row");
    assert.equal(await field("标题").inputValue(), "本周工作回顾");
    await btn("取消").click();
    await btn("稍后提醒 本周工作回顾").click();
    await btn("10 分钟后提醒").click();
    await page.waitForSelector(".plan-actions button:has-text('已延后')");
    assert.equal(
      localInput((await read()).reminder.snoozedUntil),
      "2026-12-25T00:05",
    );
    await btn("专注").click();
    await field("可用分钟").fill("24");
    assert.equal(await page.locator(".focus-list button").count(), 0);
    await field("可用分钟").fill("30");
    await field("只看冷却期可做").check();
    await layouts("focus");
    await page.click(".focus-list button");
    assert.equal(await field("修改范围").inputValue(), "one");
    await field("标题").fill("本次例外");
    await save();
    await page.waitForSelector("article .task:has-text('本次例外')");
    await btn("每2周 · 跳过本次").click();
    await btn("跳过本次").click();
    await page.waitForSelector("article .task:has-text('本周工作回顾')");
    assert.equal((await read()).dueAt, "2027-01-07");
    assert.equal((await read()).reminder, undefined);
    await page.click("article .task");
    await field("修改范围").selectOption("following");
    await field("标题").fill("长期回顾");
    await save();
    await page.waitForSelector("article .task:has-text('长期回顾')");
    await page.click("article input");
    await page.waitForSelector("article[data-due='2027-01-21']");
    assert.equal((await read()).title, "长期回顾");
    assert.deepEqual(
      (await read()).occurrences.map((o) => o.result),
      ["skipped", "done"],
    );
    await btn("撤销").click();
    await page.waitForSelector("article[data-due='2027-01-07']");
    assert.equal((await read()).occurrences.length, 1);
    await page.click("article .task");
    await field("修改范围").selectOption("future");
    await field("标题").fill("下一次起生效");
    await save();
    assert.equal((await read()).title, "长期回顾");
    await page.click("article input");
    await page.waitForSelector("article .task:has-text('下一次起生效')");
    await page.close();
  }
  assert.deepEqual(errors, []);
  console.log(
    "PASS: two hosts, 64 layout checks, notification preferences, native bridge tick, snooze, focus, edit scope, skip, complete and undo",
  );
} finally {
  await browser.close();
}
