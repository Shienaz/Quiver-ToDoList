import { preferenceWriter } from "./preferences";
import {
  calendar,
  datePicker,
  localDay,
  remaining,
  type CalendarMode,
} from "./calendar";

import {
  advanceOccurrence,
  localInput,
  reminderTime,
  snooze,
  applyDraftToLatest,
  applySpaceDraftToLatest,
  capture,
  cool,
  ddl,
  diffTasks,
  displayShortCode,
  hasRecentContext,
  isSafeUrl,
  assignedTo,
  bindingIds,
  builtInDomains,
  getObsidianNoteLink,
  nextShortCode,
  normalizeCodePrefix,
  normalizeRecentContext,
  normalizeResourceKey,
  obsidianSource,
  projectCodePrefix,
  projectOrder,
  projectResources,
  resolveNextStep,
  resourceRef,
  owners,
  jumpTarget,
  sortTasks,
  toObsidianNoteLink,
  withObsidianNoteLink,
  type ObsidianIndexedTask,
  type ObsidianNoteLinkData,
  type ObsidianSourceConfig,
  type ProjectResourceEntry,
  type ResourceKindType,
  type ResourceStatus,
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
import {
  defaultResourceLabel,
  formatContextDate,
  resourceCheckKey,
  resourceKindLabels,
  toResourceCheckInput,
} from "./resume";
import {
  focusPicker,
  reminderLabel,
  reminderSettings,
  repeatLabel,
  taskPlanning,
} from "./planning";
import {
  buildScanPreviewPanel,
  buildSourceFormFields,
  formatNoteBadge,
  formatNoteLocation,
  linkFromCandidate,
  linkFromVerifyHit,
} from "./obsidian";
import "./style.css";
import "./projects.css";
import "./planning.css";
import "./obsidian.css";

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
  const openDialog = () => {
    if (!dialog.open) dialog.showModal();
  };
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
    links: "关联链接",
    estimatedMinutes: "预计分钟",
    actualMinutes: "实际专注",
    focusSessions: "专注记录",
    energyLevel: "所需精力",
    requiredHost: "所需客户端",
    blocked: "依赖状态",
    recurrence: "周期规则",
    occurrences: "周期历史",
    remindAt: "提醒时间",
    reminder: "提醒状态",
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
      codePrefix = input("短编号前缀（可选，如 PAPER）", w?.codePrefix ?? ""),
      scope = el("select");
    title.required = true;
    title.maxLength = 60;
    codePrefix.maxLength = 8;
    codePrefix.placeholder =
      "留空自动生成：" +
      (w ? projectCodePrefix({ ...w, codePrefix: undefined }) : "PRJ");
    goal.title = "项目目标（可选）";
    goal.value = w?.goal ?? "";
    goal.maxLength = 600;
    scope.title = "领域";
    scope.add(new Option("未分类", ""));
    for (const d of domains()) scope.add(new Option(d.label, d.id));
    scope.value = w?.domainId ?? (domain === "other" ? "" : domain);
    const buildNext = (): Space => {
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
      const cleanPrefix = normalizeCodePrefix(codePrefix.value);
      const next = {
        ...(w ?? space(label)),
        name: label,
        domainId: scope.value || undefined,
        codePrefix: cleanPrefix || undefined,
        goal: goal.value.trim(),
        lastModifiedBy: name,
      };
      if (link) next.bindings = [...next.bindings, binding(link)];
      return next;
    };
    const draftText = () =>
      [title.value, codePrefix.value, goal.value].join("\n");
    if (w) {
      saveSpaceWithConflict(
        w,
        "编辑项目",
        [title, scope, codePrefix, goal],
        buildNext,
        {
          draftText,
          afterSave: () => {
            domain = "";
            viewed = w.id;
            folded.set(viewed, false);
          },
        },
      );
    } else {
      modal(
        "新建项目",
        [title, scope, codePrefix, goal],
        async () => {
          const next = buildNext();
          await store.create(next);
          domain = "";
          viewed = next.id;
          folded.set(viewed, false);
          view = "projects";
          trash = byDate = soon = filter = false;
          dayFilter = "";
          selecting = false;
          selected.clear();
          search.value = "";
        },
        { draftText },
      );
    }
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

  const RESOURCE_TTL_MS = 10000;
  const RESOURCE_BATCH_SIZE = 40;
  const resourceCache = new Map<
    string,
    { status: ResourceStatus; checkedAt: number }
  >();
  const inFlightResourceKeys = new Set<string>();
  let resourceCacheEpoch = 0;

  function clearResourceCache() {
    resourceCacheEpoch++;
    resourceCache.clear();
  }

  function getCachedResourceStatus(
    entry: ProjectResourceEntry,
  ): ResourceStatus | undefined {
    return resourceCache.get(resourceCheckKey(toResourceCheckInput(entry)))
      ?.status;
  }

  async function checkProjectResources(
    w: Space,
    force = false,
  ): Promise<Map<string, ResourceStatus>> {
    const entries = projectResources(w);
    const out = new Map<string, ResourceStatus>();
    if (!entries.length || !host.checkResources) return out;
    const nowMs = Date.now();
    const toCheck: ProjectResourceEntry[] = [];
    for (const entry of entries) {
      const key = resourceCheckKey(toResourceCheckInput(entry));
      const hit = resourceCache.get(key);
      if (!force && hit && nowMs - hit.checkedAt < RESOURCE_TTL_MS) {
        out.set(entry.id, hit.status);
      } else if (force || !inFlightResourceKeys.has(key)) {
        toCheck.push(entry);
      }
    }
    if (!toCheck.length) return out;
    const epoch = resourceCacheEpoch;
    const keys = toCheck.map((entry) =>
      resourceCheckKey(toResourceCheckInput(entry)),
    );
    for (const key of keys) inFlightResourceKeys.add(key);
    let anyChanged = false;
    try {
      for (let i = 0; i < toCheck.length; i += RESOURCE_BATCH_SIZE) {
        const chunk = toCheck.slice(i, i + RESOURCE_BATCH_SIZE);
        const results = await host.checkResources(
          chunk.map(toResourceCheckInput),
        );
        const checkedAt = Date.now();
        chunk.forEach((entry, idx) => {
          const st = results[idx];
          if (!st) return;
          const key = resourceCheckKey(toResourceCheckInput(entry));
          if (epoch === resourceCacheEpoch) {
            const prev = resourceCache.get(key)?.status;
            if (JSON.stringify(prev) !== JSON.stringify(st)) {
              anyChanged = true;
            }
            resourceCache.set(key, { status: st, checkedAt });
          }
          out.set(entry.id, st);
        });
      }
      if (anyChanged && epoch === resourceCacheEpoch && data) render();
    } catch {
      // Passive resource check failures stay silent; explicit launch reports errors.
    } finally {
      for (const key of keys) inFlightResourceKeys.delete(key);
    }
    return out;
  }

  function scheduleResourceCheck(w: Space) {
    if (!host.checkResources) return;
    const entries = projectResources(w);
    if (!entries.length) return;
    const nowMs = Date.now();
    const stale = entries.some((entry) => {
      const key = resourceCheckKey(toResourceCheckInput(entry));
      if (inFlightResourceKeys.has(key)) return false;
      const hit = resourceCache.get(key);
      return !hit || nowMs - hit.checkedAt >= RESOURCE_TTL_MS;
    });
    if (stale) void checkProjectResources(w, false);
  }

  function openTasksOf(w: Space): Task[] {
    return sortTasks(
      data.items.filter(
        (t) =>
          !t.deletedAt &&
          t.workspaceId === w.id &&
          !["done", "archived"].includes(t.status),
      ),
      taskSort,
    );
  }

  function saveSpaceWithConflict(
    w: Space,
    title: string,
    fields: HTMLElement[],
    buildDraft: () => Space,
    options?: {
      draftText?: () => string;
      successNotice?: string;
      prepare?: () => Promise<void>;
      afterSave?: () => void;
    },
  ) {
    const base = store.baselineOf(w);
    const conflictBox = el("section");
    conflictBox.className = "conflict";
    conflictBox.hidden = true;

    const renderSpaceConflict = (
      err: StoreWriteError,
      mctx: {
        failure: HTMLElement;
        ok: HTMLButtonElement;
        form: HTMLFormElement;
        close: () => void;
      },
    ) => {
      const latest = err.parseSpace();
      const latestHash = err.currentHash;
      conflictBox.replaceChildren();
      conflictBox.hidden = false;
      conflictBox.append(
        el(
          "strong",
          err.reason === "deleted"
            ? "此项目已在另一端删除"
            : "此项目已在另一端更新",
        ),
        el(
          "small",
          latest
            ? `打开时 v${base.revision} → 另一端最新 v${latest.revision}（${latest.lastModifiedBy}）`
            : err.message,
        ),
      );
      if (latest?.recentContext) {
        const rc = latest.recentContext;
        const remoteNext = resolveNextStep(latest, data.items, data.workspaces);
        const nextLine =
          remoteNext.kind === "task"
            ? "最新下一步：" + remoteNext.code + " " + remoteNext.text
            : remoteNext.kind === "text"
              ? "最新下一步：" + remoteNext.text
              : "";
        const baseResCount = base.record.recentContext?.resources.length ?? 0;
        const latestResCount = rc.resources.length;
        const preview = [
          rc.doneSummary ? "最新已完成：" + rc.doneSummary : "",
          rc.blockers ? "最新待确认：" + rc.blockers : "",
          nextLine,
          latestResCount !== baseResCount
            ? `最新资料入口：${latestResCount} 项`
            : "",
        ]
          .filter(Boolean)
          .join("\n");
        if (preview) conflictBox.append(el("small", preview));
      }
      const actionsRow = el("div");
      actionsRow.className = "conflict-actions";
      if (err.reason === "conflict" && latest && latestHash) {
        const mergeBtn = btn("合并并保存", async () => {
          mctx.failure.textContent = "";
          mctx.ok.disabled = mctx.form.inert = true;
          try {
            await options?.prepare?.();
            const merged = applySpaceDraftToLatest(
              base.record,
              latest,
              buildDraft(),
            );
            await store.update(
              {
                record: latest,
                revision: latest.revision,
                hash: latestHash,
                deletedAt: latest.deletedAt,
              },
              merged,
            );
            options?.afterSave?.();
            mctx.close();
            notify(options?.successNotice || "已合并并保存项目更新");
            await refreshAfterSave();
          } catch (err2) {
            mctx.ok.disabled = mctx.form.inert = false;
            if (
              err2 instanceof StoreWriteError &&
              (err2.reason === "conflict" || err2.reason === "deleted")
            ) {
              renderSpaceConflict(err2, mctx);
              return;
            }
            mctx.failure.textContent = "保存失败 · " + String(err2);
          }
        });
        mergeBtn.type = "button";
        mergeBtn.className = "primary";
        actionsRow.append(mergeBtn);
      }
      const keepRemote = btn("采用另一端最新", async () => {
        mctx.close();
        notify("已保留另一端最新");
        await refresh().catch(error);
      });
      keepRemote.type = "button";
      actionsRow.append(keepRemote);
      if (options?.draftText) {
        const copyBtn = btn("复制草稿", () =>
          copyText(options.draftText!(), "已复制草稿"),
        );
        copyBtn.type = "button";
        actionsRow.append(copyBtn);
      }
      conflictBox.append(actionsRow);
      mctx.ok.textContent = "重试";
    };

    modal(
      title,
      fields,
      async () => {
        await options?.prepare?.();
        await store.update(base, buildDraft());
        options?.afterSave?.();
        if (options?.successNotice) notify(options.successNotice);
      },
      {
        extraSection: conflictBox,
        draftText: options?.draftText,
        onError(err, mctx) {
          if (
            err instanceof StoreWriteError &&
            (err.reason === "conflict" || err.reason === "deleted")
          ) {
            renderSpaceConflict(err, mctx);
            return true;
          }
          return false;
        },
      },
    );
  }

  function quickLeave(w: Space) {
    const rc = w.recentContext;
    const open = openTasksOf(w);
    const nextText = input(
      "下次先做什么（一句话，回车保存）",
      rc?.nextStepText ?? "",
    );
    nextText.maxLength = 200;
    const nextTask = el("select");
    nextTask.title = "或直接引用已有任务";
    nextTask.add(new Option("— 使用上方一句话 —", ""));
    for (const t of open) {
      nextTask.add(
        new Option(displayShortCode(t, data.workspaces) + " " + t.title, t.id),
      );
    }
    if (rc?.nextStepTaskId && open.some((t) => t.id === rc.nextStepTaskId)) {
      nextTask.value = rc.nextStepTaskId;
    }
    const syncDisabled = () => {
      nextText.disabled = Boolean(nextTask.value);
      nextText.placeholder = nextTask.value
        ? "已关联下方任务作为下一步"
        : "下次先做什么（一句话，回车保存）";
    };
    nextTask.onchange = syncDisabled;
    syncDisabled();

    saveSpaceWithConflict(
      w,
      "离开「" + w.name + "」",
      [nextText, nextTask],
      () => {
        const chosenTaskId = nextTask.value || null;
        const nextRc = normalizeRecentContext({
          ...(rc ?? {}),
          nextStepTaskId: chosenTaskId,
          nextStepText: chosenTaskId ? "" : nextText.value.trim(),
          updatedAt: new Date().toISOString(),
          updatedBy: name,
        });
        return { ...w, recentContext: nextRc };
      },
      {
        draftText: () =>
          nextTask.value
            ? "下一步: " + (nextTask.selectedOptions[0]?.textContent ?? "")
            : nextText.value,
        successNotice: "已记录下次入口",
      },
    );
    if (!nextText.disabled) nextText.focus();
    else nextTask.focus();
  }

  function editContext(w: Space) {
    const rc = w.recentContext;
    const open = openTasksOf(w);
    const doneInput = el("textarea");
    doneInput.title = "已完成（上次做到哪里）";
    doneInput.placeholder = "例如：候选替换结果核对已完成";
    doneInput.value = rc?.doneSummary ?? "";
    doneInput.maxLength = 600;

    const blockerInput = el("textarea");
    blockerInput.title = "待确认 / 阻塞（可选）";
    blockerInput.placeholder = "例如：替换收益能否在相同预算下复现";
    blockerInput.value = rc?.blockers ?? "";
    blockerInput.maxLength = 600;

    const taskSelect = el("select");
    taskSelect.title = "下一步 · 关联已有任务（推荐）";
    taskSelect.add(new Option("— 手动填写一句下一步 —", ""));
    for (const t of open) {
      taskSelect.add(
        new Option(displayShortCode(t, data.workspaces) + " " + t.title, t.id),
      );
    }
    if (rc?.nextStepTaskId && open.some((t) => t.id === rc.nextStepTaskId)) {
      taskSelect.value = rc.nextStepTaskId;
    }

    const nextTextInput = input(
      "下一步 · 一句话（未选任务时）",
      rc?.nextStepText ?? "",
    );
    nextTextInput.maxLength = 200;

    const syncInputState = () => {
      const linked = Boolean(taskSelect.value);
      nextTextInput.disabled = linked;
      nextTextInput.placeholder = linked
        ? "已关联上方任务，避免重复填写"
        : "例如：检查两组实验的候选数量和数据拆分";
    };
    taskSelect.onchange = syncInputState;
    syncInputState();

    saveSpaceWithConflict(
      w,
      "更新进展 · " + w.name,
      [doneInput, blockerInput, taskSelect, nextTextInput],
      () => {
        const chosenTaskId = taskSelect.value || null;
        const nextRc = normalizeRecentContext({
          doneSummary: doneInput.value.trim(),
          blockers: blockerInput.value.trim(),
          nextStepTaskId: chosenTaskId,
          nextStepText: chosenTaskId ? "" : nextTextInput.value.trim(),
          resources: rc?.resources ?? [],
          updatedAt: new Date().toISOString(),
          updatedBy: name,
        });
        return { ...w, recentContext: nextRc };
      },
      {
        draftText: () =>
          [
            doneInput.value ? "已完成: " + doneInput.value : "",
            blockerInput.value ? "待确认: " + blockerInput.value : "",
            taskSelect.value
              ? "下一步: " + (taskSelect.selectedOptions[0]?.textContent ?? "")
              : nextTextInput.value
                ? "下一步: " + nextTextInput.value
                : "",
          ]
            .filter(Boolean)
            .join("\n"),
        successNotice: "已更新项目进展",
      },
    );
    doneInput.focus();
  }

  function pickNextStep(w: Space, completedTask?: Task) {
    const latestW =
      data.workspaces.find((x) => x.id === w.id && !x.deletedAt) ?? w;
    const rc = latestW.recentContext;
    const open = openTasksOf(latestW);
    const listWrap: HTMLElement[] = [];
    const stillDone = Boolean(
      completedTask &&
      data.items.some(
        (t) => t.id === completedTask.id && !t.deletedAt && t.status === "done",
      ),
    );
    const autoRecordDone = stillDone ? completedTask?.title : undefined;
    const failure = el("aside");
    failure.role = "alert";

    const applyNext = async (
      nextTaskId: string | null,
      nextText: string,
      recordFinished: boolean,
    ) => {
      failure.textContent = "";
      dialog.inert = true;
      try {
        const prevDone = rc?.doneSummary?.trim() ?? "";
        let nextDone =
          recordFinished && autoRecordDone && !prevDone.includes(autoRecordDone)
            ? prevDone
              ? autoRecordDone + "；" + prevDone
              : autoRecordDone
            : prevDone;
        if (nextDone.length > 600) {
          nextDone = nextDone.slice(0, 599).replace(/[；;]+$/, "") + "…";
        }
        const nextRc = normalizeRecentContext({
          ...(rc ?? {}),
          doneSummary: nextDone,
          nextStepTaskId: nextTaskId,
          nextStepText: nextTaskId ? "" : nextText.trim(),
          resources: rc?.resources ?? [],
          updatedAt: new Date().toISOString(),
          updatedBy: name,
        });
        await store.update(store.baselineOf(latestW), {
          ...latestW,
          recentContext: nextRc,
        });
        dialog.close();
        await refreshAfterSave();
        notify("已更新下一步");
      } catch (err) {
        if (err instanceof StoreWriteError && err.reason === "conflict") {
          failure.textContent = "项目已在另一端更新，请关闭刷新后重试";
          await refresh().catch(error);
          return;
        }
        failure.textContent = "保存失败 · " + String(err);
      } finally {
        dialog.inert = false;
      }
    };

    if (autoRecordDone) {
      listWrap.push(el("small", "刚完成：" + autoRecordDone));
    }
    if (open.length) {
      listWrap.push(el("small", "从项目待办中选择下一项"));
      for (const t of open.slice(0, 12)) {
        const b = btn(
          displayShortCode(t, data.workspaces) + " · " + t.title,
          () => applyNext(t.id, "", true),
        );
        listWrap.push(b);
      }
      if (open.length > 12) {
        listWrap.push(
          el(
            "small",
            `共 ${open.length} 项待办，仅显示前 12 项；可在「更新进展」中选择全部`,
          ),
        );
      }
    } else {
      listWrap.push(el("small", "该项目暂无未完成待办，可直接写一句下一步"));
    }
    const customInput = input("或手动输入一句下一步", "");
    customInput.maxLength = 200;
    const saveCustom = btn("保存手动下一步", async () => {
      if (!customInput.value.trim()) {
        customInput.focus();
        return;
      }
      await applyNext(null, customInput.value.trim(), true);
    });
    saveCustom.className = "primary";
    customInput.onkeydown = (e) => {
      if (e.key === "Enter" && !e.isComposing) {
        e.preventDefault();
        saveCustom.click();
      }
    };
    const clearNext = btn("暂不设置下一步", () => applyNext(null, "", true));
    listWrap.push(customInput, saveCustom, clearNext, failure);
    choices("为「" + latestW.name + "」选择下一步", listWrap);
  }

  function addOrEditResource(w: Space, existing?: ProjectResourceEntry) {
    const kindSel = el("select");
    kindSel.title = "资源类型";
    for (const k of ["folder", "repo", "note", "file", "url"] as const) {
      kindSel.add(new Option(resourceKindLabels[k], k));
    }
    kindSel.value =
      existing && existing.kind !== "orca-workspace" ? existing.kind : "folder";

    const labelInput = input("显示名称", existing?.label ?? "");
    labelInput.required = true;
    labelInput.maxLength = 60;

    const targetInput = input(
      "本地路径或链接（如 ~/Notes/paper.md 或 obsidian://...）",
      existing?.target ?? "",
    );
    targetInput.required = true;
    targetInput.maxLength = 600;

    const branchInput = input(
      "记录分支（可选，仓库留空将自动读取）",
      existing?.kind === "url" ? "" : (existing?.branch ?? ""),
    );
    branchInput.maxLength = 120;

    const syncKindUi = () => {
      const isUrl = kindSel.value === "url";
      branchInput.disabled = isUrl;
      branchInput.placeholder = isUrl
        ? "链接类型无需记录分支"
        : "记录分支（可选，仓库留空将自动读取）";
      if (isUrl) branchInput.value = "";
    };
    kindSel.onchange = syncKindUi;
    syncKindUi();

    const fields: HTMLElement[] = [kindSel, labelInput, targetInput];
    if (host.pickFolder || host.pickFile) {
      const pickRow = el("div");
      pickRow.className = "pick-row";
      if (host.pickFolder) {
        const pf = btn("选择文件夹…", async () => {
          const picked = await host.pickFolder?.();
          if (!picked) return;
          targetInput.value = picked;
          if (kindSel.value === "url") {
            kindSel.value = "folder";
            syncKindUi();
          }
          if (!labelInput.value.trim()) {
            labelInput.value = defaultResourceLabel(
              picked,
              kindSel.value as ResourceKindType,
            );
          }
        });
        pf.type = "button";
        pickRow.append(pf);
      }
      if (host.pickFile) {
        const pfile = btn("选择文件…", async () => {
          const picked = await host.pickFile?.();
          if (!picked) return;
          targetInput.value = picked;
          if (
            kindSel.value === "folder" ||
            kindSel.value === "repo" ||
            kindSel.value === "url"
          ) {
            kindSel.value = picked.toLowerCase().endsWith(".md")
              ? "note"
              : "file";
            syncKindUi();
          }
          if (!labelInput.value.trim()) {
            labelInput.value = defaultResourceLabel(
              picked,
              kindSel.value as ResourceKindType,
            );
          }
        });
        pfile.type = "button";
        pickRow.append(pfile);
      }
      fields.push(pickRow);
    }
    fields.push(branchInput);

    targetInput.onblur = () => {
      if (!labelInput.value.trim() && targetInput.value.trim()) {
        labelInput.value = defaultResourceLabel(
          targetInput.value,
          kindSel.value as ResourceKindType,
        );
      }
    };

    let autoBranch = "";
    saveSpaceWithConflict(
      w,
      existing ? "重新绑定资料" : "添加项目资料",
      fields,
      () => {
        const kind = kindSel.value as ResourceKindType;
        const target = targetInput.value.trim();
        const label =
          labelInput.value.trim() || defaultResourceLabel(target, kind);
        if (!target) throw Error("请填写路径或链接");
        if (kind === "url" && !isSafeUrl(target)) {
          throw Error("仅支持 http / https / mailto / obsidian 有效链接");
        }
        const recordedBranch =
          kind === "url" ? "" : branchInput.value.trim() || autoBranch;

        if (
          existing?.source === "binding" &&
          existing.bindingIndex !== undefined
        ) {
          if (kind === "folder" || kind === "note") {
            const nextBindings = structuredClone(w.bindings);
            const b = nextBindings[existing.bindingIndex];
            if (b) {
              b.type =
                kind === "note"
                  ? "obsidian-folder"
                  : b.type === "obsidian-folder"
                    ? "path"
                    : b.type;
              b.path = target;
              b.displayName = label;
              b.branch = recordedBranch || undefined;
            }
            return { ...w, bindings: nextBindings };
          }
          const nextBindings = w.bindings.filter(
            (_, idx) => idx !== existing.bindingIndex,
          );
          const migrated = resourceRef(
            kind,
            label,
            target,
            recordedBranch || undefined,
          );
          const nextRc = normalizeRecentContext({
            ...(w.recentContext ?? {}),
            resources: [...(w.recentContext?.resources ?? []), migrated],
            updatedAt: new Date().toISOString(),
            updatedBy: name,
          });
          return { ...w, bindings: nextBindings, recentContext: nextRc };
        }

        const prevResources = [...(w.recentContext?.resources ?? [])];
        const prevKey = existing
          ? normalizeResourceKey(existing.target, existing.kind)
          : null;
        const nextBindings =
          prevKey !== null
            ? w.bindings.filter(
                (b) =>
                  b.type === "orca-workspace" ||
                  !b.path ||
                  normalizeResourceKey(
                    b.path,
                    b.type === "obsidian-folder" ? "note" : "folder",
                  ) !== prevKey,
              )
            : w.bindings;
        const updatedEntry = existing
          ? {
              id: existing.id,
              kind,
              label,
              target,
              ...(recordedBranch ? { branch: recordedBranch } : {}),
            }
          : resourceRef(kind, label, target, recordedBranch || undefined);
        const nextResources = existing
          ? prevResources.map((r) => (r.id === existing.id ? updatedEntry : r))
          : [...prevResources, updatedEntry];
        const nextRc = normalizeRecentContext({
          ...(w.recentContext ?? {}),
          resources: nextResources,
          updatedAt: new Date().toISOString(),
          updatedBy: name,
        });
        return { ...w, bindings: nextBindings, recentContext: nextRc };
      },
      {
        prepare: async () => {
          autoBranch = "";
          const kind = kindSel.value as ResourceKindType;
          const target = targetInput.value.trim();
          if (
            kind !== "url" &&
            !branchInput.value.trim() &&
            target &&
            host.checkResources
          ) {
            const checked = await host
              .checkResources([{ kind, target }])
              .catch(() => []);
            if (checked[0]?.branch) autoBranch = checked[0].branch;
          }
        },
        afterSave: clearResourceCache,
        draftText: () => [labelInput.value, targetInput.value].join("\n"),
        successNotice: existing ? "已更新资料绑定" : "已添加项目资料",
      },
    );
    labelInput.focus();
  }

  async function updateResourceBranch(
    w: Space,
    entry: ProjectResourceEntry,
    newBranch: string,
  ) {
    const latestW =
      data.workspaces.find((x) => x.id === w.id && !x.deletedAt) ?? w;
    if (entry.source === "binding" && entry.bindingIndex !== undefined) {
      const nextBindings = structuredClone(latestW.bindings);
      if (nextBindings[entry.bindingIndex]) {
        nextBindings[entry.bindingIndex].branch = newBranch;
      }
      await store.update(store.baselineOf(latestW), {
        ...latestW,
        bindings: nextBindings,
      });
    } else {
      const nextResources = (latestW.recentContext?.resources ?? []).map((r) =>
        r.id === entry.id ? { ...r, branch: newBranch } : r,
      );
      await store.update(store.baselineOf(latestW), {
        ...latestW,
        recentContext: normalizeRecentContext({
          ...(latestW.recentContext ?? {}),
          resources: nextResources,
        }),
      });
    }
    clearResourceCache();
    await refreshAfterSave();
    notify("已更新记录分支为 " + newBranch);
  }

  async function updateOrcaBindingBranch(
    w: Space,
    workspaceId: string,
    newBranch: string,
  ) {
    const latestW =
      data.workspaces.find((x) => x.id === w.id && !x.deletedAt) ?? w;
    const nextBindings = latestW.bindings.map((b) =>
      b.type === "orca-workspace" && b.workspaceId === workspaceId
        ? { ...b, branch: newBranch }
        : b,
    );
    await store.update(store.baselineOf(latestW), {
      ...latestW,
      bindings: nextBindings,
    });
    await refreshAfterSave();
    notify("已同步记录分支 " + newBranch);
  }

  async function launchResource(w: Space, entry: ProjectResourceEntry) {
    const checkInput = toResourceCheckInput(entry);
    let status: ResourceStatus | undefined;
    if (entry.kind === "url") {
      // Check URL synchronously to preserve user gesture for host.openResource (e.g. orca.shell.openExternal).
      status = isSafeUrl(entry.target)
        ? { exists: true, kind: "url", canOpen: true }
        : {
            exists: false,
            kind: "missing",
            canOpen: false,
            reason: "仅支持 http / https / mailto / obsidian 链接",
          };
      resourceCache.set(resourceCheckKey(checkInput), {
        status,
        checkedAt: Date.now(),
      });
    } else if (host.checkResources) {
      try {
        const [res] = await host.checkResources([checkInput]);
        status = res;
        if (res) {
          resourceCache.set(resourceCheckKey(checkInput), {
            status: res,
            checkedAt: Date.now(),
          });
        }
      } catch {
        status = undefined;
      }
    }
    if (status && !status.exists) {
      const rc = w.recentContext;
      const next = resolveNextStep(w, data.items, data.workspaces);
      const nextLine =
        next.kind === "task"
          ? "下一步：" + next.code + " " + next.text
          : next.kind === "text"
            ? "下一步：" + next.text
            : next.kind === "completed"
              ? "原下一步已完成：" + next.task.title
              : "";
      const summaryLines = [
        rc?.doneSummary ? "已完成：" + rc.doneSummary : "",
        rc?.blockers ? "待确认：" + rc.blockers : "",
        nextLine,
      ].filter(Boolean);
      const nodes: HTMLElement[] = [
        el("p", entry.label + " · " + (status.reason || "路径不存在或已移动")),
        el("small", entry.target),
      ];
      if (summaryLines.length) {
        nodes.push(el("small", "已保存摘要：\n" + summaryLines.join("\n")));
      }
      nodes.push(
        btn("重新绑定路径", () => addOrEditResource(w, entry)),
        btn("复制原路径", () => copyText(entry.target, "已复制路径")),
      );
      choices("资源路径已失效", nodes);
      return;
    }

    const doOpen = async () => {
      if (!host.openResource) {
        await copyText(entry.target, "已复制路径");
        return;
      }
      const res = await host.openResource(checkInput);
      if (res.ok) notify("已打开 " + entry.label);
      else
        showAlert(res.message || "无法打开资源", "复制路径", () =>
          copyText(entry.target, "已复制路径"),
        );
    };

    if (status?.branchChanged && status.branch) {
      const detected = status.branch;
      const failure = el("aside");
      failure.role = "alert";
      const runChoice = async (fn: () => Promise<void>) => {
        failure.textContent = "";
        dialog.inert = true;
        try {
          await fn();
          dialog.close();
        } catch (err) {
          if (err instanceof StoreWriteError && err.reason === "conflict") {
            failure.textContent = "项目已在另一端更新，请刷新后重试";
            await refresh().catch(error);
            return;
          }
          failure.textContent = "操作失败 · " + String(err);
        } finally {
          dialog.inert = false;
        }
      };
      const openNow = btn("直接打开（保持当前分支 " + detected + "）", () =>
        runChoice(() => doOpen()),
      );
      openNow.className = "primary";
      choices("分支已变化 · 不会自动切换", [
        el(
          "p",
          `${entry.label}：记录分支为 ${entry.branch}，当前本机分支为 ${detected}。Quiver 不会自动 checkout 或覆盖代码。`,
        ),
        openNow,
        btn("更新记录分支并打开", () =>
          runChoice(async () => {
            await updateResourceBranch(w, entry, detected);
            await doOpen();
          }),
        ),
        btn("仅更新记录分支", () =>
          runChoice(() => updateResourceBranch(w, entry, detected)),
        ),
        failure,
      ]);
      return;
    }

    await doOpen();
  }

  async function resumeLauncher(w: Space) {
    const latestW =
      data.workspaces.find((x) => x.id === w.id && !x.deletedAt) ?? w;
    const statusMap = await checkProjectResources(latestW, true);
    const rc = latestW.recentContext;
    const next = resolveNextStep(latestW, data.items, data.workspaces);
    const nodes: HTMLElement[] = [];

    const summaryBox = el("div");
    summaryBox.className = "resume-modal-summary";
    if (rc?.doneSummary)
      summaryBox.append(el("p", "已完成：" + rc.doneSummary));
    if (rc?.blockers) summaryBox.append(el("p", "待确认：" + rc.blockers));
    if (next.kind === "task")
      summaryBox.append(el("p", "下一步：" + next.code + " " + next.text));
    else if (next.kind === "text")
      summaryBox.append(el("p", "下一步：" + next.text));
    else if (next.kind === "completed")
      summaryBox.append(el("p", "原下一步已完成：" + next.task.title));
    if (!summaryBox.children.length) {
      summaryBox.append(el("small", "尚未记录上次进展，可先补充一句下一步。"));
    }
    nodes.push(summaryBox);

    const orcaIds = [...new Set(bindingIds(latestW))];
    const localEntries = projectResources(latestW);
    if (orcaIds.length || localEntries.length) {
      nodes.push(el("small", "本机资源检查（可逐项打开，分支变化不自动切换）"));
    }
    for (const id of orcaIds) {
      const b = latestW.bindings.find(
        (x) => x.type === "orca-workspace" && x.workspaceId === id,
      )!;
      const s = ctx?.spaces.find((x) => x.id === id);
      const label = s?.name ?? b.displayName ?? b.path ?? id;
      const drift = Boolean(b.branch && s?.branch && b.branch !== s.branch);
      const stateText = !host.open
        ? "仅在 Orca 打开"
        : !s
          ? "工作区不可用"
          : drift
            ? `分支变化 ${b.branch} → ${s.branch}`
            : ctx?.active === id
              ? "当前工作区"
              : "可用";
      const openBtn = btn(`[Orca] ${label} · ${stateText}`, async () => {
        if (!host.open || !s) return;
        dialog.close();
        await jump(latestW, id);
      });
      openBtn.disabled = !host.open || !s || Boolean(latestW.archivedAt);
      nodes.push(openBtn);
    }
    for (const entry of localEntries) {
      const st = statusMap.get(entry.id) ?? getCachedResourceStatus(entry);
      const missing = st ? !st.exists : false;
      const drift = Boolean(st?.branchChanged && st.branch);
      const badge = missing
        ? "已失效 · 点击重绑"
        : drift
          ? `分支变化 ${entry.branch} → ${st!.branch}`
          : st?.branch
            ? `可用 · ${st.branch}`
            : st?.exists
              ? "可用"
              : "点击打开";
      const rowBtn = btn(
        `[${resourceKindLabels[entry.kind]}] ${entry.label} · ${badge}`,
        () => {
          dialog.close();
          if (missing) addOrEditResource(latestW, entry);
          else void launchResource(latestW, entry);
        },
      );
      if (missing) rowBtn.className = "resource-missing-btn";
      nodes.push(rowBtn);
    }
    if (!orcaIds.length && !localEntries.length) {
      nodes.push(el("small", "该项目尚未关联 Orca 工作区或本地资料。"));
    }

    nodes.push(
      btn("更新进展", () => editContext(latestW)),
      btn("添加资料", () => addOrEditResource(latestW)),
    );
    choices("继续工作 · " + latestW.name, nodes);
  }

  function buildResumeCard(w: Space, compact: boolean): HTMLElement {
    const rc = w.recentContext;
    const card = el("section");
    card.className = "resume-card" + (compact ? " compact" : "");
    card.dataset.project = w.id;

    const head = el("div");
    head.className = "resume-head";
    if (compact) {
      const titleBtn = btn(w.name, () => showProject(w));
      titleBtn.className = "resume-title";
      titleBtn.title = "查看项目 " + w.name;
      head.append(titleBtn);
    } else {
      head.append(el("strong", "继续上次工作"));
    }
    if (w.paused) {
      const pTag = el("em", "已暂停");
      pTag.className = "paused-tag";
      head.append(pTag);
    }
    const stampText = formatContextDate(rc?.updatedAt);
    if (stampText) {
      const stamp = el("small", "上次更新 " + stampText);
      if (rc?.updatedBy) stamp.title = "更新端：" + rc.updatedBy;
      head.append(stamp);
    }
    card.append(head);

    const body = el("dl");
    body.className = "resume-fields";
    const addField = (
      label: string,
      content: HTMLElement | string,
      cls = "",
    ) => {
      const dt = el("dt", label);
      const dd = el("dd");
      if (cls) dd.className = cls;
      if (typeof content === "string") {
        dd.textContent = content;
        dd.title = content;
      } else {
        dd.append(content);
      }
      body.append(dt, dd);
    };

    if (rc?.doneSummary.trim()) addField("已完成", rc.doneSummary.trim());
    if (rc?.blockers.trim())
      addField("待确认", rc.blockers.trim(), "resume-blocker");

    const next = resolveNextStep(w, data.items, data.workspaces);
    if (next.kind === "task") {
      const wrap = el("div");
      wrap.className = "resume-next-row";
      const taskBtn = btn(next.code + " " + next.text, () => edit(next.task));
      taskBtn.className = "resume-next-task";
      taskBtn.title = next.text;
      wrap.append(taskBtn);
      addField("下一步", wrap);
    } else if (next.kind === "completed") {
      const wrap = el("div");
      wrap.className = "resume-next-row";
      wrap.append(
        el("span", "已完成 " + next.code + " " + next.task.title),
        btn("选择下一项", () => pickNextStep(w, next.task)),
      );
      addField("下一步", wrap, "resume-next-done");
    } else if (next.kind === "stale") {
      const wrap = el("div");
      wrap.className = "resume-next-row";
      wrap.append(
        el("span", next.fallbackText || "原下一步任务已移走"),
        btn("选择下一项", () => pickNextStep(w)),
      );
      addField("下一步", wrap, "resume-next-done");
    } else if (next.kind === "text") {
      addField("下一步", next.text);
    }

    if (body.children.length) card.append(body);

    const localEntries = projectResources(w);
    const orcaIds = [...new Set(bindingIds(w))];
    if (compact && (orcaIds.length || localEntries.length)) {
      const chips = el("div");
      chips.className = "resume-chips";
      let shown = 0;
      for (const id of orcaIds) {
        if (shown >= 2) break;
        const b = w.bindings.find(
          (x) => x.type === "orca-workspace" && x.workspaceId === id,
        )!;
        const s = ctx?.spaces.find((x) => x.id === id);
        const label = s?.name ?? b.displayName ?? "Orca 工作区";
        const drift = Boolean(b.branch && s?.branch && b.branch !== s.branch);
        const chip = btn((drift ? "⚠ " : "") + label, () =>
          host.open && s ? jump(w, id) : showProject(w),
        );
        chip.className = "resource-chip" + (drift ? " warn" : "");
        chip.title = drift ? `分支变化：${b.branch} → ${s!.branch}` : label;
        chips.append(chip);
        shown++;
      }
      for (const entry of localEntries) {
        if (shown >= 4) break;
        const st = getCachedResourceStatus(entry);
        const missing = st ? !st.exists : false;
        const drift = Boolean(st?.branchChanged);
        const chip = btn(
          (missing ? "× " : drift ? "⚠ " : "") + entry.label,
          () => launchResource(w, entry),
        );
        chip.className =
          "resource-chip" + (missing ? " missing" : drift ? " warn" : "");
        chip.title = missing
          ? `${entry.target}（路径已失效，点击重绑）`
          : drift
            ? `${entry.target}（分支变化：${entry.branch} → ${st?.branch}）`
            : entry.target;
        chips.append(chip);
        shown++;
      }
      if (chips.children.length) card.append(chips);
    }

    const actions = el("div");
    actions.className = "resume-actions";
    const go = btn("继续工作", () => resumeLauncher(w));
    go.className = "resume-go";
    actions.append(
      go,
      btn("更新进展", () => editContext(w)),
      btn("离开一句", () => quickLeave(w)),
    );
    card.append(actions);
    scheduleResourceCheck(w);
    return card;
  }

  function promptNextStepIfCompleted(taskId: string, task: Task) {
    const targetProject = data?.workspaces.find(
      (w) =>
        !w.deletedAt &&
        !w.archivedAt &&
        w.recentContext?.nextStepTaskId === taskId,
    );
    if (!targetProject) return false;
    notify(
      "已完成「" + targetProject.name + "」的下一步",
      async () => {
        pickNextStep(targetProject, task);
      },
      "选择下一项",
    );
    return true;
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
    openDialog();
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
    openDialog();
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
      const resourceCount = projectResources(w).length;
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
        resourceCount +
        " 条资料" +
        (hasRecentContext(w) ? "（含最近工作进展）" : "") +
        "。冲突 " +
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
    const same = projects().filter(
      (x) => !!x.pinned === !!w.pinned && !!x.paused === !!w.paused,
    );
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
    if (w.paused) {
      const pt = el("em", "已暂停");
      pt.className = "paused-tag";
      head.append(pt);
    }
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
    if (hasRecentContext(w)) {
      detail.append(buildResumeCard(w, false));
    } else if (!w.archivedAt) {
      const emptyResume = el("div");
      emptyResume.className = "resume-empty";
      emptyResume.append(
        btn("记录上次进展", () => editContext(w)),
        btn("离开一句", () => quickLeave(w)),
      );
      detail.append(emptyResume);
    }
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
      const branchDrift = Boolean(
        b.branch && s?.branch && b.branch !== s.branch,
      );
      const row = el("div"),
        link = btn("", () => jump(w, id));
      row.className = "binding";
      const text = el("span", label);
      text.title = label;
      link.append(text);
      const sub = branchDrift
        ? `分支变化：${b.branch} → ${s!.branch}`
        : s?.branch || b.branch || s?.path;
      if (sub) {
        const subEl = el("small", sub);
        if (branchDrift) subEl.className = "branch-drift";
        link.append(subEl);
      }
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
      if (branchDrift && s?.branch && !w.archivedAt) {
        row.append(
          btn("同步分支", () => updateOrcaBindingBranch(w, id, s.branch!)),
        );
      }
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
    const localResources = projectResources(w);
    const resHead = el("div");
    resHead.className = "detail-head resource-head";
    resHead.append(el("strong", "项目资料 · " + localResources.length));
    if (!w.archivedAt)
      resHead.append(btn("＋ 添加资料", () => addOrEditResource(w)));
    detail.append(resHead);
    if (!localResources.length) {
      detail.append(
        el("small", "可关联本机目录、仓库、笔记或链接，便于继续工作"),
      );
    } else {
      scheduleResourceCheck(w);
      for (const ref of localResources) {
        const st = getCachedResourceStatus(ref);
        const missing = st ? !st.exists : false;
        const drift = Boolean(st?.branchChanged && st.branch);
        const rRow = el("div");
        rRow.className =
          "resource-row" + (missing ? " missing" : drift ? " warn" : "");
        const mainBtn = btn("", () => launchResource(w, ref));
        mainBtn.className = "resource-main";
        const rTitle = el(
          "span",
          `[${resourceKindLabels[ref.kind]}] ${ref.label}`,
        );
        rTitle.title = ref.label + "\n" + ref.target;
        const statusDesc = missing
          ? "路径失效 · 点击重绑"
          : drift
            ? `分支变化：${ref.branch} → ${st!.branch}`
            : st?.branch
              ? `${st.branch} · ${ref.target}`
              : ref.target;
        const rSub = el("small", statusDesc);
        rSub.title = ref.target;
        if (drift) rSub.className = "branch-drift";
        mainBtn.append(rTitle, rSub);
        rRow.append(mainBtn);
        if (!w.archivedAt) {
          rRow.append(
            btn(missing ? "重绑" : "编辑", () => addOrEditResource(w, ref)),
            btn("复制", () => copyText(ref.target, "已复制路径")),
            btn("移除", () =>
              ask(
                "移除资料入口？",
                ref.label + " · 仅移除 Quiver 中的引用，不会删除本地文件。",
                "移除",
                async () => {
                  if (
                    ref.source === "binding" &&
                    ref.bindingIndex !== undefined
                  ) {
                    const nextBindings = w.bindings.filter(
                      (_, idx) => idx !== ref.bindingIndex,
                    );
                    await patchProject(
                      w,
                      { bindings: nextBindings },
                      "已移除资料",
                    );
                    clearResourceCache();
                  } else {
                    const nextResources = (
                      w.recentContext?.resources ?? []
                    ).filter((r) => r.id !== ref.id);
                    const removedKey = normalizeResourceKey(
                      ref.target,
                      ref.kind,
                    );
                    const nextBindings = w.bindings.filter(
                      (b) =>
                        b.type === "orca-workspace" ||
                        !b.path ||
                        normalizeResourceKey(
                          b.path,
                          b.type === "obsidian-folder" ? "note" : "folder",
                        ) !== removedKey,
                    );
                    await patchProject(
                      w,
                      {
                        bindings: nextBindings,
                        recentContext: normalizeRecentContext({
                          ...(w.recentContext ?? {}),
                          resources: nextResources,
                        }),
                      },
                      "已移除资料",
                    );
                    clearResourceCache();
                  }
                },
              ),
            ),
          );
        }
        detail.append(rRow);
      }
    }
    if (host.scanObsidianSource) {
      const boundSources = obsidianSources().filter(
        (s) => s.workspaceId === w.id,
      );
      const obsHead = el("div");
      obsHead.className = "detail-head resource-head";
      obsHead.append(el("strong", "Obsidian 索引目录 · " + boundSources.length));
      if (!w.archivedAt) {
        obsHead.append(
          btn("＋ 关联目录", () => editObsidianSource(undefined, w.id)),
        );
      }
      detail.append(obsHead);
      if (!boundSources.length) {
        detail.append(
          el("small", "可选择本项目对应的 Obsidian 目录进行只读索引与原文跳转"),
        );
      } else {
        for (const src of boundSources) {
          const sRow = el("div");
          sRow.className = "resource-row" + (src.enabled ? "" : " missing");
          const mainBtn = btn("", () => {
            if (!src.enabled) {
              notify("该索引目录已停用，可在编辑或管理中启用");
              return;
            }
            void openObsidianScan(src);
          });
          mainBtn.className = "resource-main";
          const sTitle = el("span", `[Obsidian] ${src.label}`);
          sTitle.title = src.label + "\n" + src.folderPath;
          const descParts = [src.folderPath];
          if (src.excludeDirs.length)
            descParts.push("排除：" + src.excludeDirs.join(", "));
          if (!src.enabled) descParts.push("已停用");
          const sSub = el("small", descParts.join(" · "));
          sSub.title = descParts.join(" · ");
          mainBtn.append(sTitle, sSub);
          sRow.append(mainBtn);
          if (!w.archivedAt) {
            sRow.append(
              btn("扫描", () => {
                if (!src.enabled) {
                  notify("该索引目录已停用");
                  return;
                }
                void openObsidianScan(src);
              }),
              btn("编辑", () => editObsidianSource(src, w.id)),
              btn("移除", () => removeObsidianSource(src)),
            );
          }
          detail.append(sRow);
        }
      }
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
      actions.append(
        btn(w.paused ? "恢复活跃" : "暂停", () =>
          patchProject(
            w,
            { paused: !w.paused },
            w.paused ? "已恢复活跃" : "已暂停项目",
          ),
        ),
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
    if (!selecting && !trash && !dayFilter && view !== "ddl")
      controls.append(btn("专注", openFocus));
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
  function notify(
    message: string,
    undo?: () => Promise<void>,
    actionLabel = "撤销",
  ) {
    notice.replaceChildren(message);
    notice.hidden = false;
    clearTimeout(timeout);
    if (undo)
      notice.append(
        btn(actionLabel, async () => {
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
      openDialog();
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

  async function copyText(text: string, label = "已复制草稿") {
    try {
      await navigator.clipboard.writeText(text);
      notify(label);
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
        notify(label);
      } catch {
        notify("复制失败，请手动选中内容");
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
    if (field === "recurrence") {
      const rule = value as NonNullable<Task["recurrence"]>;
      return [
        repeatLabel(rule),
        rule.anchor,
        rule.anchorReminder,
        rule.restore && JSON.stringify(rule.restore),
      ]
        .filter(Boolean)
        .join(" · ");
    }
    if (field === "occurrences" && Array.isArray(value))
      return value.length + " 次";
    if (field === "remindAt")
      return localInput(String(value)).replace("T", " ");
    if (field === "reminder") {
      const state = value as NonNullable<Task["reminder"]>;
      return state.delivery
        ? { sending: "发送中", sent: "已提交", failed: "发送失败" }[
            state.delivery.state
          ]
        : state.snoozedUntil
          ? "延后至 " + localInput(state.snoozedUntil)
          : "待提醒";
    }
    if (field === "estimatedMinutes" || field === "actualMinutes")
      return value + " 分钟";
    if (field === "focusSessions" && Array.isArray(value))
      return value.length + " 轮";
    if (field === "energyLevel")
      return { low: "低", medium: "中", high: "高" }[
        value as Task["energyLevel"]
      ];
    if (field === "blocked") return value ? "等待依赖" : "可开始";
    if (field === "cooldownFriendly") return value ? "是" : "否";
    if (field === "links" && Array.isArray(value)) {
      if (!value.length) return "（无）";
      return value
        .map((l: Record<string, unknown>) =>
          l.type === "obsidian-note" && l.relativePath
            ? `Obsidian ${l.relativePath}:${l.line ?? ""}`
            : String(l.type ?? "链接"),
        )
        .join("、");
    }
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
          f.classList.contains("plan-hint") ||
          f instanceof HTMLLabelElement ||
          f instanceof HTMLFieldSetElement ||
          f instanceof HTMLDetailsElement ||
          f instanceof HTMLButtonElement ||
          f instanceof HTMLDivElement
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
    openDialog();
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
    const planning = taskPlanning(i, data.meta.preferences.reminders);
    extra.append(el("summary", "提醒、重复、估时与备注"), ...planning.fields);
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
      return planning.apply(source, {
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
      });
    };

    const draftText = () => {
      let d: Task;
      try {
        d = buildDraft();
      } catch {
        return [title.value, due.value(), tags.value, notes.value]
          .filter(Boolean)
          .join("\n");
      }
      return [
        "标题: " + title.value,
        d.dueAt ? "截止: " + d.dueAt : "",
        "优先级: " + priorities[d.priority],
        d.remindAt ? "提醒 " + localInput(d.remindAt) : "",
        d.recurrence ? repeatLabel(d.recurrence) : "",
        d.estimatedMinutes
          ? d.estimatedMinutes + " 分钟 / " + d.energyLevel
          : "",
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
      planning.reset(latest);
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
      const shortCode = nextShortCode(
        data.items,
        data.workspaces,
        d.workspaceId,
      );
      await store.create({
        ...fresh,
        shortCode,
        priority: d.priority,
        notes: d.notes,
        dueAt: d.dueAt,
        tags: d.tags,
        cooldownFriendly: d.cooldownFriendly,
        estimatedMinutes: d.estimatedMinutes,
        energyLevel: d.energyLevel,
        requiredHost: d.requiredHost,
        blocked: d.blocked,
        remindAt: d.remindAt,
        ...(d.recurrence && d.dueAt
          ? {
              recurrence: {
                unit: d.recurrence.unit,
                interval: d.recurrence.interval,
                nextIndex: 1,
                anchor: d.dueAt,
                anchorReminder: d.remindAt,
              },
            }
          : {}),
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

    const codeBar = !creating
      ? (() => {
          const code = displayShortCode(i, data.workspaces);
          const wrap = el("div");
          wrap.className = "code-bar";
          const b = btn("编号 " + code + " · 复制", () =>
            copyText(code, "已复制 " + code),
          );
          b.type = "button";
          wrap.append(b);
          return wrap;
        })()
      : null;

    const noteLink = !creating ? getObsidianNoteLink(i) : null;
    const noteCard = noteLink
      ? (() => {
          const box = el("div");
          box.className = "obsidian-link-box";
          const loc = formatNoteLocation(noteLink);
          box.append(el("strong", "关联 Obsidian 原文 · " + loc));
          if (noteLink.heading) {
            box.append(el("small", "章节：" + noteLink.heading));
          }
          box.append(el("small", noteLink.rawLine));
          const act = el("div");
          act.className = "obsidian-link-actions";
          const openObs = btn("在 Obsidian 打开", () => {
            dialog.close();
            void verifyAndOpenTaskNote(i, "obsidian");
          });
          openObs.type = "button";
          const openFile = btn("默认应用打开", () => {
            dialog.close();
            void verifyAndOpenTaskNote(i, "file");
          });
          openFile.type = "button";
          const checkBtn = btn("核验定位", () => {
            dialog.close();
            void verifyAndOpenTaskNote(i, "verify-only");
          });
          checkBtn.type = "button";
          const copyLoc = btn("复制位置", () =>
            copyText(loc, "已复制 " + loc),
          );
          copyLoc.type = "button";
          act.append(openObs, openFile, checkBtn, copyLoc);
          box.append(act);
          return box;
        })()
      : null;

    modal(
      creating ? "添加任务" : "编辑任务",
      [
        ...(codeBar ? [codeBar] : []),
        ...(noteCard ? [noteCard] : []),
        title,
        due.group,
        pair,
        planning.scopeLabel,
        extra,
      ],
      async () => {
        const task = buildDraft();
        if (creating) {
          const shortCode = nextShortCode(
            data.items,
            data.workspaces,
            task.workspaceId,
          );
          await store.create({ ...task, shortCode, lastModifiedBy: name });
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

  async function advance(i: Task, result: "done" | "skipped") {
    const { record } = await store.update(
      store.baselineOf(i),
      advanceOccurrence(i, result),
    );
    await refreshAfterSave();
    notify(
      (result === "done" ? "本次已完成" : "已跳过本次") +
        " · 下次 " +
        localDay(record.dueAt!),
      async () => {
        await store.update(store.baselineOf(record), i);
        await refreshAfterSave();
      },
    );
  }

  function later(i: Task) {
    const failure = el("aside");
    const ahead = Date.parse(reminderTime(i)!) > Date.now();
    const options = [10, 30, 60].map((minutes) =>
      btn(
        ahead ? "延后 " + minutes + " 分钟" : minutes + " 分钟后提醒",
        async () => {
          for (const b of options) b.disabled = true;
          try {
            await store.update(store.baselineOf(i), snooze(i, minutes));
            dialog.close();
            notify("已延后 " + minutes + " 分钟");
            await refreshAfterSave();
          } catch (e) {
            failure.textContent = String(e);
            for (const b of options) b.disabled = false;
          }
        },
      ),
    );
    choices("稍后提醒", [el("small", i.title), ...options, failure]);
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
              [
                displayShortCode(t, data.workspaces),
                t.shortCode ?? "",
                t.title,
                t.notes,
                ...t.tags,
                "收集箱",
              ]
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
        const becomingDone = check.checked;
        let savedRecord: Task = i;
        try {
          if (becomingDone && i.recurrence) {
            await advance(i, "done");
            return;
          }
          const saved = await store.update(base, {
            ...i,
            status: becomingDone ? "done" : i.workspaceId ? "todo" : "inbox",
            completedAt: becomingDone ? new Date().toISOString() : null,
          });
          savedRecord = saved.record;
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
        if (becomingDone) {
          promptNextStepIfCompleted(i.id, savedRecord);
        }
      };
    title.className = "task";
    const taskCode = displayShortCode(i, data.workspaces);
    title.title =
      (i.shortCode ? "[" + i.shortCode + "] " : "") +
      (i.notes.trim() ? i.title + "\n" + i.notes : i.title);
    title.append(el("span", i.title));
    if (i.notes.trim()) {
      const note = icon("note");
      note.removeAttribute("aria-hidden");
      note.setAttribute("aria-label", "有备注");
      title.append(note);
    }
    box.append(title);
    const meta = el("small");
    if (i.shortCode) {
      const codeEl = el("span", i.shortCode);
      codeEl.className = "task-code";
      codeEl.title = "短编号 " + taskCode;
      meta.append(codeEl);
    }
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
    if (i.estimatedMinutes)
      meta.append(el("span", i.estimatedMinutes + " 分钟"));
    if (i.actualMinutes)
      meta.append(el("span", "已专注 " + i.actualMinutes + " 分"));
    if (i.blocked) meta.append(el("span", "等待依赖"));
    if (meta.children.length) box.append(meta);
    const noteLink = getObsidianNoteLink(i);
    if (
      (((i.recurrence || i.remindAt) && i.status !== "done") || noteLink) &&
      !selecting
    ) {
      const plan = el("small");
      plan.className = "plan-actions";
      if (i.recurrence && i.status !== "done") {
        const skip = btn(repeatLabel(i.recurrence) + " · 跳过本次", () =>
          ask("跳过本次", i.title + " 将进入下一个周期。", "跳过本次", () =>
            advance(i, "skipped"),
          ),
        );
        plan.append(skip);
      }
      if (i.remindAt && i.status !== "done") {
        const alarm = btn(reminderLabel(i), () => later(i));
        alarm.title = "稍后提醒";
        alarm.setAttribute("aria-label", "稍后提醒 " + i.title);
        plan.append(alarm);
      }
      if (noteLink) {
        const noteBtn = btn(formatNoteBadge(noteLink), () =>
          verifyAndOpenTaskNote(i, "obsidian"),
        );
        noteBtn.title = [
          formatNoteLocation(noteLink),
          noteLink.heading ? "章节：" + noteLink.heading : "",
          "点击核验并打开原文（只读）",
        ]
          .filter(Boolean)
          .join("\n");
        noteBtn.setAttribute("aria-label", "打开关联笔记 " + i.title);
        plan.append(noteBtn);
      }
      if (plan.children.length) box.append(plan);
    }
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
        displayShortCode(i, data.workspaces),
        i.shortCode ?? "",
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
      if (w?.paused) {
        const pt = el("em", "已暂停");
        pt.className = "paused-tag";
        holder.append(pt);
      }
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
      const scoped = spaces.filter(inDomain);
      if (!q && !filter) {
        const activeProj = active
          ? scoped.find((w) => w.id === active && hasRecentContext(w))
          : undefined;
        const recentProj =
          activeProj ??
          scoped
            .filter((w) => !w.paused && hasRecentContext(w))
            .sort(
              (a, b) =>
                Date.parse(b.recentContext?.updatedAt ?? b.updatedAt) -
                Date.parse(a.recentContext?.updatedAt ?? a.updatedAt),
            )[0];
        if (recentProj) {
          list.append(buildResumeCard(recentProj, true));
        }
      }
      const empty: Space[] = [];
      for (const w of scoped) {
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
    if (queuedCommand && data) {
      const nextAction = queuedCommand;
      queuedCommand = null;
      runHostCommand(nextAction);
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

  function openFocus() {
    choices("手动专注", [
      focusPicker(data, name, filter, (id) => {
        dialog.close();
        openCalendarTask(id);
      }),
    ]);
  }

  function reminderList() {
    const activeProjects = new Set(projects().map((w) => w.id));
    const tasks = data.items.filter(
      (t) =>
        t.remindAt &&
        !t.deletedAt &&
        !["done", "archived"].includes(t.status) &&
        (!t.workspaceId || activeProjects.has(t.workspaceId)),
    );
    tasks.sort(
      (a, b) => Date.parse(reminderTime(a)!) - Date.parse(reminderTime(b)!),
    );
    const rows = tasks.map((t) => {
      const button = btn("", () => {
        dialog.close();
        openCalendarTask(t.id);
      });
      button.className = "reminder-row";
      button.append(el("span", t.title), el("small", reminderLabel(t)));
      return button;
    });
    choices("任务提醒", rows.length ? rows : [el("p", "暂无提醒")]);
  }

  async function openReminders() {
    if (!host.reminderDevice) throw Error("当前宿主不支持提醒");
    const device = await host.reminderDevice();
    const prefs = data.meta.preferences.reminders;
    const settings = reminderSettings(prefs, device);
    modal("提醒与免打扰", settings.fields, async () => {
      const value = settings.value();
      await store.updateMeta((m) => {
        if (JSON.stringify(m.preferences.reminders) !== JSON.stringify(prefs))
          throw Error("提醒设置已在另一端更改，请刷新后重试");
        return { ...m, preferences: { ...m.preferences, reminders: value } };
      });
      notify(value.receiver ? "已保存提醒设置" : "已关闭通知");
    });
  }

  function obsidianSources(): ObsidianSourceConfig[] {
    return data?.meta.preferences.obsidianSources ?? [];
  }

  async function saveObsidianSources(
    prev: ObsidianSourceConfig[],
    next: ObsidianSourceConfig[],
  ) {
    await store.updateMeta((m) => {
      const cur = m.preferences.obsidianSources ?? [];
      if (JSON.stringify(cur) !== JSON.stringify(prev)) {
        throw Error("Obsidian 索引配置已在另一端更新，请刷新后重试");
      }
      return {
        ...m,
        preferences: {
          ...m.preferences,
          obsidianSources: next,
        },
      };
    });
  }

  function removeObsidianSource(source: ObsidianSourceConfig) {
    ask(
      "移除 Obsidian 索引目录？",
      `${source.label}（${source.folderPath}）· 仅移除 Quiver 的只读索引配置，不会删除本地笔记或已导入任务。`,
      "移除",
      async () => {
        const prev = obsidianSources();
        const next = prev.filter((s) => s.id !== source.id);
        await saveObsidianSources(prev, next);
        await refreshAfterSave();
        notify("已移除索引目录");
      },
    );
  }

  function editObsidianSource(
    existing?: ObsidianSourceConfig,
    defaultWorkspaceId?: string | null,
  ) {
    const form = buildSourceFormFields({
      existing,
      defaultWorkspaceId,
      projects: projects(),
      domainName,
      pickFolder: host.pickFolder,
    });
    modal(
      existing ? "编辑 Obsidian 索引目录" : "添加 Obsidian 索引目录",
      form.fields,
      async () => {
        const val = form.readValue();
        const prev = obsidianSources();
        const next = existing
          ? prev.map((s) =>
              s.id === existing.id
                ? {
                    ...s,
                    label: val.label,
                    folderPath: val.folderPath,
                    workspaceId: val.workspaceId,
                    excludeDirs: val.excludeDirs,
                    vaultName: val.vaultName,
                  }
                : s,
            )
          : [
              ...prev,
              obsidianSource(val.label, val.folderPath, {
                workspaceId: val.workspaceId,
                excludeDirs: val.excludeDirs,
                vaultName: val.vaultName,
                enabled: true,
              }),
            ];
        await saveObsidianSources(prev, next);
        notify(existing ? "已更新 Obsidian 索引目录" : "已添加 Obsidian 索引目录");
      },
    );
    form.labelInput.focus();
  }

  function openObsidianManager() {
    if (!host.scanObsidianSource) {
      notify("当前宿主不支持 Obsidian 索引");
      return;
    }
    const sources = obsidianSources();
    const nodes: HTMLElement[] = [
      el(
        "small",
        "只读索引选定目录的 Markdown 任务行，绝不写入 ID 或改动原笔记。",
      ),
    ];
    if (!sources.length) {
      nodes.push(el("p", "尚未添加 Obsidian 目录"));
    }
    for (const src of sources) {
      const card = el("div");
      card.className = "obsidian-source-row" + (src.enabled ? "" : " disabled");
      const head = el("div");
      head.className = "obsidian-source-head";
      const title = el("strong", src.label);
      title.title = src.label;
      const proj = src.workspaceId
        ? data.workspaces.find((w) => w.id === src.workspaceId && !w.deletedAt)
            ?.name
        : "收集箱";
      head.append(title, el("small", proj || "收集箱"));
      if (!src.enabled) {
        const off = el("em", "已停用");
        off.className = "paused-tag";
        head.append(off);
      }
      const pathLine = el("small", src.folderPath);
      const exLine = src.excludeDirs.length
        ? el("small", "排除私密目录：" + src.excludeDirs.join(", "))
        : null;
      const acts = el("div");
      acts.className = "obsidian-link-actions";
      const scanBtn = btn("只读扫描", () => void openObsidianScan(src));
      scanBtn.className = "primary";
      scanBtn.disabled = !src.enabled;
      const editBtn = btn("编辑", () => editObsidianSource(src));
      const toggleBtn = btn(src.enabled ? "停用" : "启用", async () => {
        const prev = obsidianSources();
        const next = prev.map((s) =>
          s.id === src.id ? { ...s, enabled: !s.enabled } : s,
        );
        await saveObsidianSources(prev, next);
        await refreshAfterSave();
        openObsidianManager();
      });
      const delBtn = btn("移除", () => removeObsidianSource(src));
      acts.append(scanBtn, editBtn, toggleBtn, delBtn);
      card.append(head, pathLine, ...(exLine ? [exLine] : []), acts);
      nodes.push(card);
    }
    const addBtn = btn("＋ 添加 Obsidian 目录", () => editObsidianSource());
    addBtn.className = "primary";
    nodes.push(addBtn);
    choices("Obsidian 笔记索引（只读）", nodes);
  }

  async function openVerifiedNote(
    source: Pick<ObsidianSourceConfig, "folderPath" | "excludeDirs">,
    relativePath: string,
    mode: "obsidian" | "file",
    vaultName?: string,
    vaultRelPath?: string,
    line?: number,
  ) {
    if (!host.openObsidianNote) {
      await copyText(relativePath + (line ? ":" + line : ""), "已复制笔记位置");
      return;
    }
    const res = await host.openObsidianNote({
      folderPath: source.folderPath,
      relativePath,
      excludeDirs: source.excludeDirs,
      mode,
      ...(vaultName ? { vaultName } : {}),
      ...(vaultRelPath ? { vaultRelPath } : {}),
    });
    if (res.ok) {
      notify(
        "已打开原文 · " + relativePath + (line ? ":" + line : ""),
      );
      return;
    }
    if (mode === "obsidian") {
      showAlert(
        res.message || "无法通过 Obsidian 打开",
        "用系统默认应用打开",
        () =>
          void openVerifiedNote(
            source,
            relativePath,
            "file",
            vaultName,
            vaultRelPath,
            line,
          ),
      );
      return;
    }
    showAlert(res.message || "打开原文失败", "复制位置", () =>
      copyText(relativePath + (line ? ":" + line : ""), "已复制笔记位置"),
    );
  }

  async function openObsidianScan(source: ObsidianSourceConfig) {
    if (!host.scanObsidianSource) return notify("当前宿主不支持 Obsidian 索引");
    choices("正在只读扫描 · " + source.label, [
      el("p", "正在扫描 " + source.folderPath + " …"),
    ]);
    const result = await host.scanObsidianSource(source);
    if (result.error) {
      choices("扫描失败 · " + source.label, [
        el("p", result.error),
        el("small", source.folderPath),
        btn("编辑索引目录", () => editObsidianSource(source)),
      ]);
      return;
    }
    const panel = buildScanPreviewPanel({
      source,
      result,
      items: data.items,
      projects: projects(),
      domainName,
      displayCode: (t) => displayShortCode(t, data.workspaces),
      onImport: async (selectedTasks: ObsidianIndexedTask[], destWsId) => {
        let imported = 0;
        const createdSoFar = [...data.items];
        for (const t of selectedTasks) {
          const fresh = capture(t.title, destWsId);
          const shortCode = nextShortCode(
            createdSoFar,
            data.workspaces,
            destWsId,
          );
          const link = toObsidianNoteLink(source, t);
          const nextTask: Task = {
            ...fresh,
            shortCode,
            status:
              t.status === "done" || t.status === "archived"
                ? t.status
                : destWsId
                  ? t.status === "in_progress"
                    ? "in_progress"
                    : "todo"
                  : "inbox",
            completedAt: t.status === "done" ? new Date().toISOString() : null,
            dueAt: t.dueAt,
            tags: t.tags,
            links: [link],
            lastModifiedBy: name,
          };
          const saved = await store.create(nextTask);
          createdSoFar.push(saved.record);
          imported++;
        }
        dialog.close();
        await refreshAfterSave();
        notify(`已只读导入 ${imported} 条笔记任务`);
      },
      onOpenNote: async (t) => {
        await openVerifiedNote(
          source,
          t.relativePath,
          "obsidian",
          t.vaultName ?? result.vaultName,
          t.vaultRelPath,
          t.line,
        );
      },
      onEditExisting: (existingTask) => {
        dialog.close();
        edit(existingTask);
      },
    });
    choices("Obsidian 只读索引 · " + source.label, [panel]);
  }

  async function rebindTaskNote(
    task: Task,
    nextLink: ObsidianNoteLinkData | null,
    noticeText: string,
  ) {
    const latest =
      data.items.find((x) => x.id === task.id && !x.deletedAt) ?? task;
    await store.update(
      store.baselineOf(latest),
      withObsidianNoteLink(latest, nextLink),
    );
    await refreshAfterSave();
    notify(noticeText);
  }

  async function verifyAndOpenTaskNote(
    task: Task,
    mode: "obsidian" | "file" | "verify-only",
  ) {
    const link = getObsidianNoteLink(task);
    if (!link) return;
    if (!host.verifyObsidianNote) {
      await copyText(formatNoteLocation(link), "已复制笔记位置");
      return;
    }
    const source = obsidianSources().find((s) => s.id === link.sourceId);
    if (!source || !source.enabled) {
      choices("Obsidian 索引目录未启用", [
        el(
          "p",
          !source
            ? "该任务关联的 Obsidian 索引目录已被移除，已暂停访问（Quiver 任务已保留）。"
            : "该任务关联的 Obsidian 索引目录已停用，已暂停访问。",
        ),
        el("small", `${formatNoteLocation(link)}\n${link.rawLine}`),
        btn("管理索引目录", () => openObsidianManager()),
        btn("复制原位置", () =>
          copyText(formatNoteLocation(link), "已复制位置"),
        ),
        btn("移除笔记引用", async () => {
          await rebindTaskNote(task, null, "已移除笔记引用（任务已保留）");
          dialog.close();
        }),
      ]);
      return;
    }

    const res = await host.verifyObsidianNote(source, link);
    const openMode = mode === "file" ? "file" : "obsidian";

    if (res.status === "exact") {
      if (mode === "verify-only") {
        const nodes: HTMLElement[] = [
          el(
            "p",
            res.fileChanged
              ? "原笔记内容有改动，但对应任务行仍精确匹配。"
              : "原笔记内容哈希与任务行均精确匹配。",
          ),
          el(
            "small",
            `${res.currentPath}:${res.currentLine}${res.currentHeading ? " · " + res.currentHeading : ""}`,
          ),
        ];
        const b1 = btn("在 Obsidian 打开", async () => {
          dialog.close();
          await openVerifiedNote(
            source,
            res.currentPath ?? link.relativePath,
            "obsidian",
            res.vaultName ?? link.vaultName,
            res.vaultRelPath ?? link.vaultRelPath,
            res.currentLine ?? link.line,
          );
        });
        b1.className = "primary";
        nodes.push(
          b1,
          btn("默认应用打开", async () => {
            dialog.close();
            await openVerifiedNote(
              source,
              res.currentPath ?? link.relativePath,
              "file",
              res.vaultName ?? link.vaultName,
              res.vaultRelPath ?? link.vaultRelPath,
              res.currentLine ?? link.line,
            );
          }),
        );
        if (res.fileChanged) {
          nodes.push(
            btn("更新已存文件哈希", async () => {
              await rebindTaskNote(
                task,
                linkFromVerifyHit(link, source, res),
                "已同步最新笔记哈希",
              );
              dialog.close();
            }),
          );
        }
        choices("定位核验通过", nodes);
        return;
      }
      await openVerifiedNote(
        source,
        res.currentPath ?? link.relativePath,
        openMode,
        res.vaultName ?? link.vaultName,
        res.vaultRelPath ?? link.vaultRelPath,
        res.currentLine ?? link.line,
      );
      if (res.fileChanged) {
        notify("已打开原文（文件有改动，原任务行仍匹配）");
      }
      return;
    }

    if (res.status === "line-moved") {
      const updateAndOpen = btn(
        `更新行号（第 ${res.currentLine} 行）并打开`,
        async () => {
          const nextLink = linkFromVerifyHit(link, source, res);
          await rebindTaskNote(task, nextLink, "已更新原文行号");
          dialog.close();
          await openVerifiedNote(
            source,
            nextLink.relativePath,
            openMode,
            nextLink.vaultName,
            nextLink.vaultRelPath,
            nextLink.line,
          );
        },
      );
      updateAndOpen.className = "primary";
      choices("原文行号已变化", [
        el("p", res.reason || "原笔记中的任务行位置已变化"),
        el(
          "small",
          `${res.currentPath}:${res.currentLine}${res.currentHeading ? " · " + res.currentHeading : ""}`,
        ),
        updateAndOpen,
        btn("仅打开原文", async () => {
          dialog.close();
          await openVerifiedNote(
            source,
            res.currentPath ?? link.relativePath,
            openMode,
            res.vaultName ?? link.vaultName,
            res.vaultRelPath ?? link.vaultRelPath,
            res.currentLine ?? link.line,
          );
        }),
        btn("复制位置", () =>
          copyText(`${res.currentPath}:${res.currentLine}`, "已复制位置"),
        ),
      ]);
      return;
    }

    if (res.status === "relocated" && res.candidates?.[0]) {
      const cand = res.candidates[0];
      const confirmBtn = btn("确认新位置并打开", async () => {
        const nextLink = linkFromCandidate(link, source, cand);
        await rebindTaskNote(task, nextLink, "已确认并更新笔记定位");
        dialog.close();
        await openVerifiedNote(
          source,
          nextLink.relativePath,
          openMode,
          nextLink.vaultName,
          nextLink.vaultRelPath,
          nextLink.line,
        );
      });
      confirmBtn.className = "primary";
      choices("检测到笔记移动或重命名", [
        el("p", res.reason || "检测到原笔记位置变更，请确认后再跳转。"),
        el("small", `原位置：${formatNoteLocation(link)}`),
        el(
          "small",
          `候选位置：${cand.relativePath}:${cand.line}${cand.heading ? " · " + cand.heading : ""}`,
        ),
        confirmBtn,
        btn("仅更新定位", async () => {
          await rebindTaskNote(
            task,
            linkFromCandidate(link, source, cand),
            "已更新笔记定位",
          );
          dialog.close();
        }),
        btn("复制原位置", () =>
          copyText(formatNoteLocation(link), "已复制原位置"),
        ),
      ]);
      return;
    }

    if (res.status === "ambiguous" && res.candidates?.length) {
      const candBtns = res.candidates.slice(0, 12).map((cand) => {
        const b = btn("", async () => {
          const nextLink = linkFromCandidate(link, source, cand);
          await rebindTaskNote(task, nextLink, "已绑定所选笔记位置");
          dialog.close();
          await openVerifiedNote(
            source,
            nextLink.relativePath,
            openMode,
            nextLink.vaultName,
            nextLink.vaultRelPath,
            nextLink.line,
          );
        });
        b.className = "obsidian-candidate-btn";
        b.append(
          el("span", `${cand.relativePath}:${cand.line}`),
          el(
            "small",
            [cand.heading, cand.rawLine.trim()].filter(Boolean).join(" · "),
          ),
        );
        return b;
      });
      choices("存在多处匹配 · 已暂停自动跳转", [
        el("p", res.reason || "找到多处可能匹配，请手动选择目标，避免误跳。"),
        ...candBtns,
        btn("保留任务，暂不跳转", () => dialog.close()),
      ]);
      return;
    }

    if (res.status === "missing-line") {
      choices("原任务行已变动（任务已保留）", [
        el("p", res.reason || "原文件存在但未找到该任务行"),
        el("small", `${formatNoteLocation(link)}\n${link.rawLine}`),
        btn("打开原文件核对", async () => {
          dialog.close();
          await openVerifiedNote(
            source,
            res.currentPath ?? link.relativePath,
            openMode,
            res.vaultName ?? link.vaultName,
            res.vaultRelPath ?? link.vaultRelPath,
          );
        }),
        btn("复制原位置", () =>
          copyText(formatNoteLocation(link), "已复制原位置"),
        ),
        btn("移除笔记引用", async () => {
          await rebindTaskNote(task, null, "已移除笔记引用（任务已保留）");
          dialog.close();
        }),
      ]);
      return;
    }

    choices(
      res.status === "excluded"
        ? "路径已隔离（位于排除目录）"
        : res.status === "error"
          ? "无法访问 Obsidian 目录"
          : "原笔记无法定位（任务已保留）",
      [
        el("p", res.reason || "原笔记不可访问或无法可靠匹配"),
        el("small", `${formatNoteLocation(link)}\n${link.rawLine}`),
        ...(res.status === "error"
          ? [btn("管理索引目录", () => openObsidianManager())]
          : []),
        btn("复制原位置", () =>
          copyText(formatNoteLocation(link), "已复制原位置"),
        ),
        btn("移除笔记引用", async () => {
          await rebindTaskNote(task, null, "已移除笔记引用（任务已保留）");
          dialog.close();
        }),
      ],
    );
  }

  menu.append(
    ...(host.scanObsidianSource
      ? [btn("Obsidian 笔记索引", openObsidianManager)]
      : []),
    btn("手动专注", openFocus),
    btn("任务提醒", reminderList),
    btn("提醒与免打扰", openReminders),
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
    const pin = action("pin", "窗口置顶", async () => {
      pin.classList.toggle("on", await host.pin!());
    });
    tools.append(pin);
  }
  tools.append(more);
  entry.id = "add-task";
  if (host.context)
    window.addEventListener("focus", () => {
      if (!dialog.open && Date.now() - lastRefreshAt > 1500)
        refresh().catch(error);
    });
  let queuedCommand: string | null = null;
  function runHostCommand(action: string) {
    if (!data) {
      queuedCommand = action;
      return;
    }
    if (action === "quickAdd") {
      if (!dialog.open)
        create(active ?? null, view === "today" ? today() : null);
    } else if (action === "showToday") {
      if (!dialog.open) switchView("today");
      else notify("请先关闭当前弹窗");
    } else if (action === "resumeProject") {
      if (dialog.open) {
        notify("请先完成或取消当前编辑");
        return;
      }
      const activeProj = active
        ? projects().find((w) => w.id === active)
        : undefined;
      if (activeProj) {
        showProject(activeProj);
        if (hasRecentContext(activeProj)) void resumeLauncher(activeProj);
        else editContext(activeProj);
      } else {
        switchView("projects");
      }
    }
  }
  if (host.onCommand) {
    host.onCommand((action) => runHostCommand(action));
  }
  host.storage
    .watch(() => refresh().catch(error))
    .then(() => refresh())
    .catch(error);
}
