import type { FocusSessionData, Space, Task } from "./model";

export type PomodoroPresetId = "focus" | "deep" | "sprint" | "custom";
export type PomodoroPhase = "work" | "short_break" | "long_break";
export type PomodoroStatus = "idle" | "running" | "paused" | "finished";

export interface PomodoroPreset {
  id: PomodoroPresetId;
  label: string;
  workMinutes: number;
  shortBreakMinutes: number;
  longBreakMinutes: number;
  cyclesBeforeLongBreak: number;
}

export const POMODORO_PRESETS: Record<PomodoroPresetId, PomodoroPreset> = {
  focus: {
    id: "focus",
    label: "标准番茄",
    workMinutes: 25,
    shortBreakMinutes: 5,
    longBreakMinutes: 15,
    cyclesBeforeLongBreak: 4,
  },
  deep: {
    id: "deep",
    label: "深度工作",
    workMinutes: 50,
    shortBreakMinutes: 10,
    longBreakMinutes: 20,
    cyclesBeforeLongBreak: 3,
  },
  sprint: {
    id: "sprint",
    label: "碎片冲刺",
    workMinutes: 15,
    shortBreakMinutes: 3,
    longBreakMinutes: 10,
    cyclesBeforeLongBreak: 4,
  },
  custom: {
    id: "custom",
    label: "自定义",
    workMinutes: 30,
    shortBreakMinutes: 5,
    longBreakMinutes: 15,
    cyclesBeforeLongBreak: 4,
  },
};

export interface PomodoroState {
  presetId: PomodoroPresetId;
  workMinutes: number;
  shortBreakMinutes: number;
  longBreakMinutes: number;
  cyclesBeforeLongBreak: number;
  phase: PomodoroPhase;
  status: PomodoroStatus;
  completedWorkCount: number;
  taskId: string | null;
  startedAtMs: number | null;
  endsAtMs: number | null;
  totalMs: number;
  remainingMs: number;
  soundEnabled: boolean;
}

export function clampMinutes(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, Math.round(value)));
}

export function createPomodoroState(
  presetId: PomodoroPresetId = "focus",
  overrides?: Partial<
    Pick<
      PomodoroState,
      "workMinutes" | "shortBreakMinutes" | "longBreakMinutes" | "soundEnabled"
    >
  >,
): PomodoroState {
  const base = POMODORO_PRESETS[presetId] ?? POMODORO_PRESETS.focus;
  const workMinutes = clampMinutes(
    overrides?.workMinutes ?? base.workMinutes,
    1,
    180,
  );
  const shortBreakMinutes = clampMinutes(
    overrides?.shortBreakMinutes ?? base.shortBreakMinutes,
    1,
    60,
  );
  const longBreakMinutes = clampMinutes(
    overrides?.longBreakMinutes ?? base.longBreakMinutes,
    1,
    90,
  );
  const totalMs = workMinutes * 60_000;
  return {
    presetId,
    workMinutes,
    shortBreakMinutes,
    longBreakMinutes,
    cyclesBeforeLongBreak: base.cyclesBeforeLongBreak,
    phase: "work",
    status: "idle",
    completedWorkCount: 0,
    taskId: null,
    startedAtMs: null,
    endsAtMs: null,
    totalMs,
    remainingMs: totalMs,
    soundEnabled: overrides?.soundEnabled ?? true,
  };
}

export function phaseDurationMs(
  state: Pick<
    PomodoroState,
    "workMinutes" | "shortBreakMinutes" | "longBreakMinutes"
  >,
  phase: PomodoroPhase,
): number {
  if (phase === "work") return state.workMinutes * 60_000;
  if (phase === "short_break") return state.shortBreakMinutes * 60_000;
  return state.longBreakMinutes * 60_000;
}

