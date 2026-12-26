import { mount } from "@quiver/ui";
import { Store, deliverReminders } from "@quiver/core";
import type {
  HostBridge,
  ConditionalWriteResult,
  ObsidianNoteLinkData,
  ObsidianOpenRequest,
  ObsidianScanResult,
  ObsidianSourceConfig,
  ObsidianVerifyResult,
  ResourceCheckInput,
  ResourceStatus,
  ShardBundle,
  WriteExpectation,
} from "@quiver/core";

declare const window: Window & {
  __TAURI__: {
    core: { invoke<T>(cmd: string, args: unknown): Promise<T> };
    event: { listen(key: string, fn: () => void): Promise<() => void> };
  };
};

const { core, event } = window.__TAURI__;

function call<T>(op: string, path = "", value = "", expect?: WriteExpectation) {
  const args: Record<string, unknown> = { op, path, value };
  if (expect !== undefined) args.expect = JSON.parse(JSON.stringify(expect));
  return core.invoke<T>("local", args);
}

event.listen("capture", () => document.getElementById("add-task")?.click());

const bridge: HostBridge = {
  async reminderDevice() {
    let id = localStorage.getItem("quiver.reminder-device");
    if (!id) {
      id = crypto.randomUUID();
      localStorage.setItem("quiver.reminder-device", id);
    }
    return { host: "desktop", id };
  },
  storage: {
    list: (p) => call("list", p),
    read: (p) => call("read", p),
    readAll: () => call<ShardBundle>("readAll"),
    write: (p, v) => call("write", p, v),
    conditionalWrite: (p, v, expect) =>
      call<ConditionalWriteResult>("conditionalWrite", p, v, expect),
    remove: (p, hash) => call("remove", p, hash),
    watch: async (fn) => {
      let timer: number;
      return event.listen("changed", () => {
        clearTimeout(timer);
        timer = window.setTimeout(fn, 180);
      });
    },
  },
  settings: () => call("settings"),
  configure: (root, key) => call("configure", root, key),
  checkResources: (items: ResourceCheckInput[]) =>
    call<ResourceStatus[]>("checkResources", "", JSON.stringify(items)),
  openResource: (item: ResourceCheckInput) =>
    call<{ ok: boolean; message?: string }>(
      "openResource",
      "",
      JSON.stringify(item),
    ),
  scanObsidianSource: (source: ObsidianSourceConfig) =>
    call<ObsidianScanResult>("scanObsidianSource", "", JSON.stringify(source)),
  verifyObsidianNote: (
    source: ObsidianSourceConfig,
    link: ObsidianNoteLinkData,
  ) =>
    call<ObsidianVerifyResult>(
      "verifyObsidianNote",
      "",
      JSON.stringify({ source, link }),
    ),
  openObsidianNote: (req: ObsidianOpenRequest) =>
    call<{ ok: boolean; message?: string; via?: "obsidian" | "file" }>(
      "openObsidianNote",
      "",
      JSON.stringify(req),
    ),
  pickFolder: () => core.invoke("pick_folder", {}),
  pickFile: () => core.invoke("pick_file", {}),
  pin: () => call("pin"),
};
mount(bridge, "desktop");

const reminders = new Store(bridge.storage, "desktop");
let scanning = false;
async function checkReminders() {
  if (scanning) return;
  scanning = true;
  try {
    const device = await bridge.reminderDevice!();
    await deliverReminders(reminders, device, async (body) => {
      try {
        await core.invoke("notify_reminder", { body });
        return true;
      } catch {
        return false;
      }
    });
  } catch {
    // Reads and unacknowledged claims are retried on subsequent ticks.
  } finally {
    scanning = false;
  }
}
void event.listen("reminder-tick", checkReminders);
window.addEventListener("focus", checkReminders);
void checkReminders();
