import { mount } from "@quiver/ui";
import type { HostBridge } from "@quiver/core";
declare const orca: {
  plugin: {
    request<T>(name: string, input: unknown): Promise<T>;
    on(key: string, handler: () => void): { dispose(): void };
  };
};
const rpc = <T>(op: string, path = "", value = "") =>
  orca.plugin.request<T>("quiver.rpc", { op, path, value });
const OrcaHostBridge: HostBridge = {
  storage: {
    list: (p) => rpc("list", p),
    read: (p) => rpc("read", p),
    write: (p, s) => rpc("write", p, s),
    remove: (p) => rpc("remove", p),
    async watch(fn) {
      const d = orca.plugin.on("quiver.changed", fn);
      await rpc("watch");
      return () => d.dispose();
    },
  },
  settings: () => rpc("settings"),
  configure: (p) => rpc("configure", p),
  context: () => rpc("context"),
  open: (id) => rpc("open", id),
};
mount(OrcaHostBridge, "orca");
