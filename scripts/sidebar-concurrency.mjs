import assert from "node:assert/strict";
import {
  Store,
  MemoryStorageAdapter,
  capture,
} from "../packages/core/index.ts";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
import { chromium } from "playwright-core";
import { pathToFileURL } from "node:url";
const browser = await chromium.launch({ channel: "chrome", headless: true });
const mem = new MemoryStorageAdapter(),
  s = new Store(mem, "desktop");
let fail = false;
const errors = [];
const newPanel = async () => {
  const p = await browser.newPage({ viewport: { width: 370, height: 700 } });
  p.setDefaultTimeout(3000);
  p.on("pageerror", (e) => errors.push(e.message));
  await p.exposeFunction("rpc", async ({ op, path, value, expect }) => {
    if (op === "watch") return null;
    if (op === "context") return { spaces: [], active: "" };
    if ((op === "readAll" || (op === "read" && path === "meta.json")) && fail) {
      fail = false;
      throw Error("test refresh failed");
    }
    return mem[op](path, value, expect);
  });
  await p.addInitScript(() => {
    window.orca = {
      on() {},
      plugin: {
        on(k, f) {
          window.trigger = f;
          return { dispose() {} };
        },
        request: (name, input) => window.rpc(input),
      },
    };
  });
  await p.goto(
    pathToFileURL(process.cwd() + "/apps/orca-plugin/panel/index.html").href,
  );
  await p.waitForSelector("#add-task:enabled");
  await wait(250);
  return p;
};
const day = new Date().toLocaleDateString("sv-SE");
const i = { ...capture("one"), dueAt: day },
  j = { ...capture("two"), dueAt: day };
await s.create(i);
await s.create(j);
const item = async () => JSON.parse(await mem.read("items/" + i.id + ".json"));

try {
  const p = await newPanel(),
    q = await newPanel();
  const choose = async () => {
    await p
      .locator('button[aria-current="date"]')
      .click({ modifiers: ["Shift"] });
    await p.locator("dialog .pick").first().waitFor();
  };
  const change = async (patch) => {
    const old = await item();
    await s.update(s.baselineOf(old), { ...old, ...patch });
    await p.evaluate(() => window.trigger());
  };
  await p.locator("nav button:nth-child(2)").click();
  await choose();
  await change({ notes: "saved elsewhere" });
  await p.getByRole("button", { name: "one", exact: true }).click();
  assert.equal(
    await p.locator("dialog textarea").inputValue(),
    "saved elsewhere",
  );
  await p.locator("dialog input").first().fill("renamed");
  fail = true;
  await p.locator("dialog footer .primary").click();
  await p.locator("button.alert-action").waitFor();
  assert.equal((await item()).title, "renamed");
  assert.equal((await item()).notes, "saved elsewhere");
  assert.equal(await p.locator("main").evaluate((n) => n.inert), true);
  await p.locator("button.alert-action").click();
  await p.locator("button.task", { hasText: "renamed" }).waitFor();
  assert.equal(await p.locator("main").evaluate((n) => n.inert), false);
  await choose();
  await change({ deletedAt: new Date().toISOString() });
  await p.getByRole("button", { name: "renamed", exact: true }).click();
  assert.equal(await p.locator("dialog").isVisible(), false);
  assert.ok((await item()).deletedAt);
  await p.locator('[aria-label="月视图"]').click();
  await p.locator("nav button:nth-child(2)").click();
  await p.locator("main details > summary").first().click();
  await wait(350);
  await q.evaluate(() => window.trigger());
  await q.locator('[aria-label="更多操作"]').click();
  await q.locator("button[data-sort=priority]").click();
  await wait(350);
  const prefs = JSON.parse(await mem.read("meta.json")).preferences;
  assert.equal(prefs.calendarView, "month");
  assert.equal(prefs.taskSort, "priority");
  assert.equal(prefs.foldedWorkspaces[""], true);
  assert.deepEqual(errors, []);
  console.log(
    "PASS: calendar picker reload and deletion, refresh failure, two-panel preferences",
  );
} finally {
  await browser.close();
}
