import test from "node:test";
import assert from "node:assert/strict";
import {
  markdown,
  parseMarkdown,
  Item,
  Recurrence,
  Meta,
  Store,
  MemoryStorageAdapter,
  advanceOccurrence,
  applyDraftToLatest,
  capture,
  deliverReminders,
  diffTasks,
  localInput,
  planTask,
  quietNow,
  recommend,
  reminderDue,
  snooze,
  space,
  type Receiver,
  type ReminderPrefs,
} from "./index";

test("schema defaults never fill missing recurring task overrides", () => {
  const restore={title:"改这一次"};
  const rule=Recurrence.parse({unit:"week",interval:1,anchor:"2027-01-01",anchorReminder:null,nextIndex:1,restore});
  assert.deepEqual(rule.restore,restore);
  assert.equal(Meta.parse({}).preferences.ddlSoonDays,3);
});

const here: Receiver = { host: "desktop", id: "test-1" };
const other: Receiver = { host: "orca", id: "test-2" };
const night = { start: "22:00", end: "08:00" };
const start = new Date(2026, 11, 24, 23, 55);
const plus = (min: number) => new Date(start.getTime() + min * 60000);
const job = () => ({
  ...capture("private title"),
  dueAt: "2026-12-24",
  remindAt: start.toISOString(),
});
const daily = { unit: "day" as const, interval: 1 };
const weekly = { unit: "week" as const, interval: 2 };
const monthly = { unit: "month" as const, interval: 1 };
async function setup(
  receiver: Receiver | null = here,
  quiet: ReminderPrefs["quiet"] = null,
) {
  const store = new Store(new MemoryStorageAdapter(), "desktop");
  await store.updateMeta((m) => ({
    ...m,
    preferences: {
      ...m.preferences,
      reminders: { receiver, quiet, showTitle: false },
    },
  }));
  await store.create(job());
  return store;
}

test("schema 1 defaults remain silent, old time and estimate data survive", async () => {
  assert.equal(
    Meta.parse({ schemaVersion: 1 }).preferences.reminders,
    undefined,
  );
  const task = Item.parse({ ...job(), estimatedMinutes: 12, legacy: "extra" });
  assert.equal(task.legacy, "extra");
  assert.equal(task.recurrence, undefined);
  const store = await setup(null);
  assert.equal(
    await deliverReminders(store, here, async () => assert.fail(), plus(1)),
    0,
  );
  assert.equal((await store.load()).items[0].revision, 1);
});

test("one-off edits, skip and completion preserve the original cadence, subsequent edits reset it", () => {
  const t = job();
  const first = planTask(t, t, weekly, "following");
  const edited = Item.parse(
    planTask(
      first,
      {
        ...first,
        title: "exception",
        dueAt: "2026-12-27",
        remindAt: null,
        energyLevel: "high",
        blocked: true,
        estimatedMinutes: 99,
      },
      weekly,
      "one",
    ),
  );
  const second = advanceOccurrence(edited, "skipped", start);
  assert.equal(second.title, t.title);
  assert.equal(second.dueAt, "2027-01-07");
  assert.equal(second.energyLevel, "medium");
  assert.equal(second.estimatedMinutes, null);
  assert.equal(second.blocked, false);
  assert.equal(localInput(second.remindAt), "2027-01-07T23:55");
  assert.equal(second.occurrences?.[0].result, "skipped");
  const revised = planTask(
    second,
    { ...second, title: "updated", dueAt: "2027-01-09", remindAt: null },
    daily,
    "following",
  );
  const next = advanceOccurrence(revised, "done");
  assert.equal(next.title, "updated");
  assert.equal(next.dueAt, "2027-01-10");
  assert.equal(next.remindAt, null);
  assert.equal(next.status, "inbox");
  assert.equal(next.occurrences?.length, 2);
  assert.equal(next.id, t.id);
  assert.throws(() => planTask(t, { ...t, dueAt: null }, daily, "following"));
  assert.throws(() => planTask(first, first, monthly, "one"));
  assert.equal(planTask(first, first, null, "following").recurrence, undefined);
});

