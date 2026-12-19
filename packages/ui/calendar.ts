import type { Task } from "@quiver/core";
export function localDay(value: Date | string = new Date()) {
  if (typeof value === "string" && value.length === 10) return value;
  const d = new Date(value);
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join("-");
}
// Compare calendar dates, independent of DST and the local UTC offset.
export function remaining(day: string) {
  return (Date.parse(localDay(day)) - Date.parse(localDay())) / 86400000;
}
const daysIn = (year: number, month: number) =>
  new Date(year, month, 0).getDate();
function control(text: string, run: (e: MouseEvent) => void) {
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = text;
  b.onclick = run;
  return b;
}
export function datePicker(original: string | null) {
  const group = document.createElement("fieldset"),
    legend = document.createElement("legend");
  legend.textContent = "截止日期";
  group.append(legend);
  const values = (original ? localDay(original) : localDay())
    .split("-")
    .map(Number);
  const select = (unit: string) => {
    const s = document.createElement("select");
    s.setAttribute("aria-label", unit);
    group.append(s);
    return s;
  };
  const year = select("年"),
    month = select("月"),
    day = select("日");
  function populate(
    s: HTMLSelectElement,
    start: number,
    end: number,
    v: number,
  ) {
    const unit = s.getAttribute("aria-label")!;
    s.replaceChildren(new Option(unit, ""));
    for (let n = start; n <= end; n++) s.add(new Option(n + unit, String(n)));
    s.value = v ? String(v) : "";
  }
  const y = new Date().getFullYear();
  function fill([a, b, c]: number[]) {
    populate(year, Math.min(y - 50, a || y), Math.max(y + 100, a), a);
    populate(month, 1, 12, b);
    populate(day, 1, daysIn(a || y, b || 1), c);
  }
  fill(original ? values : [0, 0, 0]);
  function sync() {
    const selections = [year, month, day];
    const now = localDay().split("-").map(Number);
    const [a, b, c] = selections.map((s, i) => Number(s.value) || now[i]);
    fill([a, b, Math.min(c, daysIn(a, b))]);
  }
  year.onchange = month.onchange = day.onchange = sync;
  const shortcuts = document.createElement("div");
  for (const [i, t] of ["今天", "明天", "后天"].entries())
    shortcuts.append(
      control(t, () => {
        const d = new Date();
        d.setDate(d.getDate() + i);
        fill(localDay(d).split("-").map(Number));
      }),
    );
  shortcuts.append(control("清除", () => fill([0, 0, 0])));
  group.append(shortcuts);
  return {
    group,
    value: () => {
      if (!year.value) return null;
      const d = [year, month, day]
        .map((s) => s.value.padStart(2, "0"))
        .join("-");
      return original && localDay(original) === d ? original : d;
    },
  };
}
export type CalendarMode = "week" | "month" | "closed";
export function calendar(
  root: HTMLElement,
  open: (t: Task) => void,
  add: (day: string) => void,
  choose: (day: string, items: Task[]) => void,
  options?: {
    selectDate?: (day: string) => void;
    initialMode?: CalendarMode;
    onModeChange?: (mode: CalendarMode) => void;
  },
) {
  let mode: CalendarMode = options?.initialMode ?? "week",
    anchor: Date | undefined,
    items: Task[] = [];
  const head = document.createElement("div"),
    grid = document.createElement("div"),
    tip = document.createElement("div");
  head.className = "month";
  grid.className = "dates";
  tip.className = "preview";
  tip.role = "tooltip";
  tip.hidden = true;
  root.append(head, grid, tip);
  const shift = (d: Date, days: number) =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);
  function draw(tasks: Task[] = items, focusDay = false) {
    items = tasks;
    const now = new Date(),
      cursor = anchor ?? now,
      week = mode === "week",
      y = cursor.getFullYear(),
      m = cursor.getMonth(),
      start = week
        ? shift(cursor, -((cursor.getDay() + 6) % 7))
        : new Date(y, m, 1),
      length = week ? 7 : daysIn(y, m + 1);
    const title = document.createElement("strong");
    const end = shift(start, length - 1);
    title.textContent =
      week && start.getMonth() !== end.getMonth()
        ? start.getMonth() + 1 + "/" + (end.getMonth() + 1) + " 月"
        : m + 1 + " 月";
    const year = document.createElement("small");
    year.textContent = String(y);
    if (week && start.getMonth() !== end.getMonth()) year.hidden = true;
    if (mode === "closed") {
      const today = document.createElement("time");
      today.dateTime = localDay(now);
      today.textContent =
        now.getFullYear() +
        "年" +
        (now.getMonth() + 1) +
        "月" +
        now.getDate() +
        "日";
      const weekday = document.createElement("small");
      weekday.textContent = "周" + "日一二三四五六"[now.getDay()];
      title.replaceChildren(today, weekday);
    } else title.append(year);
    head.replaceChildren(title);
    tip.hidden = true;
    grid.replaceChildren();
    grid.hidden = mode === "closed";
    const button = (text: string, label: string, fn: () => void) => {
      const b = control(text, () => {
        fn();
        draw();
        head
          .querySelector<HTMLButtonElement>(
            grid.hidden
              ? "button:not([hidden])"
              : '[aria-label="' + label + '"]',
          )
          ?.focus();
      });
      b.title = label;
      b.setAttribute("aria-label", label);
      head.append(b);
      return b;
    };
    if (!grid.hidden) {
      const move = (delta: number) => {
        if (week) anchor = shift(cursor, 7 * delta);
        else {
          const next = new Date(y, m + delta, 1);
          next.setDate(
            Math.min(
              cursor.getDate(),
              daysIn(next.getFullYear(), next.getMonth() + 1),
            ),
          );
          anchor = next;
        }
      };
      button("‹", week ? "上周" : "上个月", () => move(-1)).className = "step";
      button("今天", "回到今天", () => {
        anchor = undefined;
      });
      button("›", week ? "下周" : "下个月", () => move(1)).className = "step";
    }
    for (const [key, text, label] of [
      ["week", "周", "周视图"],
      ["month", "月", "月视图"],
      ["closed", "−", "折叠日历"],
    ] as const) {
      const b = button(text, label, () => {
        if (mode !== key) {
          mode = key;
          options?.onModeChange?.(mode);
        }
      });
      b.setAttribute("aria-pressed", String(mode === key));
      if (key === "closed" && grid.hidden) b.hidden = true;
    }
    if (grid.hidden) return;
    const days = new Map<string, Task[]>();
    for (const task of items) {
      if (!task.dueAt || task.deletedAt || task.status === "archived") continue;
      const date = localDay(task.dueAt);
      const group = days.get(date) ?? [];
      group.push(task);
      days.set(date, group);
    }
    for (const text of "一二三四五六日") {
      const w = document.createElement("span");
      w.textContent = text;
      grid.append(w);
    }
    for (let i = 0; i < (start.getDay() + 6) % 7; i++)
      grid.append(document.createElement("i"));
    for (let i = 0; i < length; i++) {
      const day = shift(start, i),
        date = localDay(day),
        all = days.get(date) ?? [],
        due = all.filter((t) => t.status !== "done"),
        done = all.length - due.length,
        late = due.length > 0 && date < localDay(now);
      const b = control("", (event) => {
        tip.hidden = true;
        if (options?.selectDate && !event.shiftKey) options.selectDate(date);
        else if (!due.length) add(date);
        else if (due.length === 1) open(due[0]);
        else choose(date, due);
      });
      const number = document.createElement("b");
      number.textContent = String(day.getDate());
      b.append(number);
      b.dataset.date = date;
      b.tabIndex = date === localDay(cursor) ? 0 : -1;
      b.onkeydown = (e) => {
        const delta: Record<string, number> = {
          ArrowLeft: -1,
          ArrowRight: 1,
          ArrowUp: -7,
          ArrowDown: 7,
        };
        if (!delta[e.key]) return;
        e.preventDefault();
        anchor = shift(day, delta[e.key]);
        draw(items, true);
      };
      b.onfocus = () => {
        for (const cell of grid.querySelectorAll("button"))
          cell.tabIndex = cell === b ? 0 : -1;
      };
      if (date === localDay(now)) b.setAttribute("aria-current", "date");
      const summary =
        (late ? "逾期 " : "待办 ") + due.length + " · 已完成 " + done;
      b.setAttribute(
        "aria-label",
        date +
          " · " +
          summary +
          (due.length
            ? " · " + due.map((t) => t.title).join("、")
            : " · 查看当天") +
          (options?.selectDate ? " · Shift 加点击快速编辑或添加" : ""),
      );
      if (all.length) {
        if (due.length) b.className = "deadline";
        if (late) b.classList.add("overdue");
        if (done || due.length > 1)
          b.dataset.badge =
            due.length > 1 ? (due.length > 9 ? "9+" : String(due.length)) : "✓";
        const preview = () => {
          tip.textContent = [
            summary,
            ...all.map(
              (t) =>
                (t.status === "done" ? "✓ " : "• ") +
                t.title +
                (t.notes ? "  " + t.notes.split("\n")[0] : ""),
            ),
          ].join("\n");
          tip.hidden = false;
          tip.style.top = b.offsetTop + b.offsetHeight + 3 + "px";
        };
        b.addEventListener("focus", preview);
        b.onmouseenter = preview;
        b.onblur = b.onmouseleave = () => (tip.hidden = true);
      }
      grid.append(b);
      if (focusDay && !b.tabIndex) b.focus();
    }
  }
  return Object.assign(draw, {
    setMode(next: CalendarMode) {
      if (mode !== next) {
        mode = next;
        draw();
      }
    },
    getMode: () => mode,
  });
}
