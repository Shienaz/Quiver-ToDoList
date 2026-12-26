import test from "node:test";
import assert from "node:assert/strict";
import {
  appendFocusSession,
  applyDraftToLatest,
  capture,
  createPomodoroState,
  diffTasks,
  elapsedWorkMinutes,
  formatCountdown,
  formatDailyFocusMarkdown,
  pausePomodoro,
  resetPomodoro,
  selectPreset,
  space,
  startPomodoro,
  summarizeTodayFocus,
  tickPomodoro,
} from "./index";

test("0.3.1: Pomodoro engine tracks drift-free wall clock, pause/resume, long break cycle and presets", () => {
  let state = createPomodoroState("focus");
  assert.equal(state.workMinutes, 25);
  assert.equal(formatCountdown(state.remainingMs), "25:00");

  // Switch to deep work and custom presets
  state = selectPreset(state, "deep");
  assert.equal(state.workMinutes, 50);
  assert.equal(state.shortBreakMinutes, 10);
  state = selectPreset(state, "custom", { workMinutes: 20, shortBreakMinutes: 4 });
  assert.equal(state.workMinutes, 20);
  assert.equal(state.shortBreakMinutes, 4);

  const t0 = Date.parse("2026-12-26T09:00:00.000Z");
  state = startPomodoro(state, t0, { taskId: "item_01J00000000000000000000001" });
  assert.equal(state.status, "running");

  // 7 minutes elapsed
  const t1 = t0 + 7 * 60_000;
  let tick = tickPomodoro(state, t1);
  assert.equal(tick.justFinished, false);
  assert.equal(formatCountdown(tick.state.remainingMs), "13:00");
  assert.equal(elapsedWorkMinutes(tick.state, t1), 7);

  // Pause for 10 minutes, then resume -> remaining stays 13:00
  state = pausePomodoro(tick.state, t1);
  assert.equal(state.status, "paused");
  assert.equal(formatCountdown(state.remainingMs), "13:00");
  const t2 = t1 + 10 * 60_000;
  state = startPomodoro(state, t2);
  assert.equal(state.status, "running");
  assert.equal(formatCountdown(state.remainingMs), "13:00");

  // Jump past end (simulating OS sleep/wake) -> finishes cleanly and emits session
  const t3 = t2 + 15 * 60_000;
  tick = tickPomodoro(state, t3);
  assert.equal(tick.justFinished, true);
  assert.equal(tick.finishedPhase, "work");
  assert.equal(tick.nextSuggestedPhase, "short_break");
  assert.equal(tick.state.completedWorkCount, 1);
  assert.equal(tick.recordedSession?.minutes, 20);
  assert.equal(tick.recordedSession?.mode, "custom");

  // Complete 3 more work rounds -> 4th work round suggests long_break
  state = tick.state;
  for (let i = 0; i < 3; i++) {
    state = startPomodoro(state, t3 + i * 3600_000, { phase: "work" });
    tick = tickPomodoro(state, t3 + i * 3600_000 + 20 * 60_000);
    state = tick.state;
  }
  assert.equal(state.completedWorkCount, 4);
  assert.equal(tick.nextSuggestedPhase, "long_break");

  state = resetPomodoro(state, "work");
  assert.equal(state.status, "idle");
  assert.equal(formatCountdown(state.remainingMs), "20:00");
});

test("0.3.1: focus sessions accumulate cleanly, merge in 3-way conflicts, and daily report excludes private domains", () => {
  const research = { ...space("大论文"), domainId: "research" };
  const game = { ...space("塞尔达"), domainId: "games" };

  const base = capture("撰写实验分析", research.id);
  const gameTask = capture("收集神庙", game.id);

  const session1 = {
    startedAt: "2026-12-26T01:00:00.000Z",
    endedAt: "2026-12-26T01:25:00.000Z",
    minutes: 25,
    mode: "focus" as const,
    completed: true,
  };
  const session2 = {
    startedAt: "2026-12-26T02:00:00.000Z",
    endedAt: "2026-12-26T02:50:00.000Z",
    minutes: 50,
    mode: "deep" as const,
    completed: true,
  };

  let withFocus = appendFocusSession(base, session1);
  withFocus = appendFocusSession(withFocus, session2);
  assert.equal(withFocus.actualMinutes, 75);
  assert.equal(withFocus.focusSessions?.length, 2);

  // Concurrent edit: remote edits notes, local records focus session -> both preserved!
  const remote = { ...base, revision: 2, notes: "补充消融表" };
  const diffs = diffTasks(base, remote, withFocus);
  assert.ok(diffs.some((d) => d.field === "actualMinutes"));
  assert.ok(diffs.some((d) => d.field === "focusSessions"));
  assert.ok(diffs.some((d) => d.field === "notes"));
  const merged = applyDraftToLatest(base, remote, withFocus);
  assert.equal(merged.notes, "补充消融表");
  assert.equal(merged.actualMinutes, 75);
  assert.equal(merged.focusSessions?.length, 2);

  // Daily summary with private domain exclusion
  const gameWithFocus = appendFocusSession(gameTask, {
    startedAt: "2026-12-26T03:00:00.000Z",
    endedAt: "2026-12-26T03:30:00.000Z",
    minutes: 30,
    mode: "focus",
    completed: true,
  });
  const doneWork = {
    ...merged,
    status: "done" as const,
    completedAt: "2026-12-26T04:00:00.000Z",
  };
  const localDay = new Date("2026-12-26T04:00:00.000Z").toLocaleDateString("sv-SE");

  const allSummary = summarizeTodayFocus(
    [doneWork, gameWithFocus],
    [research, game],
    localDay,
    [],
    { excludePrivateDomains: false },
  );
  assert.equal(allSummary.totalMinutes, 105);

  const workOnly = summarizeTodayFocus(
    [doneWork, gameWithFocus],
    [research, game],
    localDay,
    [],
    { excludePrivateDomains: true },
  );
  assert.equal(workOnly.totalMinutes, 75);
  assert.equal(workOnly.completedTasks.length, 1);

  const md = formatDailyFocusMarkdown(localDay, workOnly, [research, game]);
  assert.match(md, /撰写实验分析 — 75 分钟/);
  assert.doesNotMatch(md, /收集神庙/);
});
