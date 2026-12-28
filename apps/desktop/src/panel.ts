import { mountDesktopWidget } from "@quiver/ui/desktop-widget";
import { createScenePublisher } from "./liubai";
import { mountDesktopSettings } from "@quiver/ui/desktop-settings";
import { Store, deliverReminders } from "@quiver/core";
import type {
  ConditionalWriteResult,
  DesktopDockCorner,
  DesktopInkMode,
  DesktopSettingsSection,
  DesktopSurface,
  DesktopWindowLayer,
  DesktopWindowState,
  HostBridge,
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
    event: {
      listen<T = unknown>(
        key: string,
        fn: (event: { payload: T }) => void,
      ): Promise<() => void>;
    };
  };
};

const { core, event } = window.__TAURI__;
const params = new URLSearchParams(window.location.search);
const surface: DesktopSurface =
  params.get("window") === "settings" ? "settings" : "widget";
const rawSection = params.get("section") ?? "appearance";
const initialSection: DesktopSettingsSection =
  rawSection === "obsidian" ||
  rawSection === "reminders" ||
  rawSection === "system"
    ? rawSection
    : "appearance";

function call<T>(op: string, path = "", value = "", expect?: WriteExpectation) {
  const args: Record<string, unknown> = { op, path, value };
  if (expect !== undefined) args.expect = JSON.parse(JSON.stringify(expect));
  return core.invoke<T>("local", args);
}

const bridge: HostBridge = {
  desktop: {
    surface,
    getState: () => call<DesktopWindowState>("desktopState"),
    setLiubai: (enabled) => call<DesktopWindowState>("setLiubai", String(enabled)),
    setLiubaiMonitor: (id) => call<DesktopWindowState>("setLiubaiMonitor", id),
    setLiubaiCompatibility: (enabled) => call<DesktopWindowState>("setLiubaiCompatibility", String(enabled)),
    setLiubaiLayout: (xy) => call<DesktopWindowState>("setLiubaiLayout", JSON.stringify(xy)),
    focusWidget: () => call<void>("focusWidget"),
    openSettings: (section: DesktopSettingsSection = "appearance") =>
      call<void>("openSettings", section),
    setMiniPill: (enabled: boolean) =>
      call<DesktopWindowState>("setMiniPill", enabled ? "true" : "false"),
    setWindowLayer: (layer: DesktopWindowLayer) =>
      call<DesktopWindowState>("setWindowLayer", layer),
    setInk: (ink: DesktopInkMode) => call<DesktopWindowState>("setInk", ink),
    setGlassOpacity: (opacity: number) =>
      call<DesktopWindowState>("setGlassOpacity", String(Math.round(opacity))),
    setMaterial: (material) => call<DesktopWindowState>("setMaterial", material),
    setClickThrough: (enabled: boolean) =>
      call<DesktopWindowState>("setClickThrough", enabled ? "true" : "false"),
    setPrivacyBlur: (enabled: boolean) =>
      call<DesktopWindowState>("setPrivacyBlur", enabled ? "true" : "false"),
    dockWindow: (corner: DesktopDockCorner) =>
      call<DesktopWindowState>("dockWindow", corner),
    resetPosition: () => call<DesktopWindowState>("resetPosition"),
    startDrag: () => call<void>("startDrag"),
    hideWindow: () => call<void>("hideWindow"),
    setTrayStatus: (text: string) => call<void>("setTrayStatus", text),
    notify: (body: string, title?: string) =>
      core.invoke("notify_reminder", { body, ...(title ? { title } : {}) }),
    onDesktopEvent(fn) {
      let unlistenState: (() => void) | undefined;
      let unlistenSection: (() => void) | undefined;
      let unlistenCapture: (() => void) | undefined;
      void event
        .listen<DesktopWindowState>("desktop-state", (ev) => {
          if (ev?.payload && typeof ev.payload === "object") {
            fn({ type: "state", state: ev.payload });
          }
        })
        .then((u) => {
          unlistenState = u;
        });
      if (surface === "settings") {
        void event
          .listen<string>("settings-section", (ev) => {
            const s = ev?.payload;
            if (
              s === "appearance" ||
              s === "obsidian" ||
              s === "reminders" ||
              s === "system"
            ) {
              fn({ type: "settings-section", section: s });
            }
          })
          .then((u) => {
            unlistenSection = u;
          });
      } else {
        void event
          .listen("capture", () => {
            fn({ type: "capture" });
          })
          .then((u) => {
            unlistenCapture = u;
          });
      }
      return () => {
        unlistenState?.();
        unlistenSection?.();
        unlistenCapture?.();
      };
    },
  },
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

if (surface === "settings") {
  mountDesktopSettings(bridge, initialSection);
} else {
  const publish = createScenePublisher((pixels) => core.invoke<void>("liubai_frame", pixels));
  const widget = mountDesktopWidget(bridge, publish);
  void event.listen("liubai-tick", widget.publishScene);

  // Only the primary desktop widget runs the native reminder loop to avoid duplicate checks.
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
}
