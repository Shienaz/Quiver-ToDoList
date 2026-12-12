import {
  Store,
  groups,
  ddl,
  cool,
  capture,
  space,
  markdown,
  parseMarkdown,
  touch,
  type HostBridge,
  type Task,
  type Data,
} from "@quiver/core";
import "./style.css";
export function mount(host: HostBridge, name: string) {
  const store = new Store(host.storage, name);
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "") => {
    const n = document.createElement(tag);
    n.textContent = text;
    return n;
  };
  const toolbar = el("header"),
    quick = el("input"),
    list = el("main"),
    info = el("aside"),
    dialog = el("dialog");
  document.body.append(toolbar, quick, info, list, dialog);
  const error = (e: unknown) => {
    info.textContent = String(e);
    dialog.close();
  };
  function btn(text: string, run: () => unknown) {
    const n = el("button", text);
    n.onclick = () => Promise.resolve().then(run).catch(error);
    return n;
  }
  function modal(
    title: string,
    fields: HTMLElement[],
    submit: () => Promise<void>,
  ) {
    const form = el("form"),
      ok = el("button", "保存"),
      cancel = btn("取消", () => dialog.close());
    cancel.type = "button";
    form.append(el("h3", title), ...fields, ok, cancel);
    dialog.replaceChildren(form);
    form.onsubmit = (e) => {
      e.preventDefault();
      ok.disabled = true;
      submit()
        .then(() => {
          dialog.close();
          return refresh();
        })
        .catch(error);
    };
    dialog.showModal();
  }
  function input(label: string, value = "") {
    const n = el("input");
    n.placeholder = label;
    n.value = value;
    n.title = label;
    return n;
  }
  let data: Data,
    active: string | undefined,
    byDate = false,
    filter = false,
    soon = false;
  const folded = new Map<string, boolean>();
  function edit(i: Task) {
    const title = input("标题", i.title),
      notes = el("textarea"),
      due = input("DDL · YYYY-MM-DD 或 ISO 时间", i.dueAt ?? ""),
      tags = input("标签 · 逗号分隔", i.tags.join(", ")),
      ws = el("select"),
      flag = input("冷却期可做");
    flag.type = "checkbox";
    flag.checked = i.cooldownFriendly;
    const label = el("label", "冷却期可做 ");
    label.append(flag);
    notes.value = i.notes;
    notes.placeholder = "备注";
    for (const { w } of groups(data))
      ws.add(
        new Option(
          w?.name ?? "Inbox",
          w?.id ?? "",
          false,
          w?.id === i.workspaceId,
        ),
      );
    modal("编辑任务", [title, notes, due, tags, label, ws], () =>
      save({
        ...i,
        title: title.value.trim(),
        notes: notes.value,
        dueAt: due.value || null,
        tags: tags.value
          .split(/[,，]/)
          .map((t) => t.trim())
          .filter(Boolean),
        cooldownFriendly: flag.checked,
        workspaceId: ws.value || null,
        status: i.status === "inbox" && ws.value ? "todo" : i.status,
      }),
    );
  }
  async function save(i: Task) {
    await store.save(touch(i, name));
    await refresh();
  }
  function row(i: Task) {
    const n = el("article"),
      check = input("完成"),
      box = el("section"),
      title = btn(i.title, () => edit(i));
    check.type = "checkbox";
    check.checked = i.status === "done";
    check.onchange = () =>
      save({
        ...i,
        status: check.checked ? "done" : i.workspaceId ? "todo" : "inbox",
        completedAt: check.checked ? new Date().toISOString() : null,
      }).catch(error);
    box.append(
      title,
      el(
        "small",
        [i.dueAt, ...i.tags.map((t) => "#" + t)].filter(Boolean).join(" "),
      ),
    );
    const w = data.workspaces.find((w) => w.id === i.workspaceId),
      id = w?.bindings.find((b) => b.type === "orca-workspace")?.workspaceId;
    if (w && id && host.open)
      box.append(btn("↗ " + w.name, () => host.open!(id)));
    n.append(
      check,
      box,
      btn("删除", () => save({ ...i, deletedAt: new Date().toISOString() })),
    );
    return n;
  }
  function render() {
    list.replaceChildren();
    const rows = (items: Task[]) =>
      items.filter((i) => !filter || cool(i)).map(row);
    if (byDate)
      list.append(
        ...rows(
          ddl(
            data.items,
            soon
              ? Date.now() + 86400000 * data.meta.preferences.ddlSoonDays
              : Infinity,
          ),
        ),
      );
    else
      for (const { w, items } of groups(data, active)) {
        const nodes = rows(items),
          key = w?.id ?? "",
          n = el("details"),
          current = key === active;
        n.open = !(folded.get(key) ?? (!current && w?.collapsedDefault));
        n.ontoggle = () => folded.set(key, !n.open);
        n.classList.toggle("active", current);
        n.append(
          el(
            "summary",
            (w?.name ?? "Inbox / 灵感池") +
              " · " +
              nodes.length +
              (current ? "  当前" : ""),
          ),
          ...nodes,
        );
        list.append(n);
      }
    if (!list.querySelector("article")) list.append(el("p", "暂无匹配任务"));
  }
  let running = false,
    pending = false;
  async function refresh() {
    if (running) {
      pending = true;
      return;
    }
    running = true;
    try {
      data = await store.load();
      const ctx = await host.context?.();
      for (const s of ctx?.spaces ?? []) {
        let w = data.workspaces.find((w) =>
          w.bindings.some(
            (b) => b.type === "orca-workspace" && b.workspaceId === s.id,
          ),
        );
        if (!w) {
          w = space(s.name);
          w.bindings.push({
            type: "orca-workspace",
            workspaceId: s.id,
            path: s.path,
          });
          await store.save(w);
          data.workspaces.push(w);
        }
        if (ctx?.active === s.id && active !== w.id) {
          active = w.id;
          folded.set(active, false);
        }
      }
      info.textContent = store.conflicts.length
        ? "待核对同步冲突 " + store.conflicts.join(", ")
        : "";
      render();
    } finally {
      running = false;
      if (pending) {
        pending = false;
        void refresh().catch(error);
      }
    }
  }
  quick.placeholder = "Inbox 快记   @工作区  !3d  #cooldown";
  quick.onkeydown = async (e) => {
    if (e.key !== "Enter" || e.isComposing || !quick.value.trim()) return;
    try {
      let value = quick.value;
      const w = data.workspaces.find(
        (w) => !w.deletedAt && value.includes("@" + w.name),
      );
      if (w) value = value.replace("@" + w.name, "");
      const tags: string[] = [];
      let dueAt: string | null = null;
      value = value
        .replace(/(^|\s)#(\S+)/g, (_, a, t) => {
          tags.push(t === "cooldown" ? "cooldown-friendly" : t);
          return a;
        })
        .replace(/(^|\s)!(today|\d+d|\d{4}-\d\d-\d\d)(?=\s|$)/, (_, a, t) => {
          const date = new Date();
          date.setDate(date.getDate() + (parseInt(t) || 0));
          dueAt = t.includes("-") ? t : date.toLocaleDateString("sv-SE");
          return a;
        });
      quick.disabled = true;
      await store.save({ ...capture(value, w?.id), tags, dueAt });
      quick.value = "";
      await refresh();
    } catch (e) {
      error(e);
    } finally {
      quick.disabled = false;
      quick.focus();
    }
  };
  function download(md: boolean) {
    const a = el("a");
    a.href = URL.createObjectURL(
      new Blob([md ? markdown(data) : JSON.stringify(data, null, 2)]),
    );
    a.download = "Quiver." + (md ? "md" : "json");
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  const file = input("导入");
  file.type = "file";
  file.accept = ".md,.json";
  file.onchange = () => {
    const f = file.files?.[0];
    if (f)
      f.text()
        .then((t) =>
          store.merge(
            f.name.endsWith(".md")
              ? parseMarkdown(t, data, name)
              : JSON.parse(t),
          ),
        )
        .then(refresh)
        .catch(error);
    file.value = "";
  };
  const near = btn("临期", () => {
      soon = !soon;
      byDate = true;
      render();
    }),
    cold = btn("冷却期", () => {
      filter = !filter;
      cold.classList.toggle("on", filter);
      render();
    });
  toolbar.append(
    btn("工作区", () => {
      byDate = false;
      render();
    }),
    btn("DDL", () => {
      byDate = true;
      soon = false;
      render();
    }),
    near,
    cold,
    btn("刷新", refresh),
    btn("＋工作区", () => {
      const n = input("名称");
      modal("新工作区", [n], () => store.save(space(n.value)));
    }),
    btn("↓ JSON", () => download(false)),
    btn("↓ MD", () => download(true)),
    btn("导入", () => file.click()),
    btn("设置", async () => {
      const s = await host.settings(),
        root = input("数据目录", s.root),
        key = input("快捷键", s.shortcut);
      modal("数据目录", [root, ...(s.shortcut ? [key] : [])], async () => {
        await host.configure(root.value, key.value);
        location.reload();
      });
    }),
  );
  if (host.pin) {
    const pin = btn("置顶", async () =>
      pin.classList.toggle("on", await host.pin!()),
    );
    toolbar.append(pin);
  }
  quick.id = "inbox";
  quick.focus();
  host.storage
    .watch(() => refresh().catch(error))
    .then(() => refresh())
    .catch(error);
  if (host.context) setInterval(() => refresh().catch(error), 10000);
}