export function selectPreset(
  state: PomodoroState,
  presetId: PomodoroPresetId,
  custom?: { workMinutes?: number; shortBreakMinutes?: number },
): PomodoroState {
  const base = POMODORO_PRESETS[presetId] ?? POMODORO_PRESETS.focus;
  const workMinutes = clampMinutes(
    presetId === "custom"
      ? (custom?.workMinutes ?? state.workMinutes)
      : base.workMinutes,
    1,
    180,
  );
  const shortBreakMinutes = clampMinutes(
    presetId === "custom"
      ? (custom?.shortBreakMinutes ?? state.shortBreakMinutes)
      : base.shortBreakMinutes,
    1,
    60,
  );
  const longBreakMinutes = base.longBreakMinutes;
  const nextBase = {
    ...state,
    presetId,
    workMinutes,
    shortBreakMinutes,
    longBreakMinutes,
    cyclesBeforeLongBreak: base.cyclesBeforeLongBreak,
  };
  if (state.status === "idle" || state.status === "finished") {
    const totalMs = phaseDurationMs(nextBase, "work");
    return {
      ...nextBase,
      phase: "work",
      status: "idle",
      startedAtMs: null,
      endsAtMs: null,
      totalMs,
      remainingMs: totalMs,
    };
  }
  return nextBase;
}

export function startPomodoro(
  state: PomodoroState,
  nowMs: number,
  options?: { phase?: PomodoroPhase; taskId?: string | null },
): PomodoroState {
  const phase = options?.phase ?? (state.status === "finished" ? "work" : state.phase);
  const taskId = options?.taskId !== undefined ? options.taskId : state.taskId;
  if (state.status === "paused" && options?.phase === undefined) {
    const rem = Math.max(1000, state.remainingMs);
    return {
      ...state,
      taskId,
      status: "running",
      startedAtMs: state.startedAtMs ?? nowMs,
      endsAtMs: nowMs + rem,
      remainingMs: rem,
    };
  }
  const totalMs = phaseDurationMs(state, phase);
  return {
    ...state,
    phase,
    taskId,
    status: "running",
    startedAtMs: nowMs,
    endsAtMs: nowMs + totalMs,
    totalMs,
    remainingMs: totalMs,
  };
}

export function pausePomodoro(
  state: PomodoroState,
  nowMs: number,
): PomodoroState {
  if (state.status !== "running" || state.endsAtMs === null) return state;
  const remainingMs = Math.max(0, state.endsAtMs - nowMs);
  return {
    ...state,
    status: "paused",
    endsAtMs: null,
    remainingMs,
  };
}

export function resetPomodoro(
  state: PomodoroState,
  phase: PomodoroPhase = "work",
): PomodoroState {
  const totalMs = phaseDurationMs(state, phase);
  return {
    ...state,
    phase,
    status: "idle",
    startedAtMs: null,
    endsAtMs: null,
    totalMs,
    remainingMs: totalMs,
  };
}

export function elapsedWorkMinutes(
  state: PomodoroState,
  nowMs: number,
): number {
  if (state.phase !== "work") return 0;
  const rem =
    state.status === "running" && state.endsAtMs !== null
      ? Math.max(0, state.endsAtMs - nowMs)
      : state.remainingMs;
  const elapsedMs = Math.max(0, state.totalMs - rem);
  return Math.floor(elapsedMs / 60_000);
}

export function tickPomodoro(
  state: PomodoroState,
  nowMs: number,
): {
  state: PomodoroState;
  justFinished: boolean;
  finishedPhase?: PomodoroPhase;
  recordedSession?: FocusSessionData;
  nextSuggestedPhase?: PomodoroPhase;
} {
  if (state.status !== "running" || state.endsAtMs === null) {
    return { state, justFinished: false };
  }
  const remainingMs = Math.max(0, state.endsAtMs - nowMs);
  if (remainingMs > 0) {
    return {
      state: { ...state, remainingMs },
      justFinished: false,
    };
  }
  const finishedPhase = state.phase;
  const nextCount =
    finishedPhase === "work"
      ? state.completedWorkCount + 1
      : state.completedWorkCount;
  const nextSuggestedPhase: PomodoroPhase =
    finishedPhase === "work"
      ? nextCount % state.cyclesBeforeLongBreak === 0
        ? "long_break"
        : "short_break"
      : "work";

  const recordedSession: FocusSessionData | undefined =
    finishedPhase === "work"
      ? {
          startedAt: new Date(
            state.startedAtMs ?? Math.max(0, nowMs - state.totalMs),
          ).toISOString(),
          endedAt: new Date(nowMs).toISOString(),
          minutes: Math.max(1, Math.round(state.totalMs / 60_000)),
          mode: state.presetId,
          completed: true,
        }
      : undefined;

  return {
    state: {
      ...state,
      status: "finished",
      completedWorkCount: nextCount,
      endsAtMs: null,
      remainingMs: 0,
    },
    justFinished: true,
    finishedPhase,
    recordedSession,
    nextSuggestedPhase,
  };
}

