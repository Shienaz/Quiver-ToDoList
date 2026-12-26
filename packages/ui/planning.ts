import {
  localInput,
  occurrenceDates,
  planTask,
  recommend,
  reminderTime,
  sameReceiver,
  type Data,
  type Receiver,
  type ReminderPrefs,
  type RepeatChoice,
  type Task,
} from "@quiver/core";

const energy = { low: "低", medium: "中", high: "高" };
const frequency = { day: "天", week: "周", month: "月" };
export function repeatLabel(rule: RepeatChoice) {
  return (
    "每" + (rule.interval === 1 ? "" : rule.interval) + frequency[rule.unit]
  );
}
function label(name: string, input: HTMLElement) {
  const l = document.createElement("label");
  input.setAttribute("aria-label", name);
  l.append(name, input);
  return l;
}
function select(values: Record<string, string>) {
  const s = document.createElement("select");
  for (const [value, text] of Object.entries(values))
    s.add(new Option(text, value));
  return s;
}
function input(type: string, value = "") {
  const i = document.createElement("input");
  i.type = type;
  i.value = value;
  if (type === "number") i.min = "1";
  return i;
}
function pair(...fields: HTMLElement[]) {
  const row = document.createElement("div");
  row.className = "plan-pair";
  row.append(...fields);
  return row;
}
function hint(text: string) {
  const h = document.createElement("small");
  h.className = "plan-hint";
  h.textContent = text;
  return h;
}
export function reminderLabel(t: Task) {
  const when = reminderTime(t);
  if (!when) return "";
  const d = t.reminder?.delivery;
  const state =
    d?.forAt === when
      ? { sent: "已提交", failed: "提醒失败", sending: "发送中" }[d.state]
      : t.reminder?.snoozedUntil
        ? "已延后"
        : "提醒";
  return state + " " + localInput(when).slice(5).replace("T", " ");
}

export function taskPlanning(original: Task, prefs?: ReminderPrefs) {
  const minutes = input("number"),
    actual = input("number"),
    level = select(energy),
    unit = select({ "": "不重复", day: "按天", week: "按周", month: "按月" }),
    interval = input("number"),
    alarm = input("datetime-local"),
    host = select({ "": "不限", desktop: "桌面端", orca: "Orca" }),
    blocked = select({ no: "可开始", yes: "等待依赖" }),
    scope = select({
      one: "仅改本次",
      future: "仅改后续",
      following: "本次及后续",
    });
  minutes.placeholder = "未估时";
  actual.min = "0";
  actual.placeholder = "未记录";
  interval.max = "365";
  const scopeLabel = label("修改范围", scope);
  const preview = hint("");
  const futureHint = hint(
    "只将改动用于后续。新填的截止日期和提醒时间用于下一次。",
  );
  const scopeGroup = document.createElement("div");
  scopeGroup.append(scopeLabel, preview, futureHint);
  scope.onchange = () => {
    futureHint.hidden = scope.value !== "future";
  };
  const note = hint("");
  const history = hint("");
  const fields = [
    pair(label("预计分钟", minutes), label("所需精力", level)),
    label("实际专注（分钟，可手动校正）", actual),
    pair(label("重复", unit), label("间隔", interval)),
    label("提醒时间（本地）", alarm),
    note,
    pair(label("所需客户端", host), label("依赖状态", blocked)),
    history,
  ];
  const sync = () => {
    interval.disabled = !unit.value;
    interval.required = !!unit.value;
    interval.title = unit.value
      ? "每隔多少" + frequency[unit.value as RepeatChoice["unit"]]
      : "选择重复频率后可用";
  };
  unit.onchange = sync;
  function reset(t: Task) {
    minutes.value = t.estimatedMinutes?.toString() ?? "";
    actual.value = t.actualMinutes !== undefined ? String(t.actualMinutes) : "";
    level.value = t.energyLevel;
    unit.value = t.recurrence?.unit ?? "";
    interval.value = String(t.recurrence?.interval ?? 1);
    scope.value = t.recurrence ? "one" : "following";
    scopeGroup.hidden = !t.recurrence;
    futureHint.hidden = true;
    if (t.recurrence) {
      const dates = occurrenceDates(t.recurrence);
      preview.textContent =
        "下次 " +
        dates.dueAt.slice(0, 10) +
        " · " +
        (t.recurrence.restore?.title ?? t.title);
    }
    alarm.value = localInput(t.remindAt);
    host.value = t.requiredHost ?? "";
    blocked.value = t.blocked ? "yes" : "no";
    note.textContent = [
      reminderLabel(t),
      prefs?.receiver
        ? "由指定的" +
          (prefs.receiver.host === "orca" ? " Orca" : "桌面端") +
          " 提醒"
        : "通知未开启，可在更多操作中指定提醒设备",
    ]
      .filter(Boolean)
      .join(" · ");
    history.textContent = (t.occurrences ?? [])
      .slice(-5)
      .reverse()
      .map(
        (o) => o.dueAt.slice(0, 10) + (o.result === "done" ? " 完成" : " 跳过"),
      )
      .join(" · ");
    history.hidden = !history.textContent;
    sync();
  }
  reset(original);
  function apply(base: Task, draft: Task) {
    const remindAt =
      alarm.value === localInput(base.remindAt)
        ? base.remindAt
        : alarm.value
          ? new Date(alarm.value).toISOString()
          : null;
    if (alarm.value && localInput(remindAt) !== alarm.value)
      throw Error("本地时间无效，请重新选择提醒时间");
    const repeat = unit.value
      ? {
          unit: unit.value as RepeatChoice["unit"],
          interval: interval.valueAsNumber,
        }
      : null;
    if (base.recurrence && scope.value !== "following" && !repeat)
      throw Error("结束重复时请选择本次及后续");
    return planTask(
      base,
      {
        ...draft,
        remindAt,
        estimatedMinutes: minutes.value ? minutes.valueAsNumber : null,
        actualMinutes: actual.value
          ? Math.max(0, Math.round(actual.valueAsNumber))
          : base.actualMinutes === undefined
            ? undefined
            : 0,
        energyLevel: level.value as Task["energyLevel"],
        requiredHost: (host.value ||
          (base.requiredHost === undefined
            ? undefined
            : null)) as Task["requiredHost"],
        blocked:
          blocked.value === "yes"
            ? true
            : base.blocked === undefined
              ? undefined
              : false,
      },
      repeat,
      scope.value as "one" | "future" | "following",
    );
  }
  return { fields, scopeLabel: scopeGroup, reset, apply };
}

