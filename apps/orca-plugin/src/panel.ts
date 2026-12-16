import { mount } from "@quiver/ui";
import type {
  ConditionalWriteResult,
  HostBridge,
  WriteExpectation,
} from "@quiver/core";

declare const orca: {
  on(
    event: "theme",
    fn: (theme: { colorScheme: "dark" | "light" }) => void,
  ): unknown;
  plugin: {
    request<T>(name: string, input: unknown): Promise<T>;
    on(key: string, handler: () => void): { dispose(): void };
  };
};

const rpc = <T>(
  op: string,
  path = "",
  value = "",
  expect?: WriteExpectation,
) => orca.plugin.request<T>("quiver.rpc", { op, path, value, expect });

const OrcaHostBridge: HostBridge = {
  storage: {
    list: (p) => rpc("list", p),
    read: (p) => rpc("read", p),
    write: (p, s) => rpc("write", p, s),
    conditionalWrite: (p, s, expect) =>
      rpc<ConditionalWriteResult>("conditionalWrite", p, s, expect),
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

orca.on(
  "theme",
  ({ colorScheme }) => (document.documentElement.dataset.mode = colorScheme),
);

mount(OrcaHostBridge, "orca");
