import {
  POMODORO_PRESETS,
  Store,
  StoreWriteError,
  advanceOccurrence,
  appendFocusSession,
  applyDraftToLatest,
  applySpaceDraftToLatest,
  builtInDomains,
  capture,
  clampMinutes,
  cool,
  createPomodoroState,
  ddl,
  diffTasks,
  displayShortCode,
  elapsedWorkMinutes,
  formatCountdown,
  formatDailyFocusMarkdown,
  getObsidianNoteLink,
  hasRecentContext,
  isSafeUrl,
  nextShortCode,
  normalizeCodePrefix,
  normalizeRecentContext,
  normalizeResourceKey,
  pausePomodoro,
  phaseLabel,
  projectCodePrefix,
  projectOrder,
  projectResources,
  resetPomodoro,
  resolveNextStep,
  resourceRef,
  selectPreset,
  snooze,
  space,
  startPomodoro,
  summarizeTodayFocus,
  tickPomodoro,
  withObsidianNoteLink,
  type Data,
  type DesktopWindowState,
  type EditableTaskField,
  type FocusSessionData,
  type HostBridge,
  type ObsidianNoteLinkData,
  type PomodoroPhase,
  type PomodoroState,
  type ProjectResourceEntry,
  type RecordBaseline,
  type ResourceKindType,
  type ResourceStatus,
  type Space,
  type Task,
} from "@quiver/core";
import { calendar, datePicker, localDay, remaining, type CalendarMode } from "./calendar";
import {
  focusPicker,
  reminderLabel,
  reminderSettings as _unusedReminderSettings,
  repeatLabel,
  taskPlanning,
} from "./planning";
import {
  formatNoteBadge,
  formatNoteLocation,
  linkFromCandidate,
  linkFromVerifyHit,
} from "./obsidian";
import {
  defaultResourceLabel,
  formatContextDate,
  resourceCheckKey,
  resourceKindLabels,
  toResourceCheckInput,
} from "./resume";
import {
  appendUnboundSession,
  btn,
  copyToClipboard,
  el,
  iconBtn,
  liubaiScreen,
  loadPomoPrefs,
  loadUnboundSessions,
  playGentleChime,
  savePomoPrefs,
  svgIcon,
} from "./desktop-shared";
import "./desktop-glass.css";
import "./desktop-ink.css";

void _unusedReminderSettings;

type WidgetTab = "today" | "pomodoro" | "projects" | "inbox";
type TodayFilter = "all" | "ddl" | "cooldown";
type TodayDrawer = "" | "calendar" | "focus" | "search";
type SubpageState =
  | null
  | { kind: "task"; id: string }
  | { kind: "project"; id: string }
  | { kind: "project-edit"; id?: string };

const RING_RADIUS = 48;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

// A local-day indicator, not a sunrise forecast. Its only moving part is the
// dot, positioned by the same clock as the text. No wallpaper or location API.
function dayLandscape() {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 196 42");
  svg.setAttribute("aria-hidden", "true");
  const ridges = [
    "M0 36 12 32 16 33 29 26 36 24 49 14 54 18 57 17 69 23 75 22 88 28 101 22 106 24 119 16 125 17 130 14 142 20 152 19 166 29 180 32 196 36Z",
    "M0 37 13 36 22 32 31 33 44 28 52 29 72 20 79 24 83 23 93 29 104 31 116 26 125 27 134 23 142 24 156 16 163 21 169 22 177 29 196 37Z",
    "M0 38 19 36 35 37 45 33 61 32 74 28 90 32 102 34 120 32 134 29 144 30 155 26 168 29 178 34 196 38Z",
  ];
  for (const [i, d] of ridges.entries()) {
    const path = document.createElementNS(ns, "path");
    path.setAttribute("d", d);
    path.setAttribute("opacity", String([0.17, 0.32, 0.52][i]));
    svg.append(path);
  }
  const sun = document.createElementNS(ns, "circle");
  sun.classList.add("ink-sun");
  sun.setAttribute("r", "4.6");
  svg.append(sun);
  return svg;
}

