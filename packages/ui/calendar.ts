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
function control(text: string, run: () => void) {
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
export function calendar(
  root: HTMLElement,
  open: (t: Task) => void,
  add: (day: string) => void,
  choose: (day: string, items: Task[]) => void,
) {
  let offset = 0,
    items: Task[] = [];
  const head = document.createElement("div"),
    grid = document.createElement("div"),
    tip = document.createElement("div");
  head.className = "month";
  grid.className = "dates";
  tip.className = "preview";
  tip.hidden = true;
  tip.role = "tooltip";
  root.append(head, grid, tip);
  function draw(tasks: Task[] = items) {
    items = tasks;
    const now = new Date(),
      first = new Date(now.getFullYear(), now.getMonth() + offset, 1),
      y = first.getFullYear(),
      m = first.getMonth() + 1;
    const title = document.createElement("strong");
    title.textContent = m + " 月";
    const year = document.createElement("small");
    year.textContent = String(y);
    title.append(year);
    const prev = control("‹", () => {
        offset--;
        draw();
      }),
      next = control("›", () => {
        offset++;
        draw();
      }),
      back = control("今天", () => {
        offset = 0;
        draw();
      });
    back.className = "today";
    for (const [button, d] of [
      [prev, "M15 5l-7 7 7 7"],
      [next, "M9 5l7 7-7 7"],
    ] as const) {
      const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      svg.setAttribute("viewBox", "0 0 24 24");
      svg.setAttribute("aria-hidden", "true");
      const path = document.createElementNS(svg.namespaceURI, "path");
      path.setAttribute("d", d);
      svg.append(path);
      button.replaceChildren(svg);
    }
    prev.setAttribute("aria-label", "上个月");
    next.setAttribute("aria-label", "下个月");
    head.replaceChildren(title, prev, back, next);
    const days = new Map<string, Task[]>();
    for (const t of items) {
      if (
        !t.dueAt ||
        t.deletedAt ||
        t.status === "done" ||
        t.status === "archived"
      )
        continue;
      const d = localDay(t.dueAt);
      const list = days.get(d) ?? [];
      list.push(t);
      days.set(d, list);
    }
    tip.hidden = true;
    grid.replaceChildren();
    for (const text of "一二三四五六日") {
      const w = document.createElement("span");
      w.textContent = text;
      grid.append(w);
    }
    for (let i = 0; i < (first.getDay() + 6) % 7; i++)
      grid.append(document.createElement("i"));
    for (let n = 1; n <= daysIn(y, m); n++) {
      const date = localDay(new Date(y, m - 1, n)),
        due = days.get(date) ?? [];
      const b = control(String(n), () => {
        tip.hidden = true;
        if (!due.length) add(date);
        else if (due.length === 1) open(due[0]);
        else choose(date, due);
      });
      const number = document.createElement("b");
      number.textContent = String(n);
      b.replaceChildren(number);
      b.dataset.date = date;
      b.setAttribute(
        "aria-label",
        date +
          (due.length
            ? " · " + due.map((t) => t.title).join("、")
            : " 添加任务"),
      );
      if (date === localDay(now)) b.setAttribute("aria-current", "date");
      if (due.length) {
        b.className = "deadline";
        b.onfocus = b.onmouseenter = () => {
          tip.textContent = due
            .map(
              (t) =>
                "• " + t.title + (t.notes ? "  " + t.notes.split("\n")[0] : ""),
            )
            .join("\n");
          tip.hidden = false;
          tip.style.top = b.offsetTop + b.offsetHeight + 3 + "px";
        };
        b.onblur = b.onmouseleave = () => (tip.hidden = true);
      }
      grid.append(b);
    }
  }
  return draw;
}
