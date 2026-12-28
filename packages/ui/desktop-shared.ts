import type { DesktopWindowState, FocusSessionData, PomodoroPresetId, PomodoroState } from "@quiver/core";

export function liubaiScreen(state: DesktopWindowState) {
  const screens = state.liubaiScreens ?? [];
  return screens.find((s) => s.id === state.liubaiMonitor) ??
    screens.find((s) => s.primary) ?? screens[0];
}

const PREFS_KEY = "quiver.desktop.pomodoro.v1";
const UNBOUND_KEY = "quiver.desktop.unbound-focus.v1";

export interface StoredPomoPrefs {
  presetId?: PomodoroPresetId;
  workMinutes?: number;
  shortBreakMinutes?: number;
  soundEnabled?: boolean;
}

export function loadPomoPrefs(): StoredPomoPrefs {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY) || "{}") as StoredPomoPrefs;
  } catch {
    return {};
  }
}

export function savePomoPrefs(state: PomodoroState) {
  try {
    localStorage.setItem(
      PREFS_KEY,
      JSON.stringify({
        presetId: state.presetId,
        workMinutes: state.workMinutes,
        shortBreakMinutes: state.shortBreakMinutes,
        soundEnabled: state.soundEnabled,
      }),
    );
  } catch {
    // Ignore restricted storage environments.
  }
}

export function loadUnboundSessions(): FocusSessionData[] {
  try {
    const raw = JSON.parse(localStorage.getItem(UNBOUND_KEY) || "[]");
    return Array.isArray(raw) ? (raw as FocusSessionData[]) : [];
  } catch {
    return [];
  }
}

export function appendUnboundSession(session: FocusSessionData) {
  try {
    const prev = loadUnboundSessions();
    localStorage.setItem(
      UNBOUND_KEY,
      JSON.stringify([...prev, session].slice(-60)),
    );
  } catch {
    // Ignore storage errors.
  }
}

export function playGentleChime() {
  try {
    const Ctor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!Ctor) return;
    const ctx = new Ctor();
    const now = ctx.currentTime;
    const notes = [523.25, 659.25];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + idx * 0.16);
      gain.gain.setValueAtTime(0.001, now + idx * 0.16);
      gain.gain.exponentialRampToValueAtTime(0.09, now + idx * 0.16 + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + idx * 0.16 + 0.55);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.16);
      osc.stop(now + idx * 0.16 + 0.6);
    });
    window.setTimeout(() => void ctx.close().catch(() => {}), 1200);
  } catch {
    // Ignore audio restriction errors.
  }
}

export const DESKTOP_ICONS = {
  contrast: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M12 3v18M12 7l5 5M12 12l4 4",
  eye: "M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12zm10 3a3 3 0 1 0 0-6 3 3 0 0 0 0 6z",
  eyeOff:
    "M3 3l18 18M10.6 10.6a2 2 0 0 0 2.8 2.8M9.9 5.1A10.6 10.6 0 0 1 12 5c6.5 0 10 7 10 7a16.8 16.8 0 0 1-3.3 4.2M6.6 6.6C4 8.3 2 12 2 12s3.5 7 10 7c1.6 0 3.1-.4 4.4-1",
  pill: "M5 8h14a4 4 0 0 1 0 8H5a4 4 0 0 1 0-8z",
  expand: "M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5",
  pin: "M9 3h6l-1 7 4 4v1H6v-1l4-4-1-7M12 15v6",
  sliders: "M4 6h16M4 12h16M4 18h16M9 4v4M15 10v4M11 16v4",
  hide: "M5 12h14",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l4 2",
  play: "M8 5l11 7-11 7z",
  pause: "M7 5h3v14H7zM14 5h3v14h-3z",
  paste: "M9 4h6v3H9zM7 6H5v15h14V6h-2",
  plus: "M12 5v14M5 12h14",
  back: "M15 6l-6 6 6 6",
  trash: "M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7",
  copy: "M8 8h11v12H8zM5 16H4V4h11v1",
  search: "M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6",
  calendar: "M4 6h16v14H4zM8 3v5m8-5v5M4 11h16",
  sparkles: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z",
  filter: "M4 6h16l-6 7v5l-4 2v-7z",
  folder: "M3 6a1 1 0 0 1 1-1h6l2 2h8q1 0 1 1v10q0 1-1 1H4q-1 0-1-1z",
  note: "M4 3h16v12l-6 6H4zM14 21v-6h6",
  edit: "M4 20h4l10-10-4-4L4 16v4M13 7l4 4",
  archive: "M3 5h18v4H3zM5 9v10h14V9M10 13h4",
  bell: "M18 16H6l1.5-2.5V10a4.5 4.5 0 0 1 9 0v3.5zM10 19a2 2 0 0 0 4 0",
  check: "M5 13l4 4L19 7",
  close: "M6 6l12 12M18 6L6 18",
  link: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.5 1.5M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.5-1.5",
};

export type DesktopIconName = keyof typeof DESKTOP_ICONS;

export function svgIcon(name: DesktopIconName): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", DESKTOP_ICONS[name]);
  svg.append(path);
  return svg;
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text = "",
  className = "",
): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (text) n.textContent = text;
  if (className) n.className = className;
  return n;
}

export function btn(
  text: string,
  fn: () => unknown,
  className = "",
): HTMLButtonElement {
  const b = el("button", text, className);
  b.type = "button";
  b.onclick = () => void Promise.resolve().then(fn);
  return b;
}

export function iconBtn(
  icon: DesktopIconName,
  label: string,
  fn: () => unknown,
  options?: { active?: boolean; className?: string },
): HTMLButtonElement {
  const b = btn("", fn, options?.className ?? "");
  b.title = label;
  b.setAttribute("aria-label", label);
  if (options?.active) b.classList.add("on");
  b.append(svgIcon(icon));
  return b;
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