export function reminderSettings(
  prefs: ReminderPrefs | undefined,
  device: Receiver,
) {
  const here = sameReceiver(prefs?.receiver, device);
  const elsewhere = prefs?.receiver && !here;
  const choice = select({
    ...(elsewhere
      ? {
          keep:
            "保留其他设备 · " +
            (prefs.receiver?.host === "desktop" ? "桌面端" : "Orca"),
        }
      : {}),
    local: "仅本机 · " + (device.host === "desktop" ? "桌面端" : "Orca"),
    off: "关闭所有提醒",
  });
  choice.value = here ? "local" : elsewhere ? "keep" : "off";
  const quiet = input("checkbox"),
    titles = input("checkbox");
  quiet.checked = !!prefs?.quiet;
  titles.checked = !!prefs?.showTitle;
  const start = input("time", prefs?.quiet?.start ?? "22:00"),
    end = input("time", prefs?.quiet?.end ?? "08:00");
  const sync = () => {
    start.disabled = end.disabled = !quiet.checked;
    start.required = end.required = quiet.checked;
  };
  quiet.onchange = sync;
  sync();
  const fields = [
    label("提醒设备", choice),
    hint(
      "仅所选客户端运行时通知。退出或休眠期间错过的提醒会在恢复后合并补发。",
    ),
    label("免打扰", quiet),
    pair(label("开始", start), label("结束", end)),
    hint("按本机时间，可跨午夜。免打扰结束后补发。"),
    label("允许系统通知显示单条任务标题", titles),
  ];
  function value(): ReminderPrefs {
    if (quiet.checked && start.value === end.value)
      throw Error("请选择不同的开始和结束时间");
    return {
      ...prefs,
      receiver:
        choice.value === "local"
          ? device
          : choice.value === "keep"
            ? (prefs?.receiver ?? null)
            : null,
      quiet: quiet.checked ? { start: start.value, end: end.value } : null,
      showTitle: titles.checked,
    };
  }
  return { fields, value };
}

export function focusPicker(
  data: Data,
  host: string,
  cooldown: boolean,
  open: (id: string) => void,
) {
  const minutes = input("number", "30"),
    level = select(energy),
    cold = input("checkbox");
  level.value = "medium";
  cold.checked = cooldown;
  const form = document.createElement("div"),
    list = document.createElement("div");
  form.className = "focus-picker";
  list.className = "focus-list";
  list.setAttribute("aria-live", "polite");
  form.append(
    pair(label("可用分钟", minutes), label("当前精力", level)),
    label("只看冷却期可做", cold),
    hint(
      "跨项目推荐单项任务，按截止日、时长、项目置顶排序。排除未估时、等待依赖、暂停项目和客户端不匹配的任务。",
    ),
    list,
  );
  function draw() {
    list.replaceChildren();
    if (!minutes.value || !minutes.validity.valid) {
      list.append(hint("请输入大于 0 的整数分钟"));
      return;
    }
    const tasks = recommend(data.items, data.workspaces, {
      host,
      minutes: minutes.valueAsNumber,
      energy: level.value as Task["energyLevel"],
      cooldown: cold.checked,
    });
    if (!tasks.length)
      list.append(hint("没有合适的任务，试试增加可用时间或补充估时。"));
    for (const t of tasks) {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = t.title;
      const project =
        data.workspaces.find((w) => w.id === t.workspaceId)?.name ?? "收集箱";
      b.append(
        hint(
          [
            project,
            t.estimatedMinutes + " 分钟",
            energy[t.energyLevel] + "精力",
            t.dueAt?.slice(0, 10),
          ]
            .filter(Boolean)
            .join(" · "),
        ),
      );
      b.onclick = () => open(t.id);
      list.append(b);
    }
  }
  form.oninput = draw;
  draw();
  return form;
}
