import type { MetaData, Store } from "@quiver/core";
type Patch = Partial<
  Pick<
    MetaData["preferences"],
    | "projectView"
    | "calendarView"
    | "taskSort"
    | "showEmptyWorkspaces"
    | "foldedWorkspaces"
  >
>;

function merge(a: Patch, b: Patch) {
  return {
    ...a,
    ...b,
    foldedWorkspaces: { ...a.foldedWorkspaces, ...b.foldedWorkspaces },
  };
}

// Rebase only explicit UI changes onto the latest meta on every retry.
export function preferenceWriter(
  store: Store,
  update: (m: MetaData) => void,
  failed: (retry: () => void) => void,
) {
  let pending: Patch = {},
    saving = false,
    timer: number | undefined;
  async function flush() {
    if (saving || !Object.keys(pending).length) return;
    saving = true;
    const batch = pending;
    pending = {};
    try {
      const meta = await store.updateMeta((m) => ({
        ...m,
        preferences: { ...m.preferences, ...merge(m.preferences, batch) },
      }));
      update(meta);
    } catch {
      pending = merge(batch, pending);
      failed(flush);
      return;
    } finally {
      saving = false;
    }
    if (Object.keys(pending).length) void flush();
  }
  return (patch: Patch) => {
    pending = merge(pending, patch);
    clearTimeout(timer);
    timer = window.setTimeout(flush, 120);
  };
}