test("future-only changes leave the current occurrence and snooze untouched", () => {
  const task = job();
  const first = snooze(planTask(task, task, daily, "following"), 30, start);
  const changed = Item.parse(
    planTask(
      first,
      {
        ...first,
        title: "future",
        dueAt: "2027-01-03",
        remindAt: new Date(2027, 0, 2, 9, 15).toISOString(),
        estimatedMinutes: 20,
      },
      monthly,
      "future",
    ),
  );
  assert.equal(changed.title, task.title);
  assert.equal(changed.dueAt, task.dueAt);
  assert.deepEqual(changed.reminder, first.reminder);
  assert.equal(changed.estimatedMinutes, null);
  const second = advanceOccurrence(changed, "done");
  assert.equal(second.title, "future");
  assert.equal(second.dueAt, "2027-01-03");
  assert.equal(second.estimatedMinutes, 20);
  assert.equal(localInput(second.remindAt), "2027-01-02T09:15");
  const third = advanceOccurrence(second, "skipped");
  assert.equal(third.dueAt, "2027-02-03");
  assert.equal(localInput(third.remindAt), "2027-02-02T09:15");
});

test("monthly rollover clamps February, recovers day 31 and preserves prior-day notification", () => {
  const t = {
    ...job(),
    dueAt: "2028-01-31",
    remindAt: new Date(2028, 0, 30, 8, 15).toISOString(),
  };
  const feb = advanceOccurrence(planTask(t, t, monthly, "following"), "done");
  assert.equal(feb.dueAt, "2028-02-29");
  assert.equal(localInput(feb.remindAt), "2028-02-28T08:15");
  const march = advanceOccurrence(snooze(feb, 30, start), "skipped");
  assert.equal(march.dueAt, "2028-03-31");
  assert.equal(localInput(march.remindAt), "2028-03-30T08:15");
  assert.equal(march.reminder, undefined);
});

test("midnight DND boundaries and simulated sleep catch-up send once on wake", async () => {
  assert.equal(quietNow(night, plus(-116)), false);
  assert.equal(quietNow(night, plus(-115)), true);
  assert.equal(quietNow(night, plus(5)), true);
  assert.equal(quietNow(night, plus(485)), false);
  const store = await setup(here, night);
  const calls: string[] = [];
  const send = async (body: string) => !!calls.push(body);
  for (const m of [-116, 0, 5, 484])
    assert.equal(await deliverReminders(store, here, send, plus(m)), 0);
  assert.equal(await deliverReminders(store, here, send, plus(485)), 1);
  const restarted = new Store(store.fs, "desktop");
  assert.equal(await deliverReminders(restarted, here, send, plus(545)), 0);
  assert.equal(calls.length, 1);
  assert.doesNotMatch(calls[0], /private title/);
  assert.equal((await store.load()).items[0].reminder?.delivery?.state, "sent");
});

test("single device, parallel claims and coalesced late reminders", async () => {
  const store = await setup();
  let calls = 0;
  const send = async () => {
    calls++;
    return true;
  };
  assert.equal(await deliverReminders(store, other, send, plus(1)), 0);
  assert.equal(
    await deliverReminders(store, { ...here, id: "wrong-device" }, send, start),
    0,
  );
  const both = await Promise.all(
    [store, new Store(store.fs, "desktop")].map((s) =>
      deliverReminders(s, here, send, start),
    ),
  );
  assert.equal(both[0] + both[1], 1);
  assert.equal(calls, 1);
  const many = await setup();
  await many.create(job());
  await many.create({ ...job(), status: "done" });
  await many.create({ ...job(), deletedAt: start.toISOString() });
  const w = { ...space("archived"), archivedAt: start.toISOString() };
  await many.create(w);
  const archived = { ...job(), workspaceId: w.id };
  await many.fs.conditionalWrite(
    "items/" + archived.id + ".json",
    JSON.stringify(archived),
    { mode: "create" },
  );
  assert.equal(await deliverReminders(many, here, send, plus(2880)), 2);
  assert.equal(calls, 2);
});

