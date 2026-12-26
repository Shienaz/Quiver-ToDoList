import { mount } from "@quiver/ui";
import {
  isSafeUrl,
  type ConditionalWriteResult,
  type HostBridge,
  type ObsidianNoteLinkData,
  type ObsidianOpenRequest,
  type ObsidianScanResult,
  type ObsidianSourceConfig,
  type ObsidianVerifyResult,
  type ResourceCheckInput,
  type ResourceStatus,
  type WriteExpectation,
} from "@quiver/core";

declare const orca: {
  on(
    event: "theme",
    fn: (theme: { colorScheme: "dark" | "light" }) => void,
  ): unknown;
  shell?: {
    openExternal(
      url: string,
    ): Promise<{ opened: boolean; reason?: string }>;
  };
  plugin: {
    request<T>(name: string, input: unknown): Promise<T>;
    on(
      key: string,
      handler: (payload?: unknown) => void,
    ): { dispose(): void };
  };
};

const rpc = <T>(
  op: string,
  path = "",
  value = "",
  expect?: WriteExpectation,
) => {
  const payload: Record<string, unknown> = { op, path, value };
  if (expect !== undefined) {
    payload.expect = JSON.parse(JSON.stringify(expect));
  }
  return orca.plugin.request<T>("quiver.rpc", payload);
};

const OrcaHostBridge: HostBridge = {
  storage: {
    list: (p) => rpc("list", p),
    read: (p) => rpc("read", p),
    readAll: () => rpc("readAll"),
    write: (p, s) => rpc("write", p, s),
    conditionalWrite: (p, s, expect) =>
      rpc<ConditionalWriteResult>("conditionalWrite", p, s, expect),
    remove: (p, hash) => rpc("remove", p, hash),
    async watch(fn) {
      const d = orca.plugin.on("quiver.changed", () => fn());
      await rpc("watch");
      return () => d.dispose();
    },
  },
  settings: () => rpc("settings"),
  reminderDevice: () => rpc("reminderDevice"),
  configure: (p) => rpc("configure", p),
  remember: (k, v) => rpc("remember", k, v),
  recall: (k) => rpc("recall", k),
  context: () => rpc("context"),
  open: (id) => rpc("open", id),
  checkResources: (items: ResourceCheckInput[]) =>
    rpc<ResourceStatus[]>("checkResources", "", JSON.stringify(items)),
  async openResource(item: ResourceCheckInput) {
    const target = item.target.trim();
    if (
      item.kind === "url" &&
      isSafeUrl(target) &&
      /^(https?:|mailto:)/i.test(target) &&
      orca.shell?.openExternal
    ) {
      try {
        const res = await orca.shell.openExternal(target);
        return res.opened
          ? { ok: true }
          : {
              ok: false,
              message:
                res.reason === "cancelled" ? "已取消打开链接" : "无法打开链接",
            };
      } catch (e) {
        return { ok: false, message: "无法打开链接 · " + String(e) };
      }
    }
    return rpc<{ ok: boolean; message?: string }>(
      "openResource",
      "",
      JSON.stringify(item),
    );
  },
  scanObsidianSource: (source: ObsidianSourceConfig) =>
    rpc<ObsidianScanResult>("scanObsidianSource", "", JSON.stringify(source)),
  verifyObsidianNote: (
    source: ObsidianSourceConfig,
    link: ObsidianNoteLinkData,
  ) =>
    rpc<ObsidianVerifyResult>(
      "verifyObsidianNote",
      "",
      JSON.stringify({ source, link }),
    ),
  openObsidianNote: (req: ObsidianOpenRequest) =>
    rpc<{ ok: boolean; message?: string; via?: "obsidian" | "file" }>(
      "openObsidianNote",
      "",
      JSON.stringify(req),
    ),
  onCommand(fn) {
    const d = orca.plugin.on("quiver.command", (payload) => {
      const obj =
        payload && typeof payload === "object"
          ? (payload as { id?: unknown; action?: unknown })
          : undefined;
      if (typeof obj?.action === "string" && obj.action) {
        if (typeof obj.id === "number" || (typeof obj.id === "string" && obj.id)) {
          void rpc("ackCommand", String(obj.id)).catch(() => {});
        }
        fn(obj.action);
      }
    });
    void rpc<string>("takePendingCommand")
      .then((action) => {
        if (action) fn(action);
      })
      .catch(() => {});
    return () => d.dispose();
  },
};

orca.on(
  "theme",
  ({ colorScheme }) => (document.documentElement.dataset.mode = colorScheme),
);

mount(OrcaHostBridge, "orca");
