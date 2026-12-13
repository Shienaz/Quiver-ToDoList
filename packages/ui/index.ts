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
  document.body.dataset.host = name;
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
    note: "M4 3h16v12l-6 6H4zM14 21v-6h6M8 8h8M8 12h4",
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
  function highlightDay(target: EventTarget | null) {
    const day =
      target instanceof HTMLElement
        ? target.closest("button[data-date]")?.getAttribute("data-date")
        : null;
    for (const row of list.querySelectorAll<HTMLElement>("article[data-due]"))
      row.classList.toggle("linked", row.dataset.due === day);
  }

  month.addEventListener("mouseover", (e) => highlightDay(e.target));
  month.addEventListener("focusin", (e) => highlightDay(e.target));
  month.addEventListener("mouseleave", () => highlightDay(null));
  month.addEventListener("focusout", () => highlightDay(null));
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
    const failure = el("aside");
    failure.role = "alert";
    actions.append(cancel, ok);
    ok.className = "primary";
    form.append(
      el("h3", title),
      ...fields.map((f) => {
        if (
          f instanceof HTMLLabelElement ||
          f instanceof HTMLFieldSetElement ||
          f instanceof HTMLDetailsElement ||
          f instanceof HTMLButtonElement
        )
          return f;
        const label = el(
          "label",
          f.title || ("placeholder" in f ? String(f.placeholder) : "工作区"),
        );
        label.append(f);
        return label;
      }),
      failure,
      actions,
    );
    dialog.replaceChildren(form);
    dialog.scrollTop = 0;
    form.onkeydown = (e) => {
      if (e.key === "Enter" && e.target instanceof HTMLInputElement)
        e.preventDefault();
    };
    dialog.oncancel = (e) => {
      if (ok.disabled) e.preventDefault();
    };
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (ok.disabled) return;
      failure.textContent = "";
      ok.textContent = "保存中…";
      ok.disabled = form.inert = true;
      try {
        await submit();
      } catch (err) {
        ok.disabled = form.inert = false;
        failure.textContent = "保存失败 · " + String(err);
        ok.textContent = "重试";
        ok.focus();
        return;
      }
      dialog.oncancel = null;
      dialog.close();
      await refresh().catch((e) => error("已保存，刷新失败 · " + String(e)));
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
    trash = false,
    filter = false,
    soon = false;
  const folded = new Map<string, boolean>();
  const priorities = { low: "低", medium: "中", high: "高", urgent: "紧急" };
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
    const priority = el("select"),
      extra = el("details");
    priority.title = "优先级";
    for (const [value, text] of Object.entries(priorities))
      priority.add(new Option(text, value, false, value === i.priority));
    extra.append(el("summary", "更多选项 · 备注、标签、冷却期"));
    for (const field of [notes, tags]) {
      const wrap = el("label", field.placeholder);
      wrap.append(field);
      extra.append(wrap);
    }
    extra.append(label);
    const pair = el("fieldset");
    pair.className = "pair";
    for (const [text, field] of [
      ["工作区", ws],
      ["优先级", priority],
    ] as const) {
      const wrap = el("label", text);
      wrap.append(field);
      pair.append(wrap);
    }
    modal(
      creating ? "添加任务" : "编辑任务",
      [title, due.group, pair, extra],
      async () => {
        const task = {
          ...i,
          title: title.value.trim(),
          priority: priority.value as Task["priority"],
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
          trash = false;
          folded.set(ws.value, false);
          notify("已添加任务");
        } else await store.save(touch(task, name));
      },
    );
    title.focus();
  }
  async function save(i: Task) {
    await store.save(touch(i, name));
    await refresh();
  }
  function isNear(day: string) {
    return remaining(day) <= data.meta.preferences.ddlSoonDays;
  }
  function row(i: Task) {
    const n = el("article"),
      box = el("section");
    if (i.deletedAt) {
      n.className = "deleted";
      box.append(
        el("span", i.title),
        el("small", "删除于 " + localDay(i.deletedAt)),
      );
      n.append(
        box,
        btn("恢复", async () => {
          await save({ ...i, deletedAt: null });
          notify("已恢复任务");
        }),
      );
      return n;
    }
    const check = input("完成"),
      title = btn("", () => edit(i));
    check.type = "checkbox";
    check.setAttribute("aria-label", "完成 " + i.title);
    check.checked = i.status === "done";
    check.onchange = async () => {
      check.disabled = true;
      try {
        await store.save(
          touch(
            {
              ...i,
              status: check.checked ? "done" : i.workspaceId ? "todo" : "inbox",
              completedAt: check.checked ? new Date().toISOString() : null,
            },
            name,
          ),
        );
      } catch (e) {
        check.checked = i.status === "done";
        check.disabled = false;
        error(e);
        return;
      }
      await refresh().catch(error);
    };
    title.className = "task";
    title.title = i.notes || i.title;
    title.append(el("span", i.title));
    if (i.notes.trim()) {
      const note = icon("note");
      note.removeAttribute("aria-hidden");
      note.setAttribute("aria-label", "有备注");
      title.append(note);
    }
    box.append(title);
    const meta = el("small");
    if (i.dueAt) {
      const d = localDay(i.dueAt),
        left = remaining(d);
      n.dataset.due = d;
      if (!byDate || left < 0) {
        const due = el(
          "time",
          check.checked || i.status === "archived"
            ? d
            : left < 0
              ? "逾期 " + -left + " 天"
              : left === 0
                ? "今天"
                : left === 1
                  ? "明天"
                  : isNear(d)
                    ? left + " 天后"
                    : d.startsWith(today().slice(0, 4))
                      ? d.slice(5).replace("-", "/")
                      : d,
        );
        due.dateTime = i.dueAt;
        due.title = i.dueAt;
        if (isNear(d) && !check.checked && i.status !== "archived")
          due.className = left < 0 ? "late" : "urgent";
        meta.append(due);
      }
    }
    if (byDate) {
      const w = data.workspaces.find(
        (w) => w.id === i.workspaceId && !w.deletedAt,
      );
      const id = w?.bindings.find(
        (b) => b.type === "orca-workspace",
      )?.workspaceId;
      const ws =
        w && id && host.open
          ? btn("↗ " + w.name, () => host.open!(id))
          : el("span", w?.name ?? "待办区");
      ws.title = w?.name ?? "待办区";
      meta.append(ws);
    }
    for (const tag of i.tags)
      meta.append(
        el("span", tag === "cooldown-friendly" ? "冷却期" : "#" + tag),
      );
    if (meta.children.length) box.append(meta);
    const rank = el("small", priorities[i.priority]);
    rank.className = "rank " + i.priority;
    rank.title = "优先级 · " + priorities[i.priority];
    n.append(
      check,
      box,
      rank,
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
    let matches = 0;
    near.title =
      "含逾期及未来 " + data.meta.preferences.ddlSoonDays + " 天内到期的任务";
    for (const [b, state] of [
      [all, !byDate && !trash],
      [date, byDate && !soon],
      [near, byDate && soon],
      [cold, filter],
    ] as const)
      b.setAttribute("aria-pressed", String(state));
    const scroll = list.scrollTop;
    list.replaceChildren();
    const match = (s: string) => s.toLowerCase().includes(q);
    const rows = (items: Task[], workspace?: string) => {
      const found = items.filter(
        (i) =>
          (!filter || cool(i)) &&
          (match(
            workspace ??
              data.workspaces.find((w) => w.id === i.workspaceId)?.name ??
              "待办区",
          ) ||
            match([i.title, i.notes, ...i.tags].join(" "))),
      );
      matches += found.length;
      return found;
    };
    const summary = (title: string, n: number, k: "folder" | "inbox") => {
      const s = el("summary"),
        text = el("span", title);
      text.title = title;
      s.append(icon("arrow"), icon(k), text, el("small", String(n)));
      return s;
    };
    if (trash) {
      const deleted = rows(data.items.filter((i) => i.deletedAt)).sort(
        (a, b) => Date.parse(b.deletedAt!) - Date.parse(a.deletedAt!),
      );
      list.append(el("h4", "回收站 · " + deleted.length), ...deleted.map(row));
      if (!deleted.length)
        list.append(el("p", q ? "没有匹配的任务" : "回收站为空"));
    } else if (byDate) {
      const items = rows(
        ddl(data.items).filter((i) => !soon || isNear(i.dueAt!)),
      );
      let last = "";
      for (const i of items) {
        const day = localDay(i.dueAt!),
          label = day < today() ? "已逾期" : day === today() ? "今天" : day;
        if (last !== label) {
          const heading = el("h4", label);
          if (isNear(day)) heading.className = "near";
          list.append(heading);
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
        if (!visible.length && (filter || q || !w)) continue;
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
        const id = w?.bindings.find(
          (b) => b.type === "orca-workspace",
        )?.workspaceId;
        if (id && host.open) {
          const jump = btn("↗", () => host.open!(id));
          jump.title = "打开 " + name;
          jump.setAttribute("aria-label", jump.title);
          s.append(jump);
        }
        n.append(s, ...visible.filter((i) => i.status !== "done").map(row));
        const completed = visible.filter((i) => i.status === "done");
        if (completed.length) {
          const done = el("details"),
            doneKey = "done:" + key;
          done.className = "completed";
          done.open = !!q || folded.get(doneKey) === false;
          done.ontoggle = () => {
            if (!q && done.isConnected) folded.set(doneKey, !done.open);
          };
          done.append(
            el("summary", "已完成 · " + completed.length),
            ...completed.map(row),
          );
          n.append(done);
        }
        if (!visible.length && w) {
          const add = action("plus", "添加到 " + name, () => create(w.id));
          s.append(add);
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
    count.textContent = q ? matches + " 项匹配" : todo.length + " 项待办";
    if (!list.children.length) {
      const p = el(
        "p",
        q
          ? "没有匹配的任务"
          : filter
            ? "暂无冷却期任务"
            : soon
              ? "近期没有截止任务"
              : byDate
                ? "暂无待办设置了截止日期"
                : "暂无任务，点击上方添加",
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
    list.setAttribute("aria-busy", "true");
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
      list.removeAttribute("aria-busy");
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
      trash = false;
      byDate = false;
      soon = false;
      render();
    }),
    date = btn("DDL", () => {
      trash = false;
      byDate = true;
      soon = false;
      render();
    }),
    near = btn("临期", () => {
      soon = true;
      trash = false;
      byDate = true;
      render();
    }),
    cold = btn("冷却期", () => {
      trash = false;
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
    btn("回收站", () => {
      trash = true;
      byDate = soon = filter = false;
      render();
    }),
    btn("导出 JSON", () => download(false)),
    btn("导出 Markdown", () => download(true)),
    btn("导入文件", () => file.click()),
    btn("设置", async () => {
      const s = await host.settings(),
        root = input("数据目录", s.root),
        key = input("快捷键", s.shortcut);
      const browse = btn("选择文件夹…", async () => {
        const selected = await host.pickFolder?.();
        if (selected) root.value = selected;
      });
      browse.type = "button";
      modal(
        "数据目录",
        [
          root,
          ...(host.pickFolder ? [browse] : []),
          ...(s.shortcut ? [key] : []),
        ],
        async () => {
          await host.configure(root.value, key.value);
          location.reload();
        },
      );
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