const PRIORITY_LABELS: Record<Task["priority"], string> = {
  urgent: "紧急",
  high: "高",
  medium: "中",
  low: "低",
};
const FIELD_LABELS: Record<EditableTaskField, string> = {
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

export interface DesktopScene {
  scale?: number;
  light: boolean;
  private: boolean;
  heading: string;
  tasks: string[];
  count: number;
  project: string;
  step: string;
  focus: string;
}

export function mountDesktopWidget(host: HostBridge, publish?: (view: DesktopScene | null) => void) {
  const desktop = host.desktop!;
  const store = new Store(host.storage, "desktop");
  document.documentElement.dataset.surface = "widget";
  document.body.dataset.host = "desktop";

  let data: Data | undefined;
  let winState: DesktopWindowState = {
    surface: "widget",
    widgetMode: true,
    miniPill: false,
    pinned: true,
    windowLayer: "top",
    clickThrough: false,
    privacyBlur: false,
    ink: "light",
    glassOpacity: 18,
    material: "glass",
  };

  let activeTab: WidgetTab = "today";
  let todayFilter: TodayFilter = "all";
  let todayDrawer: TodayDrawer = "";
  let calendarMode: CalendarMode = "week";
  let dayFilter = "";
  let searchQuery = "";
  let projectDomain = "";
  let captureToday = true;
  let captureDraft = "";
  let capturing = false;
  let subpage: SubpageState = null;
  let editor: { route: SubpageState; nodes: HTMLElement[] } | undefined;
  let subpageError = "";
  let pillBusy = false;

  // Pomodoro state
  const savedPomo = loadPomoPrefs();
  let pomo: PomodoroState = createPomodoroState(savedPomo.presetId ?? "focus", {
    workMinutes: savedPomo.workMinutes,
    shortBreakMinutes: savedPomo.shortBreakMinutes,
    soundEnabled: savedPomo.soundEnabled,
  });
  let lastFinishedPhase: PomodoroPhase | null = null;
  let lastFinishedMinutes = 0;
  let lastSuggestedPhase: PomodoroPhase = "short_break";
  let lastTrayText = "";
  let tickTimer: number | undefined;
  let clockTimer: number | undefined;
  let toastTimer: number | undefined;

  // Local resource status cache
  const resourceCache = new Map<string, { status: ResourceStatus; at: number }>();
  const RESOURCE_TTL_MS = 10_000;

  // Persistent DOM root
  const shell = el("section", "", "lg-shell");
  const toastEl = el("output", "", "lg-toast");
  toastEl.hidden = true;
  const overlayEl = el("div", "", "lg-overlay");
  overlayEl.hidden = true;
  shell.append(toastEl, overlayEl);
  document.body.replaceChildren(shell);

  // Persistent calendar instance so week/month navigation stays smooth
  const calHost = el("div", "", "lg-cal-wrap");
  const drawCal = calendar(
    calHost,
    (t) => openTaskSubpage(t.id),
    (day) => {
      dayFilter = day;
      render();
    },
    (day, items) => {
      const nodes = items.map((t) =>
        btn(t.title, () => {
          closeOverlay();
          openTaskSubpage(t.id);
        }, "lg-btn"),
      );
      showOverlay(`${day} · ${items.length} 项待办`, nodes);
    },
    {
      initialMode: calendarMode,
      selectDate(day) {
        dayFilter = dayFilter === day ? "" : day;
        render();
      },
      onModeChange(mode) {
        calendarMode = mode;
        if (mode === "closed") {
          todayDrawer = "";
          calendarMode = "week";
        }
        render();
      },
    },
  );

  function applyVisuals() {
    document.documentElement.dataset.surface = "widget";
    document.documentElement.dataset.ink = winState.ink;
    document.documentElement.dataset.material = winState.material;
    document.documentElement.style.setProperty(
      "--lg-veil",
      String(Math.max(0.08, Math.min(0.55, winState.glassOpacity / 100))),
    );
    document.body.classList.toggle("privacy-blur", winState.privacyBlur);
    document.body.classList.toggle("mini-pill", winState.miniPill);
  }

  function applyDesktopState(next: Partial<DesktopWindowState> | null | undefined) {
    if (!next || typeof next !== "object") return;
    // Strict surface isolation: never let settings-window events corrupt widget state.
    if (next.surface && next.surface !== "widget") return;
    const prev = winState;
    winState = {
      ...winState,
      ...next,
      surface: "widget",
      widgetMode: true,
    };
    // Don't replace a scrolled list on every opacity tick or duplicate IPC reply.
    if (
      prev.liubai === winState.liubai &&
      prev.material === winState.material &&
      prev.ink === winState.ink &&
      prev.privacyBlur === winState.privacyBlur &&
      prev.miniPill === winState.miniPill &&
      prev.windowLayer === winState.windowLayer
    ) {
      applyVisuals();
      if (winState.liubai && liubaiScreen(prev)?.scale !== liubaiScreen(winState)?.scale) {
        publishScene();
      }
      return;
    }
    render();
  }

  function notify(message: string, undo?: () => Promise<void>) {
    if (toastTimer !== undefined) window.clearTimeout(toastTimer);
    toastEl.replaceChildren(el("span", message));
    if (undo) {
      toastEl.append(
        btn("撤销", async () => {
          toastEl.hidden = true;
          try {
            await undo();
          } catch (e) {
            notify("撤销失败 · " + String(e));
          }
        }, "lg-mini-chip"),
      );
    }
    toastEl.hidden = false;
    toastTimer = window.setTimeout(() => {
      toastEl.hidden = true;
    }, undo ? 4200 : 2600);
  }

  function closeOverlay() {
    overlayEl.hidden = true;
    overlayEl.replaceChildren();
  }

  function showOverlay(
    title: string,
    bodyNodes: HTMLElement[],
    footerNodes?: HTMLElement[],
  ) {
    const modal = el("div", "", "lg-modal");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.append(el("h3", title));
    const stack = el("div", "", "lg-modal-stack");
    stack.append(...bodyNodes);
    modal.append(stack);
    const foot = el("div", "", "lg-modal-actions");
    if (footerNodes?.length) foot.append(...footerNodes);
    foot.append(btn("关闭", closeOverlay, "lg-btn"));
    modal.append(foot);
    overlayEl.replaceChildren(modal);
    overlayEl.hidden = false;
    overlayEl.onclick = (e) => {
      if (e.target === overlayEl) closeOverlay();
    };
  }

  function domains() {
    return [
      ...builtInDomains,
      ...(data?.meta.preferences.domains ?? []),
    ];
  }

  function domainName(w: Space) {
    return domains().find((d) => d.id === w.domainId)?.label ?? "未分类";
  }

  function activeProjects(): Space[] {
    if (!data) return [];
    return data.workspaces
      .filter((w) => !w.deletedAt && !w.archivedAt)
      .sort(projectOrder);
  }

  function openTasks(): Task[] {
    if (!data) return [];
    const archivedIds = new Set(
      data.workspaces
        .filter((w) => !w.deletedAt && w.archivedAt)
        .map((w) => w.id),
    );
    return data.items.filter(
      (t) =>
        !t.deletedAt &&
        !["done", "archived"].includes(t.status) &&
        (!t.workspaceId || !archivedIds.has(t.workspaceId)),
    );
  }

  function linkedTask(): Task | undefined {
    if (!pomo.taskId || !data) return undefined;
    return data.items.find((t) => t.id === pomo.taskId && !t.deletedAt);
  }

  function formatClock(clockEl: HTMLElement, dateEl?: HTMLElement) {
    const now = new Date();
    clockEl.textContent =
      String(now.getHours()).padStart(2, "0") +
      ":" +
      String(now.getMinutes()).padStart(2, "0");
    if (dateEl) {
      const wd = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][
        now.getDay()
      ];
      dateEl.textContent = `${now.getMonth() + 1}月${now.getDate()}日 ${wd}`;
      const sun = clockEl.closest(".lg-topbar")?.querySelector(".ink-sun");
      if (sun) {
        const progress = (now.getHours() * 60 + now.getMinutes()) / 1440;
        sun.setAttribute("cx", String(8 + progress * 180));
        sun.setAttribute("cy", String(18 - 11 * Math.sin(Math.PI * progress)));
      }
    }
  }

  async function refresh() {
    try {
      data = await store.load();
      subpageError = "";
      render();
    } catch (e) {
      subpageError = "读取本地任务失败 · " + String(e);
      render();
    }
  }

  // ---- Pomodoro Engine ----
  function syncTrayLabel() {
    let next = "Quiver";
    if (pomo.status === "running") {
      next = `Quiver · ${phaseLabel(pomo.phase)} ${formatCountdown(pomo.remainingMs)}`;
    } else if (pomo.status === "paused") {
      next = `Quiver · 已暂停 ${formatCountdown(pomo.remainingMs)}`;
    } else if (pomo.status === "finished") {
      next = `Quiver · ${phaseLabel(pomo.phase)}已完成`;
    }
    if (next !== lastTrayText) {
      lastTrayText = next;
      void desktop.setTrayStatus(next).catch(() => {});
    }
  }

  function stopTicker() {
    if (tickTimer !== undefined) {
      window.clearInterval(tickTimer);
      tickTimer = undefined;
    }
  }

  function ensureTicker() {
    if (pomo.status !== "running") {
      stopTicker();
      return;
    }
    if (tickTimer !== undefined) return;
    tickTimer = window.setInterval(() => void handlePomoTick(), 500);
  }

  async function recordFocusSession(session: FocusSessionData) {
    const target = linkedTask();
    if (target && data) {
      for (let attempt = 0; attempt < 3; attempt++) {
        const latest = data.items.find((x) => x.id === target.id && !x.deletedAt);
        if (!latest) break;
        try {
          await store.update(
            store.baselineOf(latest),
            appendFocusSession(latest, session),
          );
          await refresh();
          return;
        } catch (err) {
          if (err instanceof StoreWriteError && err.reason === "conflict") {
            await refresh();
            continue;
          }
          break;
        }
      }
    }
    appendUnboundSession(session);
  }

  async function handlePomoTick() {
    const prevText = formatCountdown(pomo.remainingMs);
    const prevStatus = pomo.status;
    const res = tickPomodoro(pomo, Date.now());
    pomo = res.state;
    const nextText = formatCountdown(pomo.remainingMs);

    if (res.justFinished) {
      stopTicker();
      lastFinishedPhase = res.finishedPhase ?? "work";
      lastFinishedMinutes = res.recordedSession?.minutes ?? pomo.workMinutes;
      lastSuggestedPhase = res.nextSuggestedPhase ?? "short_break";
      if (!editor) {
        activeTab = "pomodoro";
        subpage = null;
      }
      if (pomo.soundEnabled) playGentleChime();

      const showTitle = Boolean(data?.meta.preferences.reminders?.showTitle);
      const task = linkedTask();
      const body =
        lastFinishedPhase === "work"
          ? showTitle && task
            ? `已完成 ${lastFinishedMinutes} 分钟专注：${task.title}`
            : `已完成 ${lastFinishedMinutes} 分钟专注，休息一下吧`
          : "休息时间到，准备开始下一轮专注";
      void desktop.notify(body, "Quiver · 番茄钟").catch(() => {});

      if (res.recordedSession) {
        await recordFocusSession(res.recordedSession);
      }
      syncTrayLabel();
      render();
      return;
    }

    if (prevText !== nextText || prevStatus !== pomo.status) {
      syncTrayLabel();
      const progress =
        pomo.totalMs > 0
          ? Math.max(0, Math.min(1, 1 - pomo.remainingMs / pomo.totalMs))
          : 0;
      const offset = String(RING_CIRCUMFERENCE * (1 - progress));
      for (const n of shell.querySelectorAll<HTMLElement>("[data-pomo-time]")) {
        n.textContent = nextText;
      }
      for (const r of shell.querySelectorAll<SVGCircleElement>("[data-pomo-ring]")) {
        r.style.strokeDashoffset = offset;
      }
    }
  }

  function startWorkForTask(taskId: string | null) {
    lastFinishedPhase = null;
    pomo = startPomodoro(
      pomo.status === "idle" || pomo.status === "finished" || pomo.phase !== "work"
        ? resetPomodoro(pomo, "work")
        : pomo,
      Date.now(),
      { phase: "work", taskId },
    );
    activeTab = "pomodoro";
    subpage = null;
    ensureTicker();
    syncTrayLabel();
    render();
  }

  function togglePlayPause() {
    if (pomo.status === "running") {
      pomo = pausePomodoro(pomo, Date.now());
      stopTicker();
    } else {
      lastFinishedPhase = null;
      pomo = startPomodoro(pomo, Date.now());
      ensureTicker();
    }
    syncTrayLabel();
    render();
  }

  async function finishEarlyAndRecord() {
    const mins = elapsedWorkMinutes(pomo, Date.now());
    if (mins < 1) {
      pomo = resetPomodoro(pomo, "work");
      stopTicker();
      syncTrayLabel();
      render();
      notify("不足 1 分钟，已重置计时");
      return;
    }
    const nowMs = Date.now();
    const session: FocusSessionData = {
      startedAt: new Date(pomo.startedAtMs ?? nowMs - mins * 60_000).toISOString(),
      endedAt: new Date(nowMs).toISOString(),
      minutes: mins,
      mode: pomo.presetId,
      completed: false,
    };
    pomo = resetPomodoro(pomo, "work");
    stopTicker();
    syncTrayLabel();
    await recordFocusSession(session);
    notify(`已记录 ${mins} 分钟实际专注`);
    render();
  }

  // ---- Desktop Window Controls ----
  async function setMiniPill(enabled: boolean) {
    if (pillBusy) return;
    pillBusy = true;
    try {
      applyDesktopState(await desktop.setMiniPill(enabled));
    } finally {
      pillBusy = false;
    }
  }

  async function toggleInk() {
    const next = winState.ink === "light" ? "dark" : "light";
    applyDesktopState(await desktop.setInk(next));
    notify(next === "dark" ? "已切换深色字（适配亮色壁纸）" : "已切换浅色白字（适配深色/彩色壁纸）");
  }

  async function togglePrivacyBlur() {
    applyDesktopState(await desktop.setPrivacyBlur(!winState.privacyBlur));
    notify(winState.privacyBlur ? "已开启隐私防窥模糊" : "已关闭隐私防窥");
  }

  async function togglePin() {
    if (!host.pin) return;
    const pinned = await host.pin();
    winState = {
      ...winState,
      pinned,
      windowLayer: pinned ? "top" : "normal",
    };
    render();
  }

  // ---- Task Operations ----
  async function createQuickTask(title: string, workspaceId: string | null, dueToday: boolean, fromInput = false) {
    if (!data || capturing) return;
    const clean = title.trim();
    if (!clean) return;
    const fresh = capture(clean, workspaceId);
    const shortCode = nextShortCode(data.items, data.workspaces, workspaceId);
    capturing = true;
    try {
      await store.create({
        ...fresh,
        shortCode,
        dueAt: dueToday ? localDay() : null,
        lastModifiedBy: "desktop",
      });
      // Clear the source draft before refresh replaces the input node.
      if (fromInput && captureDraft.trim() === clean) captureDraft = "";
      await refresh();
      notify(workspaceId ? "已添加到项目" : dueToday ? "已添加到今日" : "已添加到收集箱");
    } catch (e) {
      notify("添加失败 · " + String(e));
    } finally {
      capturing = false;
    }
  }

  async function completeOrAdvanceTask(task: Task, result: "done" | "skipped" = "done") {
    if (!data) return;
    const latest = data.items.find((x) => x.id === task.id && !x.deletedAt) ?? task;
    if (latest.recurrence) {
      const next = advanceOccurrence(latest, result);
      const saved = await store.update(store.baselineOf(latest), next);
      await refresh();
      notify(
        (result === "skipped" ? "已跳过本次：" : "已完成本次：") + latest.title,
        async () => {
          await store.update(store.baselineOf(saved.record), latest);
          await refresh();
        },
      );
      return;
    }
    const saved = await store.update(store.baselineOf(latest), {
      ...latest,
      status: "done",
      completedAt: new Date().toISOString(),
    });
    await refresh();
    if (!promptNextStepIfCompleted(latest.id)) {
      notify("已完成：" + latest.title, async () => {
        await store.update(store.baselineOf(saved.record), latest);
        await refresh();
      });
    }
  }

  function promptNextStepIfCompleted(completedTaskId: string): boolean {
    if (!data) return false;
    const proj = activeProjects().find(
      (w) => w.recentContext?.nextStepTaskId === completedTaskId,
    );
    if (!proj) return false;
    const candidates = openTasks()
      .filter((t) => t.workspaceId === proj.id && t.id !== completedTaskId)
      .slice(0, 6);
    const textInput = el("input");
    textInput.placeholder = "或写一句离开提示作为下一步…";
    const nodes: HTMLElement[] = [
      el("p", `「${proj.name}」的下一步已完成，顺手选一项新的下一步：`),
    ];
    for (const c of candidates) {
      nodes.push(
        btn(
          `${displayShortCode(c, data.workspaces)} ${c.title}`,
          async () => {
            await updateProjectContext(proj, {
              nextStepTaskId: c.id,
              nextStepText: "",
            });
            closeOverlay();
            notify("已更新项目下一步");
          },
          "lg-btn",
        ),
      );
    }
    nodes.push(textInput);
    showOverlay("选择下一项 · " + proj.name, nodes, [
      btn(
        "保存短句",
        async () => {
          const text = textInput.value.trim();
          await updateProjectContext(proj, {
            nextStepTaskId: null,
            nextStepText: text,
          });
          closeOverlay();
          notify("已更新项目下一步");
        },
        "lg-btn primary",
      ),
    ]);
    return true;
  }

  async function snoozeTaskReminder(task: Task) {
    showOverlay("稍后提醒 · " + task.title, [
      el("p", "选择延后提醒的时长（从当前或原提醒时刻较晚者顺延）："),
      ...[10, 30, 60].map((mins) =>
        btn(
          `延后 ${mins} 分钟`,
          async () => {
            if (!data) return;
            const latest = data.items.find((x) => x.id === task.id && !x.deletedAt) ?? task;
            await store.update(store.baselineOf(latest), snooze(latest, mins));
            closeOverlay();
            await refresh();
            notify(`已延后 ${mins} 分钟提醒`);
          },
          "lg-btn",
        ),
      ),
    ]);
  }

  // ---- Obsidian Verified Open ----
  async function openVerifiedObsidianNote(
    source: NonNullable<Data["meta"]["preferences"]["obsidianSources"]>[number],
    relativePath: string,
    mode: "obsidian" | "file",
    vaultName?: string,
    vaultRelPath?: string,
    line?: number,
  ) {
    if (!host.openObsidianNote) {
      await copyToClipboard(`${relativePath}${line ? ":" + line : ""}`);
      notify("已复制笔记位置");
      return;
    }
    const res = await host.openObsidianNote({
      folderPath: source.folderPath,
      relativePath,
      excludeDirs: source.excludeDirs,
      mode,
      vaultName,
      vaultRelPath,
    });
    if (res.ok) notify(mode === "file" ? "已用默认应用打开原笔记" : "已在 Obsidian 打开原笔记");
    else notify(res.message || "打开原笔记失败");
  }

  async function rebindTaskNote(
    task: Task,
    nextLink: ObsidianNoteLinkData | null,
    msg: string,
  ) {
    if (!data) return;
    const latest = data.items.find((x) => x.id === task.id && !x.deletedAt) ?? task;
    await store.update(
      store.baselineOf(latest),
      withObsidianNoteLink(latest, nextLink),
    );
    await refresh();
    notify(msg);
  }

  async function verifyAndOpenTaskNote(
    task: Task,
    mode: "obsidian" | "file" | "verify-only",
  ) {
    if (!data) return;
    const link = getObsidianNoteLink(task);
    if (!link) return;
    if (!host.verifyObsidianNote) {
      await copyToClipboard(formatNoteLocation(link));
      notify("已复制笔记位置");
      return;
    }
    const sources = data.meta.preferences.obsidianSources ?? [];
    const source = sources.find((s) => s.id === link.sourceId);
    if (!source || !source.enabled) {
      showOverlay("Obsidian 索引目录未启用", [
        el("p", !source ? "关联索引目录已被移除（Quiver 任务已保留）。" : "该索引目录已停用。"),
        el("small", `${formatNoteLocation(link)}\n${link.rawLine}`),
        btn("打开 Obsidian 设置", () => {
          closeOverlay();
          void desktop.openSettings("obsidian");
        }, "lg-btn primary"),
        btn("复制原位置", async () => {
          await copyToClipboard(formatNoteLocation(link));
          notify("已复制原位置");
        }, "lg-btn"),
        btn("移除笔记引用", async () => {
          await rebindTaskNote(task, null, "已移除笔记引用");
          closeOverlay();
        }, "lg-btn danger"),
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
          el("small", `${res.currentPath}:${res.currentLine}${res.currentHeading ? " · " + res.currentHeading : ""}`),
          btn("在 Obsidian 打开", async () => {
            closeOverlay();
            await openVerifiedObsidianNote(
              source,
              res.currentPath ?? link.relativePath,
              "obsidian",
              res.vaultName ?? link.vaultName,
              res.vaultRelPath ?? link.vaultRelPath,
              res.currentLine ?? link.line,
            );
          }, "lg-btn primary"),
          btn("默认应用打开", async () => {
            closeOverlay();
            await openVerifiedObsidianNote(
              source,
              res.currentPath ?? link.relativePath,
              "file",
              res.vaultName ?? link.vaultName,
              res.vaultRelPath ?? link.vaultRelPath,
              res.currentLine ?? link.line,
            );
          }, "lg-btn"),
        ];
        if (res.fileChanged) {
          nodes.push(
            btn("更新已存文件哈希", async () => {
              await rebindTaskNote(task, linkFromVerifyHit(link, source, res), "已同步最新笔记哈希");
              closeOverlay();
            }, "lg-btn"),
          );
        }
        showOverlay("定位核验通过", nodes);
        return;
      }
      await openVerifiedObsidianNote(
        source,
        res.currentPath ?? link.relativePath,
        openMode,
        res.vaultName ?? link.vaultName,
        res.vaultRelPath ?? link.vaultRelPath,
        res.currentLine ?? link.line,
      );
      return;
    }

    if (res.status === "line-moved") {
      showOverlay("原文行号已变化", [
        el("p", res.reason || "原笔记中的任务行位置已变化"),
        el("small", `${res.currentPath}:${res.currentLine}${res.currentHeading ? " · " + res.currentHeading : ""}`),
        btn(`更新行号（第 ${res.currentLine} 行）并打开`, async () => {
          const nextLink = linkFromVerifyHit(link, source, res);
          await rebindTaskNote(task, nextLink, "已更新原文行号");
          closeOverlay();
          await openVerifiedObsidianNote(source, nextLink.relativePath, openMode, nextLink.vaultName, nextLink.vaultRelPath, nextLink.line);
        }, "lg-btn primary"),
        btn("仅打开原文", async () => {
          closeOverlay();
          await openVerifiedObsidianNote(source, res.currentPath ?? link.relativePath, openMode, res.vaultName ?? link.vaultName, res.vaultRelPath ?? link.vaultRelPath, res.currentLine ?? link.line);
        }, "lg-btn"),
      ]);
      return;
    }

    if (res.status === "relocated" && res.candidates?.[0]) {
      const cand = res.candidates[0];
      showOverlay("检测到笔记移动或重命名", [
        el("p", res.reason || "请确认新位置后再跳转（绝不按同名误跳）。"),
        el("small", `原位置：${formatNoteLocation(link)}\n候选位置：${cand.relativePath}:${cand.line}`),
        btn("确认新位置并打开", async () => {
          const nextLink = linkFromCandidate(link, source, cand);
          await rebindTaskNote(task, nextLink, "已确认并更新笔记定位");
          closeOverlay();
          await openVerifiedObsidianNote(source, nextLink.relativePath, openMode, nextLink.vaultName, nextLink.vaultRelPath, nextLink.line);
        }, "lg-btn primary"),
        btn("仅更新定位", async () => {
          await rebindTaskNote(task, linkFromCandidate(link, source, cand), "已更新笔记定位");
          closeOverlay();
        }, "lg-btn"),
      ]);
      return;
    }

    if (res.status === "ambiguous" && res.candidates?.length) {
      showOverlay("存在多处匹配 · 已暂停自动跳转", [
        el("p", res.reason || "请手动选择目标位置，避免误跳。"),
        ...res.candidates.slice(0, 10).map((cand) =>
          btn(`${cand.relativePath}:${cand.line}${cand.heading ? " · " + cand.heading : ""}`, async () => {
            const nextLink = linkFromCandidate(link, source, cand);
            await rebindTaskNote(task, nextLink, "已绑定所选笔记位置");
            closeOverlay();
            await openVerifiedObsidianNote(source, nextLink.relativePath, openMode, nextLink.vaultName, nextLink.vaultRelPath, nextLink.line);
          }, "lg-btn"),
        ),
      ]);
      return;
    }

    showOverlay(
      res.status === "excluded"
        ? "路径已隔离（排除目录）"
        : res.status === "missing-line"
          ? "原任务行已变动（任务已保留）"
          : "原笔记无法定位（任务已保留）",
      [
        el("p", res.reason || "原笔记不可访问或未匹配到任务行。"),
        el("small", `${formatNoteLocation(link)}\n${link.rawLine}`),
        ...(res.status === "missing-line"
          ? [
              btn("打开原文件核对", async () => {
                closeOverlay();
                await openVerifiedObsidianNote(source, res.currentPath ?? link.relativePath, openMode, res.vaultName ?? link.vaultName, res.vaultRelPath ?? link.vaultRelPath);
              }, "lg-btn"),
            ]
          : []),
        btn("复制原位置", async () => {
          await copyToClipboard(formatNoteLocation(link));
          notify("已复制原位置");
        }, "lg-btn"),
        btn("移除笔记引用", async () => {
          await rebindTaskNote(task, null, "已移除笔记引用");
          closeOverlay();
        }, "lg-btn danger"),
      ],
    );
  }

  // ---- Project Context & Local Resources ----
  async function updateProjectContext(
    w: Space,
    patch: Partial<NonNullable<Space["recentContext"]>>,
  ) {
    if (!data) return;
    const latest = data.workspaces.find((x) => x.id === w.id && !x.deletedAt) ?? w;
    const mergedRc = normalizeRecentContext({
      doneSummary: patch.doneSummary ?? latest.recentContext?.doneSummary ?? "",
      blockers: patch.blockers ?? latest.recentContext?.blockers ?? "",
      nextStepTaskId:
        patch.nextStepTaskId !== undefined
          ? patch.nextStepTaskId
          : (latest.recentContext?.nextStepTaskId ?? null),
      nextStepText:
        patch.nextStepText !== undefined
          ? patch.nextStepText
          : (latest.recentContext?.nextStepText ?? ""),
      resources: patch.resources ?? latest.recentContext?.resources ?? [],
      updatedAt: new Date().toISOString(),
      updatedBy: "desktop",
    });
    await store.update(store.baselineOf(latest), {
      ...latest,
      recentContext: mergedRc,
      lastModifiedBy: "desktop",
    });
    await refresh();
  }

  async function checkProjectResources(w: Space, force = false) {
    const entries = projectResources(w);
    const out = new Map<string, ResourceStatus>();
    if (!entries.length || !host.checkResources) return out;
    const nowMs = Date.now();
    const toCheck: ProjectResourceEntry[] = [];
    for (const entry of entries) {
      const key = resourceCheckKey(toResourceCheckInput(entry));
      const hit = resourceCache.get(key);
      if (!force && hit && nowMs - hit.at < RESOURCE_TTL_MS) {
        out.set(entry.id, hit.status);
      } else {
        toCheck.push(entry);
      }
    }
    if (!toCheck.length) return out;
    try {
      const results = await host.checkResources(toCheck.map(toResourceCheckInput));
      let changed = false;
      toCheck.forEach((entry, idx) => {
        const st = results[idx];
        if (!st) return;
        const key = resourceCheckKey(toResourceCheckInput(entry));
        const prev = resourceCache.get(key)?.status;
        if (JSON.stringify(prev) !== JSON.stringify(st)) changed = true;
        resourceCache.set(key, { status: st, at: Date.now() });
        out.set(entry.id, st);
      });
      if (changed && subpage?.kind === "project" && subpage.id === w.id) {
        render();
      }
    } catch {
      // Passive check stays quiet.
    }
    return out;
  }

  function openResourceEditorOverlay(w: Space, existing?: ProjectResourceEntry) {
    const kindSel = el("select");
    for (const k of ["folder", "repo", "note", "file", "url"] as const) {
      kindSel.add(new Option(resourceKindLabels[k], k));
    }
    kindSel.value = existing?.kind && existing.kind !== "orca-workspace" ? existing.kind : "folder";
    const targetIn = el("input");
    targetIn.placeholder = "本机绝对路径、~ 路径或 https:// 链接";
    targetIn.value = existing?.target ?? "";
    const labelIn = el("input");
    labelIn.placeholder = "显示名称（留空自动生成）";
    labelIn.value = existing?.label ?? "";
    const branchIn = el("input");
    branchIn.placeholder = "记录 Git 分支（可选）";
    branchIn.value = existing?.branch ?? "";

    const pickRow = el("div", "", "lg-modal-actions");
    if (host.pickFolder) {
      pickRow.append(
        btn("选文件夹", async () => {
          const p = await host.pickFolder!();
          if (p) {
            targetIn.value = p;
            if (!labelIn.value.trim()) labelIn.value = defaultResourceLabel(p, kindSel.value as ResourceKindType);
          }
        }, "lg-btn"),
      );
    }
    if (host.pickFile) {
      pickRow.append(
        btn("选文件", async () => {
          const p = await host.pickFile!();
          if (p) {
            targetIn.value = p;
            if (kindSel.value === "folder") kindSel.value = "file";
            if (!labelIn.value.trim()) labelIn.value = defaultResourceLabel(p, kindSel.value as ResourceKindType);
          }
        }, "lg-btn"),
      );
    }

    const errEl = el("small", "");
    const formGrid = el("div", "", "lg-form-grid");
    const kl = el("label", "资源类型");
    kl.append(kindSel);
    const tl = el("label", "路径或链接");
    tl.append(targetIn);
    const ll = el("label", "显示名称");
    ll.append(labelIn);
    const bl = el("label", "记录分支（可选）");
    bl.append(branchIn);
    formGrid.append(kl, tl, ...(pickRow.children.length ? [pickRow] : []), ll, bl, errEl);

    const footerBtns: HTMLElement[] = [
      btn(
        "保存资料",
        async () => {
          const kind = kindSel.value as ResourceKindType;
          const target = targetIn.value.trim();
          if (!target) {
            errEl.textContent = "请填写路径或链接";
            return;
          }
          if (kind === "url" && !isSafeUrl(target)) {
            errEl.textContent = "仅支持 http / https / mailto / obsidian 链接";
            return;
          }
          const label = labelIn.value.trim() || defaultResourceLabel(target, kind);
          const branch = branchIn.value.trim();
          const curList = [...(w.recentContext?.resources ?? [])];
          const nextRef = existing
            ? {
                ...resourceRef(kind, label, target, branch || undefined),
                id: existing.id,
              }
            : resourceRef(kind, label, target, branch || undefined);
          const idx = curList.findIndex(
            (r) =>
              r.id === nextRef.id ||
              normalizeResourceKey(r.target, r.kind) ===
                normalizeResourceKey(nextRef.target, nextRef.kind),
          );
          if (idx >= 0) curList[idx] = nextRef;
          else curList.push(nextRef);
          await updateProjectContext(w, { resources: curList });
          resourceCache.clear();
          closeOverlay();
          notify(existing ? "已更新项目资料" : "已添加项目资料");
        },
        "lg-btn primary",
      ),
    ];
    if (existing) {
      footerBtns.unshift(
        btn(
          "移除",
          async () => {
            const curList = (w.recentContext?.resources ?? []).filter(
              (r) => r.id !== existing.id,
            );
            await updateProjectContext(w, { resources: curList });
            closeOverlay();
            notify("已移除资料");
          },
          "lg-btn danger",
        ),
      );
    }
    showOverlay(existing ? "编辑或重绑资料" : "添加本机资料", [formGrid], footerBtns);
  }

  async function launchProjectResource(w: Space, entry: ProjectResourceEntry) {
    const checkInput = toResourceCheckInput(entry);
    let st = resourceCache.get(resourceCheckKey(checkInput))?.status;
    if (host.checkResources) {
      try {
        const [fresh] = await host.checkResources([checkInput]);
        if (fresh) {
          st = fresh;
          resourceCache.set(resourceCheckKey(checkInput), { status: fresh, at: Date.now() });
        }
      } catch {
        // fallback to cached
      }
    }
    if (st && !st.exists) {
      const rc = w.recentContext;
      const summary = [
        rc?.doneSummary ? "已完成：" + rc.doneSummary : "",
        rc?.blockers ? "待确认：" + rc.blockers : "",
      ]
        .filter(Boolean)
        .join("\n");
      showOverlay("资源路径已失效", [
        el("p", `${entry.label} · ${st.reason || "路径不存在或已移动"}`),
        el("small", entry.target + (summary ? "\n\n已保存摘要：\n" + summary : "")),
        btn("重新绑定路径", () => openResourceEditorOverlay(w, entry), "lg-btn primary"),
        btn("复制原路径", async () => {
          await copyToClipboard(entry.target);
          notify("已复制路径");
        }, "lg-btn"),
      ]);
      return;
    }

    const doOpen = async () => {
      if (!host.openResource) {
        await copyToClipboard(entry.target);
        notify("已复制路径");
        return;
      }
      const res = await host.openResource(checkInput);
      if (res.ok) notify("已打开 " + entry.label);
      else notify(res.message || "无法打开资源");
    };

    if (st?.branchChanged && st.branch) {
      const detected = st.branch;
      showOverlay("Git 分支已变化 · 不会自动切换", [
        el("p", `${entry.label}：记录分支为 ${entry.branch}，当前分支为 ${detected}。Quiver 不会自动 checkout。`),
        btn(`保持当前分支 (${detected}) 打开`, async () => {
          closeOverlay();
          await doOpen();
        }, "lg-btn primary"),
        btn("更新记录分支并打开", async () => {
          const curList = (w.recentContext?.resources ?? []).map((r) =>
            r.id === entry.id ? { ...r, branch: detected } : r,
          );
          await updateProjectContext(w, { resources: curList });
          resourceCache.clear();
          closeOverlay();
          await doOpen();
        }, "lg-btn"),
      ]);
      return;
    }

    await doOpen();
  }

  // ---- Navigation Helpers ----
  function openTaskSubpage(id: string) {
    subpage = { kind: "task", id };
    render();
  }

  function openProjectSubpage(id: string) {
    subpage = { kind: "project", id };
    render();
    const proj = data?.workspaces.find((w) => w.id === id && !w.deletedAt);
    if (proj) void checkProjectResources(proj, false);
  }

  function openProjectEditSubpage(id?: string) {
    subpage = { kind: "project-edit", id };
    render();
  }

  // ---- Render: Mini Floating Capsule ----
  function renderMiniPill() {
    const pill = el("div", "", "lg-pill-bar");
    pill.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      if ((e.target as HTMLElement).closest("button")) return;
      void desktop.startDrag().catch(() => {});
    });

    const lead = el("strong", "", "lg-pill-time");
    if (pomo.status !== "idle") {
      lead.textContent = formatCountdown(pomo.remainingMs);
      lead.dataset.pomoTime = "1";
    } else {
      lead.classList.add("lg-clock-live");
      formatClock(lead);
    }

    const focusTask = linkedTask() ?? pickTodayTasks().tasks[0];
    const center = el(
      "span",
      focusTask ? focusTask.title : data ? `待办 ${openTasks().length} 项` : "Quiver",
      "lg-pill-title sensitive-text",
    );
    center.title = focusTask?.title ?? "Quiver 桌面挂件";

    const acts = el("div", "", "lg-bar-actions");
    acts.append(
      iconBtn(
        pomo.status === "running" ? "pause" : "play",
        pomo.status === "running" ? "暂停番茄钟" : "开始番茄钟",
        togglePlayPause,
        { active: pomo.status === "running", className: "lg-icon-btn" },
      ),
      iconBtn("expand", "展开桌面挂件 (M)", () => void setMiniPill(false), {
        className: "lg-icon-btn",
      }),
      iconBtn("hide", "隐藏挂件", () => void desktop.hideWindow(), {
        className: "lg-icon-btn",
      }),
    );

    pill.append(lead, center, acts);
    return pill;
  }

  // ---- Render: Shared Task Row ----
  function renderTaskRow(t: Task, options?: { showAssign?: boolean }): HTMLElement {
    const row = el("div", "", "lg-row");
    const cb = el("input", "", "lg-check");
    cb.type = "checkbox";
    cb.checked = t.status === "done";
    cb.setAttribute("aria-label", "完成 " + t.title);
    cb.onchange = () => {
      cb.disabled = true;
      void completeOrAdvanceTask(t, "done");
    };

    const body = el("div", "", "lg-row-body");
    const titleBtn = btn(t.title, () => openTaskSubpage(t.id), "lg-row-title sensitive-text");
    if (t.status === "done") titleBtn.classList.add("done");
    titleBtn.title = t.title;
    body.append(titleBtn);

    const meta = el("div", "", "lg-row-meta");
    if (data) {
      const code = displayShortCode(t, data.workspaces);
      if (code) meta.append(el("small", code));
    }
    if (t.dueAt) {
      const left = remaining(localDay(t.dueAt));
      if (left < 0) meta.append(el("span", `逾期${-left}天`, "lg-tag-late"));
      else if (left === 0) meta.append(el("small", "今天"));
      else if (left <= 7) meta.append(el("small", `${left}天后`));
      else meta.append(el("small", localDay(t.dueAt).slice(5)));
    }
    if (t.recurrence) {
      meta.append(el("small", repeatLabel(t.recurrence)));
    }
    const remText = reminderLabel(t);
    if (remText) {
      const remBtn = btn(remText, () => void snoozeTaskReminder(t), "lg-mini-chip");
      remBtn.title = "点击延后提醒";
      meta.append(remBtn);
    }
    if (t.actualMinutes) {
      meta.append(el("small", `专注${t.actualMinutes}分`));
    } else if (t.estimatedMinutes) {
      meta.append(el("small", `估${t.estimatedMinutes}分`));
    }
    const noteLink = getObsidianNoteLink(t);
    if (noteLink) {
      const nb = btn(
        formatNoteBadge(noteLink),
        () => void verifyAndOpenTaskNote(t, "obsidian"),
        "lg-mini-chip",
      );
      nb.title = `核验并打开 ${noteLink.relativePath}:${noteLink.line}`;
      meta.append(nb);
    }
    if (options?.showAssign && activeProjects().length) {
      const assignBtn = btn(
        "归入项目",
        () => {
          showOverlay("归入项目 · " + t.title, [
            ...activeProjects().map((w) =>
              btn(
                `${w.name} · ${domainName(w)}`,
                async () => {
                  if (!data) return;
                  const latest = data.items.find((x) => x.id === t.id && !x.deletedAt) ?? t;
                  const shortCode = nextShortCode(data.items, data.workspaces, w.id);
                  await store.update(store.baselineOf(latest), {
                    ...latest,
                    workspaceId: w.id,
                    status: latest.status === "inbox" ? "todo" : latest.status,
                    shortCode,
                  });
                  closeOverlay();
                  await refresh();
                  notify(`已归入「${w.name}」`);
                },
                "lg-btn",
              ),
            ),
          ]);
        },
        "lg-mini-chip",
      );
      meta.append(assignBtn);
    }
    if (meta.children.length) body.append(meta);

    const pomoBtn = iconBtn("clock", "番茄专注 " + t.title, () => startWorkForTask(t.id), {
      className: "lg-row-act",
    });

    row.append(cb, body, pomoBtn);
    return row;
  }

  // ---- Pick Today Tasks ----
  function pickTodayTasks(unfiltered = false): { label: string; tasks: Task[] } {
    const today = localDay();
    const open = openTasks();
    if (!unfiltered && searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      const matched = open.filter((t) => {
        const code = data ? displayShortCode(t, data.workspaces) : "";
        return [t.title, code, t.notes, ...t.tags].join(" ").toLowerCase().includes(q);
      });
      return { label: `搜索结果`, tasks: matched };
    }
    if (!unfiltered && dayFilter) {
      const byDay = open.filter((t) => t.dueAt && localDay(t.dueAt) === dayFilter);
      return { label: `${dayFilter} 待办`, tasks: byDay };
    }
    if (!unfiltered && todayFilter === "ddl") {
      return { label: "逾期与临期", tasks: ddl(open) };
    }
    if (!unfiltered && todayFilter === "cooldown") {
      return { label: "冷却期可做", tasks: open.filter(cool) };
    }
    const todayOrOverdue = ddl(open).filter((t) => t.dueAt && localDay(t.dueAt) <= today);
    if (todayOrOverdue.length) {
      return { label: "今日重点", tasks: todayOrOverdue };
    }
    const rank = { urgent: 0, high: 1, medium: 2, low: 3 };
    const fallback = [...open].sort(
      (a, b) => rank[a.priority] - rank[b.priority] || Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
    );
    return { label: "近期待办", tasks: fallback.slice(0, 24) };
  }

  // ---- Render: Embedded Pomodoro Studio ----
  function renderPomodoroView(): HTMLElement {
    const wrap = el("div", "", "lg-pomo");
    const task = linkedTask();
    const today = localDay();
    const summary = data
      ? summarizeTodayFocus(data.items, data.workspaces, today, loadUnboundSessions())
      : { totalMinutes: 0, sessionCount: 0, completedTasks: [], byTask: [] };

    const head = el("div", "", "lg-pomo-head");
    head.append(
      el("small", `今日 ${summary.totalMinutes} 分钟 · ${summary.sessionCount} 轮`),
      btn(
        pomo.soundEnabled ? "提示音开" : "已静音",
        () => {
          pomo = { ...pomo, soundEnabled: !pomo.soundEnabled };
          savePomoPrefs(pomo);
          render();
        },
        "lg-mini-chip",
      ),
    );
    wrap.append(head);

    const presets = el("div", "", "lg-pomo-presets");
    for (const id of ["focus", "deep", "sprint", "custom"] as const) {
      const p = POMODORO_PRESETS[id];
      const b = btn(
        id === "custom" ? "自定义" : `${p.label} ${p.workMinutes}/${p.shortBreakMinutes}`,
        () => {
          pomo = selectPreset(pomo, id);
          savePomoPrefs(pomo);
          syncTrayLabel();
          render();
        },
        "lg-chip",
      );
      b.setAttribute("aria-pressed", String(pomo.presetId === id));
      b.disabled = pomo.status === "running";
      presets.append(b);
    }
    wrap.append(presets);

    if (pomo.presetId === "custom") {
      const pair = el("div", "", "lg-pair");
      const wIn = el("input");
      wIn.type = "number";
      wIn.min = "1";
      wIn.max = "180";
      wIn.value = String(pomo.workMinutes);
      wIn.setAttribute("aria-label", "自定义专注分钟");
      wIn.disabled = pomo.status === "running";
      const bIn = el("input");
      bIn.type = "number";
      bIn.min = "1";
      bIn.max = "60";
      bIn.value = String(pomo.shortBreakMinutes);
      bIn.setAttribute("aria-label", "自定义休息分钟");
      bIn.disabled = pomo.status === "running";
      const applyCustom = () => {
        pomo = selectPreset(pomo, "custom", {
          workMinutes: clampMinutes(Number(wIn.value), 1, 180),
          shortBreakMinutes: clampMinutes(Number(bIn.value), 1, 60),
        });
        savePomoPrefs(pomo);
        render();
      };
      wIn.onchange = applyCustom;
      bIn.onchange = applyCustom;
      const wl = el("label", "专注(分)");
      wl.append(wIn);
      const bl = el("label", "休息(分)");
      bl.append(bIn);
      pair.append(wl, bl);
      wrap.append(pair);
    }

    // Ring dial
    const dial = el("div", "", "lg-pomo-dial");
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 116 116");
    svg.setAttribute("class", "lg-pomo-ring");
    svg.setAttribute("aria-hidden", "true");
    const track = document.createElementNS(ns, "circle");
    track.setAttribute("cx", "58");
    track.setAttribute("cy", "58");
    track.setAttribute("r", String(RING_RADIUS));
    track.setAttribute("class", "lg-ring-track");
    const arc = document.createElementNS(ns, "circle");
    arc.setAttribute("cx", "58");
    arc.setAttribute("cy", "58");
    arc.setAttribute("r", String(RING_RADIUS));
    arc.setAttribute("class", "lg-ring-fill");
    arc.setAttribute("data-pomo-ring", "1");
    arc.style.strokeDasharray = String(RING_CIRCUMFERENCE);
    const prog = pomo.totalMs > 0 ? Math.max(0, Math.min(1, 1 - pomo.remainingMs / pomo.totalMs)) : 0;
    arc.style.strokeDashoffset = String(RING_CIRCUMFERENCE * (1 - prog));
    svg.append(track, arc);

    const center = el("div", "", "lg-dial-center");
    const timeEl = el("span", formatCountdown(pomo.remainingMs), "lg-dial-time");
    timeEl.dataset.pomoTime = "1";
    center.append(
      timeEl,
      el(
        "small",
        pomo.status === "finished"
          ? `${phaseLabel(pomo.phase)}已完成`
          : `${phaseLabel(pomo.phase)} · 第 ${pomo.completedWorkCount + 1} 轮`,
      ),
    );
    dial.append(svg, center);
    wrap.append(dial);

    // Task selector
    const sel = el("select");
    sel.setAttribute("aria-label", "番茄钟关联任务");
    sel.add(new Option("自由专注（不绑定任务）", ""));
    const open = openTasks();
    for (const t of open.slice(0, 40)) {
      const code = data ? displayShortCode(t, data.workspaces) : "";
      const spent = t.actualMinutes ? ` · 已投入${t.actualMinutes}分` : "";
      sel.add(new Option((code ? code + " " : "") + t.title + spent, t.id));
    }
    if (task && !open.some((t) => t.id === task.id)) {
      sel.add(new Option(task.title + "（已完成）", task.id));
    }
    sel.value = pomo.taskId ?? "";
    sel.onchange = () => {
      pomo = { ...pomo, taskId: sel.value || null };
      render();
    };
    wrap.append(sel);

    if (pomo.status === "finished" && lastFinishedPhase === "work") {
      const done = el("div", "", "lg-pomo-complete");
      done.append(
        el(
          "small",
          `本轮 ${lastFinishedMinutes} 分钟已计入${task ? "「" + task.title + "」" : "今日统计"}。`,
        ),
      );
      const row = el("div", "", "lg-pomo-controls");
      row.append(
        btn(`开始${phaseLabel(lastSuggestedPhase)}`, () => {
          lastFinishedPhase = null;
          pomo = startPomodoro(pomo, Date.now(), { phase: lastSuggestedPhase });
          ensureTicker();
          syncTrayLabel();
          render();
        }, "lg-btn primary"),
        ...(task && !["done", "archived"].includes(task.status)
          ? [
              btn("完成该任务", async () => {
                await completeOrAdvanceTask(task, "done");
                lastFinishedPhase = null;
                pomo = resetPomodoro(pomo, "work");
                syncTrayLabel();
                render();
              }, "lg-btn"),
            ]
          : []),
        btn("继续专注", () => {
          lastFinishedPhase = null;
          pomo = startPomodoro(pomo, Date.now(), { phase: "work" });
          ensureTicker();
          syncTrayLabel();
          render();
        }, "lg-btn"),
      );
      done.append(row);
      wrap.append(done);
    } else {
      const controls = el("div", "", "lg-pomo-controls");
      controls.append(
        btn(
          pomo.status === "running"
            ? "暂停"
            : pomo.status === "paused"
              ? "继续"
              : `开始${phaseLabel(pomo.phase)}`,
          togglePlayPause,
          "lg-btn primary",
        ),
      );
      if (pomo.status === "running" || pomo.status === "paused") {
        if (pomo.phase === "work") {
          controls.append(btn("结束并记录", () => void finishEarlyAndRecord(), "lg-btn"));
        }
        controls.append(
          btn("重置", () => {
            pomo = resetPomodoro(pomo, "work");
            stopTicker();
            syncTrayLabel();
            render();
          }, "lg-btn"),
        );
      } else {
        const nextP: PomodoroPhase = pomo.phase === "work" ? "short_break" : "work";
        controls.append(
          btn(pomo.phase === "work" ? "切到短休" : "切回专注", () => {
            pomo = resetPomodoro(pomo, nextP);
            syncTrayLabel();
            render();
          }, "lg-btn"),
        );
      }
      wrap.append(controls);
    }

    const copyBtn = btn(
      "复制今日工作专注摘要（排除游戏与生活）",
      async () => {
        if (!data) return;
        const workSummary = summarizeTodayFocus(
          data.items,
          data.workspaces,
          localDay(),
          loadUnboundSessions(),
          { excludePrivateDomains: true },
        );
        const md = formatDailyFocusMarkdown(localDay(), workSummary, data.workspaces);
        await copyToClipboard(md);
        notify("已复制今日工作专注摘要");
      },
      "lg-mini-chip",
    );
    copyBtn.style.justifySelf = "center";
    wrap.append(copyBtn);
    return wrap;
  }

  // ---- Render: In-Place Task Editor Subpage ----
  function renderTaskSubpage(taskId: string) {
    const task = data?.items.find((t) => t.id === taskId && !t.deletedAt);
    if (!task || !data) {
      subpage = null;
      render();
      return;
    }

    const base: RecordBaseline<Task> = store.baselineOf(task);
    const code = displayShortCode(task, data.workspaces);

    // Draggable Subpage Top Bar
    const top = el("div", "", "lg-topbar");
    top.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      if ((e.target as HTMLElement).closest("button")) return;
      void desktop.startDrag().catch(() => {});
    });

    const lead = el("div", "", "lg-sub-lead");
    lead.append(
      iconBtn("back", "返回列表", () => {
        subpage = null;
        render();
      }, { className: "lg-icon-btn" }),
      el("span", "编辑任务", "lg-sub-title"),
    );
    if (code) {
      const cBtn = btn(code, async () => {
        await copyToClipboard(code);
        notify("已复制短编号 " + code);
      }, "lg-code-chip");
      cBtn.title = "点击复制短编号";
      lead.append(cBtn);
    }

    const acts = el("div", "", "lg-bar-actions");
    if (task.recurrence) {
      acts.append(
        btn("跳过本次", async () => {
          await completeOrAdvanceTask(task, "skipped");
          subpage = null;
          render();
        }, "lg-mini-chip"),
      );
    }
    acts.append(
      iconBtn(
        "trash",
        "移入回收站",
        () => {
          showOverlay("删除任务", [el("p", `确定将「${task.title}」移入回收站？可在设置→数据与系统中恢复。`)], [
            btn("确认删除", async () => {
              await store.update(base, {
                ...task,
                deletedAt: new Date().toISOString(),
              });
              closeOverlay();
              subpage = null;
              await refresh();
              notify("已移入回收站");
            }, "lg-btn danger"),
          ]);
        },
        { className: "lg-icon-btn danger" },
      ),
    );
    top.append(lead, acts);

    // Form Body
    const page = el("div", "", "lg-subpage");
    const form = el("form", "", "lg-form-grid");
    const errEl = el("div", "", "lg-alert-bar");
    errEl.hidden = true;

    const titleIn = el("input");
    titleIn.value = task.title;
    titleIn.required = true;
    titleIn.placeholder = "任务标题";
    titleIn.setAttribute("aria-label", "标题");

    const statusSel = el("select");
    statusSel.setAttribute("aria-label", "状态");
    for (const [v, t] of [
      ["inbox", "收集箱"],
      ["todo", "待办"],
      ["in_progress", "进行中"],
      ["done", "已完成"],
    ] as const) {
      statusSel.add(new Option(t, v));
    }
    statusSel.value = task.status === "archived" ? "todo" : task.status;

    const prioSel = el("select");
    prioSel.setAttribute("aria-label", "优先级");
    for (const [v, t] of Object.entries(PRIORITY_LABELS)) {
      prioSel.add(new Option(t, v));
    }
    prioSel.value = task.priority;

    const wsSel = el("select");
    wsSel.setAttribute("aria-label", "所属项目");
    wsSel.add(new Option("收集箱", ""));
    for (const w of activeProjects()) {
      wsSel.add(new Option(`${w.name} · ${domainName(w)}`, w.id));
    }
    wsSel.value = task.workspaceId ?? "";

    const due = datePicker(task.dueAt);

    const tagsIn = el("input");
    tagsIn.value = task.tags.join(", ");
    tagsIn.placeholder = "逗号分隔，如：论文, 实验";
    tagsIn.setAttribute("aria-label", "标签");

    const coolCb = el("input", "", "lg-check");
    coolCb.type = "checkbox";
    coolCb.checked = task.cooldownFriendly;

    const notesIn = el("textarea");
    notesIn.value = task.notes;
    notesIn.placeholder = "备注、上下文或链接…";
    notesIn.setAttribute("aria-label", "备注");

    // Reused full planning widget (recurrence, reminder, estimate, actualMinutes, energy, host, blocked)
    const plan = taskPlanning(task, data.meta.preferences.reminders);
    const planDetails = el("details");
    const planSum = el("summary", "提醒、重复、估时与实际专注");
    planDetails.append(planSum, plan.scopeLabel, ...plan.fields);

    const titleLbl = el("label", "标题");
    titleLbl.append(titleIn);
    const pair1 = el("div", "", "lg-pair");
    const stLbl = el("label", "状态");
    stLbl.append(statusSel);
    const prLbl = el("label", "优先级");
    prLbl.append(prioSel);
    pair1.append(stLbl, prLbl);

    const wsLbl = el("label", "所属项目");
    wsLbl.append(wsSel);
    const tagLbl = el("label", "标签");
    tagLbl.append(tagsIn);
    const coolLbl = el("label");
    coolLbl.append(coolCb, "冷却期可做（低精力或等待期）");
    const notesLbl = el("label", "备注");
    notesLbl.append(notesIn);

    form.append(errEl, titleLbl, due.group, pair1, wsLbl);

    // Linked Obsidian Note Card
    const noteLink = getObsidianNoteLink(task);
    if (noteLink) {
      const noteBlock = el("div", "", "lg-section-block");
      const nh = el("div", "", "lg-section-title");
      nh.append(el("strong", "关联 Obsidian 原文"), el("small", `L${noteLink.line}`));
      const nLoc = el("small", formatNoteLocation(noteLink) + (noteLink.heading ? " · " + noteLink.heading : ""));
      const nActs = el("div", "", "lg-modal-actions");
      nActs.append(
        btn("在 Obsidian 打开", () => void verifyAndOpenTaskNote(task, "obsidian"), "lg-mini-chip"),
        btn("默认应用", () => void verifyAndOpenTaskNote(task, "file"), "lg-mini-chip"),
        btn("核验定位", () => void verifyAndOpenTaskNote(task, "verify-only"), "lg-mini-chip"),
      );
      noteBlock.append(nh, nLoc, nActs);
      form.append(noteBlock);
    }

    form.append(tagLbl, coolLbl, planDetails, notesLbl);
    page.append(form);

    function buildDraft(reference: Task): Task {
      const title = titleIn.value.trim();
      if (!title) throw Error("请填写任务标题");
      const nextWsId = wsSel.value || null;
      let nextStatus = statusSel.value as Task["status"];
      if (nextWsId && nextStatus === "inbox") nextStatus = "todo";
      if (!nextWsId && nextStatus === "todo") nextStatus = "inbox";
      const tags = tagsIn.value
        .split(/[,，]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const rawDraft: Task = {
        ...reference,
        title,
        status: nextStatus,
        completedAt:
          nextStatus === "done"
            ? (reference.completedAt ?? new Date().toISOString())
            : null,
        dueAt: due.value(),
        priority: prioSel.value as Task["priority"],
        workspaceId: nextWsId,
        shortCode:
          nextWsId !== reference.workspaceId && data
            ? nextShortCode(data.items, data.workspaces, nextWsId)
            : reference.shortCode,
        tags,
        cooldownFriendly: coolCb.checked,
        notes: notesIn.value,
        lastModifiedBy: "desktop",
      };
      return plan.apply(reference, rawDraft);
    }

    async function saveTask(useBase: RecordBaseline<Task>, candidate: Task) {
      errEl.hidden = true;
      try {
        await store.update(useBase, candidate);
        subpage = null;
        await refresh();
        notify("已保存任务");
      } catch (e) {
        if (e instanceof StoreWriteError && (e.reason === "conflict" || e.reason === "deleted")) {
          const remote = e.parseTask();
          showTaskConflictOverlay(useBase.record, candidate, remote, e.reason);
          return;
        }
        errEl.textContent = String(e);
        errEl.hidden = false;
      }
    }

    function showTaskConflictOverlay(
      baseTask: Task,
      draftTask: Task,
      latestTask: Task | null,
      reason: "conflict" | "deleted",
    ) {
      const nodes: HTMLElement[] = [
        el(
          "p",
          reason === "deleted"
            ? "该任务已在另一端被删除，你的本地草稿已完整保留。"
            : "该任务已在另一端（如 Orca）更新，以下是字段级差异：",
        ),
      ];
      if (latestTask) {
        const diffs = diffTasks(baseTask, latestTask, draftTask);
        if (diffs.length) {
          const list = el("div", "", "lg-diff-list");
          for (const d of diffs.slice(0, 8)) {
            const item = el("div", "", "lg-diff-item");
            item.append(
              el("strong", FIELD_LABELS[d.field] + (d.bothChanged ? "（双方均修改）" : "")),
              el("small", `他端：${JSON.stringify(d.latest)} · 我的草稿：${JSON.stringify(d.draft)}`),
            );
            list.append(item);
          }
          nodes.push(list);
        }
      }
      const actions: HTMLElement[] = [];
      if (latestTask && reason === "conflict") {
        actions.push(
          btn("合并保存（保留非冲突改动）", async () => {
            try {
              const merged = applyDraftToLatest(baseTask, latestTask, draftTask);
              closeOverlay();
              await saveTask(store.baselineOf(latestTask), merged);
            } catch (err) {
              notify(String(err));
            }
          }, "lg-btn primary"),
          btn("载入最新版本", async () => {
            closeOverlay();
            editor = undefined;
            await refresh();
          }, "lg-btn"),
        );
      }
      actions.push(
        btn("另存为新副本", async () => {
          if (!data) return;
          const fresh = capture(draftTask.title + "（副本）", draftTask.workspaceId);
          await store.create({
            ...draftTask,
            id: fresh.id,
            revision: 1,
            createdAt: fresh.createdAt,
            updatedAt: fresh.updatedAt,
            deletedAt: null,
            shortCode: nextShortCode(data.items, data.workspaces, draftTask.workspaceId),
            lastModifiedBy: "desktop",
          });
          closeOverlay();
          subpage = null;
          await refresh();
          notify("已另存为新副本");
        }, "lg-btn"),
        btn("复制草稿", async () => {
          await copyToClipboard(`${draftTask.title}\n${draftTask.notes}`);
          notify("已复制草稿");
        }, "lg-btn"),
      );
      showOverlay("检测到双端版本冲突", nodes, actions);
    }

    const doSubmit = async () => {
      try {
        const draft = buildDraft(task);
        await saveTask(base, draft);
      } catch (e) {
        errEl.textContent = String(e);
        errEl.hidden = false;
      }
    };
    form.onsubmit = (e) => {
      e.preventDefault();
      void doSubmit();
    };

    const foot = el("div", "", "lg-sub-foot");
    const goPomo = btn("番茄专注", () => startWorkForTask(task.id), "lg-btn lg-foot-left");
    foot.append(
      goPomo,
      btn("取消", () => {
        subpage = null;
        render();
      }, "lg-btn"),
      btn("保存", () => void doSubmit(), "lg-btn primary"),
    );

    mountEditor(top, page, foot);
  }

  // ---- Render: In-Place Project Detail & Resume Last Work Subpage ----
  function renderProjectSubpage(projectId: string) {
    const proj = data?.workspaces.find((w) => w.id === projectId && !w.deletedAt);
    if (!proj || !data) {
      subpage = null;
      render();
      return;
    }

    const top = el("div", "", "lg-topbar");
    top.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      if ((e.target as HTMLElement).closest("button")) return;
      void desktop.startDrag().catch(() => {});
    });
    const lead = el("div", "", "lg-sub-lead");
    lead.append(
      iconBtn("back", "返回项目列表", () => {
        subpage = null;
        render();
      }, { className: "lg-icon-btn" }),
      el("span", proj.name, "lg-sub-title sensitive-text"),
    );

    const acts = el("div", "", "lg-bar-actions");
    acts.append(
      iconBtn("pin", proj.pinned ? "取消置顶项目" : "置顶项目", async () => {
        await store.update(store.baselineOf(proj), { ...proj, pinned: !proj.pinned });
        await refresh();
      }, { active: proj.pinned, className: "lg-icon-btn" }),
      iconBtn("pause", proj.paused ? "恢复项目" : "暂停项目", async () => {
        await store.update(store.baselineOf(proj), { ...proj, paused: !proj.paused });
        await refresh();
      }, { active: Boolean(proj.paused), className: "lg-icon-btn" }),
      iconBtn("edit", "编辑项目", () => openProjectEditSubpage(proj.id), {
        className: "lg-icon-btn",
      }),
      iconBtn("archive", "归档项目", () => {
        showOverlay("归档项目", [el("p", `归档「${proj.name}」后可在设置→数据与系统中随时恢复。`)], [
          btn("确认归档", async () => {
            await store.update(store.baselineOf(proj), {
              ...proj,
              archivedAt: new Date().toISOString(),
            });
            closeOverlay();
            subpage = null;
            await refresh();
            notify("已归档项目");
          }, "lg-btn danger"),
        ]);
      }, { className: "lg-icon-btn" }),
    );
    top.append(lead, acts);

    const page = el("div", "", "lg-subpage");
    if (proj.goal) {
      page.append(el("small", `${domainName(proj)} · ${proj.goal}`, "lg-proj-sub sensitive-text"));
    }

    // 1. Resume Last Work Card
    const rc = proj.recentContext;
    const next = resolveNextStep(proj, data.items, data.workspaces);
    const resumeBlock = el("div", "", "lg-section-block");
    const rHead = el("div", "", "lg-section-title");
    rHead.append(
      el("strong", "继续上次工作"),
      el("small", formatContextDate(rc?.updatedAt) || "手动记录"),
    );
    resumeBlock.append(rHead);

    const dl = el("dl", "", "lg-resume-dl");
    if (rc?.doneSummary.trim()) {
      dl.append(el("dt", "已完成"), el("dd", rc.doneSummary.trim(), "sensitive-text"));
    }
    if (rc?.blockers.trim()) {
      dl.append(el("dt", "待确认"), el("dd", rc.blockers.trim(), "sensitive-text"));
    }
    if (next.kind === "task") {
      const dd = el("dd");
      dd.append(
        btn(`${next.code} ${next.text}`, () => openTaskSubpage(next.task.id), "lg-row-title sensitive-text"),
      );
      dl.append(el("dt", "下一步"), dd);
    } else if (next.kind === "text") {
      dl.append(el("dt", "下一步"), el("dd", next.text, "sensitive-text"));
    } else if (next.kind === "completed") {
      dl.append(el("dt", "下一步"), el("dd", `已完成：${next.task.title}（建议更新）`, "sensitive-text"));
    }
    if (dl.children.length) {
      resumeBlock.append(dl);
    } else {
      resumeBlock.append(el("small", "尚未记录上次进展，离开前写一句下次秒接上。", "lg-proj-sub"));
    }

    const rActs = el("div", "", "lg-modal-actions");
    rActs.append(
      btn("更新进展", () => openContextEditorOverlay(proj), "lg-mini-chip"),
      btn("添加资料", () => openResourceEditorOverlay(proj), "lg-mini-chip"),
    );
    resumeBlock.append(rActs);
    page.append(resumeBlock);

    // 2. Local Resources List
    const resources = projectResources(proj);
    if (resources.length) {
      const resBlock = el("div", "", "lg-section-block");
      const rh = el("div", "", "lg-section-title");
      rh.append(el("strong", "本机资料与仓库"), el("small", `${resources.length} 项`));
      const rList = el("div", "", "lg-resource-list");
      for (const entry of resources) {
        const st = resourceCache.get(resourceCheckKey(toResourceCheckInput(entry)))?.status;
        const rRow = el("div", "", "lg-resource-row");
        const rBtn = btn(
          `[${resourceKindLabels[entry.kind]}] ${entry.label}`,
          () => void launchProjectResource(proj, entry),
          "lg-resource-btn sensitive-text",
        );
        rBtn.title = entry.target;
        const badgeText = st
          ? !st.exists
            ? "失效"
            : st.branchChanged
              ? `分支 ${st.branch}`
              : st.branch || "可用"
          : "打开";
        const badge = el("span", badgeText, "lg-resource-badge" + (st && (!st.exists || st.branchChanged) ? " warn" : ""));
        rRow.append(rBtn, badge);
        rList.append(rRow);
      }
      resBlock.append(rh, rList);
      page.append(resBlock);
    }

    // 3. Project Tasks + Inline Quick Add
    const pTasks = openTasks().filter((t) => t.workspaceId === proj.id);
    const tHead = el("div", "", "lg-sec-head");
    tHead.append(el("small", `项目待办 · ${pTasks.length}`));
    page.append(tHead);

    const addForm = el("form", "", "lg-capture");
    const addIn = el("input");
    addIn.placeholder = `给「${proj.name}」记一条待办…`;
    addIn.setAttribute("aria-label", "给当前项目添加任务");
    const addSub = el("button", "", "lg-cap-submit");
    addSub.type = "submit";
    addSub.setAttribute("aria-label", "提交项目任务");
    addSub.append(svgIcon("plus"));
    addForm.onsubmit = async (e) => {
      e.preventDefault();
      if (!addIn.value.trim()) return;
      await createQuickTask(addIn.value, proj.id, false);
    };
    addForm.append(addIn, addSub);
    page.append(addForm);

    if (!pTasks.length) {
      page.append(el("div", "该项目下暂无未完成待办", "lg-empty"));
    } else {
      for (const t of pTasks) page.append(renderTaskRow(t));
    }

    shell.replaceChildren(top, page, toastEl, overlayEl);
  }

  function openContextEditorOverlay(proj: Space) {
    const rc = proj.recentContext;
    const doneIn = el("textarea");
    doneIn.value = rc?.doneSummary ?? "";
    doneIn.placeholder = "上次完成了什么？";
    const blockIn = el("textarea");
    blockIn.value = rc?.blockers ?? "";
    blockIn.placeholder = "卡在哪一步 / 待确认什么？";
    const nextSel = el("select");
    nextSel.add(new Option("不绑定任务（使用下方短句）", ""));
    for (const t of openTasks().filter((x) => x.workspaceId === proj.id)) {
      nextSel.add(new Option(`${displayShortCode(t, data!.workspaces)} ${t.title}`, t.id));
    }
    nextSel.value = rc?.nextStepTaskId ?? "";
    const nextTxt = el("input");
    nextTxt.value = rc?.nextStepText ?? "";
    nextTxt.placeholder = "离开前留一句下次第一步…";

    const grid = el("div", "", "lg-form-grid");
    const l1 = el("label", "已完成");
    l1.append(doneIn);
    const l2 = el("label", "待确认 / 阻塞");
    l2.append(blockIn);
    const l3 = el("label", "下一步（优先引用任务）");
    l3.append(nextSel);
    const l4 = el("label", "或留一句短句");
    l4.append(nextTxt);
    grid.append(l1, l2, l3, l4);

    showOverlay("更新进展 · " + proj.name, [grid], [
      btn("保存进展", async () => {
        await updateProjectContext(proj, {
          doneSummary: doneIn.value.trim(),
          blockers: blockIn.value.trim(),
          nextStepTaskId: nextSel.value || null,
          nextStepText: nextSel.value ? "" : nextTxt.value.trim(),
        });
        closeOverlay();
        notify("已更新项目上下文");
      }, "lg-btn primary"),
    ]);
  }

  // ---- Render: In-Place Project Create / Edit Subpage ----
  function renderProjectEditSubpage(projectId?: string) {
    const existing = projectId
      ? data?.workspaces.find((w) => w.id === projectId && !w.deletedAt)
      : undefined;

    const top = el("div", "", "lg-topbar");
    top.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      if ((e.target as HTMLElement).closest("button")) return;
      void desktop.startDrag().catch(() => {});
    });
    const lead = el("div", "", "lg-sub-lead");
    lead.append(
      iconBtn("back", "返回", () => {
        subpage = existing ? { kind: "project", id: existing.id } : null;
        render();
      }, { className: "lg-icon-btn" }),
      el("span", existing ? "编辑项目" : "新建项目", "lg-sub-title"),
    );
    top.append(lead);

    const page = el("div", "", "lg-subpage");
    const form = el("form", "", "lg-form-grid");
    const errEl = el("div", "", "lg-alert-bar");
    errEl.hidden = true;

    const nameIn = el("input");
    nameIn.required = true;
    nameIn.maxLength = 60;
    nameIn.value = existing?.name ?? "";
    nameIn.placeholder = "例如：大论文 / Quiver";
    nameIn.setAttribute("aria-label", "项目名称");

    const domSel = el("select");
    domSel.setAttribute("aria-label", "所属领域");
    domSel.add(new Option("未分类", ""));
    for (const d of domains()) domSel.add(new Option(d.label, d.id));
    domSel.value = existing?.domainId ?? (projectDomain || "");

    const prefixIn = el("input");
    prefixIn.maxLength = 8;
    prefixIn.value = existing?.codePrefix ?? "";
    prefixIn.placeholder =
      "留空自动生成：" + (existing ? projectCodePrefix({ ...existing, codePrefix: undefined }) : "PRJ");
    prefixIn.setAttribute("aria-label", "短编号前缀");

    const goalIn = el("textarea");
    goalIn.value = existing?.goal ?? "";
    goalIn.placeholder = "项目目标或里程碑（可选）";
    goalIn.setAttribute("aria-label", "项目目标");

    const l1 = el("label", "项目名称");
    l1.append(nameIn);
    const l2 = el("label", "领域");
    l2.append(domSel);
    const l3 = el("label", "短编号前缀（如 PAPER）");
    l3.append(prefixIn);
    const l4 = el("label", "项目目标");
    l4.append(goalIn);
    form.append(errEl, l1, l2, l3, l4);
    page.append(form);

    const doSave = async () => {
      errEl.hidden = true;
      const cleanName = nameIn.value.trim();
      if (!cleanName) {
        errEl.textContent = "请填写项目名称";
        errEl.hidden = false;
        return;
      }
      const cleanPrefix = normalizeCodePrefix(prefixIn.value) || undefined;
      try {
        if (existing) {
          const base = store.baselineOf(existing);
          const draft: Space = {
            ...existing,
            name: cleanName,
            domainId: domSel.value || undefined,
            codePrefix: cleanPrefix,
            goal: goalIn.value.trim(),
            lastModifiedBy: "desktop",
          };
          try {
            await store.update(base, draft);
          } catch (e) {
            if (e instanceof StoreWriteError && e.reason === "conflict") {
              const latest = e.parseSpace();
              if (latest) {
                const merged = applySpaceDraftToLatest(existing, latest, draft);
                await store.update(store.baselineOf(latest), merged);
              } else throw e;
            } else throw e;
          }
          subpage = { kind: "project", id: existing.id };
          await refresh();
          notify("已保存项目");
        } else {
          const created = {
            ...space(cleanName),
            domainId: domSel.value || undefined,
            codePrefix: cleanPrefix,
            goal: goalIn.value.trim(),
            lastModifiedBy: "desktop",
          };
          await store.create(created);
          activeTab = "projects";
          subpage = { kind: "project", id: created.id };
          await refresh();
          notify("已新建项目");
        }
      } catch (e) {
        errEl.textContent = String(e);
        errEl.hidden = false;
      }
    };
    form.onsubmit = (e) => {
      e.preventDefault();
      void doSave();
    };

    const foot = el("div", "", "lg-sub-foot");
    foot.append(
      btn("取消", () => {
        subpage = existing ? { kind: "project", id: existing.id } : null;
        render();
      }, "lg-btn"),
      btn("保存", () => void doSave(), "lg-btn primary"),
    );

    mountEditor(top, page, foot);
  }

  // Keep dirty controls and their original revision/hash together. A state broadcast
  // or filesystem refresh must not turn an edited draft into a new, clean form.
  function mountEditor(top: HTMLElement, page: HTMLElement, foot: HTMLElement) {
    const route = subpage;
    const nodes = [top, page, foot];
    const remember = () => { editor = { route, nodes }; };
    const form = page.querySelector("form");
    form?.addEventListener("input", remember);
    form?.addEventListener("change", remember);
    // The date shortcuts populate selects programmatically.
    form?.querySelector("fieldset")?.addEventListener("click", remember);
    shell.replaceChildren(...nodes, toastEl, overlayEl);
  }

  function latestProject() {
    return activeProjects()
      .filter((w) => !w.paused && hasRecentContext(w))
      .sort((a, b) =>
        Date.parse(b.recentContext?.updatedAt ?? b.updatedAt) -
          Date.parse(a.recentContext?.updatedAt ?? a.updatedAt) || projectOrder(a, b),
      )[0];
  }

  function publishScene() {
    if (!publish) return;
    if (!winState.liubai) return publish(null);
    const view: DesktopScene = {
      scale: liubaiScreen(winState)?.scale,
      private: winState.privacyBlur, light: winState.ink === "light",
      heading: "今日", tasks: [], count: 0, project: "", step: "", focus: "",
    };
    if (!view.private && data) {
      const { label, tasks } = pickTodayTasks(true);
      view.heading = label;
      view.count = tasks.length;
      view.tasks = tasks.slice(0, 3).map((t) => t.title);
      const project = latestProject() ?? activeProjects().find((w) => !w.paused && w.id === tasks[0]?.workspaceId);
      if (project) {
        view.project = project.name;
        const next = resolveNextStep(project, data.items, data.workspaces);
        if (next.kind === "task" || next.kind === "text") view.step = next.text;
      }
      if (pomo.status === "running" || pomo.status === "paused") {
        const label = pomo.status === "paused" ? "已暂停" : phaseLabel(pomo.phase);
        view.focus = label + " · " + Math.ceil(pomo.remainingMs / 60000) + " 分钟";
      }
    }
    publish(view);
  }

  // ---- Main Render ----
  function render() {
    publishScene();
    applyVisuals();
    if (editor && subpage !== editor.route) editor = undefined;

    // Mini Pill Mode
    if (winState.miniPill) {
      shell.replaceChildren(renderMiniPill(), toastEl, overlayEl);
      return;
    }

    if (editor) {
      if (!editor.nodes[0].isConnected) {
        shell.replaceChildren(...editor.nodes, toastEl, overlayEl);
      }
      return;
    }

    // In-Place Subpages (replace top bar with draggable glass subpage header)
    if (subpage?.kind === "task") {
      renderTaskSubpage(subpage.id);
      return;
    }
    if (subpage?.kind === "project") {
      renderProjectSubpage(subpage.id);
      return;
    }
    if (subpage?.kind === "project-edit") {
      renderProjectEditSubpage(subpage.id);
      return;
    }

    const prevQuick = document.getElementById("widget-quick-input") as HTMLInputElement | null;
    const quickWasFocused = prevQuick && document.activeElement === prevQuick;
    const prevSearch = document.getElementById("widget-search-input") as HTMLInputElement | null;
    const searchWasFocused = prevSearch && document.activeElement === prevSearch;

    const nodes: HTMLElement[] = [];

    // 1. Minimalist Apple Liquid Glass Drag Top Bar (5 light icons + subtle hide)
    const top = el("div", "", "lg-topbar");
    top.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      if ((e.target as HTMLElement).closest("button, input, select")) return;
      void desktop.startDrag().catch(() => {});
    });

    const clockWrap = el("div", "", "lg-clock-wrap");
    const clockEl = el("strong", "", "lg-clock lg-clock-live");
    const dateEl = el("span", "", "lg-date lg-date-live");
    clockWrap.append(clockEl, dateEl);

    const actions = el("div", "", "lg-bar-actions");
    actions.append(
      iconBtn(
        "contrast",
        winState.ink === "dark" ? "切换浅色白字" : "切换深色墨字（适配亮色壁纸）",
        () => void toggleInk(),
        { active: winState.ink === "dark", className: "lg-icon-btn" },
      ),
      iconBtn("pill", "折叠为极简胶囊条 (M)", () => void setMiniPill(true), {
        className: "lg-icon-btn",
      }),
      iconBtn(
        winState.privacyBlur ? "eyeOff" : "eye",
        winState.privacyBlur ? "关闭隐私防窥 (P)" : "开启隐私防窥 (P)",
        () => void togglePrivacyBlur(),
        { active: winState.privacyBlur, className: "lg-icon-btn" },
      ),
      iconBtn(
        "pin",
        winState.windowLayer === "top"
          ? "当前始终置顶 · 点击取消置顶"
          : winState.windowLayer === "bottom"
            ? "当前始终置于最底端 · 点击切换为置顶"
            : "窗口置顶（设置中可设始终置底）",
        () => void togglePin(),
        {
          active: winState.windowLayer === "top",
          className: "lg-icon-btn lg-pin",
        },
      ),
      iconBtn("sliders", "打开设置", () => void desktop.openSettings("appearance"), {
        className: "lg-icon-btn",
      }),
      iconBtn("hide", winState.liubai ? "返回留白桌面" : "隐藏挂件到托盘", () => void desktop.hideWindow(), {
        className: "lg-icon-btn",
      }),
    );
    if (winState.material === "ink") {
      const landscape = el("div", "", "ink-horizon");
      landscape.append(dayLandscape(), actions);
      top.append(clockWrap, landscape);
    } else {
      top.append(clockWrap, actions);
    }
    formatClock(clockEl, dateEl);
    nodes.push(top);

    if (subpageError) {
      nodes.push(el("div", subpageError, "lg-alert-bar"));
    }

    // Reuse the selection for the header so Ink doesn't repeat the first deadline.
    const selection = data && activeTab === "today" ? pickTodayTasks() : null;
    let listFocus: HTMLButtonElement | undefined;
    // 2. Context / DDL Strip + Today Focus Chip (in Today view)
    if (data && activeTab === "today") {
      const open = openTasks();
      const soonDdl = ddl(open)[0];
      const todayFocus = summarizeTodayFocus(
        data.items,
        data.workspaces,
        localDay(),
        loadUnboundSessions(),
      );
      const activeProj = latestProject();

      const strip = el("div", "", "lg-context-strip");
      let leftBtn: HTMLElement | null = null;
      if (soonDdl?.dueAt) {
        const left = remaining(localDay(soonDdl.dueAt));
        const tag = left < 0 ? `逾期${-left}天` : left === 0 ? "今天截止" : `${left}天后`;
        const b = btn(`${soonDdl.title} · ${tag}`, () => openTaskSubpage(soonDdl.id), "lg-ddl-btn sensitive-text");
        b.title = `${soonDdl.title}（${localDay(soonDdl.dueAt)}）`;
        leftBtn = b;
      } else if (activeProj) {
        const next = resolveNextStep(activeProj, data.items, data.workspaces);
        if (next.kind === "task" || next.kind === "text") {
          const text = `${activeProj.name} · ${next.text}`;
          const b = btn(
            text,
            () => (next.kind === "task" ? openTaskSubpage(next.task.id) : openProjectSubpage(activeProj.id)),
            "lg-ddl-btn sensitive-text",
          );
          b.title = text;
          leftBtn = b;
        }
      }

      const focusChip = btn(
        todayFocus.totalMinutes > 0 ? `专注 ${todayFocus.totalMinutes} 分` : "开始番茄",
        () => {
          activeTab = "pomodoro";
          render();
        },
        "lg-focus-badge",
      );
      if (winState.material === "ink" && (!leftBtn || selection?.tasks.includes(soonDdl))) {
        listFocus = focusChip;
      } else {
        strip.append(leftBtn ?? el("span", "今日清透专注", "lg-date"), focusChip);
        nodes.push(strip);
      }

      // Compact On-Demand Glass Trigger Pills (Calendar / Focus / Search / Filter)
      const pills = el("div", "", "lg-tool-pills");
      const toggleDrawer = (which: TodayDrawer) => {
        todayDrawer = todayDrawer === which ? "" : which;
        render();
        if (todayDrawer === "search") {
          document.getElementById("widget-search-input")?.focus();
        }
      };

      const calBtn = btn("周历", () => toggleDrawer("calendar"), "lg-chip");
      calBtn.prepend(svgIcon("calendar"));
      calBtn.setAttribute("aria-pressed", String(todayDrawer === "calendar" || Boolean(dayFilter)));

      const focusBtn = btn("专注推荐", () => toggleDrawer("focus"), "lg-chip");
      focusBtn.prepend(svgIcon("sparkles"));
      focusBtn.setAttribute("aria-pressed", String(todayDrawer === "focus"));

      const searchBtn = btn("搜索", () => toggleDrawer("search"), "lg-chip");
      searchBtn.prepend(svgIcon("search"));
      searchBtn.setAttribute("aria-pressed", String(todayDrawer === "search" || Boolean(searchQuery)));

      const filterLabels: Record<TodayFilter, string> = {
        all: "筛选",
        ddl: "逾期·临期",
        cooldown: "冷却期",
      };
      const filterBtn = btn(
        filterLabels[todayFilter],
        () => {
          const order: TodayFilter[] = ["all", "ddl", "cooldown"];
          todayFilter = order[(order.indexOf(todayFilter) + 1) % order.length];
          render();
        },
        "lg-chip",
      );
      filterBtn.prepend(svgIcon("filter"));
      filterBtn.setAttribute("aria-pressed", String(todayFilter !== "all"));

      pills.append(calBtn, focusBtn, searchBtn, filterBtn);
      nodes.push(pills);

      // Expandable On-Demand Glass Drawer
      if (todayDrawer === "calendar") {
        const drawer = el("div", "", "lg-drawer");
        drawCal(openTasks());
        // Highlight selected day button if active
        for (const db of calHost.querySelectorAll<HTMLButtonElement>(".dates button")) {
          db.classList.toggle("selected-day", Boolean(dayFilter && db.dataset.day === dayFilter));
        }
        drawer.append(calHost);
        nodes.push(drawer);
      } else if (todayDrawer === "focus") {
        const drawer = el("div", "", "lg-drawer");
        drawer.append(
          focusPicker(data, "desktop", todayFilter === "cooldown", (id) => {
            todayDrawer = "";
            openTaskSubpage(id);
          }),
        );
        nodes.push(drawer);
      } else if (todayDrawer === "search") {
        const drawer = el("div", "", "lg-drawer");
        const row = el("div", "", "lg-search-row");
        const sIn = el("input");
        sIn.id = "widget-search-input";
        sIn.type = "search";
        sIn.placeholder = "搜索标题、短编号、标签或备注…";
        sIn.setAttribute("aria-label", "搜索待办");
        sIn.value = searchQuery;
        sIn.oninput = () => {
          searchQuery = sIn.value;
          render();
        };
        row.append(sIn);
        if (searchQuery) {
          row.append(
            iconBtn("close", "清空搜索", () => {
              searchQuery = "";
              render();
            }, { className: "lg-icon-btn" }),
          );
        }
        drawer.append(row);
        nodes.push(drawer);
      }

      if (dayFilter) {
        const banner = el("div", "", "lg-day-banner");
        banner.append(
          el("span", `按日筛选：${dayFilter}`),
          btn("清除日期", () => {
            dayFilter = "";
            render();
          }, "lg-mini-chip"),
        );
        nodes.push(banner);
      }
    }

    // 3. Scrollable Main Body
    const body = el("div", "", "lg-body");
    if (!data) {
      body.append(el("div", "正在读取本地任务…", "lg-empty"));
    } else if (activeTab === "pomodoro") {
      body.append(renderPomodoroView());
    } else if (activeTab === "projects") {
      const domBar = el("div", "", "lg-domain-bar");
      const allBtn = btn("全部", () => {
        projectDomain = "";
        render();
      }, "lg-chip");
      allBtn.setAttribute("aria-pressed", String(!projectDomain));
      domBar.append(allBtn);
      for (const d of domains()) {
        const db = btn(d.label, () => {
          projectDomain = projectDomain === d.id ? "" : d.id;
          render();
        }, "lg-chip");
        db.setAttribute("aria-pressed", String(projectDomain === d.id));
        domBar.append(db);
      }
      body.append(domBar);

      const actRow = el("div", "", "lg-proj-actions");
      const addProj = btn("新建项目", () => openProjectEditSubpage(), "lg-chip");
      addProj.prepend(svgIcon("plus"));
      const obsBtn = btn("Obsidian 索引导入", () => void desktop.openSettings("obsidian"), "lg-chip");
      obsBtn.prepend(svgIcon("note"));
      actRow.append(addProj, obsBtn);
      body.append(actRow);

      const list = activeProjects().filter(
        (w) => !projectDomain || (w.domainId ?? "") === projectDomain,
      );
      if (!list.length) {
        body.append(el("div", "当前领域暂无项目，点击上方新建一个吧", "lg-empty"));
      } else {
        const open = openTasks();
        for (const w of list) {
          const pRow = el("div", "", "lg-proj-row");
          const count = open.filter((t) => t.workspaceId === w.id).length;
          const next = resolveNextStep(w, data.items, data.workspaces);
          const subText =
            next.kind === "task"
              ? `下一步：${next.code} ${next.text}`
              : next.kind === "text"
                ? `下一步：${next.text}`
                : w.goal || `${domainName(w)} · ${count} 项未完成`;
          const mainBtn = btn("", () => openProjectSubpage(w.id), "lg-proj-main");
          const headLine = el("div", "", "lg-proj-head");
          headLine.append(
            el("strong", (w.paused ? "[暂停] " : "") + w.name, "sensitive-text"),
            el("small", String(count)),
          );
          mainBtn.append(headLine, el("span", subText, "lg-proj-sub sensitive-text"));
          pRow.append(mainBtn);
          if (next.kind === "task") {
            pRow.append(
              iconBtn("clock", "番茄专注 " + next.text, () => startWorkForTask(next.task.id), {
                className: "lg-row-act",
              }),
            );
          }
          body.append(pRow);
        }
      }
    } else if (activeTab === "inbox") {
      const inboxTasks = openTasks().filter((t) => !t.workspaceId);
      const sec = el("div", "", "lg-sec-head");
      sec.append(el("small", `收集箱 · ${inboxTasks.length}`));
      body.append(sec);
      if (!inboxTasks.length) {
        body.append(el("div", "收集箱已清空", "lg-empty"));
      } else {
        for (const t of inboxTasks) body.append(renderTaskRow(t, { showAssign: true }));
      }
    } else {
      const { label, tasks } = selection ?? pickTodayTasks();
      const sec = el("div", "", "lg-sec-head");
      sec.append(el("small", `${label} · ${tasks.length}`));
      if (listFocus) {
        listFocus.prepend(svgIcon("clock"));
        sec.append(listFocus);
      }
      body.append(sec);
      if (!tasks.length) {
        body.append(
          el(
            "div",
            searchQuery || dayFilter || todayFilter !== "all"
              ? "当前筛选条件下没有待办"
              : "今天暂无待办，在下方直接记一条",
            "lg-empty",
          ),
        );
      } else {
        for (const t of tasks) body.append(renderTaskRow(t));
      }
    }
    nodes.push(body);

    // 4. Compact Running Timer Strip when Pomodoro is running on non-Pomodoro tab
    if (pomo.status !== "idle" && activeTab !== "pomodoro") {
      const task = linkedTask();
      const strip = el("div", "", "lg-running-strip");
      const info = el("div", "", "lg-running-info");
      const tSpan = el("strong", formatCountdown(pomo.remainingMs));
      tSpan.dataset.pomoTime = "1";
      info.append(
        tSpan,
        el("small", phaseLabel(pomo.phase) + (task ? " · " + task.title : ""), "sensitive-text"),
      );
      const btns = el("div", "", "lg-bar-actions");
      btns.append(
        iconBtn(
          pomo.status === "running" ? "pause" : "play",
          pomo.status === "running" ? "暂停" : "继续",
          togglePlayPause,
          { active: pomo.status === "running", className: "lg-icon-btn" },
        ),
        btn("展开", () => {
          activeTab = "pomodoro";
          render();
        }, "lg-mini-chip"),
      );
      strip.append(info, btns);
      nodes.push(strip);
    }

    // 5. Floating Quick-Capture Pill (visible on list views, yields on Pomodoro tab)
    if (activeTab !== "pomodoro") {
      const capForm = el("form", "", "lg-capture");
      const capIn = el("input");
      capIn.id = "widget-quick-input";
      const toToday = activeTab === "inbox" ? false : captureToday;
      capIn.placeholder = toToday ? "记一条待办…" : "速记到收集箱…";
      capIn.setAttribute("aria-label", "挂件快速添加任务");
      capIn.value = captureDraft;
      capIn.oninput = () => { captureDraft = capIn.value; };

      const targetBtn = btn(
        toToday ? "今日" : "收集箱",
        () => {
          captureToday = !toToday;
          if (activeTab === "inbox" && captureToday) activeTab = "today";
          render();
          document.getElementById("widget-quick-input")?.focus();
        },
        "lg-cap-target",
      );
      targetBtn.title = "切换快速添加目标：今日 / 收集箱";

      const pasteBtn = iconBtn(
        "paste",
        "从剪贴板速记一条",
        async () => {
          try {
            const clip = (await navigator.clipboard.readText()).trim();
            if (!clip) {
              notify("剪贴板为空");
              return;
            }
            const firstLine = clip.split(/\r?\n/)[0].trim().slice(0, 120);
            if (firstLine) await createQuickTask(firstLine, null, toToday);
          } catch {
            notify("无法读取剪贴板，请直接粘贴输入");
            capIn.focus();
          }
        },
        { className: "lg-icon-btn" },
      );

      const addBtn = el("button", "", "lg-cap-submit");
      addBtn.type = "submit";
      addBtn.setAttribute("aria-label", "提交快速任务");
      addBtn.append(svgIcon("plus"));

      capForm.onsubmit = async (e) => {
        e.preventDefault();
        const text = capIn.value.trim();
        if (!text) return;
        await createQuickTask(text, null, toToday, true);
      };

      capForm.append(capIn, targetBtn, pasteBtn, addBtn);
      nodes.push(capForm);
    }

    // 6. Floating Apple Liquid Glass Navigation Dock
    const inboxCount = openTasks().filter((t) => !t.workspaceId).length;
    const dock = el("nav", "", "lg-dock");
    dock.setAttribute("aria-label", "挂件视图");
    const tabDefs: [WidgetTab, string][] = [
      ["today", "今日"],
      ["pomodoro", pomo.status === "running" ? formatCountdown(pomo.remainingMs) : "番茄"],
      ["projects", "项目"],
      ["inbox", inboxCount ? `收集箱 ${inboxCount}` : "收集箱"],
    ];
    for (const [id, label] of tabDefs) {
      const tb = btn(label, () => {
        activeTab = id;
        render();
      });
      tb.setAttribute("aria-pressed", String(activeTab === id));
      if (id === "pomodoro" && pomo.status === "running") tb.dataset.pomoTime = "1";
      dock.append(tb);
    }
    nodes.push(dock);

    shell.replaceChildren(...nodes, toastEl, overlayEl);

    if (quickWasFocused) {
      const nextQuick = document.getElementById("widget-quick-input") as HTMLInputElement | null;
      if (nextQuick) {
        nextQuick.focus();
        nextQuick.setSelectionRange(captureDraft.length, captureDraft.length);
      }
    } else if (searchWasFocused) {
      const nextSearch = document.getElementById("widget-search-input") as HTMLInputElement | null;
      if (nextSearch) {
        nextSearch.focus();
        nextSearch.setSelectionRange(searchQuery.length, searchQuery.length);
      }
    }
  }

  // ---- Keyboard Shortcuts (Zero animation on keyboard triggers) ----
  window.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !e.isComposing) {
      if (!overlayEl.hidden) {
        closeOverlay();
        return;
      }
      if (todayDrawer) {
        todayDrawer = "";
        searchQuery = "";
        render();
        return;
      }
      if (subpage) {
        subpage = null;
        render();
        return;
      }
      if (winState.liubai) {
        void desktop.hideWindow();
        return;
      }
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
      e.preventDefault();
      if (winState.miniPill) return;
      subpage = null;
      activeTab = "today";
      todayDrawer = todayDrawer === "search" ? "" : "search";
      render();
      if (todayDrawer === "search") {
        document.getElementById("widget-search-input")?.focus();
      }
      return;
    }
    const tag = (e.target as HTMLElement | null)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const key = e.key.toLowerCase();
    if (key === "m") {
      e.preventDefault();
      void setMiniPill(!winState.miniPill);
    } else if (key === "p") {
      e.preventDefault();
      void togglePrivacyBlur();
    } else if (key === "t") {
      e.preventDefault();
      if (winState.miniPill) void setMiniPill(false);
      subpage = null;
      activeTab = activeTab === "pomodoro" ? "today" : "pomodoro";
      render();
    } else if (key === "n") {
      e.preventDefault();
      subpage = null;
      if (activeTab === "pomodoro") activeTab = "today";
      render();
      document.getElementById("widget-quick-input")?.focus();
    }
  });

  // ---- Init & Live Listeners ----
  applyVisuals();
  render();

  void desktop
    .getState()
    .then((st) => applyDesktopState(st))
    .catch(() => {});

  desktop.onDesktopEvent?.((ev) => {
    if (ev.type === "state" && ev.state) {
      applyDesktopState(ev.state);
    } else if (ev.type === "capture") {
      if (winState.liubai && (editor || !overlayEl.hidden)) return;
      subpage = null;
      if (activeTab === "pomodoro") activeTab = "today";
      render();
      const input = document.getElementById("widget-quick-input") as HTMLInputElement | null;
      input?.focus();
      input?.select();
    }
  });

  let visibleDay = localDay();
  clockTimer = window.setInterval(() => {
    if (localDay() !== visibleDay) {
      visibleDay = localDay();
      render();
      return;
    }
    const c = shell.querySelector<HTMLElement>(".lg-clock-live");
    const d = shell.querySelector<HTMLElement>(".lg-date-live");
    if (c) formatClock(c, d ?? undefined);
  }, 15_000);

  void host.storage
    .watch(() => void refresh())
    .then(() => refresh())
    .catch((e) => {
      subpageError = String(e);
      render();
    });

  return {
    publishScene,
    dispose() {
      stopTicker();
      if (clockTimer !== undefined) window.clearInterval(clockTimer);
      if (toastTimer !== undefined) window.clearTimeout(toastTimer);
    },
  };
}
