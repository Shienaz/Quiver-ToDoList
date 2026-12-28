import {
  Store,
  builtInDomains,
  capture,
  displayShortCode,
  markdown,
  nextShortCode,
  obsidianSource,
  parseMarkdown,
  projectOrder,
  snooze,
  space,
  toObsidianNoteLink,
  type Data,
  type DesktopDockCorner,
  type DesktopMaterial,
  type DesktopSettingsSection,
  type DesktopWindowLayer,
  type DesktopWindowState,
  type HostBridge,
  type ObsidianScanResult,
  type ObsidianSourceConfig,
  type Space,
  type Task,
} from "@quiver/core";
import { reminderLabel, reminderSettings } from "./planning";
import { buildScanPreviewPanel, buildSourceFormFields } from "./obsidian";
import { btn, el, liubaiScreen } from "./desktop-shared";
import "./desktop-settings.css";

export function mountDesktopSettings(
  host: HostBridge,
  initialSection: DesktopSettingsSection = "appearance",
) {
  const desktop = host.desktop!;
  const store = new Store(host.storage, "desktop");
  document.documentElement.dataset.surface = "settings";
  document.body.dataset.host = "desktop";

  let section: DesktopSettingsSection = initialSection;
  let data: Data | undefined;
  let winState: DesktopWindowState = {
    surface: "settings",
    widgetMode: false,
    miniPill: false,
    pinned: true,
    windowLayer: "top",
    clickThrough: false,
    privacyBlur: false,
    ink: "light",
    glassOpacity: 18,
    material: "glass",
  };

  let editingSource: ObsidianSourceConfig | "new" | null = null;
  let scanState: { source: ObsidianSourceConfig; result: ObsidianScanResult } | null = null;
  let opacityTimer: number | undefined;
  let toastTimer: number | undefined;

  const shell = el("div", "", "cfg-shell");
  const toast = el("output", "", "cfg-toast");
  toast.hidden = true;
  document.body.replaceChildren(shell);

  function notify(msg: string) {
    if (toastTimer !== undefined) window.clearTimeout(toastTimer);
    toast.textContent = msg;
    toast.hidden = false;
    toastTimer = window.setTimeout(() => {
      toast.hidden = true;
    }, 2600);
  }

  function applyState(next: Partial<DesktopWindowState> | null | undefined) {
    if (!next || typeof next !== "object") return;
    if (next.surface && next.surface !== "settings") return;
    const previous = winState;
    winState = {
      ...winState,
      ...next,
      surface: "settings",
      widgetMode: false,
    };
    if (section !== "appearance") return;
    // Opacity updates echo back through both IPC and events. Keep the slider
    // mounted during a drag, and don't reset the scroll position on each tick.
    if ((Object.keys(winState) as (keyof DesktopWindowState)[]).every(
      (k) => k === "glassOpacity" || winState[k] === previous[k] ||
        (k === "liubaiLayout" && String(winState[k]) === String(previous[k])) ||
        (k === "liubaiScreens" && JSON.stringify(winState[k]) === JSON.stringify(previous[k])),
    )) {
      const range = shell.querySelector<HTMLInputElement>('input[type="range"]');
      const value = shell.querySelector(".cfg-range-head strong");
      if (range && value && !range.disabled && !range.matches(":active") && opacityTimer === undefined) {
        range.value = String(winState.glassOpacity);
        value.textContent = range.value + "%";
      }
      return;
    }
    const scroll = shell.querySelector(".cfg-body")?.scrollTop ?? 0;
    const selected = document.activeElement?.closest("[data-material]");
    render();
    const body = shell.querySelector(".cfg-body");
    if (body) body.scrollTop = scroll;
    if (selected) shell.querySelector<HTMLButtonElement>('[data-material][aria-pressed="true"]')?.focus({ preventScroll: true });
  }

  function domains() {
    return [...builtInDomains, ...(data?.meta.preferences.domains ?? [])];
  }

  function domainName(w: Space) {
    return domains().find((d) => d.id === w.domainId)?.label ?? "未分类";
  }

  function activeProjects() {
    if (!data) return [];
    return data.workspaces
      .filter((w) => !w.deletedAt && !w.archivedAt)
      .sort(projectOrder);
  }

  async function refresh() {
    try {
      data = await store.load();
      render();
    } catch (e) {
      notify("读取数据失败 · " + String(e));
    }
  }

  // ---- Section 1: Appearance & Docking ----
  function renderLiubaiSettings(body: HTMLElement) {
    if (!winState.liubaiAvailable || !desktop.setLiubai || !desktop.setLiubaiLayout) return;
    const group = el("section", "", "cfg-group");
    const modes = el("div", "", "cfg-seg");
    for (const enabled of [false, true]) {
      const b = btn(enabled ? "留白桌面" : "桌面挂件", async () => {
        if (!!winState.liubai === enabled) return;
        try { applyState(await desktop.setLiubai!(enabled)); }
        catch (e) { notify(String(e)); }
      });
      b.setAttribute("aria-pressed", String(!!winState.liubai === enabled));
      modes.append(b);
    }
    group.append(el("h3", "桌面模式"), modes);
    body.append(group);
    if (!winState.liubai) {
      group.append(el("small", "留白在选定的显示器上显示文字，保留原壁纸和桌面操作。"));
      return;
    }

    const current = liubaiScreen(winState);
    if (desktop.setLiubaiMonitor && current) {
      const row = el("label", "显示器", "cfg-screen");
      const select = el("select");
      select.setAttribute("aria-label", "留白显示器");
      select.append(new Option("跟随主屏", ""));
      for (const screen of winState.liubaiScreens ?? []) {
        select.append(new Option(screen.label, screen.id));
      }
      const preferred = winState.liubaiMonitor ?? "";
      if (preferred && preferred !== current.id) {
        const offline = new Option("已断开 · 暂用主屏", preferred);
        offline.disabled = true;
        select.append(offline);
      }
      select.value = preferred;
      select.onchange = async () => {
        select.disabled = true;
        try {
          applyState(await desktop.setLiubaiMonitor!(select.value));
          shell.querySelector<HTMLSelectElement>(".cfg-screen select")?.focus({ preventScroll: true });
        } catch (e) {
          select.value = preferred;
          notify(String(e));
          applyState(await desktop.getState());
        } finally {
          select.disabled = false;
        }
      };
      row.append(select);
      group.append(row);
      if (preferred && preferred !== current.id) {
        group.append(el("small", "所选显示器重新连接后，留白会自动移回。"));
      }
    }
    const xy = [...winState.liubaiLayout!];
    if (desktop.setLiubaiCompatibility) {
      const layers = el("div", "", "cfg-seg");
      for (const enabled of [true, false]) {
        const choice = btn(enabled ? "兼容显示" : "图标下方", async () => {
          try { applyState(await desktop.setLiubaiCompatibility!(enabled)); }
          catch (e) { notify(String(e)); }
        });
        choice.setAttribute("aria-pressed", String(winState.liubaiCompatibility === enabled));
        layers.append(choice);
      }
      group.append(layers, el("small", winState.liubaiCompatibility
        ? "文字位于桌面图标上方，鼠标可以穿透。按 Win + D 查看。"
        : "文字嵌入图标下方。若按 Win + D 后看不到，请切换到兼容显示。"));
    }
    const stage = el("div", "", "cfg-scene");
    if (current) stage.style.aspectRatio = current.width + " / " + current.height;
    stage.setAttribute("aria-label", "留白布局预览");
    async function save(positions: number[]) {
      try { applyState(await desktop.setLiubaiLayout!(positions)); }
      catch (e) { notify(String(e)); }
    }
    for (const [i, label] of ["时钟", "待办", "项目"].entries()) {
      if (winState.privacyBlur && i !== 0) continue;
      const marker = btn(label, () => {}, "cfg-scene-item");
      marker.dataset.tile = String(i);
      marker.setAttribute("aria-label", label + "位置，方向键移动");
      const n = i * 2;
      function position(x: number, y: number) {
        const clamp = (v: number) => Math.max(0, Math.min(100, Math.round(v)));
        xy[n] = clamp(x);
        xy[n + 1] = clamp(y);
        marker.style.left = xy[n] + "%";
        marker.style.top = xy[n + 1] + "%";
        marker.style.transform = "translate(-" + xy[n] + "%,-" + xy[n+1] + "%)";
      }
      position(xy[n], xy[n+1]);
      marker.onpointerdown = (ev) => {
        if (ev.button !== 0) return;
        const x = xy[n], y = xy[n+1];
        marker.setPointerCapture(ev.pointerId);
        marker.onpointermove = (e) => position(
          x + 100 * (e.clientX - ev.clientX) / (stage.clientWidth - marker.offsetWidth),
          y + 100 * (e.clientY - ev.clientY) / (stage.clientHeight - marker.offsetHeight),
        );
        marker.onlostpointercapture = () => { marker.onpointermove = null; void save(xy); };
      };
      marker.onkeydown = (e) => {
        const dx = Number(e.key === "ArrowRight") - Number(e.key === "ArrowLeft");
        const dy = Number(e.key === "ArrowDown") - Number(e.key === "ArrowUp");
        if (!dx && !dy) return;
        e.preventDefault();
        position(xy[n] + dx * 2, xy[n+1] + dy * 2);
        void save(xy).then(() => shell.querySelector<HTMLButtonElement>('[data-tile="' + i + '"]')?.focus({ preventScroll: true }));
      };
      stage.append(marker);
    }
    const actions = el("div", "", "cfg-seg");
    actions.append(
      btn("默认布局", () => save([94, 8, 95, 57, 14, 92])),
      btn("沿右侧排列", () => save([94, 5, 95, 51, 96, 95])),
      btn(winState.privacyBlur ? "恢复内容" : "仅显示时钟", async () => {
        applyState(await desktop.setPrivacyBlur(!winState.privacyBlur));
      }),
    );
    group.append(stage, actions,
      el("small", "拖动文字调整位置。Alt + Shift + L 打开编辑器时留白会暂时隐藏，按 Esc 返回桌面。"),
      el("small", "留白沿用下方文字颜色。挂件外观仅用于编辑器，隐私模式下桌面只保留时钟。"));
  }

  function renderAppearance(body: HTMLElement) {
    renderLiubaiSettings(body);
    const glassGroup = el("section", "", "cfg-group");
    glassGroup.append(el("h3", "挂件外观"));
    const materialRow = el("div", "", "cfg-materials");
    materialRow.setAttribute("role", "group");
    materialRow.setAttribute("aria-label", "挂件外观");
    const materials: [DesktopMaterial, string, string][] = [
      ["glass", "液态玻璃", "默认外观。保留玻璃高光和背景模糊，适合纹理丰富的壁纸。"],
      ["ink", "浮墨", "保留壁纸纹理，移除玻璃边框。山间圆点随一天的时间从左向右移动。"],
      ["solid", "高对比纯色", "使用不透明底色，让文字在复杂背景上也清晰可读。"],
    ];
    const description = el("small");
    for (const [id, label, hint] of materials) {
      const choice = btn(label, async () => {
        if (winState.material === id) return;
        try {
          applyState(await desktop.setMaterial(id));
        } catch (e) {
          notify("切换外观失败 · " + String(e));
        }
      });
      choice.dataset.material = id;
      choice.setAttribute("aria-pressed", String(winState.material === id));
      choice.title = hint;
      const sample = el("span", "", "cfg-sample");
      sample.setAttribute("aria-hidden", "true");
      sample.append(el("span", "09:41"));
      choice.prepend(sample);
      materialRow.append(choice);
      if (winState.material === id) description.textContent = hint;
    }
    glassGroup.append(materialRow, description);

    // Both translucent styles share the saved veil level.
    const solid = winState.material === "solid";
    const opacityLabel = winState.material === "ink" ? "浮墨衬底浓度" : "玻璃雾度";
    const rangeHead = el("div", "", "cfg-range-head");
    const opVal = el("strong", `${winState.glassOpacity}%`);
    rangeHead.append(el("span", opacityLabel), opVal);
    const slider = el("input");
    slider.type = "range";
    slider.min = "8";
    slider.max = "55";
    slider.value = String(winState.glassOpacity);
    slider.disabled = solid;
    slider.setAttribute("aria-label", opacityLabel);
    slider.oninput = () => {
      const val = Number(slider.value);
      opVal.textContent = `${val}%`;
      if (opacityTimer !== undefined) window.clearTimeout(opacityTimer);
      opacityTimer = window.setTimeout(() => {
        opacityTimer = undefined;
        void desktop.setGlassOpacity(val).then((st) => {
          applyState(st);
        });
      }, 60);
    };
    slider.onchange = () => {
      if (opacityTimer !== undefined) {
        window.clearTimeout(opacityTimer);
        opacityTimer = undefined;
      }
      void desktop.setGlassOpacity(Number(slider.value)).then((st) => applyState(st));
    };

    // Ink Inversion Toggle
    const inkRow = el("div", "", "cfg-seg");
    const lightInk = btn("浅色白字（深/彩壁纸）", async () => {
      applyState(await desktop.setInk("light"));
      notify("已切换浅色白字");
    });
    lightInk.setAttribute("aria-pressed", String(winState.ink === "light"));
    const darkInk = btn("深色墨字（亮/白壁纸）", async () => {
      applyState(await desktop.setInk("dark"));
      notify("已切换深色墨字");
    });
    darkInk.setAttribute("aria-pressed", String(winState.ink === "dark"));
    inkRow.append(lightInk, darkInk);

    if (!solid) glassGroup.append(rangeHead, slider);
    glassGroup.append(el("small", "文字颜色"), inkRow);
    body.append(glassGroup);

    // Widget Mode & Docking Group
    const dockGroup = el("section", "", "cfg-group");
    dockGroup.append(el("h3", "挂件形态与主屏停靠"));

    const dockRow = el("div", "", "cfg-seg");
    const corners: [DesktopDockCorner, string][] = [
      ["top-right", "右上角"],
      ["bottom-right", "右下角"],
      ["top-left", "左上角"],
      ["center", "居中"],
    ];
    for (const [corner, label] of corners) {
      dockRow.append(
        btn(label, async () => {
          applyState(await desktop.dockWindow(corner));
          notify("已调整桌面挂件停靠位置");
        }),
      );
    }

    const layerRow = el("div", "", "cfg-seg");
    const layers: [DesktopWindowLayer, string, string][] = [
      ["top", "始终置顶", "已设为始终置顶"],
      ["normal", "常规层级", "已设为常规窗口层级"],
      ["bottom", "始终置于最底端", "已设为始终置于最底端（贴近壁纸，不受 Win+D 影响）"],
    ];
    for (const [layer, label, msg] of layers) {
      const b = btn(label, async () => {
        applyState(await desktop.setWindowLayer(layer));
        notify(msg);
      });
      b.setAttribute("aria-pressed", String(winState.windowLayer === layer));
      layerRow.append(b);
    }

    const modeRow = el("div", "", "cfg-seg");
    const pillBtn = btn("极简胶囊条 (M)", async () => {
      applyState(await desktop.setMiniPill(!winState.miniPill));
    });
    pillBtn.setAttribute("aria-pressed", String(winState.miniPill));
    const blurBtn = btn("隐私防窥模糊 (P)", async () => {
      applyState(await desktop.setPrivacyBlur(!winState.privacyBlur));
    });
    blurBtn.setAttribute("aria-pressed", String(winState.privacyBlur));
    const lockBtn = btn("防误触穿透锁", async () => {
      applyState(await desktop.setClickThrough(!winState.clickThrough));
      notify(winState.clickThrough ? "已锁定穿透 · Alt+Shift+L 可恢复" : "已解除穿透锁定");
    });
    lockBtn.setAttribute("aria-pressed", String(winState.clickThrough));
    modeRow.append(pillBtn, blurBtn);
    if (!winState.liubai) modeRow.append(lockBtn);

    const resetBtn = btn("重置挂件到主屏右上角", async () => {
      applyState(await desktop.resetPosition());
      notify("已重置桌面挂件位置与状态");
    });

    dockGroup.append(
      el("small", "窗口层级（始终置底会固定在壁纸上方、所有应用下方，点击输入也不会盖住其他窗口）"),
      layerRow,
      el("small", "一键停靠（拔出外接屏也会自动找回主屏）"),
      dockRow,
      el("small", "挂件交互状态"),
      modeRow,
      resetBtn,
      el("small", "所有外观与状态调整都会即时生效在桌面主挂件；挂件仅驻留系统托盘且不受 Win+D 影响，鼠标穿透可通过 Alt+Shift+L 或托盘解除。"),
    );
    body.append(dockGroup);
  }

  // ---- Section 2: Obsidian Read-Only Index & Scan Import ----
  function renderObsidian(body: HTMLElement) {
    if (!data) {
      body.append(el("small", "正在读取配置…"));
      return;
    }

    // Active Scan Preview Panel
    if (scanState) {
      const { source, result } = scanState;
      const group = el("section", "", "cfg-group");
      const head = el("div", "", "cfg-title-row");
      head.append(
        el("h3", `扫描预览 · ${source.label}`),
        btn("返回目录列表", () => {
          scanState = null;
          render();
        }),
      );
      group.append(head);

      const panel = buildScanPreviewPanel({
        source,
        result,
        items: data.items,
        projects: activeProjects(),
        domainName,
        displayCode: (t) => displayShortCode(t, data!.workspaces),
        onImport: async (selectedTasks, destWsId) => {
          const createdSoFar = [...data!.items];
          let count = 0;
          for (const t of selectedTasks) {
            const fresh = capture(t.title, destWsId);
            const shortCode = nextShortCode(createdSoFar, data!.workspaces, destWsId);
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
              lastModifiedBy: "desktop",
            };
            const saved = await store.create(nextTask);
            createdSoFar.push(saved.record);
            count++;
          }
          scanState = null;
          await refresh();
          notify(`已只读导入 ${count} 条笔记任务到桌面挂件`);
        },
        onOpenNote: async (t) => {
          if (!host.openObsidianNote) return;
          const res = await host.openObsidianNote({
            folderPath: source.folderPath,
            relativePath: t.relativePath,
            excludeDirs: source.excludeDirs,
            mode: "obsidian",
            vaultName: t.vaultName ?? result.vaultName,
            vaultRelPath: t.vaultRelPath,
          });
          if (!res.ok) notify(res.message || "打开原笔记失败");
        },
        onEditExisting: () => {
          void desktop.focusWidget();
          notify("该任务已在主挂件中，已为你聚焦主挂件");
        },
      });
      group.append(panel);
      body.append(group);
      return;
    }

    // Add / Edit Obsidian Source Form
    if (editingSource) {
      const existing = editingSource === "new" ? undefined : editingSource;
      const group = el("section", "", "cfg-group");
      group.append(el("h3", existing ? "编辑 Obsidian 索引目录" : "添加 Obsidian 索引目录"));
      const formWrap = el("form", "", "cfg-form");
      const err = el("div", "", "cfg-alert");
      const built = buildSourceFormFields({
        existing,
        projects: activeProjects(),
        domainName,
        pickFolder: host.pickFolder,
      });
      formWrap.append(...built.fields, err);
      const actRow = el("div", "", "cfg-inline");
      const saveBtn = el("button", "保存目录", "primary");
      saveBtn.type = "submit";
      actRow.append(
        btn("取消", () => {
          editingSource = null;
          render();
        }),
        saveBtn,
      );
      formWrap.append(actRow);
      formWrap.onsubmit = async (e) => {
        e.preventDefault();
        err.textContent = "";
        try {
          const val = built.readValue();
          await store.updateMeta((m) => {
            const list = [...(m.preferences.obsidianSources ?? [])];
            if (existing) {
              const idx = list.findIndex((s) => s.id === existing.id);
              const nextSrc: ObsidianSourceConfig = {
                ...existing,
                ...val,
                updatedAt: new Date().toISOString(),
              };
              if (idx >= 0) list[idx] = nextSrc;
              else list.push(nextSrc);
            } else {
              list.push(
                obsidianSource(val.label, val.folderPath, {
                  workspaceId: val.workspaceId,
                  excludeDirs: val.excludeDirs,
                  vaultName: val.vaultName,
                }),
              );
            }
            return {
              ...m,
              preferences: { ...m.preferences, obsidianSources: list },
            };
          });
          editingSource = null;
          await refresh();
          notify(existing ? "已更新 Obsidian 目录" : "已添加 Obsidian 只读目录");
        } catch (ex) {
          err.textContent = String(ex);
        }
      };
      group.append(formWrap);
      body.append(group);
      return;
    }

    // Sources List
    const sources = data.meta.preferences.obsidianSources ?? [];
    const group = el("section", "", "cfg-group");
    const head = el("div", "", "cfg-title-row");
    head.append(
      el("h3", `Obsidian 只读索引（${sources.length}）`),
      btn("添加目录", () => {
        editingSource = "new";
        render();
      }, "primary"),
    );
    group.append(
      head,
      el("small", "严格只读扫描所选目录中的 Markdown 任务行，绝不修改原笔记正文；可按需配置排除私密子目录。"),
    );

    if (!sources.length) {
      group.append(el("small", "尚未配置 Obsidian 目录，点击右上角「添加目录」开始。"));
    }
    for (const src of sources) {
      const row = el("div", "", "cfg-row");
      const info = el("div", "", "cfg-row-info");
      info.append(
        el("strong", (src.enabled ? "" : "[已停用] ") + src.label),
        el(
          "small",
          src.folderPath +
            (src.excludeDirs.length ? ` · 排除：${src.excludeDirs.join(", ")}` : ""),
        ),
      );
      const acts = el("div", "", "cfg-row-actions");
      if (host.scanObsidianSource) {
        acts.append(
          btn("扫描", async () => {
            try {
              const res = await host.scanObsidianSource!(src);
              scanState = { source: src, result: res };
              render();
            } catch (ex) {
              notify("扫描失败 · " + String(ex));
            }
          }, "primary"),
        );
      }
      acts.append(
        btn("编辑", () => {
          editingSource = src;
          render();
        }),
        btn(src.enabled ? "停用" : "启用", async () => {
          await store.updateMeta((m) => ({
            ...m,
            preferences: {
              ...m.preferences,
              obsidianSources: (m.preferences.obsidianSources ?? []).map((x) =>
                x.id === src.id ? { ...x, enabled: !x.enabled } : x,
              ),
            },
          }));
          await refresh();
        }),
        btn("移除", async () => {
          await store.updateMeta((m) => ({
            ...m,
            preferences: {
              ...m.preferences,
              obsidianSources: (m.preferences.obsidianSources ?? []).filter(
                (x) => x.id !== src.id,
              ),
            },
          }));
          await refresh();
          notify("已移除索引目录（已导入任务完整保留）");
        }, "danger"),
      );
      row.append(info, acts);
      group.append(row);
    }
    body.append(group);
  }

  // ---- Section 3: Reminders & DND ----
  async function renderReminders(body: HTMLElement) {
    if (!data) {
      body.append(el("small", "正在读取提醒设置…"));
      return;
    }

    const prefGroup = el("section", "", "cfg-group");
    prefGroup.append(el("h3", "提醒接收端与免打扰"));
    if (host.reminderDevice) {
      const device = await host.reminderDevice();
      const form = el("form", "", "cfg-form");
      const built = reminderSettings(data.meta.preferences.reminders, device);
      const err = el("div", "", "cfg-alert");
      const saveBtn = el("button", "保存提醒设置", "primary");
      saveBtn.type = "submit";
      form.append(...built.fields, err, saveBtn);
      form.onsubmit = async (e) => {
        e.preventDefault();
        err.textContent = "";
        try {
          const nextPrefs = built.value();
          await store.updateMeta((m) => ({
            ...m,
            preferences: { ...m.preferences, reminders: nextPrefs },
          }));
          await refresh();
          notify("已保存提醒与免打扰设置");
        } catch (ex) {
          err.textContent = String(ex);
        }
      };
      prefGroup.append(form);
    }
    body.append(prefGroup);

    // Scheduled Reminders List
    const listGroup = el("section", "", "cfg-group");
    const activeIds = new Set(activeProjects().map((w) => w.id));
    const scheduled = data.items
      .filter(
        (t) =>
          t.remindAt &&
          !t.deletedAt &&
          !["done", "archived"].includes(t.status) &&
          (!t.workspaceId || activeIds.has(t.workspaceId)),
      )
      .sort((a, b) => Date.parse(a.remindAt!) - Date.parse(b.remindAt!));
    listGroup.append(el("h3", `已排程任务提醒（${scheduled.length}）`));
    if (!scheduled.length) {
      listGroup.append(el("small", "当前没有待触发的任务提醒。"));
    }
    for (const t of scheduled) {
      const row = el("div", "", "cfg-row");
      const info = el("div", "", "cfg-row-info");
      info.append(el("strong", t.title), el("small", reminderLabel(t)));
      const acts = el("div", "", "cfg-row-actions");
      for (const mins of [10, 30, 60]) {
        acts.append(
          btn(`+${mins}分`, async () => {
            const latest = data!.items.find((x) => x.id === t.id && !x.deletedAt) ?? t;
            await store.update(store.baselineOf(latest), snooze(latest, mins));
            await refresh();
            notify(`已将「${t.title}」延后 ${mins} 分钟`);
          }),
        );
      }
      row.append(info, acts);
      listGroup.append(row);
    }
    body.append(listGroup);
  }

  // ---- Section 4: Data Folder, Shortcut, Trash, Domains, Backup ----
  async function renderSystem(body: HTMLElement) {
    // 1. Storage Root & Global Shortcut
    const sysGroup = el("section", "", "cfg-group");
    sysGroup.append(el("h3", "数据目录与全局快捷键"));
    const curCfg = await host.settings();
    const form = el("form", "", "cfg-form");
    const rootIn = el("input");
    rootIn.value = curCfg.root;
    rootIn.required = true;
    rootIn.setAttribute("aria-label", "数据目录");
    const keyIn = el("input");
    keyIn.value = curCfg.shortcut ?? "Alt+Shift+Q";
    keyIn.required = true;
    keyIn.setAttribute("aria-label", "全局呼出快捷键");

    const rootRow = el("div", "", "cfg-inline");
    rootRow.append(rootIn);
    if (host.pickFolder) {
      rootRow.append(
        btn("选择…", async () => {
          const picked = await host.pickFolder!();
          if (picked) rootIn.value = picked;
        }),
      );
    }
    const rLbl = el("label", "共享分片数据目录（与 Orca 共用）");
    rLbl.append(rootRow);
    const kLbl = el("label", "呼出/捕获全局快捷键");
    kLbl.append(keyIn);
    const err = el("div", "", "cfg-alert");
    const saveBtn = el("button", "应用数据与快捷键设置", "primary");
    saveBtn.type = "submit";
    form.append(rLbl, kLbl, err, saveBtn);
    form.onsubmit = async (e) => {
      e.preventDefault();
      err.textContent = "";
      try {
        await host.configure(rootIn.value.trim(), keyIn.value.trim());
        await refresh();
        notify("已更新数据目录与快捷键");
      } catch (ex) {
        err.textContent = String(ex);
      }
    };
    sysGroup.append(form);
    body.append(sysGroup);

    // 2. Backup: Export JSON / Markdown & Import Snapshot
    const backupGroup = el("section", "", "cfg-group");
    backupGroup.append(el("h3", "备份与迁移（导入保留本机设置）"));
    const download = (md: boolean) => {
      if (!data) return;
      const a = el("a");
      a.href = URL.createObjectURL(
        new Blob([md ? markdown(data) : JSON.stringify(data, null, 2)]),
      );
      a.download = "Quiver." + (md ? "md" : "json");
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      notify(md ? "已导出 Markdown 快照" : "已导出 JSON 快照");
    };
    const fileIn = el("input");
    fileIn.type = "file";
    fileIn.accept = ".md,.json";
    fileIn.hidden = true;
    fileIn.onchange = async () => {
      const f = fileIn.files?.[0];
      if (!f) return;
      try {
        const text = await f.text();
        const incoming: Data = f.name.endsWith(".md")
          ? parseMarkdown(text, data!, "desktop")
          : (JSON.parse(text) as Data);
        const rep = await store.merge(incoming);
        await refresh();
        notify(`导入完成：应用 ${rep.applied.length} 项，跳过 ${rep.skipped.length} 项`);
      } catch (ex) {
        notify("导入失败 · " + String(ex));
      } finally {
        fileIn.value = "";
      }
    };
    const bRow = el("div", "", "cfg-seg");
    bRow.append(
      btn("导出 JSON", () => download(false)),
      btn("导出 Markdown", () => download(true)),
      btn("导入快照文件", () => fileIn.click()),
    );
    backupGroup.append(bRow, fileIn);
    body.append(backupGroup);

    // 3. Domains & Archived Projects
    if (data) {
      const domGroup = el("section", "", "cfg-group");
      domGroup.append(el("h3", "自定义领域与已归档项目"));
      const domRow = el("div", "", "cfg-inline");
      const domIn = el("input");
      domIn.placeholder = "新领域名称（如：开源 / 摄影）";
      domIn.maxLength = 12;
      domRow.append(
        domIn,
        btn("添加领域", async () => {
          const label = domIn.value.trim();
          if (!label || ["全部", "未分类", ...builtInDomains.map((d) => d.label)].includes(label)) {
            notify("请输入新的领域名称");
            return;
          }
          const id = space(label).id.replace("ws_", "domain_");
          await store.updateMeta((m) => ({
            ...m,
            preferences: {
              ...m.preferences,
              domains: [...(m.preferences.domains ?? []), { id, label }],
            },
          }));
          domIn.value = "";
          await refresh();
          notify("已添加领域：" + label);
        }),
      );
      domGroup.append(domRow);

      const archived = data.workspaces.filter((w) => !w.deletedAt && w.archivedAt);
      if (archived.length) {
        domGroup.append(el("small", `已归档项目（${archived.length}）`));
        for (const w of archived) {
          const row = el("div", "", "cfg-row");
          const info = el("div", "", "cfg-row-info");
          info.append(el("strong", w.name), el("small", domainName(w)));
          const acts = el("div", "", "cfg-row-actions");
          acts.append(
            btn("取消归档", async () => {
              await store.update(store.baselineOf(w), { ...w, archivedAt: null });
              await refresh();
              notify("已恢复项目：" + w.name);
            }),
          );
          row.append(info, acts);
          domGroup.append(row);
        }
      }
      body.append(domGroup);

      // 4. Trash (Recover deleted tasks)
      const deletedTasks = data.items.filter((t) => Boolean(t.deletedAt));
      const trashGroup = el("section", "", "cfg-group");
      trashGroup.append(el("h3", `回收站（${deletedTasks.length}）`));
      if (!deletedTasks.length) {
        trashGroup.append(el("small", "回收站为空。"));
      }
      for (const t of deletedTasks.slice(0, 30)) {
        const row = el("div", "", "cfg-row");
        const info = el("div", "", "cfg-row-info");
        info.append(el("strong", t.title), el("small", t.deletedAt?.slice(0, 10) ?? ""));
        const acts = el("div", "", "cfg-row-actions");
        acts.append(
          btn("还原", async () => {
            await store.update(
              store.baselineOf(t),
              { ...t, deletedAt: null },
              { allowDeleted: true },
            );
            await refresh();
            notify("已还原任务：" + t.title);
          }),
        );
        row.append(info, acts);
        trashGroup.append(row);
      }
      body.append(trashGroup);
    }
  }

  let renderEpoch = 0;
  function render() {
    const epoch = ++renderEpoch;
    const header = el("header", "", "cfg-header");
    const titleRow = el("div", "", "cfg-title-row");
    titleRow.append(
      el("strong", "Quiver · 设置"),
      btn(winState.liubai ? "打开编辑器" : "回到桌面挂件", () => void desktop.focusWidget()),
    );

    const tabs = el("nav", "", "cfg-tabs");
    tabs.setAttribute("aria-label", "设置分类");
    const defs: [DesktopSettingsSection, string][] = [
      ["appearance", "外观与停靠"],
      ["obsidian", "Obsidian"],
      ["reminders", "提醒免打扰"],
      ["system", "数据与系统"],
    ];
    for (const [id, label] of defs) {
      const tb = btn(label, () => {
        section = id;
        editingSource = null;
        scanState = null;
        render();
      });
      tb.setAttribute("aria-pressed", String(section === id));
      tabs.append(tb);
    }
    header.append(titleRow, tabs);

    const body = el("main", "", "cfg-body");
    shell.replaceChildren(header, body, toast);

    if (section === "appearance") {
      renderAppearance(body);
    } else if (section === "obsidian") {
      renderObsidian(body);
    } else if (section === "reminders") {
      void renderReminders(body).then(() => {
        if (epoch !== renderEpoch) return;
      });
    } else {
      void renderSystem(body).then(() => {
        if (epoch !== renderEpoch) return;
      });
    }
  }

  // ---- Init ----
  render();
  void desktop
    .getState()
    .then((st) => applyState(st))
    .catch(() => {});

  desktop.onDesktopEvent?.((ev) => {
    if (ev.type === "state" && ev.state) {
      applyState(ev.state);
    } else if (ev.type === "settings-section" && ev.section) {
      section = ev.section;
      editingSource = null;
      scanState = null;
      render();
    }
  });

  void host.storage
    .watch(() => void refresh())
    .then(() => refresh());

  return {
    dispose() {
      if (opacityTimer !== undefined) window.clearTimeout(opacityTimer);
      if (toastTimer !== undefined) window.clearTimeout(toastTimer);
    },
  };
}