export function formatCountdown(remainingMs: number): string {
  const totalSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  return String(mins).padStart(2, "0") + ":" + String(secs).padStart(2, "0");
}

export function phaseLabel(phase: PomodoroPhase): string {
  if (phase === "work") return "专注";
  if (phase === "short_break") return "短休";
  return "长休";
}

export function appendFocusSession(
  task: Task,
  session: FocusSessionData,
  maxHistory = 50,
): Task {
  const minutes = Math.max(1, Math.round(session.minutes));
  const prevMinutes = task.actualMinutes ?? 0;
  const prevHistory = task.focusSessions ?? [];
  const nextHistory = [...prevHistory, { ...session, minutes }].slice(
    -maxHistory,
  );
  return {
    ...task,
    actualMinutes: prevMinutes + minutes,
    focusSessions: nextHistory,
  };
}

function localDayOf(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return (
    d.getFullYear() +
    "-" +
    String(d.getMonth() + 1).padStart(2, "0") +
    "-" +
    String(d.getDate()).padStart(2, "0")
  );
}

export function summarizeTodayFocus(
  items: readonly Task[],
  workspaces: readonly Space[],
  todayLocalDay: string,
  unboundSessions: readonly FocusSessionData[] = [],
  options?: { excludePrivateDomains?: boolean },
): {
  totalMinutes: number;
  sessionCount: number;
  completedTasks: Task[];
  byTask: { task: Task; minutes: number; sessions: number }[];
} {
  const privateDomains = new Set(["games", "life"]);
  const wsMap = new Map(workspaces.map((w) => [w.id, w]));
  const isIncluded = (t: Task) => {
    if (!options?.excludePrivateDomains) return true;
    const w = t.workspaceId ? wsMap.get(t.workspaceId) : undefined;
    return !w?.domainId || !privateDomains.has(w.domainId);
  };

  let totalMinutes = 0;
  let sessionCount = 0;
  const byTask: { task: Task; minutes: number; sessions: number }[] = [];
  const completedTasks: Task[] = [];

  for (const item of items) {
    if (item.deletedAt || !isIncluded(item)) continue;
    if (
      item.status === "done" &&
      item.completedAt &&
      localDayOf(item.completedAt) === todayLocalDay
    ) {
      completedTasks.push(item);
    }
    const todaySessions = (item.focusSessions ?? []).filter(
      (s) => localDayOf(s.endedAt) === todayLocalDay,
    );
    if (todaySessions.length) {
      const mins = todaySessions.reduce((sum, s) => sum + s.minutes, 0);
      totalMinutes += mins;
      sessionCount += todaySessions.length;
      byTask.push({ task: item, minutes: mins, sessions: todaySessions.length });
    }
  }

  for (const s of unboundSessions) {
    if (localDayOf(s.endedAt) === todayLocalDay) {
      totalMinutes += s.minutes;
      sessionCount += 1;
    }
  }

  byTask.sort((a, b) => b.minutes - a.minutes);
  return { totalMinutes, sessionCount, completedTasks, byTask };
}

export function formatDailyFocusMarkdown(
  todayLocalDay: string,
  summary: ReturnType<typeof summarizeTodayFocus>,
  workspaces: readonly Space[],
): string {
  const wsName = (id: string | null) =>
    (id && workspaces.find((w) => w.id === id && !w.deletedAt)?.name) || "收集箱";
  const lines = [
    `## Quiver 今日专注记录（${todayLocalDay}）`,
    "",
    `- 累计专注：${summary.totalMinutes} 分钟（${summary.sessionCount} 轮）`,
    `- 今日完成：${summary.completedTasks.length} 项任务`,
  ];
  if (summary.byTask.length) {
    lines.push("", "### 专注投入");
    for (const row of summary.byTask) {
      lines.push(
        `- [${wsName(row.task.workspaceId)}] ${row.task.title} — ${row.minutes} 分钟（${row.sessions} 轮）`,
      );
    }
  }
  if (summary.completedTasks.length) {
    lines.push("", "### 已完成任务");
    for (const t of summary.completedTasks) {
      lines.push(`- [x] [${wsName(t.workspaceId)}] ${t.title}`);
    }
  }
  return lines.join("\n");
}
