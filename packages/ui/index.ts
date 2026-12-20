import { preferenceWriter } from "./preferences";
import {
  calendar,
  datePicker,
  localDay,
  remaining,
  type CalendarMode,
} from "./calendar";

import {
  applyDraftToLatest,
  capture,
  cool,
  ddl,
  diffTasks,
  assignedTo,
  bindingIds,
  builtInDomains,
  projectOrder,
  owners,
  jumpTarget,
  sortTasks,
  type Space,
  markdown,
  space,
  Store,
  StoreWriteError,
  type Data,
  type EditableTaskField,
  type HostBridge,
  type RecordBaseline,
  type Task,
  type TaskSortMode,
} from "@quiver/core";
import "./style.css";
import "./projects.css";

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

  let data: Data,
    active: string | undefined,
    byDate = false,
    trash = false,
    filter = false,
    soon = false,
    showEmpty = false,
    taskSort: TaskSortMode = "default",
    calendarView: CalendarMode = "week",
    prefsLoaded = false;
  const folded = new Map<string, boolean>();
  const priorities = { low: "低", medium: "中", high: "高", urgent: "紧急" };
  const sortLabels: Record<TaskSortMode, string> = {
    default: "默认排序",
    due: "按截止日期",
    priority: "按优先级",
    updated: "按最近更新",
  };
  const fieldLabels: Record<EditableTaskField, string> = {
    title: "标题",
    notes: "备注",
    dueAt: "截止日期",
    priority: "优先级",
    workspaceId: "项目",
    tags: "标签",
    cooldownFriendly: "冷却期",
    status: "状态",
    deletedAt: "删除状态",
  };

  const scheduleSavePrefs = preferenceWriter(
    store,
    (m) => {
      if (data) data.meta = m;
    },
    (retry) => showAlert("视图偏好保存失败", "重试", retry),
  );
  function saveFold(key: string, value: boolean) {
    folded.set(key, value);
    scheduleSavePrefs({ foldedWorkspaces: { [key]: value } });
  }
  async function refreshAfterSave() {
    try {
      await refresh();
    } catch (e) {
      list.setAttribute("data-failed", "");
      list.inert = month.inert = true;
      showAlert(
        "已保存，刷新失败 · " + String(e),
        "重新读取",
        refreshAfterSave,
      );
    }
  }
  type View = "today" | "inbox" | "projects" | "ddl";
  type Context = Awaited<ReturnType<NonNullable<HostBridge["context"]>>>;
  let view: View = "projects",
    domain = "",
    dayFilter = "",
    ctx: Context | undefined,
    viewed = "",
    skipped = "",
    selecting = false,
    contextError = false,
    opening = false;
  const selected = new Map<string, RecordBaseline<Task>>();
  const controls = el("div"),
    detail = el("section"),
    bar = el("div");
  controls.className = "scope";
  detail.className = "project-detail";
  detail.hidden = true;
  bar.className = "project-actions";
  const projects = () =>
    data.workspaces
      .filter((w) => !w.deletedAt && !w.archivedAt)
      .sort(projectOrder);
  const domains = () => [
    ...builtInDomains,
    ...(data.meta.preferences.domains ?? []),
  ];
  const domainName = (w: Space) =>
    domains().find((d) => d.id === w.domainId)?.label ?? "未分类";
  function chooseProject(exclude?: string) {
    const s = el("select");
    s.title = "选择项目";
    s.required = true;
    s.add(new Option("选择项目", ""));
    for (const w of projects())
      if (w.id !== exclude)
        s.add(new Option(w.name + " · " + domainName(w), w.id));
    return s;
  }
  function projectEdit(w?: Space, link?: Context["spaces"][number]) {
    const title = input("项目名称", w?.name ?? link?.name ?? ""),
      goal = el("textarea"),
      scope = el("select");
    title.required = true;
    title.maxLength = 60;
    goal.title = "项目目标（可选）";
    goal.value = w?.goal ?? "";
    goal.maxLength = 600;
    scope.title = "领域";
    scope.add(new Option("未分类", ""));
    for (const d of domains()) scope.add(new Option(d.label, d.id));
    scope.value = w?.domainId ?? (domain === "other" ? "" : domain);
    const base = w && store.baselineOf(w);
    modal(
      w ? "编辑项目" : "新建项目",
      [title, scope, goal],
      async () => {
        const label = title.value.trim();
        if (!label || label.length > 60)
          throw Error("请填写 1 至 60 字的项目名称");
        if (
          projects().some(
            (v) =>
              v.id !== w?.id &&
              v.name === label &&
              (v.domainId ?? "") === scope.value,
          )
        )
          throw Error("同一领域已有同名项目");
        const next = {
          ...(w ?? space(label)),
          name: label,
          domainId: scope.value || undefined,
          goal: goal.value.trim(),
          lastModifiedBy: name,
        };
        if (link) next.bindings.push(binding(link));
        if (base) await store.update(base, next);
        else await store.create(next);
        domain = "";
        viewed = next.id;
        folded.set(viewed, false);
        if (!w) {
          view = "projects";
          trash = byDate = soon = filter = false;
          dayFilter = "";
          selecting = false;
          selected.clear();
          search.value = "";
        }
      },
      { draftText: () => [title.value, goal.value].join("\n") },
    );
    title.focus();
  }
  function addDomain() {
    const field = input("领域名称");
    field.required = true;
    field.maxLength = 12;
    modal("新建领域", [field], async () => {
      const label = field.value.trim();
      if (
        !label ||
        ["全部", "未分类", ...builtInDomains.map((d) => d.label)].includes(
          label,
        )
      )
        throw Error("请输入新的领域名");
      const id = space(label).id.replace("ws_", "domain_");
      await store.updateMeta((m) => {
        const domains = m.preferences.domains ?? [];
        if (domains.some((d) => d.label === label)) throw Error("已有该领域");
        return {
          ...m,
          preferences: {
            ...m.preferences,
            domains: [...domains, { id, label }],
          },
        };
      });
      notify("已添加领域，在项目编辑中选择");
    });
  }
  const binding = (s: Context["spaces"][number]) => ({
    type: "orca-workspace" as const,
    workspaceId: s.id,
    displayName: s.name,
    branch: s.branch ?? "",
  });
  async function patchProject(
    w: Space,
    patch: Partial<Space>,
    message: string,
  ) {
    const saved = await store.update(store.baselineOf(w), { ...w, ...patch });
    await refreshAfterSave();
    notify(message, async () => {
      await store.update(store.baselineOf(saved.record), w);
      await refreshAfterSave();
    });
  }
  function ask(
    title: string,
    message: string,
    label: string,
    run: () => Promise<void>,
  ) {
    const ok = btn(label, async () => {
        ok.disabled = true;
        cancel.disabled = true;
        try {
          await run();
          dialog.close();
        } catch (e) {
          failure.textContent = String(e);
        } finally {
          ok.disabled = cancel.disabled = false;
        }
      }),
      cancel = btn("取消", () => dialog.close()),
      failure = el("aside"),
      foot = el("footer");
    ok.className = "primary";
    foot.append(cancel, ok);
    dialog.oncancel = (e) => {
      if (ok.disabled) e.preventDefault();
    };
    dialog.replaceChildren(el("h3", title), el("p", message), failure, foot);
    dialog.showModal();
    cancel.focus();
  }
  function choices(title: string, children: HTMLElement[]) {
    const grid = el("div");
    grid.className = "choices";
    grid.append(...children);
    dialog.oncancel = null;
    dialog.replaceChildren(
      el("h3", title),
      grid,
      btn("关闭", () => dialog.close()),
    );
    dialog.showModal();
    dialog.scrollTop = 0;
  }
  function linkProject(w: Space, s: Context["spaces"][number]) {
    ask("关联工作区", s.name + " → " + w.name, "关联", async () => {
      if (
        !ctx?.spaces.some((c) => c.id === s.id) ||
        owners(data.workspaces, s.id).length
      )
        throw Error("此入口已不可用或已被关联，请刷新");
      viewed = w.id;
      await patchProject(
        w,
        { bindings: [...w.bindings, binding(s)] },
        "已关联工作区",
      );
    });
  }
  function pickLink(w: Space) {
    const rows = (ctx?.spaces ?? []).map((s) => {
      const used = owners(data.workspaces, s.id);
      const b = btn(
        s.name +
          (s.branch ? " · " + s.branch : "") +
          (used.length
            ? " · 已关联 " + used.map((v) => v.name).join("、")
            : ""),
        () => linkProject(w, s),
      );
      b.disabled = !!used.length;
      return b;
    });
    choices(
      "关联到 " + w.name,
      rows.length ? rows : [el("p", "没有可用的 Orca 工作区，请刷新")],
    );
  }
  function unbound(s: Context["spaces"][number]) {
    const links = projects().map((w) =>
      btn(w.name + " · " + domainName(w), () => linkProject(w, s)),
    );
    choices(s.name, [
      btn("新建并关联", () => projectEdit(undefined, s)),
      btn("暂不关联", async () => {
        await host.remember?.("skip:" + s.id, "yes");
        skipped = s.id;
        dialog.close();
        render();
      }),
      el("small", "关联已有项目"),
      ...links,
    ]);
  }
  function contextMenu() {
    if (!ctx?.active) return notify("当前没有 Orca 工作区");
    const s = ctx.spaces.find((s) => s.id === ctx?.active);
    if (!s) return notify("无法读取当前工作区，请刷新");
    const matches = owners(data.workspaces, s.id);
    if (!matches.length) return unbound(s);
    if (matches.length === 1) return showProject(matches[0]);
    choices(
      "归属冲突 · 请从多余项目解绑",
      matches.map((w) =>
        btn(
          w.name +
            " · " +
            data.items.filter((t) => t.workspaceId === w.id && !t.deletedAt)
              .length +
            " 项",
          () => showProject(w),
        ),
      ),
    );
  }
  async function jump(w: Space, id?: string) {
    if (opening || !host.open) return;
    opening = true;
    try {
      const target =
        id ??
        jumpTarget(
          w,
          data.workspaces,
          ctx?.spaces.map((s) => s.id) ?? [],
          ctx?.active,
          await host.recall?.("last:" + w.id),
        );
      if (!target) {
        showProject(w);
        return notify("请在详情选择或关联工作区");
      }
      const liveOwners = owners(data.workspaces, target);
      if (
        liveOwners.length !== 1 ||
        liveOwners[0].id !== w.id ||
        liveOwners[0].archivedAt ||
        !ctx?.spaces.some((s) => s.id === target)
      )
        throw Error("入口不可用或归属冲突，请检查项目");
      detail.setAttribute("aria-busy", "true");
      await host.open(target);
      await host.remember?.("last:" + w.id, target);
      await refresh();
    } catch (e) {
      notify("切换失败 · " + String(e));
    } finally {
      opening = false;
      detail.removeAttribute("aria-busy");
    }
  }
  let returnFocus: HTMLElement | null = null;
  function showProject(w: Space) {
    if (dialog.open) dialog.close();
    if (!viewed) returnFocus = document.activeElement as HTMLElement;
    viewed = w.id;
    render();
    detail.scrollTop = 0;
    detail.querySelector("button")?.focus({ preventScroll: true });
  }
  function hideProject() {
    const id = viewed;
    viewed = "";
    render();
    const candidate = [
      ...list.querySelectorAll<HTMLElement>(".project-name"),
    ].find((el) => el.dataset.project === id);
    (candidate ?? (returnFocus?.isConnected ? returnFocus : all)).focus({
      preventScroll: true,
    });
  }
  function mergePreview(w: Space) {
    const target = chooseProject(w.id),
      summary = el("p");
    target.onchange = () => {
      const dest = projects().find((p) => p.id === target.value);
      if (!dest) {
        summary.textContent = "";
        return;
      }
      const all = data.items.filter((t) => t.workspaceId === w.id),
        live = all.filter((t) => !t.deletedAt);
      const ids = bindingIds(w);
      summary.textContent =
        w.name +
        " → " +
        dest.name +
        " · 迁移 " +
        live.length +
        " 项（已完成 " +
        live.filter((t) => t.status === "done").length +
        "）及回收站 " +
        (all.length - live.length) +
        " 项，" +
        ids.length +
        " 个 Orca 入口，" +
        (w.bindings.length - ids.length) +
        " 条资料。冲突 " +
        ids.filter((id) => owners(data.workspaces, id).length > 1).length +
        " 个。保留目标项目的领域及目标，归档来源。";
    };
    choices("合并预览", [
      target,
      summary,
      el("small", "本版仅预览，不移动任务或归档项目。"),
    ]);
  }
  function reorder(w: Space, dir: number) {
    const same = projects().filter((x) => !!x.pinned === !!w.pinned);
    const idx = same.findIndex((x) => x.id === w.id),
      other = same[idx + dir];
    if (!other) return notify("已在边界");
    const beyond = same[idx + 2 * dir];
    const sortOrder =
      beyond && beyond.sortOrder !== other.sortOrder
        ? (other.sortOrder + beyond.sortOrder) / 2
        : other.sortOrder + dir;
    return patchProject(w, { sortOrder }, "已调整顺序");
  }
  const wide = window.matchMedia("(min-width:821px)");
  function syncDetailFocus() {
    for (const part of [toolbar, entry, nav, controls, search, menu]) {
      part.inert = !detail.hidden && !wide.matches;
    }
    if (!list.hasAttribute("data-failed"))
      list.inert = month.inert = !detail.hidden && !wide.matches;
  }
  wide.addEventListener("change", syncDetailFocus);
  function renderDetail() {
    const w = data.workspaces.find((w) => !w.deletedAt && w.id === viewed);
    detail.hidden = !w;
    if (!w) {
      viewed = "";
      detail.replaceChildren();
      return;
    }
    const scroll = detail.scrollTop;
    const tasks = data.items.filter(
      (t) => !t.deletedAt && t.workspaceId === w.id && t.status !== "archived",
    );
    const done = tasks.filter((t) => t.status === "done").length;
    const head = el("div"),
      links = el("div"),
      line = el("div"),
      meter = el("progress");
    head.className = links.className = line.className = "detail-head";
    head.append(btn("← 返回", hideProject), el("small", domainName(w)));
    const title = el("h2", w.name);
    if (!w.archivedAt)
      head.append(
        btn(w.pinned ? "取消置顶" : "置顶", () =>
          patchProject(w, { pinned: !w.pinned }, "已更新置顶"),
        ),
        btn("编辑", () => projectEdit(w)),
      );
    line.append(title);
    if (!w.archivedAt)
      line.append(action("plus", "添加到 " + w.name, () => create(w.id)));
    meter.max = Math.max(1, tasks.length);
    meter.value = done;
    meter.setAttribute("aria-label", "任务进度");
    detail.replaceChildren(head, line);
    if (w.goal) {
      const goal = el("p", w.goal);
      goal.className = "goal";
      detail.append(goal);
    }
    detail.append(
      el("small", "任务进度　" + done + " / " + tasks.length + " 已完成"),
      meter,
    );
    const ids = [...new Set(bindingIds(w))];
    links.append(el("strong", "Orca 工作区 · " + ids.length));
    if (host.open && !w.archivedAt)
      links.append(btn("＋ 关联", () => pickLink(w)));
    detail.append(links);
    if (!ids.length) detail.append(el("small", "未关联工作区"));
    for (const id of ids) {
      const b = w.bindings.find(
        (b) => b.type === "orca-workspace" && b.workspaceId === id,
      )!;
      const s = ctx?.spaces.find((s) => s.id === id),
        label = s?.name ?? b.displayName ?? b.path ?? id;
      const conflict = owners(data.workspaces, id).length > 1;
      const row = el("div"),
        link = btn("", () => jump(w, id));
      row.className = "binding";
      const text = el("span", label);
      text.title = label;
      link.append(text);
      const sub = s?.branch || b.branch || s?.path;
      if (sub) link.append(el("small", sub));
      link.disabled = !host.open || !s || !!w.archivedAt || conflict;
      row.append(
        link,
        el(
          "small",
          conflict
            ? "归属冲突"
            : !host.open
              ? "只读"
              : !s
                ? "不可用"
                : ctx?.active === id
                  ? "● 当前"
                  : "↗",
        ),
      );
      if (host.open && !w.archivedAt) {
        const remove = btn("解绑", () =>
          ask(
            "解除关联？",
            label + " · 保留项目任务和原工作区。",
            "解除关联",
            async () => {
              await patchProject(
                w,
                {
                  bindings: w.bindings.filter(
                    (x) => x.type !== "orca-workspace" || x.workspaceId !== id,
                  ),
                },
                "已解除关联",
              );
              if ((await host.recall?.("last:" + w.id)) === id)
                await host.remember?.("last:" + w.id, "");
            },
          ),
        );
        row.append(remove);
      }
      detail.append(row);
    }
    const refs = w.bindings.filter(
      (b) => b.type !== "orca-workspace" && b.path,
    );
    if (refs.length) {
      detail.append(el("h4", "项目资料"));
      for (const ref of refs)
        detail.append(btn("复制路径 · " + ref.path, () => copyText(ref.path!)));
    }
    const actions = el("div");
    actions.className = "detail-actions";
    if (w.archivedAt) {
      detail.append(el("h4", "已归档"));
      for (const t of tasks)
        detail.append(el("p", (t.status === "done" ? "✓ " : "○ ") + t.title));
      actions.append(
        btn("恢复项目", () =>
          patchProject(w, { archivedAt: null }, "项目已恢复"),
        ),
      );
    } else {
      if (!domain)
        actions.append(
          btn("上移", () => reorder(w, -1)),
          btn("下移", () => reorder(w, 1)),
        );
      if (projects().length > 1)
        actions.append(btn("合并预览", () => mergePreview(w)));
      actions.append(
        btn("归档", () =>
          ask(
            "归档「" + w.name + "」？",
            tasks.length +
              " 项任务，未完成 " +
              (tasks.length - done) +
              " 项。保留关联，任务移出列表和日历，可在更多操作恢复。",
            "归档",
            () =>
              patchProject(
                w,
                { archivedAt: new Date().toISOString() },
                "已归档",
              ),
          ),
        ),
      );
    }
    detail.append(actions);
    detail.scrollTop = scroll;
  }

  function switchView(next: View) {
    view = next;
    byDate = next === "ddl" || next === "today";
    trash = soon = false;
    dayFilter = "";
    selecting = false;
    selected.clear();
    viewed = "";
    list.scrollTop = 0;
    if (prefsLoaded) scheduleSavePrefs({ projectView: view });
    render();
  }
  async function applyMoves(
    bases: RecordBaseline<Task>[],
    target: string | null,
  ) {
    const moved: RecordBaseline<Task>[] = [],
      failed: RecordBaseline<Task>[] = [];
    let reason = "";
    if (!bases.length || document.body.inert) return;
    document.body.inert = true;
    try {
      for (const base of bases) {
        try {
          const saved = await store.update(
            base,
            assignedTo(base.record, target),
          );
          moved.push(store.baselineOf(saved.record));
        } catch (e) {
          failed.push(base);
          reason = String(e);
        }
      }
    } finally {
      document.body.inert = false;
    }
    selected.clear();
    selecting = false;
    lastSnapshot = "";
    await refreshAfterSave();
    if (failed.length) {
      showAlert(
        "已移入 " +
          moved.length +
          " 项，失败 " +
          failed.length +
          " 项 · " +
          reason,
        "查看失败项",
        () => {
          choices("未完成的移动", [
            ...failed.map((b) => el("p", b.record.title)),
            btn("仅重试失败项", async () => {
              dialog.close();
              await applyMoves(failed, target);
            }),
          ]);
        },
      );
    }
    if (moved.length)
      notify(
        "已移动 " + moved.length + " 项",
        target ? async () => applyMoves(moved, null) : undefined,
      );
  }
  function moveSelection() {
    const dest = chooseProject();
    const confirm = btn("移入项目", async () => {
      if (!dest.reportValidity()) return;
      const bases = [...selected.values()];
      dialog.close();
      await applyMoves(bases, dest.value);
    });
    choices("整理 " + selected.size + " 项任务", [dest, confirm]);
  }
  function renderControls(items: Task[]) {
    controls.replaceChildren();
    bar.replaceChildren();
    if (dayFilter)
      controls.append(
        btn(dayFilter + " ×", () => {
          dayFilter = "";
          render();
        }),
      );
    else if (!trash && view !== "inbox") {
      const picker = el("select");
      picker.setAttribute("aria-label", "领域");
      picker.add(new Option("全部领域", ""));
      for (const d of domains()) picker.add(new Option(d.label, d.id));
      picker.add(new Option("未分类", "other"));
      picker.value = domain;
      picker.onchange = () => {
        domain = picker.value;
        viewed = "";
        list.scrollTop = 0;
        render();
      };
      controls.append(picker);
      if (view === "ddl") controls.append(near);
      controls.append(cold);
    } else if (!trash) {
      controls.append(
        btn(selecting ? "取消选择" : "批量整理", () => {
          selecting = !selecting;
          selected.clear();
          render();
        }),
      );
      if (selecting) {
        const allVisible = items.every((t) => selected.has(t.id));
        controls.append(
          btn(allVisible ? "清空" : "全选", () => {
            if (allVisible) selected.clear();
            else
              for (const t of items)
                if (!selected.has(t.id))
                  selected.set(t.id, store.baselineOf(t));
            render();
          }),
        );
      } else controls.append(cold);
    } else controls.append(el("small", "回收站"));
    if (filter && !controls.contains(cold)) controls.append(cold);
    if (selecting) {
      const move = btn("移入项目", moveSelection);
      move.disabled = !selected.size || !projects().length;
      bar.append(el("small", "已选 " + selected.size + " 项"), move);
      if (!projects().length) bar.append(btn("新建项目", () => projectEdit()));
    } else {
      const createButton = action("plus", "新建项目", () => projectEdit());
      bar.append(createButton);
      if (ctx?.active) {
        const own = owners(data.workspaces, ctx.active);
        if (
          own.length > 1 ||
          (!own.length && skipped !== ctx.active) ||
          own[0]?.archivedAt
        )
          bar.append(
            btn(
              own.length > 1
                ? "归属冲突"
                : own.length
                  ? "项目已归档"
                  : "关联当前工作区",
              contextMenu,
            ),
          );
      }
      if (contextError) bar.append(btn("工作区不可用 · 重试", refresh));
    }
    controls.append(bar);
  }

  const brand = el("strong", "Quiver"),
    count = el("small"),
    nav = el("nav"),
    tools = el("div"),
    entry = btn("添加任务", () =>
      create(null, dayFilter || (view === "today" && !trash ? today() : null)),
    ),
    search = input("搜索任务、备注、标签或项目"),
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
    if (dialog.open || e.isComposing) return;
    if (
      !e.ctrlKey &&
      !e.metaKey &&
      !e.altKey &&
      !(e.target instanceof HTMLInputElement) &&
      !(e.target instanceof HTMLSelectElement)
    ) {
      if (e.key === "/") {
        e.preventDefault();
        if (viewed) hideProject();
        toggleSearch();
        return;
      }
      if (e.key.toLowerCase() === "n") {
        e.preventDefault();
        if (!entry.disabled)
          create(
            null,
            dayFilter || (view === "today" && !trash ? today() : null),
          );
        return;
      }
    }
    if ((e.ctrlKey || e.metaKey) && e.key === "f") {
      e.preventDefault();
      toggleSearch();
    }
    if (e.key === "Escape") {
      menu.hidden = true;
      if (!search.hidden) toggleSearch();
      else if (viewed) hideProject();
      else if (selecting) {
        selecting = false;
        selected.clear();
        render();
      } else if (dayFilter) {
        dayFilter = "";
        render();
      }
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
    (task) => openCalendarTask(task.id),
    (d) => create(null, d),
    (day, items) => {
      const close = btn("关闭", () => dialog.close());
      dialog.replaceChildren(
        el("h3", day + " · " + items.length + " 项待办"),
        ...items.map((t) => {
          const b = btn(t.title, () => {
            dialog.close();
            openCalendarTask(t.id);
          });
          b.title = t.notes.trim() ? t.title + "\n" + t.notes : t.title;
          b.className = "pick";
          return b;
        }),
        close,
      );
      dialog.showModal();
    },
    {
      selectDate(day) {
        dayFilter = dayFilter === day ? "" : day;
        trash = false;
        selecting = false;
        selected.clear();
        render();
      },
      initialMode: calendarView,
      onModeChange(mode) {
        calendarView = mode;
        scheduleSavePrefs({ calendarView });
      },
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
    controls,
    search,
    info,
    list,
    detail,
    notice,
    menu,
    dialog,
  );
  info.setAttribute("role", "alert");

  function showAlert(
    message: string,
    actionLabel?: string,
    actionFn?: () => unknown,
  ) {
    info.replaceChildren();
    if (!message) return;
    info.append(el("span", message));
    if (actionLabel && actionFn) {
      const retry = btn(actionLabel, actionFn);
      retry.className = "alert-action";
      info.append(retry);
    }
  }

  const error = (e: unknown) => {
    showAlert(String(e));
  };
  function btn(text: string, run: () => unknown) {
    const n = el("button", text);
    n.type = "button";
    n.onclick = () => Promise.resolve().then(run).catch(error);
    return n;
  }

  async function copyText(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      notify("已复制草稿");
      return;
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.append(ta);
      ta.select();
      try {
        document.execCommand("copy");
        notify("已复制草稿");
      } catch {
        notify("复制失败，请手动选中表单内容");
      } finally {
        ta.remove();
      }
    }
  }

  function formatFieldValue(field: EditableTaskField, value: unknown): string {
    if (value === null || value === undefined || value === "") return "（空）";
    if (field === "priority")
      return priorities[value as Task["priority"]] ?? String(value);
    if (field === "workspaceId") {
      const w = data?.workspaces.find((x) => x.id === value && !x.deletedAt);
      return w?.name ?? "收集箱";
    }
    if (field === "tags") {
      const arr = Array.isArray(value) ? value : [];
      return arr.length ? arr.map((t) => "#" + t).join(" ") : "（无）";
    }
    if (field === "cooldownFriendly") return value ? "是" : "否";
    if (field === "status") {
      const map: Record<string, string> = {
        inbox: "待办",
        todo: "待办",
        in_progress: "进行中",
        done: "已完成",
        archived: "已归档",
      };
      return map[String(value)] ?? String(value);
    }
    if (field === "deletedAt") return value ? "已删除" : "正常";
    return String(value);
  }

  function modal(
    title: string,
    fields: HTMLElement[],
    submit: () => Promise<unknown>,
    options?: {
      onError?: (
        err: unknown,
        ctx: {
          failure: HTMLElement;
          ok: HTMLButtonElement;
          form: HTMLFormElement;
          close: () => void;
        },
      ) => boolean;
      extraSection?: HTMLElement;
      draftText?: () => string;
    },
  ) {
    const form = el("form"),
      ok = el("button", "保存"),
      cancel = btn("取消", () => dialog.close());
    cancel.type = "button";
    const actions = el("footer");
    const failure = el("aside");
    failure.role = "alert";
    const draftTools = el("div");
    draftTools.className = "draft-tools";
    draftTools.hidden = true;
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
      ...(options?.extraSection ? [options.extraSection] : []),
      failure,
      draftTools,
      actions,
    );
    dialog.replaceChildren(form);
    dialog.scrollTop = 0;
    form.onkeydown = (e) => {
      if (
        e.key === "Enter" &&
        e.target instanceof HTMLInputElement &&
        !e.isComposing
      ) {
        e.preventDefault();
        if (e.target === form.querySelector("input")) form.requestSubmit();
      }
    };
    dialog.oncancel = (e) => {
      if (ok.disabled) e.preventDefault();
    };
    const close = () => {
      dialog.oncancel = null;
      dialog.close();
    };
    form.onsubmit = async (e) => {
      e.preventDefault();
      if (ok.disabled) return;
      failure.textContent = "";
      draftTools.hidden = true;
      draftTools.replaceChildren();
      ok.textContent = "保存中…";
      ok.disabled = form.inert = true;
      try {
        await submit();
      } catch (err) {
        ok.disabled = form.inert = false;
        if (options?.onError?.(err, { failure, ok, form, close })) {
          return;
        }
        failure.textContent = "保存失败 · " + String(err);
        ok.textContent = "重试";
        if (options?.draftText) {
          const copyBtn = btn("复制草稿", () => copyText(options.draftText!()));
          copyBtn.type = "button";
          draftTools.replaceChildren(copyBtn);
          draftTools.hidden = false;
        }
        ok.focus();
        return;
      }
      close();
      await refreshAfterSave();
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

  function create(
    workspaceId: string | null = null,
    date: string | null = null,
  ) {
    if (!data || dialog.open) return;
    edit({ ...capture("新任务", workspaceId), title: "", dueAt: date }, true);
  }

  function openCalendarTask(id: string) {
    const latest = data.items.find((i) => i.id === id);
    if (!latest || latest.deletedAt) {
      showAlert("任务已被删除或移走，请重新读取", "重新读取", () => refresh());
      return;
    }
    edit(latest);
  }
  function edit(i: Task, creating = false) {
    let base: RecordBaseline<Task> | null = creating
      ? null
      : store.baselineOf(i);
    let lastConflictRev: number | null = null;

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
    const fillWorkspaceSelect = (selectedId: string | null) => {
      ws.replaceChildren();
      ws.add(new Option("收集箱", ""));
      for (const w of projects())
        ws.add(
          new Option(
            (active === w.id ? "当前 · " : "") + w.name + " · " + domainName(w),
            w.id,
          ),
        );
      if (selectedId && !projects().some((w) => w.id === selectedId))
        ws.add(new Option("项目暂不可用", selectedId));
      ws.value = selectedId ?? "";
    };
    fillWorkspaceSelect(i.workspaceId);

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
      ["项目", ws],
      ["优先级", priority],
    ] as const) {
      const wrap = el("label", text);
      wrap.append(field);
      pair.append(wrap);
    }

    const conflictBox = el("section");
    conflictBox.className = "conflict";
    conflictBox.hidden = true;

    const buildDraft = (): Task => {
      const source = base?.record ?? i;
      return {
        ...source,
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
          source.status === "inbox" || source.status === "todo"
            ? ws.value
              ? ("todo" as const)
              : ("inbox" as const)
            : source.status,
      };
    };

    const draftText = () => {
      const d = buildDraft();
      return [
        "标题: " + d.title,
        d.dueAt ? "截止: " + d.dueAt : "",
        "优先级: " + priorities[d.priority],
        d.tags.length ? "标签: " + d.tags.join(", ") : "",
        d.notes ? "备注:\n" + d.notes : "",
      ]
        .filter(Boolean)
        .join("\n");
    };

    const reloadFormFrom = (latest: Task, latestHash: string) => {
      base = {
        record: structuredClone(latest),
        revision: latest.revision,
        hash: latestHash,
        deletedAt: latest.deletedAt,
      };
      lastConflictRev = null;
      title.value = latest.title;
      notes.value = latest.notes;
      tags.value = latest.tags.join(", ");
      priority.value = latest.priority;
      flag.checked = latest.cooldownFriendly;
      fillWorkspaceSelect(latest.workspaceId);
      const nextDue = datePicker(latest.dueAt);
      due.group.replaceWith(nextDue.group);
      due.group = nextDue.group;
      due.value = nextDue.value;
      conflictBox.hidden = true;
      conflictBox.replaceChildren();
      title.focus();
    };

    const saveAsCopy = async (close: () => void) => {
      const d = buildDraft();
      const fresh = capture(d.title || "新任务副本", d.workspaceId);
      await store.create({
        ...fresh,
        priority: d.priority,
        notes: d.notes,
        dueAt: d.dueAt,
        tags: d.tags,
        cooldownFriendly: d.cooldownFriendly,
        lastModifiedBy: name,
      });
      close();
      notify("已另存为副本");
      await refreshAfterSave();
    };

    const renderConflict = (
      err: StoreWriteError,
      ctx: {
        failure: HTMLElement;
        ok: HTMLButtonElement;
        form: HTMLFormElement;
        close: () => void;
      },
    ) => {
      const latest = err.parseTask();
      const latestHash = err.currentHash;
      const thirdChange =
        lastConflictRev !== null &&
        latest !== null &&
        latest.revision !== lastConflictRev;
      lastConflictRev = latest?.revision ?? null;
      const draft = buildDraft();

      conflictBox.replaceChildren();
      conflictBox.hidden = false;

      const heading = el(
        "strong",
        err.reason === "deleted"
          ? "此任务已在另一端删除"
          : "此任务已在另一端更新",
      );
      const sub = el(
        "small",
        err.reason === "deleted"
          ? thirdChange
            ? "核对期间任务状态再次变化，请重新确认"
            : "原任务已删除，旧编辑不会自动复活原任务"
          : thirdChange && latest
            ? `核对期间出现新版本（v${latest.revision}），请重新核对差异`
            : latest && base
              ? `打开时 v${base.revision} → 另一端最新 v${latest.revision}（${latest.lastModifiedBy}）`
              : err.message,
      );
      conflictBox.append(heading, sub);

      if (latest && base) {
        const diffs = diffTasks(base.record, latest, draft);
        if (diffs.length) {
          const listDiff = el("dl");
          listDiff.className = "diff";
          for (const d of diffs) {
            const dt = el("dt", fieldLabels[d.field]);
            if (d.bothChanged) dt.append(el("em", "双方改动"));
            const dd = el("dd");
            const rRow = el(
              "div",
              "最新：" + formatFieldValue(d.field, d.latest),
            );
            const lRow = el(
              "div",
              "草稿：" + formatFieldValue(d.field, d.draft),
            );
            dd.append(rRow, lRow);
            listDiff.append(dt, dd);
          }
          conflictBox.append(listDiff);
        }
      }

      const actionsRow = el("div");
      actionsRow.className = "conflict-actions";

      const runResolution = async (fn: () => Promise<void>) => {
        ctx.failure.textContent = "";
        ctx.ok.disabled = ctx.form.inert = true;
        try {
          await fn();
        } catch (err2) {
          ctx.ok.disabled = ctx.form.inert = false;
          if (
            err2 instanceof StoreWriteError &&
            (err2.reason === "conflict" || err2.reason === "deleted")
          ) {
            renderConflict(err2, ctx);
            return;
          }
          ctx.failure.textContent = "保存失败 · " + String(err2);
        }
      };

      if (err.reason === "conflict" && latest && latestHash && base) {
        const mergeBtn = btn("合并并保存", () =>
          runResolution(async () => {
            const merged = applyDraftToLatest(
              base!.record,
              latest,
              buildDraft(),
            );
            const latestBase: RecordBaseline<Task> = {
              record: latest,
              revision: latest.revision,
              hash: latestHash,
              deletedAt: latest.deletedAt,
            };
            await store.update(latestBase, merged);
            ctx.close();
            notify("已合并并保存");
            await refreshAfterSave();
          }),
        );
        mergeBtn.type = "button";
        mergeBtn.className = "primary";

        const loadBtn = btn("载入最新继续编辑", () => {
          reloadFormFrom(latest, latestHash);
          ctx.ok.textContent = "保存";
        });
        loadBtn.type = "button";

        const keepRemoteBtn = btn("采用另一端最新", async () => {
          ctx.close();
          notify("已保留另一端最新");
          await refresh().catch(error);
        });
        keepRemoteBtn.type = "button";

        const copyAsNewBtn = btn("另存为副本", () =>
          runResolution(() => saveAsCopy(ctx.close)),
        );
        copyAsNewBtn.type = "button";

        actionsRow.append(mergeBtn, loadBtn, keepRemoteBtn, copyAsNewBtn);
      } else if (err.reason === "deleted") {
        const copyAsNewBtn = btn("另存为副本", () =>
          runResolution(() => saveAsCopy(ctx.close)),
        );
        copyAsNewBtn.type = "button";
        copyAsNewBtn.className = "primary";
        actionsRow.append(copyAsNewBtn);

        if (latest && latestHash && base) {
          const restoreBtn = btn("恢复原任务并保存", () =>
            runResolution(async () => {
              const merged = {
                ...applyDraftToLatest(base!.record, latest, buildDraft()),
                deletedAt: null,
              };
              const latestBase: RecordBaseline<Task> = {
                record: latest,
                revision: latest.revision,
                hash: latestHash,
                deletedAt: latest.deletedAt,
              };
              await store.update(latestBase, merged, { allowDeleted: true });
              ctx.close();
              notify("已恢复原任务并保存");
              await refreshAfterSave();
            }),
          );
          restoreBtn.type = "button";
          actionsRow.append(restoreBtn);
        }

        const discardBtn = btn("放弃修改", async () => {
          ctx.close();
          await refresh().catch(error);
        });
        discardBtn.type = "button";
        actionsRow.append(discardBtn);
      }

      const copyDraftBtn = btn("复制草稿", () => copyText(draftText()));
      copyDraftBtn.type = "button";
      actionsRow.append(copyDraftBtn);

      conflictBox.append(actionsRow);
      ctx.ok.textContent = "重试";
      conflictBox.scrollIntoView({ block: "nearest" });
    };

    modal(
      creating ? "添加任务" : "编辑任务",
      [title, due.group, pair, extra],
      async () => {
        const task = buildDraft();
        if (creating) {
          await store.create({ ...task, lastModifiedBy: name });
          trash = false;
          saveFold(ws.value, false);
          notify(
            "已添加到" +
              (projects().find((w) => w.id === ws.value)?.name ?? "收集箱"),
          );
        } else {
          await store.update(base!, task);
        }
      },
      {
        extraSection: conflictBox,
        draftText,
        onError(err, ctx) {
          if (
            err instanceof StoreWriteError &&
            (err.reason === "conflict" || err.reason === "deleted")
          ) {
            renderConflict(err, ctx);
            return true;
          }
          return false;
        },
      },
    );
    title.focus();
  }

  function isNear(day: string) {
    return remaining(day) <= data.meta.preferences.ddlSoonDays;
  }

  function row(i: Task) {
    const n = el("article"),
      box = el("section");
    if (i.deletedAt) {
      n.className = "deleted";
      const deletedTitle = el("span", i.title);
      deletedTitle.title = i.title;
      box.append(deletedTitle, el("small", "删除于 " + localDay(i.deletedAt)));
      n.append(
        box,
        btn("恢复", async () => {
          const base = store.baselineOf(i);
          try {
            await store.update(
              base,
              { ...i, deletedAt: null },
              { allowDeleted: true },
            );
            notify("已恢复任务");
          } catch (e) {
            if (e instanceof StoreWriteError) {
              showAlert(e.message + "，请刷新后确认", "重新读取", () =>
                refresh().catch(error),
              );
              return;
            }
            throw e;
          }
          await refreshAfterSave();
        }),
      );
      return n;
    }
    const check = input("完成"),
      title = btn("", () => edit(i));
    check.type = "checkbox";
    check.setAttribute("aria-label", "完成 " + i.title);
    check.checked = i.status === "done";
    if (selecting) {
      check.checked = selected.has(i.id);
      check.setAttribute("aria-label", "选择 " + i.title);
      check.onchange = () => {
        if (check.checked) selected.set(i.id, store.baselineOf(i));
        else selected.delete(i.id);
        renderControls(
          data.items.filter(
            (t) =>
              !t.deletedAt &&
              !t.workspaceId &&
              t.status !== "archived" &&
              (!filter || cool(t)) &&
              [t.title, t.notes, ...t.tags, "收集箱"]
                .join(" ")
                .toLowerCase()
                .includes(search.value.trim().toLowerCase()),
          ),
        );
      };
      title.onclick = () => check.click();
    } else
      check.onchange = async () => {
        check.disabled = true;
        const base = store.baselineOf(i);
        try {
          await store.update(base, {
            ...i,
            status: check.checked ? "done" : i.workspaceId ? "todo" : "inbox",
            completedAt: check.checked ? new Date().toISOString() : null,
          });
        } catch (e) {
          check.checked = i.status === "done";
          check.disabled = false;
          if (e instanceof StoreWriteError) {
            showAlert(e.message + "，已阻止覆盖", "重新读取", () =>
              refresh().catch(error),
            );
            await refresh().catch(error);
            return;
          }
          error(e);
          return;
        }
        await refreshAfterSave();
      };
    title.className = "task";
    title.title = i.notes.trim() ? i.title + "\n" + i.notes : i.title;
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
    if (byDate || dayFilter) {
      const w = data.workspaces.find(
        (w) => w.id === i.workspaceId && !w.deletedAt,
      );
      const ws = w
        ? btn((host.open && bindingIds(w).length ? "↗ " : "") + w.name, () =>
            host.open && bindingIds(w).length ? jump(w) : showProject(w),
          )
        : el("span", i.workspaceId ? "项目暂不可用" : "收集箱");
      ws.title = ws.textContent ?? "";
      meta.append(ws);
    }
    for (const tag of i.tags) {
      const tagEl = el(
        "span",
        tag === "cooldown-friendly" ? "冷却期" : "#" + tag,
      );
      tagEl.title = "#" + tag;
      meta.append(tagEl);
    }
    if (meta.children.length) box.append(meta);
    const rank = el("small", priorities[i.priority]);
    rank.className = "rank " + i.priority;
    rank.title = "优先级 · " + priorities[i.priority];
    n.append(
      check,
      box,
      rank,
      action("trash", "删除任务", async () => {
        const base = store.baselineOf(i);
        let saved: { record: Task; hash: string };
        try {
          saved = await store.update(base, {
            ...i,
            deletedAt: new Date().toISOString(),
          });
        } catch (e) {
          if (e instanceof StoreWriteError) {
            showAlert(e.message + "，请刷新后确认", "重新读取", () =>
              refresh().catch(error),
            );
            await refresh().catch(error);
            return;
          }
          throw e;
        }
        await refreshAfterSave();
        notify("已删除任务", async () => {
          const undoBase: RecordBaseline<Task> = {
            record: saved.record,
            revision: saved.record.revision,
            hash: saved.hash,
            deletedAt: saved.record.deletedAt,
          };
          try {
            await store.update(
              undoBase,
              { ...saved.record, deletedAt: null },
              { allowDeleted: true },
            );
            await refreshAfterSave();
          } catch (e) {
            if (e instanceof StoreWriteError) {
              showAlert(e.message + "，撤销未覆盖更新", "重新读取", () =>
                refresh().catch(error),
              );
              return;
            }
            throw e;
          }
        });
      }),
    );
    if (selecting) n.lastElementChild?.remove();
    return n;
  }

  function updateSortMenuState() {
    for (const b of menu.querySelectorAll<HTMLButtonElement>(
      "button[data-sort]",
    )) {
      const m = b.dataset.sort as TaskSortMode;
      const activeSort = m === taskSort;
      b.setAttribute("aria-checked", String(activeSort));
      b.textContent = (activeSort ? "✓ " : "　 ") + sortLabels[m];
    }
  }

  function render() {
    if (!data) return;
    entry.disabled = false;
    updateSortMenuState();
    const q = search.value.trim().toLowerCase(),
      scroll = list.scrollTop;
    const spaces = projects(),
      live = data.items.filter(
        (i) =>
          !i.deletedAt &&
          i.status !== "archived" &&
          !data.workspaces.some(
            (w) => w.id === i.workspaceId && w.archivedAt && !w.deletedAt,
          ),
      );
    const projectOf = (i: Task) => spaces.find((w) => w.id === i.workspaceId);
    const inDomain = (w?: Space) =>
      !domain || (!!w && (w.domainId || "other") === domain);
    const match = (i: Task) =>
      (!filter || cool(i)) &&
      [
        projectOf(i)?.name ?? (!i.workspaceId ? "收集箱" : "项目暂不可用"),
        i.title,
        i.notes,
        ...i.tags,
      ]
        .join(" ")
        .toLowerCase()
        .includes(q);
    draw(live);
    for (const d of month.querySelectorAll<HTMLElement>("[data-date]"))
      d.classList.toggle("selected-date", d.dataset.date === dayFilter);
    const inboxItems = live.filter((t) => !t.workspaceId);
    inbox.textContent =
      "收集箱 " + inboxItems.filter((t) => t.status !== "done").length;
    near.title = "含逾期及未来 " + data.meta.preferences.ddlSoonDays + " 天";
    near.textContent = "临期 " + data.meta.preferences.ddlSoonDays + " 天";
    for (const [button, value] of [
      [all, "projects"],
      [inbox, "inbox"],
      [daily, "today"],
      [date, "ddl"],
    ] as const)
      button.setAttribute(
        "aria-pressed",
        String(!dayFilter && !trash && view === value),
      );
    cold.setAttribute("aria-pressed", String(filter));
    near.setAttribute("aria-pressed", String(soon));
    const inboxRows = inboxItems.filter(match);
    if (selecting)
      for (const id of selected.keys())
        if (!inboxRows.some((t) => t.id === id)) selected.delete(id);
    renderControls(inboxRows);
    list.replaceChildren();
    let matches = 0;
    function group(title: string, key: string, items: Task[], w?: Space) {
      const visible = items.filter(match);
      if (
        !visible.length &&
        (filter || !w || (q && !title.toLowerCase().includes(q)))
      )
        return;
      matches += visible.length;
      const current = !!w && w.id === active;
      const heading = el("summary"),
        n = el("details");
      const label = w ? btn(title, () => showProject(w)) : el("span", title);
      label.className = "project-name";
      label.title = title;
      if (w) {
        label.setAttribute("aria-label", "查看项目 " + title);
        label.dataset.project = w.id;
      }
      const holder = visible.length ? heading : el("div");
      if (visible.length) holder.append(icon("arrow"));
      holder.append(
        icon(w ? "folder" : "inbox"),
        label,
        el("small", String(visible.filter((t) => t.status !== "done").length)),
      );
      if (current) holder.append(el("em", "当前"));
      if (w)
        holder.append(action("plus", "添加到 " + title, () => create(w.id)));
      if (!visible.length) {
        holder.className = "workspace-empty" + (current ? " active" : "");
        list.append(holder);
        return;
      }
      n.classList.toggle("active", current);
      n.classList.toggle("viewed", key === viewed);
      const collapsible = (
        node: HTMLDetailsElement,
        k: string,
        initial: boolean,
      ) => {
        node.open = !!q || selecting || !(folded.get(k) ?? initial);
        let last = node.open;
        node.ontoggle = () => {
          if (node.open !== last && node.isConnected && !q && !selecting)
            saveFold(k, !node.open);
          last = node.open;
        };
      };
      collapsible(n, key, !current && !!w?.collapsedDefault);
      n.append(heading, ...visible.filter((i) => i.status !== "done").map(row));
      const done = visible.filter((i) => i.status === "done");
      if (done.length) {
        const completed = el("details");
        completed.className = "completed";
        collapsible(completed, "done:" + key, true);
        completed.append(
          el("summary", "已完成 · " + done.length),
          ...done.map(row),
        );
        n.append(completed);
      }
      list.append(n);
    }
    if (trash) {
      const deleted = data.items
        .filter((i) => i.deletedAt && match(i))
        .sort((a, b) => Date.parse(b.deletedAt!) - Date.parse(a.deletedAt!));
      matches = deleted.length;
      list.append(el("h4", "回收站 · " + matches), ...deleted.map(row));
      if (!matches) list.append(el("p", q ? "没有匹配的任务" : "回收站为空"));
    } else if (dayFilter || byDate) {
      const filtered = live.filter(
        (t) =>
          match(t) &&
          t.dueAt &&
          (dayFilter
            ? localDay(t.dueAt) === dayFilter
            : inDomain(projectOf(t))),
      );
      let last = "";
      for (const i of ddl(filtered)) {
        const day = localDay(i.dueAt!);
        if (
          !dayFilter &&
          ((soon && !isNear(day)) || (view === "today" && day > today()))
        )
          continue;
        const label =
          day < today() ? "已逾期 · " + day : day === today() ? "今天" : day;
        if (last !== label) {
          const h = el("h4", label);
          if (isNear(day)) h.className = "near";
          list.append(h);
          last = label;
        }
        list.append(row(i));
        matches++;
      }
      if (dayFilter || view === "today") {
        const done = filtered.filter(
          (t) =>
            t.status === "done" &&
            localDay(t.dueAt!) === (dayFilter || today()),
        );
        if (done.length) {
          const c = el("details");
          c.className = "completed";
          c.open = !!q;
          c.append(el("summary", "已完成 · " + done.length), ...done.map(row));
          list.append(c);
          matches += done.length;
        }
      }
    } else if (view === "inbox") {
      group("收集箱", "", sortTasks(inboxItems, taskSort));
    } else {
      const empty: Space[] = [];
      for (const w of spaces.filter(inDomain)) {
        const items = live.filter((i) => i.workspaceId === w.id);
        if (
          !items.length &&
          !q &&
          !filter &&
          w.id !== active &&
          w.id !== viewed &&
          !domain
        ) {
          empty.push(w);
          continue;
        }
        group(w.name, w.id, sortTasks(items, taskSort), w);
      }
      if (empty.length) {
        const toggle = btn(
          (showEmpty ? "收起" : "显示") + "空项目 · " + empty.length,
          () => {
            showEmpty = !showEmpty;
            scheduleSavePrefs({ showEmptyWorkspaces: showEmpty });
            render();
          },
        );
        toggle.className = "emptyToggle";
        list.append(toggle);
        if (showEmpty) for (const w of empty) group(w.name, w.id, [], w);
      }
      if (!domain)
        group(
          "项目暂不可用",
          "missing",
          live.filter((i) => i.workspaceId && !projectOf(i)),
        );
    }
    count.textContent = q
      ? matches + " 项匹配"
      : live.filter((t) => t.status !== "done").length + " 项待办";
    if (!list.children.length) {
      const p = el(
        "p",
        q
          ? "没有匹配的任务"
          : filter
            ? "暂无冷却期任务"
            : dayFilter
              ? "当天没有截止任务"
              : trash
                ? "回收站为空"
                : view === "inbox"
                  ? "收集箱已清空"
                  : view === "projects"
                    ? "暂无项目，点击下方新建"
                    : view === "today"
                      ? "今天没有待办"
                      : "暂无符合条件的截止任务",
      );
      p.prepend(icon(q ? "search" : filter ? "leaf" : "calendar"));
      list.append(p);
    }
    list.scrollTop = scroll;
    renderDetail();
    syncDetailFocus();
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
  let running: Promise<void> | undefined,
    pending = false,
    lastRefreshAt = 0;
  function refresh(): Promise<void> {
    if (running) {
      pending = true;
      return running;
    }
    running = (async () => {
      try {
        do {
          pending = false;
          await readAndRender();
        } while (pending);
      } finally {
        running = undefined;
      }
    })();
    return running;
  }
  async function readAndRender() {
    list.setAttribute("aria-busy", "true");
    try {
      data = await store.load();
      const initial = !prefsLoaded;
      if (!prefsLoaded) {
        const prefs = data.meta.preferences;
        view =
          prefs.projectView ??
          (prefs.defaultSidebarView === "ddl" ? "ddl" : "projects");
        byDate = view === "ddl" || view === "today";
        calendarView = prefs.calendarView;
        taskSort = prefs.taskSort;
        showEmpty = prefs.showEmptyWorkspaces;
        for (const [k, v] of Object.entries(prefs.foldedWorkspaces)) {
          folded.set(k, v);
        }
        draw.setMode(calendarView);
        prefsLoaded = true;
      }
      contextError = false;
      try {
        ctx = await host.context?.();
        if (
          ctx?.active &&
          ctx.active !== skipped &&
          (await host.recall?.("skip:" + ctx.active)) === "yes"
        )
          skipped = ctx.active;
      } catch {
        ctx = undefined;
        contextError = true;
      }
      const matches = ctx?.active ? owners(data.workspaces, ctx.active) : [];
      active =
        matches.length === 1 && !matches[0].archivedAt
          ? matches[0].id
          : undefined;
      if (initial && wide.matches && view === "projects")
        viewed = active ?? projects()[0]?.id ?? "";
      if (store.conflicts.length) {
        showAlert("待核对同步冲突 " + store.conflicts.join(", "));
      } else {
        showAlert("");
      }
      list.removeAttribute("data-failed");
      syncDetailFocus();
      const state = JSON.stringify([
        data,
        active,
        ctx,
        contextError,
        viewed,
        taskSort,
        calendarView,
      ]);
      if (state !== lastSnapshot) {
        render();
        lastSnapshot = state;
      }
    } finally {
      lastRefreshAt = Date.now();
      list.removeAttribute("aria-busy");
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
        .then((t) => store.merge(f.name.endsWith(".md") ? t : JSON.parse(t)))
        .then(async (report) => {
          await refresh();
          if (report.failed.length || report.conflicts.length) {
            showAlert(
              `导入部分完成：成功 ${report.applied.length}，冲突 ${report.conflicts.length}，失败 ${report.failed.length} · ` +
                [
                  ...report.conflicts.map((c) => c.id + " " + c.reason),
                  ...report.failed.map((f) => f.id + " " + f.error),
                ]
                  .slice(0, 3)
                  .join("；"),
            );
          } else {
            notify(`已导入 ${report.applied.length} 项`);
          }
        })
        .catch(error);
    file.value = "";
  };
  const all = btn("项目", () => switchView("projects")),
    daily = btn("今日", () => switchView("today")),
    inbox = btn("收集箱", () => switchView("inbox")),
    date = btn("DDL", () => switchView("ddl")),
    near = btn("临期", () => {
      soon = !soon;
      render();
    }),
    cold = btn("冷却期", () => {
      filter = !filter;
      render();
    });
  nav.append(daily, inbox, all, date);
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

  const sortSection = el("div");
  sortSection.className = "menu-group";
  sortSection.append(el("small", "任务排序"));
  for (const mode of ["default", "due", "priority", "updated"] as const) {
    const b = btn(sortLabels[mode], () => {
      taskSort = mode;
      menu.hidden = true;
      scheduleSavePrefs({ taskSort });
      render();
    });
    b.dataset.sort = mode;
    b.setAttribute("role", "menuitemradio");
    sortSection.append(b);
  }

  menu.append(
    btn("新建项目", () => projectEdit()),
    btn("新建领域", addDomain),
    ...(host.context ? [btn("当前 Orca 工作区", contextMenu)] : []),
    btn("已归档项目", () => {
      const rows = data.workspaces
        .filter((w) => !w.deletedAt && w.archivedAt)
        .map((w) => btn(w.name, () => showProject(w)));
      choices("已归档项目", rows.length ? rows : [el("p", "没有已归档项目")]);
    }),
    btn("回收站", () => {
      selecting = false;
      selected.clear();
      dayFilter = "";
      viewed = "";
      trash = true;
      byDate = soon = filter = false;
      render();
    }),
    sortSection,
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
  if (host.context)
    window.addEventListener("focus", () => {
      if (!dialog.open && Date.now() - lastRefreshAt > 1500)
        refresh().catch(error);
    });
  host.storage
    .watch(() => refresh().catch(error))
    .then(() => refresh())
    .catch(error);
}
