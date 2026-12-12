import { calendar, datePicker, localDay, remaining } from "./calendar";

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
  let lastSnapshot = "";
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "") => {
    const n = document.createElement(tag);
    n.textContent = text;
    return n;
  };
  const toolbar = el("header"),
    month = el("section"),
    list = el("main"),
    info = el("aside"),
    dialog = el("dialog");
  const paths = {
    logo: "M3 12l5 5L21 4 M9 20l12-12",
    plus: "M12 5v14M5 12h14",
    search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6",
    refresh: "M20 11a8 8 0 1 0-2 6M20 4v7h-7",
    menu: "M5 12h.1M12 12h.1M19 12h.1",
    pin: "M9 3h6l-1 7 4 4v1H6v-1l4-4-1-7M12 15v6",
    enter: "M20 5v9H4m5-5-5 5 5 5",
    folder: "M3 6a1 1 0 0 1 1-1h6l2 2h8q1 0 1 1v10q0 1-1 1H4q-1 0-1-1z",
    inbox: "M3 13l4-9h10l4 9v6H3zM3 13h5l2 3h4l2-3h5",
    arrow: "M9 6l6 6-6 6",
    calendar: "M4 6h16v14H4zM8 3v5m8-5v5M4 11h16",
    leaf: "M5 18C0 7 14 7 20 3c1 10-1 18-12 16M4 21l10-10",
    trash: "M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7",
    clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l4 2",
  };
  function icon(k: keyof typeof paths) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", paths[k]);
    svg.append(path);
    return svg;
  }
  function action(k: keyof typeof paths, label: string, fn: () => unknown) {
    const b = btn("", fn);
    b.title = label;
    b.setAttribute("aria-label", label);
    b.append(icon(k));
    return b;
  }
  const brand = el("strong", "Quiver"),
    count = el("small"),
    nav = el("nav"),
    tools = el("div"),
    entry = btn("添加任务", () => create()),
    search = input("搜索任务、备注、标签或工作区"),
    menu = el("div"),
    notice = el("output");
  brand.prepend(icon("logo"));
  entry.className = "entry";
  tools.className = "tools";
  menu.className = "menu";
  search.hidden = menu.hidden = notice.hidden = true;
  search.type = "search";
  search.oninput = () => render();
  function toggleSearch() {
    search.hidden = !search.hidden;
    if (search.hidden) {
      search.value = "";
      render();
      entry.focus();
    } else search.focus();
  }
  document.addEventListener("keydown", (e) => {
    if (dialog.open) return;
    if ((e.ctrlKey || e.metaKey) && e.key === "f") {
      e.preventDefault();
      toggleSearch();
    }
    if (e.key === "Escape") {
      menu.hidden = true;
      if (!search.hidden) toggleSearch();
    }
  });
  let timeout: number;
  function notify(message: string, undo?: () => Promise<void>) {
    notice.replaceChildren(message);
    notice.hidden = false;
    clearTimeout(timeout);
    if (undo)
      notice.append(
        btn("撤销", async () => {
          notice.hidden = true;
          await undo();
        }),
      );
    timeout = window.setTimeout(
      () => (notice.hidden = true),
      undo ? 5500 : 2000,
    );
  }
  entry.prepend(icon("plus"));
  entry.disabled = true;
  month.className = "calendar";
  const draw = calendar(
    month,
    edit,
    (d) => create(null, d),
    (day, items) => {
      const close = btn("关闭", () => dialog.close());
      dialog.replaceChildren(
        el("h3", day + " · " + items.length + " 项待办"),
        ...items.map((t) => {
          const b = btn(t.title, () => {
            dialog.close();
            edit(t);
          });
          b.className = "pick";
          return b;
        }),
        close,
      );
      dialog.showModal();
    },
  );
  toolbar.append(brand, count, tools);
  document.body.append(
    toolbar,
    month,
    entry,
    nav,
    search,
    info,
    list,
    notice,
    menu,
    dialog,
  );
  info.setAttribute("role", "alert");
  let showEmpty = false;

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
    const actions = el("footer");
    actions.append(cancel, ok);
    ok.className = "primary";
    form.append(
      el("h3", title),
      ...fields.map((f) => {
        if (f instanceof HTMLLabelElement || f instanceof HTMLFieldSetElement)
          return f;
        const label = el(
          "label",
          f.title || ("placeholder" in f ? String(f.placeholder) : "工作区"),
        );
        label.append(f);
        return label;
      }),
      actions,
    );
    dialog.replaceChildren(form);
    form.onkeydown = (e) => {
      if (e.key === "Enter" && e.target instanceof HTMLInputElement)
        e.preventDefault();
    };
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
    n.setAttribute("aria-label", label);
    return n;
  }
  let data: Data,
    active: string | undefined,
    byDate = false,
    filter = false,
    soon = false;
  const folded = new Map<string, boolean>();
  function create(
    workspaceId: string | null = null,
    date: string | null = null,
  ) {
    if (!data || dialog.open) return;
    edit({ ...capture("新任务", workspaceId), title: "", dueAt: date }, true);
  }
  function edit(i: Task, creating = false) {
    const title = input("标题", i.title),
      notes = el("textarea"),
      due = datePicker(i.dueAt),
      tags = input("标签 · 逗号分隔", i.tags.join(", ")),
      ws = el("select"),
      flag = input("冷却期可做");
    title.required = true;
    title.pattern = ".*\\S.*";
    flag.type = "checkbox";
    flag.checked = i.cooldownFriendly;
    const label = el("label", "冷却期可做 ");
    label.append(flag);
    notes.value = i.notes;
    notes.placeholder = "备注";
    for (const { w } of groups(data))
      ws.add(
        new Option(
          w?.name ?? "待办区",
          w?.id ?? "",
          false,
          w?.id === i.workspaceId,
        ),
      );
    modal(
      creating ? "添加任务" : "编辑任务",
      [title, due.group, ws, notes, tags, label],
      async () => {
        const task = {
          ...i,
          title: title.value.trim(),
          notes: notes.value,
          dueAt: due.value(),
          tags: tags.value
            .split(/[,，]/)
            .map((t) => t.trim())
            .filter(Boolean),
          cooldownFriendly: flag.checked,
          workspaceId: ws.value || null,
          status:
            i.status === "inbox" || i.status === "todo"
              ? ws.value
                ? ("todo" as const)
                : ("inbox" as const)
              : i.status,
        };
        if (creating) {
          await store.save({ ...task, lastModifiedBy: name });
          folded.set(ws.value, false);
          notify("已添加任务");
        } else await save(task);
      },
    );
    title.focus();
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
    check.setAttribute("aria-label", "完成 " + i.title);
    title.className = "task";
    title.title = i.notes || i.title;
    check.checked = i.status === "done";
    check.onchange = () =>
      save({
        ...i,
        status: check.checked ? "done" : i.workspaceId ? "todo" : "inbox",
        completedAt: check.checked ? new Date().toISOString() : null,
      }).catch(error);
    box.append(title);
    const meta = el("small");
    if (i.dueAt) {
      const d = localDay(i.dueAt),
        due = el(
          "time",
          d === today()
            ? d.slice(5).replace("-", "/")
            : d.slice(0, 4) === today().slice(0, 4)
              ? d.slice(5).replace("-", "/")
              : d,
        );
      due.title = i.dueAt;
      due.prepend(icon("calendar"));
      const left = remaining(d);
      due.append(
        " · " +
          (left < 0
            ? "逾期 " + -left + " 天"
            : left === 0
              ? "今天截止"
              : "剩 " + left + " 天"),
      );
      if (left <= 10 && !["done", "archived"].includes(i.status))
        due.className = left < 0 ? "late" : "urgent";
      meta.append(due);
    }
    for (const tag of i.tags)
      meta.append(
        el("span", tag === "cooldown-friendly" ? "冷却期" : "#" + tag),
      );
    if (meta.children.length) box.append(meta);
    const w = [...data.workspaces]
        .sort((a, b) => b.name.length - a.name.length)
        .find((w) => w.id === i.workspaceId),
      id = w?.bindings.find((b) => b.type === "orca-workspace")?.workspaceId;
    if (w && id && host.open) {
      const jump = btn(
        "↗ " + (byDate ? w.name : w.name.split(" / ").pop()),
        () => host.open!(id),
      );
      jump.title = w.name;
      box.append(jump);
    }
    n.append(
      check,
      box,
      action("trash", "删除任务", async () => {
        await save({ ...i, deletedAt: new Date().toISOString() });
        notify("已删除任务", async () => {
          const old = data.items.find((t) => t.id === i.id);
          if (old?.deletedAt) await save({ ...old, deletedAt: null });
        });
      }),
    );
    return n;
  }
  function render() {
    if (!data) return;
    entry.disabled = false;
    draw(data.items);
    const q = search.value.trim().toLowerCase();
    const todo = data.items.filter(
      (i) => !i.deletedAt && !["done", "archived"].includes(i.status),
    );
    count.textContent = todo.length + " 项待办";
    for (const [b, state] of [
      [all, !byDate],
      [date, byDate && !soon],
      [near, byDate && soon],
      [cold, filter],
    ] as const)
      b.setAttribute("aria-pressed", String(state));
    const scroll = list.scrollTop;
    list.replaceChildren();
    const match = (s: string) => s.toLowerCase().includes(q);
    const rows = (items: Task[], workspace = "") =>
      items.filter(
        (i) =>
          (!filter || cool(i)) &&
          (match(workspace) || match([i.title, i.notes, ...i.tags].join(" "))),
      );
    const summary = (title: string, n: number, k: "folder" | "inbox") => {
      const s = el("summary"),
        text = el("span", title);
      text.title = title;
      s.append(icon("arrow"), icon(k), text, el("small", String(n)));
      return s;
    };
    if (byDate) {
      const items = rows(
        ddl(
          data.items,
          soon
            ? Date.now() + 86400000 * data.meta.preferences.ddlSoonDays
            : Infinity,
        ),
      );
      let last = "";
      for (const i of items) {
        const day = localDay(i.dueAt!),
          label = day < today() ? "已逾期" : day === today() ? "今天" : day;
        if (last !== label) {
          list.append(el("h4", label));
          last = label;
        }
        list.append(row(i));
      }
    } else {
      const empty: HTMLElement[] = [];
      for (const { w, items } of groups(data, active)) {
        const key = w?.id ?? "",
          current = key === active,
          name = w?.name ?? "待办区",
          visible = rows(items, name);
        if (!visible.length && (filter || (q && !match(name)))) continue;
        const n = el("details"),
          s = summary(
            name,
            visible.filter((i) => i.status !== "done").length,
            w ? "folder" : "inbox",
          );
        n.open = q
          ? true
          : !(
              folded.get(key) ??
              (!current && w && (w.collapsedDefault || !visible.length))
            );
        n.ontoggle = () => {
          if (!q && n.isConnected) folded.set(key, !n.open);
        };
        n.classList.toggle("active", current);
        if (current) s.insertBefore(el("em", "当前"), s.lastChild);
        n.append(s, ...visible.map(row));
        if (!visible.length) {
          const add = btn(w ? "在此添加任务" : "在此添加待办", () =>
            create(w?.id),
          );
          add.prepend(icon("plus"));
          add.className = "add";
          n.append(add);
        }
        if (w && !current && !visible.length && !q) empty.push(n);
        else list.append(n);
      }
      if (empty.length) {
        const more = btn(
          (showEmpty ? "收起" : "显示") + "空工作区 · " + empty.length,
          () => {
            showEmpty = !showEmpty;
            render();
          },
        );
        more.className = "emptyToggle";
        list.append(more);
        if (showEmpty) list.append(...empty);
      }
    }
    if (!list.children.length) {
      const p = el(
        "p",
        q
          ? "没有匹配的任务"
          : filter
            ? "暂无冷却期任务"
            : soon
              ? "近期没有截止任务"
              : "暂无待办设置了截止日期",
      );
      p.prepend(icon(q ? "search" : filter ? "leaf" : "calendar"));
      list.append(p);
    }
    list.scrollTop = scroll;
  }
  const today = () => localDay();
  let dateStamp = today() + " " + new Date().getTimezoneOffset();
  function checkDate() {
    const stamp = today() + " " + new Date().getTimezoneOffset();
    if (dateStamp !== stamp) {
      dateStamp = stamp;
      render();
    }
  }
  setInterval(checkDate, 1000);
  window.addEventListener("focus", checkDate);
  document.addEventListener("visibilitychange", checkDate);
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
      const state = JSON.stringify([data, active]);
      if (state !== lastSnapshot) {
        render();
        lastSnapshot = state;
      }
    } finally {
      running = false;
      if (pending) {
        pending = false;
        void refresh().catch(error);
      }
    }
  }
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
  const all = btn("工作区", () => {
      byDate = false;
      render();
    }),
    date = btn("DDL", () => {
      byDate = true;
      soon = false;
      render();
    }),
    near = btn("临期", () => {
      soon = true;
      byDate = true;
      render();
    }),
    cold = btn("冷却期", () => {
      filter = !filter;
      render();
    });
  all.prepend(icon("folder"));
  date.prepend(icon("calendar"));
  cold.prepend(icon("leaf"));
  nav.append(all, date, near, cold);
  tools.append(
    action("search", "搜索 Ctrl+F", toggleSearch),
    action("refresh", "刷新", async () => {
      await refresh();
      notify("已刷新");
    }),
  );
  const more = action("menu", "更多操作", () => {
    menu.hidden = !menu.hidden;
  });
  more.setAttribute("aria-haspopup", "true");
  document.addEventListener("click", (e) => {
    if (!more.contains(e.target as Node)) menu.hidden = true;
  });
  menu.append(
    btn("新建工作区", () => {
      const n = input("名称");
      modal("新工作区", [n], () => store.save(space(n.value)));
    }),
    btn("导出 JSON", () => download(false)),
    btn("导出 Markdown", () => download(true)),
    btn("导入文件", () => file.click()),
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
    const pin = action("pin", "窗口置顶", async () =>
      pin.classList.toggle("on", await host.pin!()),
    );
    tools.append(pin);
  }
  tools.append(more);
  entry.id = "add-task";
  host.storage
    .watch(() => refresh().catch(error))
    .then(() => refresh())
    .catch(error);
  if (host.context) setInterval(() => refresh().catch(error), 10000);
}
