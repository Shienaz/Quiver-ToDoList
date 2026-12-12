import { mount } from "@quiver/ui";
import type { HostBridge } from "@quiver/core";
declare const orca: {
  host?: {
    has(name: string): boolean;
    call(name: string, input: object): Promise<Typography>;
  };
  on(event: "editor.typography.changed", fn: (t: Typography) => void): unknown;
  on(
    event: "theme",
    fn: (theme: { colorScheme: "dark" | "light" }) => void,
  ): unknown;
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
orca.on(
  "theme",
  ({ colorScheme }) => (document.documentElement.dataset.mode = colorScheme),
);
type Typography = {
  cssFontFamily: string;
  fontFamily: string;
  fontSize: number;
  fontWeight: string;
  lineHeight: number;
};
function typography(t: Typography) {
  const s = document.documentElement.style;
  s.fontFamily = (t.cssFontFamily || t.fontFamily) + ", system-ui, sans-serif";
  s.fontSize = t.fontSize + "px";
  s.fontWeight = t.fontWeight;
  if (t.lineHeight > 0)
    s.lineHeight = String(
      t.lineHeight > 4 ? t.lineHeight / t.fontSize : t.lineHeight,
    );
}
if (orca.host?.has("editor.readTypography")) {
  orca.on("editor.typography.changed", typography);
  orca.host
    .call("editor.readTypography", {})
    .then(typography)
    .catch(() => {});
}
mount(OrcaHostBridge, "orca");
