import { ulid } from "ulid";
import {
  Item,
  Meta,
  Workspace,
  type Task,
  type ReminderPrefs,
  type Receiver,
} from "./model";
import {
  sha256Hex,
  Store,
  StoreWriteError,
  type RecordBaseline,
} from "./index";

export function reminderTime(t: Task) {
  return t.remindAt && (t.reminder?.snoozedUntil ?? t.remindAt);
}

export function snooze(t: Task, minutes: number, now = new Date()): Task {
  if (
    !t.remindAt ||
    t.deletedAt ||
    ["archived", "done"].includes(t.status) ||
    !Number.isInteger(minutes) ||
    minutes < 1
  )
    throw Error("无法延后此提醒");
  return {
    ...t,
    reminder: {
      snoozedUntil: new Date(
        Math.max(now.getTime(), Date.parse(reminderTime(t)!)) + minutes * 60000,
      ).toISOString(),
    },
  };
}

export function quietNow(quiet: ReminderPrefs["quiet"], now: Date) {
  if (!quiet) return false;
  const minute =
    String(now.getHours()).padStart(2, "0") +
    ":" +
    String(now.getMinutes()).padStart(2, "0");
  const { start, end } = quiet;
  return start < end
    ? minute >= start && minute < end
    : minute >= start || minute < end;
}

export function reminderDue(t: Task, now: Date) {
  const time = reminderTime(t);
  if (
    !time ||
    t.deletedAt ||
    ["done", "archived"].includes(t.status) ||
    Date.parse(time) > now.getTime()
  )
    return false;
  const receipt = t.reminder?.delivery;
  if (!receipt || receipt.forAt !== time) return true;
  // A dead worker can leave a claim behind. Back off after an explicit refusal.
  return (
    receipt.state !== "sent" &&
    now.getTime() - Date.parse(receipt.at) >=
      (receipt.state === "failed" ? 300000 : 120000)
  );
}

export function sameReceiver(a: Receiver | null | undefined, b: Receiver) {
  return a?.host === b.host && a.id === b.id;
}
type Send = (body: string) => Promise<boolean>;
const preferences = (raw: string | null) =>
  raw ? Meta.parse(JSON.parse(raw)).preferences.reminders : undefined;
const baseline = (record: Task, raw: string): RecordBaseline<Task> => ({
  record,
  revision: record.revision,
  deletedAt: record.deletedAt,
  hash: sha256Hex(raw),
});

// Passive checks never import, merge, repair or create shards via Store.load.
// Claim under the existing revision/hash lock before submitting to the host.
// A receipt is tied to one time and claim token, including after a snooze.
export async function deliverReminders(
  store: Store,
  device: Receiver,
  send: Send,
  now = new Date(),
) {
  const fs = store.fs;
  const prefs = preferences(await fs.read("meta.json"));
  if (
    !prefs ||
    !sameReceiver(prefs.receiver, device) ||
    quietNow(prefs.quiet, now)
  )
    return 0;
  if (!fs.readAll) throw Error("当前宿主不支持批量读取");
  const bundle = await fs.readAll();
  const claims: Task[] = [];
  for (const [file, raw] of Object.entries(bundle.items)) {
    if (file.includes(".sync-conflict-")) continue;
    let t: Task;
    try {
      t = Item.parse(JSON.parse(raw));
      if (file !== t.id + ".json" || !reminderDue(t, now)) continue;
      if (t.workspaceId) {
        const w = Workspace.parse(
          JSON.parse(bundle.workspaces[t.workspaceId + ".json"]),
        );
        if (w.id !== t.workspaceId || w.deletedAt || w.archivedAt) continue;
      }
    } catch {
      continue;
    }
    const delivery = {
      forAt: reminderTime(t)!,
      at: now.toISOString(),
      token: ulid(),
      host: device.host,
      state: "sending" as const,
    };
    try {
      const { record } = await store.update(baseline(t, raw), {
        ...t,
        reminder: { ...t.reminder, delivery },
      });
      claims.push(record);
    } catch (e) {
      if (!(e instanceof StoreWriteError)) throw e;
    }
  }
  if (!claims.length) return 0;
  let sent = false;
  const pending: Task[] = [];
  try {
    for (const claim of claims) {
      const raw = await fs.read("items/" + claim.id + ".json");
      if (!raw) continue;
      const current = Item.parse(JSON.parse(raw));
      if (
        current.reminder?.delivery?.token === claim.reminder?.delivery?.token &&
        !current.deletedAt &&
        !["done", "archived"].includes(current.status) &&
        reminderTime(current) === claim.reminder?.delivery?.forAt
      )
        pending.push(current);
    }
    const current = preferences(await fs.read("meta.json"));
    if (
      current &&
      sameReceiver(current.receiver, device) &&
      !quietNow(current.quiet, now) &&
      pending.length
    ) {
      const body =
        pending.length === 1 && current.showTitle
          ? pending[0].title.slice(0, 110)
          : "有 " + pending.length + " 项待办到了提醒时间，请打开 Quiver 查看";
      sent = await send(body);
    }
  } finally {
    const submitted = new Set(sent ? pending.map((t) => t.id) : []);
    for (const claim of claims) {
      // Rebase a receipt onto unrelated edits, but never undo a concurrent reschedule.
      for (let attempt = 0; attempt < 3; attempt++) {
        const raw = await fs.read("items/" + claim.id + ".json");
        if (!raw) break;
        const t = Item.parse(JSON.parse(raw));
        const delivery = t.reminder?.delivery;
        if (
          !delivery ||
          delivery.token !== claim.reminder?.delivery?.token ||
          t.deletedAt
        )
          break;
        try {
          await store.update(baseline(t, raw), {
            ...t,
            reminder: {
              ...t.reminder,
              delivery: {
                ...delivery,
                state: submitted.has(t.id) ? "sent" : "failed",
              },
            },
          });
          break;
        } catch (e) {
          if (!(e instanceof StoreWriteError) || e.reason !== "conflict")
            throw e;
        }
      }
    }
  }
  return sent ? pending.length : 0;
}