test("failed delivery retries, snooze across midnight, concurrent snooze wins over receipt", async () => {
  const store = await setup();
  assert.equal(
    await deliverReminders(store, here, async () => false, start),
    0,
  );
  const [first] = (await store.load()).items;
  assert.equal(first.reminder?.delivery?.state, "failed");
  assert.equal(reminderDue(first, plus(4)), false);
  assert.equal(reminderDue(first, plus(5)), true);
  const send = async () => {
    const [claim] = (await store.load()).items;
    await store.update(store.baselineOf(claim), snooze(claim, 10, plus(5)));
    return true;
  };
  assert.equal(await deliverReminders(store, here, send, plus(5)), 1);
  const [later] = (await store.load()).items;
  assert.equal(later.reminder?.delivery, undefined);
  assert.equal(localInput(later.reminder!.snoozedUntil!), "2026-12-25T00:10");
  assert.equal(reminderDue(later, plus(14)), false);
  assert.equal(
    await deliverReminders(store, here, async () => true, plus(15)),
    1,
  );
  assert.equal(
    await deliverReminders(store, here, async () => true, plus(16)),
    0,
  );
});

test("field merge preserves remote reminder receipts and blocks merging across occurrences", () => {
  const t = job(),
    base = planTask(t, t, daily, "following");
  const latest = snooze(base, 10, start);
  const draft = { ...base, estimatedMinutes: 15, blocked: true };
  assert.deepEqual(
    applyDraftToLatest(base, latest, draft).reminder,
    latest.reminder,
  );
  assert.equal(
    applyDraftToLatest(base, latest, { ...draft, remindAt: null }).reminder,
    undefined,
  );
  assert.ok(
    diffTasks(base, latest, draft).some((d) => d.field === "estimatedMinutes"),
  );
  assert.throws(
    () => applyDraftToLatest(base, advanceOccurrence(base, "done"), draft),
    /下一次/,
  );
});

test("Markdown completion advances once, snapshot imports preserve device and privacy", async () => {
  const store = await setup(here);
  const t = job();
  const data = await store.load();
  data.items = [snooze(planTask(t, t, daily, "following"), 10, start)];
  const md = markdown(data).replace("- [ ]", "- [x]");
  const next = parseMarkdown(md, data, "test");
  assert.equal(next.items[0].dueAt, "2026-12-25");
  assert.equal(next.items[0].reminder, undefined);
  assert.throws(() => parseMarkdown(md, next, "test"), /周期任务已变更/);
  const incoming = await store.load();
  incoming.meta.revision++;
  incoming.meta.preferences.reminders = {
    receiver: other,
    showTitle: true,
    quiet: night,
  };
  const report = await store.merge(incoming);
  assert.ok(report.applied.includes("meta.json"));
  const prefs = (await store.load()).meta.preferences.reminders;
  assert.deepEqual(prefs, { receiver: here, quiet: null, showTitle: false });
});

test("focus respects device, dependencies, capacity, energy, cooldown, project and ordering", () => {
  const pinned = { ...space("pinned"), pinned: true };
  const paused = { ...space("paused"), paused: true };
  const a = { ...job(), estimatedMinutes: 15, cooldownFriendly: true };
  const b = { ...a, title: "pinned", workspaceId: pinned.id };
  const c = { ...a, title: "short", estimatedMinutes: 10 };
  const d = { ...a, title: "soon", dueAt: "2026-12-22" };
  const otherJobs = [
    { ...a, blocked: true },
    { ...a, status: "done" as const },
    { ...a, energyLevel: "high" as const },
    { ...a, estimatedMinutes: 16 },
    { ...a, estimatedMinutes: null },
    { ...a, requiredHost: "orca" as const },
    { ...a, workspaceId: paused.id },
    { ...a, cooldownFriendly: false },
  ];
  const results = recommend([a, b, c, d, ...otherJobs], [pinned, paused], {
    host: "desktop",
    minutes: 15,
    energy: "medium",
    cooldown: true,
  });
  assert.deepEqual(results, [d, c, b, a]);
});
