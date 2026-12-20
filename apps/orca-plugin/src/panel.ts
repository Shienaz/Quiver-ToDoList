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
      const d = orca.plugin.on("quiver.changed", fn);
      await rpc("watch");
      return () => d.dispose();
    },
  },
  settings: () => rpc("settings"),
  configure: (p) => rpc("configure", p),
  remember: (k, v) => rpc("remember", k, v),
  recall: (k) => rpc("recall", k),
  context: () => rpc("context"),
  open: (id) => rpc("open", id),
};

orca.on(
  "theme",
  ({ colorScheme }) => (document.documentElement.dataset.mode = colorScheme),
);

mount(OrcaHostBridge, "orca");
