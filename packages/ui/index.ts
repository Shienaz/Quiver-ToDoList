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
  groups,
  markdown,
  parseMarkdown,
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
    workspaceId: "工作区",
    tags: "标签",
    cooldownFriendly: "冷却期",
    status: "状态",
    deletedAt: "删除状态",
  };

  let prefTimer: number | undefined;
  let prefSaving = false;
  let prefDirty = false;
  function flushPrefs() {
    if (!data || !prefsLoaded) return;
    if (prefSaving) {
      prefDirty = true;
      return;
    }
    prefSaving = true;
    const foldedObj: Record<string, boolean> = {};
    for (const [k, v] of folded.entries()) foldedObj[k] = v;
    const snapshot = {
      calendarView,
      taskSort,
      foldedWorkspaces: foldedObj,
      showEmptyWorkspaces: showEmpty,
    };
    void store
      .updateMeta((m) => ({
        ...m,
        preferences: {
          ...m.preferences,
          ...snapshot,
        },
      }))
      .then((updatedMeta) => {
        if (data) data.meta = updatedMeta;
      })
      .catch(() => {
        // Non-blocking: preference persistence retries on next change.
      })
      .finally(() => {
        prefSaving = false;
        if (prefDirty) {
          prefDirty = false;
          flushPrefs();
        }
      });
  }
  function scheduleSavePrefs() {
    if (!prefsLoaded) return;
    clearTimeout(prefTimer);
    prefTimer = window.setTimeout(flushPrefs, 120);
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
          b.title = t.notes.trim() ? t.title + "\n" + t.notes : t.title;
          b.className = "pick";
          return b;
        }),
        close,
      );
      dialog.showModal();
    },
    {
      initialMode: calendarView,
      onModeChange(mode) {
        calendarView = mode;
        scheduleSavePrefs();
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
    search,
    info,
    list,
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
      return w?.name ?? "待办区";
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
      if (e.key === "Enter" && e.target instanceof HTMLInputElement)
        e.preventDefault();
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
      await refresh().catch((e) =>
        showAlert("已保存，刷新失败 · " + String(e), "重新读取", () =>
          refresh().catch(error),
        ),
      );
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
      for (const { w } of groups(data))
        ws.add(
          new Option(
            w?.name ?? "待办区",
            w?.id ?? "",
            false,
            w?.id === selectedId,
          ),
        );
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
      ["工作区", ws],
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
      await refresh().catch((e) =>
        showAlert("已保存，刷新失败 · " + String(e), "重新读取", () =>
          refresh().catch(error),
        ),
      );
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
            await refresh().catch((e) =>
              showAlert("已保存，刷新失败 · " + String(e), "重新读取", () =>
                refresh().catch(error),
              ),
            );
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
              await refresh().catch((e) =>
                showAlert("已保存，刷新失败 · " + String(e), "重新读取", () =>
                  refresh().catch(error),
                ),
              );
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
          folded.set(ws.value, false);
          scheduleSavePrefs();
          notify("已添加任务");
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
          await refresh().catch((e) =>
            showAlert("已保存，刷新失败 · " + String(e), "重新读取", () =>
              refresh().catch(error),
            ),
          );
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
      await refresh().catch((e) =>
        showAlert("已保存，刷新失败 · " + String(e), "重新读取", () =>
          refresh().catch(error),
        ),
      );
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
    for (const tag of i.tags) {
      const tagEl = el("span", tag === "cooldown-friendly" ? "冷却期" : "#" + tag);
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
        await refresh().catch((e) =>
          showAlert("已保存，刷新失败 · " + String(e), "重新读取", () =>
            refresh().catch(error),
          ),
        );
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
            await refresh().catch((e) =>
              showAlert("已保存，刷新失败 · " + String(e), "重新读取", () =>
                refresh().catch(error),
              ),
            );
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
    return n;
  }

  function updateSortMenuState() {
    for (const b of menu.querySelectorAll<HTMLButtonElement>("button[data-sort]")) {
      const m = b.dataset.sort as TaskSortMode;
      const activeSort = m === taskSort;
      b.setAttribute("aria-checked", String(activeSort));
      b.textContent = (activeSort ? "✓ " : "　 ") + sortLabels[m];
    }
  }

  function render() {
    if (!data) return;
    entry.disabled = false;
    draw(data.items);
    updateSortMenuState();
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
      for (const { w, items } of groups(data, active, taskSort)) {
        const key = w?.id ?? "",
          current = key === active,
          wsName = w?.name ?? "待办区",
          visible = rows(items, wsName);
        if (!visible.length && (filter || q || !w)) continue;
        const orcaId = w?.bindings.find(
          (b) => b.type === "orca-workspace",
        )?.workspaceId;

        // Empty workspace has no collapsible children: render without expand chevron.
        if (w && !visible.length) {
          const rowEl = el("div");
          rowEl.className = "workspace-empty" + (current ? " active" : "");
          const titleSpan = el("span", wsName);
          titleSpan.title = wsName;
          rowEl.append(icon("folder"), titleSpan);
          if (current) rowEl.append(el("em", "当前"));
          rowEl.append(el("small", "0"));
          if (orcaId && host.open) {
            const jump = btn("↗", () => host.open!(orcaId));
            jump.title = "打开 " + wsName;
            jump.setAttribute("aria-label", jump.title);
            rowEl.append(jump);
          }
          rowEl.append(action("plus", "添加到 " + wsName, () => create(w.id)));
          if (!current && !q) empty.push(rowEl);
          else list.append(rowEl);
          continue;
        }

        const n = el("details"),
          s = summary(
            wsName,
            visible.filter((i) => i.status !== "done").length,
            w ? "folder" : "inbox",
          );
        n.open = q
          ? true
          : !(
              folded.get(key) ??
              (!current && Boolean(w) && Boolean(w?.collapsedDefault))
            );
        n.ontoggle = () => {
          if (!q && n.isConnected) {
            const nextFold = !n.open;
            if (folded.get(key) !== nextFold) {
              folded.set(key, nextFold);
              scheduleSavePrefs();
            }
          }
        };
        n.classList.toggle("active", current);
        if (current) s.insertBefore(el("em", "当前"), s.lastChild);
        if (orcaId && host.open) {
          const jump = btn("↗", () => host.open!(orcaId));
          jump.title = "打开 " + wsName;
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
            if (!q && done.isConnected) {
              const nextFold = !done.open;
              if (folded.get(doneKey) !== nextFold) {
                folded.set(doneKey, nextFold);
                scheduleSavePrefs();
              }
            }
          };
          done.append(
            el("summary", "已完成 · " + completed.length),
            ...completed.map(row),
          );
          n.append(done);
        }
        list.append(n);
      }
      if (empty.length) {
        const more = btn(
          (showEmpty ? "收起" : "显示") + "空工作区 · " + empty.length,
          () => {
            showEmpty = !showEmpty;
            scheduleSavePrefs();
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
      if (!prefsLoaded) {
        const prefs = data.meta.preferences;
        calendarView = prefs.calendarView;
        taskSort = prefs.taskSort;
        showEmpty = prefs.showEmptyWorkspaces;
        for (const [k, v] of Object.entries(prefs.foldedWorkspaces)) {
          folded.set(k, v);
        }
        draw.setMode(calendarView);
        prefsLoaded = true;
      }
      const ctx = await host.context?.();
      for (const s of ctx?.spaces ?? []) {
        let w = data.workspaces.find((w) =>
          w.bindings.some(
            (b) => b.type === "orca-workspace" && b.workspaceId === s.id,
          ),
        );
        if (!w) {
          const ensured = await store.ensureOrcaWorkspace(s);
          w = ensured.workspace;
          if (!data.workspaces.some((x) => x.id === w!.id)) {
            data.workspaces.push(w);
          }
        }
        if (ctx?.active === s.id && active !== w.id) {
          active = w.id;
          if (!folded.has(active)) folded.set(active, false);
        }
      }
      if (store.conflicts.length) {
        showAlert("待核对同步冲突 " + store.conflicts.join(", "));
      } else {
        showAlert("");
      }
      const state = JSON.stringify([data, active, taskSort, calendarView]);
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
        .then(async (report) => {
          await refresh();
          if (report.failed.length || report.conflicts.length) {
            showAlert(
              `导入部分完成：成功 ${report.applied.length}，冲突 ${report.conflicts.length}，失败 ${report.failed.length}`,
            );
          } else {
            notify(`已导入 ${report.applied.length} 项`);
          }
        })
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

  const sortSection = el("div");
  sortSection.className = "menu-group";
  sortSection.append(el("small", "任务排序"));
  for (const mode of ["default", "due", "priority", "updated"] as const) {
    const b = btn(sortLabels[mode], () => {
      taskSort = mode;
      menu.hidden = true;
      scheduleSavePrefs();
      render();
    });
    b.dataset.sort = mode;
    b.setAttribute("role", "menuitemradio");
    sortSection.append(b);
  }

  menu.append(
    btn("新建工作区", () => {
      const n = input("名称");
      n.required = true;
      n.pattern = ".*\\S.*";
      modal("新工作区", [n], async () => {
        const s = space(n.value.trim());
        s.lastModifiedBy = name;
        await store.create(s);
      });
    }),
    btn("回收站", () => {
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
  host.storage
    .watch(() => refresh().catch(error))
    .then(() => refresh())
    .catch(error);
}
