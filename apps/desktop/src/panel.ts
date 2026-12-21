import { mount } from "@quiver/ui";
import type {
  ConditionalWriteResult,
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

mount(
  {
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
    pickFolder: () => core.invoke("pick_folder", {}),
    pickFile: () => core.invoke("pick_file", {}),
    pin: () => call("pin"),
  },
  "desktop",
);
