import {
  findLinkedTask,
  normalizeExcludeDirs,
  parseExcludeDirsInput,
  type ObsidianCandidate,
  type ObsidianIndexedTask,
  type ObsidianNoteLinkData,
  type ObsidianScanResult,
  type ObsidianSourceConfig,
  type ObsidianVerifyResult,
  type Space,
  type Task,
} from "@quiver/core";

export function noteBasename(relPath: string): string {
  const parts = relPath.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts[parts.length - 1] || relPath;
}

export function formatNoteLocation(link: Pick<ObsidianNoteLinkData, "relativePath" | "line">): string {
  return `${link.relativePath}:${link.line}`;
}

export function formatNoteBadge(link: Pick<ObsidianNoteLinkData, "relativePath" | "line">): string {
  return `笔记 · ${noteBasename(link.relativePath)}:${link.line}`;
}

export function linkFromCandidate(
  prev: ObsidianNoteLinkData,
  source: Pick<ObsidianSourceConfig, "id" | "folderPath">,
  cand: ObsidianCandidate,
  nowIso = new Date().toISOString(),
): ObsidianNoteLinkData {
  return {
    type: "obsidian-note",
    sourceId: source.id,
    rootPath: source.folderPath,
    relativePath: cand.relativePath,
    line: cand.line,
    ...(cand.heading ? { heading: cand.heading } : {}),
    rawLine: cand.rawLine,
    lineHash: cand.lineHash,
    textHash: cand.textHash,
    contextHash: cand.contextHash,
    fileHash: cand.fileHash,
    ...(cand.vaultName ? { vaultName: cand.vaultName } : {}),
    ...(cand.vaultRelPath ? { vaultRelPath: cand.vaultRelPath } : {}),
    indexedAt: nowIso,
  };
}

export function linkFromVerifyHit(
  prev: ObsidianNoteLinkData,
  source: Pick<ObsidianSourceConfig, "id" | "folderPath">,
  res: ObsidianVerifyResult,
  nowIso = new Date().toISOString(),
): ObsidianNoteLinkData {
  return {
    type: "obsidian-note",
    sourceId: source.id,
    rootPath: source.folderPath,
    relativePath: res.currentPath ?? prev.relativePath,
    line: res.currentLine ?? prev.line,
    ...(res.currentHeading !== undefined
      ? res.currentHeading
        ? { heading: res.currentHeading }
        : {}
      : prev.heading
        ? { heading: prev.heading }
        : {}),
    rawLine: res.currentRawLine ?? prev.rawLine,
    lineHash: res.currentLineHash ?? prev.lineHash,
    textHash: res.currentTextHash ?? prev.textHash,
    contextHash: res.currentContextHash ?? prev.contextHash,
    fileHash: res.currentFileHash ?? prev.fileHash,
    ...(res.vaultName ? { vaultName: res.vaultName } : {}),
    ...(res.vaultRelPath ? { vaultRelPath: res.vaultRelPath } : {}),
    indexedAt: nowIso,
  };
}

export function buildSourceFormFields(options: {
  existing?: ObsidianSourceConfig;
  defaultWorkspaceId?: string | null;
  projects: Space[];
  domainName: (w: Space) => string;
  pickFolder?: () => Promise<string | null>;
}) {
  const { existing, defaultWorkspaceId, projects, domainName, pickFolder } = options;

  const labelInput = document.createElement("input");
  labelInput.placeholder = "例如：研究笔记";
  labelInput.title = "索引名称";
  labelInput.setAttribute("aria-label", "索引名称");
  labelInput.value = existing?.label ?? "";
  labelInput.required = true;
  labelInput.maxLength = 60;

  const folderInput = document.createElement("input");
  folderInput.placeholder = "例如：D:\\Notes\\Research 或 ~/Vault/Paper";
  folderInput.title = "Obsidian 目录路径（仅只读索引此目录）";
  folderInput.setAttribute("aria-label", "Obsidian 目录路径");
  folderInput.value = existing?.folderPath ?? "";
  folderInput.required = true;
  folderInput.maxLength = 600;

  const wsSelect = document.createElement("select");
  wsSelect.title = "默认归属项目";
  wsSelect.setAttribute("aria-label", "默认归属项目");
  wsSelect.add(new Option("收集箱", ""));
  for (const w of projects) {
    wsSelect.add(new Option(w.name + " · " + domainName(w), w.id));
  }
  wsSelect.value = existing
    ? (existing.workspaceId ?? "")
    : (defaultWorkspaceId ?? "");

  const excludeInput = document.createElement("textarea");
  excludeInput.title = "排除子目录（私密目录隔离，逗号或换行分隔）";
  excludeInput.setAttribute("aria-label", "排除子目录");
  excludeInput.placeholder = "例如：Private, 日记, 2026/私人";
  excludeInput.value = (existing?.excludeDirs ?? []).join(", ");
  excludeInput.rows = 2;

  const vaultInput = document.createElement("input");
  vaultInput.title = "Vault 名称（可选，留空自动识别 .obsidian）";
  vaultInput.setAttribute("aria-label", "Vault 名称");
  vaultInput.placeholder = "留空自动检测";
  vaultInput.value = existing?.vaultName ?? "";
  vaultInput.maxLength = 120;

  const fields: HTMLElement[] = [labelInput, folderInput];
  if (pickFolder) {
    const pickRow = document.createElement("div");
    pickRow.className = "pick-row";
    const pickBtn = document.createElement("button");
    pickBtn.type = "button";
    pickBtn.textContent = "选择 Obsidian 目录…";
    pickBtn.onclick = async () => {
      const picked = await pickFolder();
      if (!picked) return;
      folderInput.value = picked;
      if (!labelInput.value.trim()) {
        labelInput.value = noteBasename(picked);
      }
    };
    pickRow.append(pickBtn);
    fields.push(pickRow);
  }

  folderInput.onblur = () => {
    if (!labelInput.value.trim() && folderInput.value.trim()) {
      labelInput.value = noteBasename(folderInput.value.trim());
    }
  };

  const hint = document.createElement("small");
  hint.className = "plan-hint";
  hint.textContent =
    "只读索引所选目录内的 Markdown 任务行，绝不修改原笔记正文；.obsidian、.git、.trash 会自动跳过。";

  fields.push(wsSelect, excludeInput, vaultInput, hint);

  function readValue(): {
    label: string;
    folderPath: string;
    workspaceId: string | null;
    excludeDirs: string[];
    vaultName?: string;
  } {
    const folderPath = folderInput.value.trim();
    if (!folderPath) throw Error("请填写 Obsidian 目录路径");
    const label = labelInput.value.trim() || noteBasename(folderPath);
    if (!label || label.length > 60) throw Error("请填写 1 至 60 字的索引名称");
    const excludeDirs = normalizeExcludeDirs(
      parseExcludeDirsInput(excludeInput.value),
    );
    const vaultName = vaultInput.value.trim() || undefined;
    return {
      label,
      folderPath,
      workspaceId: wsSelect.value || null,
      excludeDirs,
      vaultName,
    };
  }

  return { fields, labelInput, readValue };
}

export function buildScanPreviewPanel(options: {
  source: ObsidianSourceConfig;
  result: ObsidianScanResult;
  items: readonly Task[];
  projects: Space[];
  domainName: (w: Space) => string;
  displayCode: (t: Task) => string;
  onImport: (
    tasks: ObsidianIndexedTask[],
    workspaceId: string | null,
  ) => Promise<void>;
  onOpenNote: (task: ObsidianIndexedTask) => Promise<void>;
  onEditExisting: (task: Task) => void;
}) {
  const {
    source,
    result,
    items,
    projects,
    domainName,
    displayCode,
    onImport,
    onOpenNote,
    onEditExisting,
  } = options;

  const root = document.createElement("div");
  root.className = "obsidian-scan";

  const summary = document.createElement("small");
  summary.className = "plan-hint";
  const parts = [
    `已扫描 ${result.scannedFiles} 篇笔记`,
    `发现 ${result.tasks.length} 条任务`,
  ];
  if (result.excludedEntries > 0)
    parts.push(`已隔离排除 ${result.excludedEntries} 项`);
  if (result.skippedSymlinks > 0)
    parts.push(`跳过越界链接 ${result.skippedSymlinks} 项`);
  if (result.vaultName) parts.push(`Vault: ${result.vaultName}`);
  if (result.truncated) parts.push("已达单次 2000 篇上限");
  summary.textContent = parts.join(" · ") + "（只读，不修改原文件）";

  const filterInput = document.createElement("input");
  filterInput.type = "search";
  filterInput.placeholder = "筛选笔记路径、标题或任务内容";
  filterInput.setAttribute("aria-label", "筛选索引结果");

  const toggles = document.createElement("div");
  toggles.className = "obsidian-toggles";
  const openOnly = document.createElement("input");
  openOnly.type = "checkbox";
  openOnly.checked = true;
  const openLabel = document.createElement("label");
  openLabel.append(openOnly, "仅看未完成");

  const hideLinked = document.createElement("input");
  hideLinked.type = "checkbox";
  hideLinked.checked = false;
  const hideLabel = document.createElement("label");
  hideLabel.append(hideLinked, "隐藏已导入");
  toggles.append(openLabel, hideLabel);

  const destRow = document.createElement("div");
  destRow.className = "obsidian-import-bar";
  const destSelect = document.createElement("select");
  destSelect.setAttribute("aria-label", "导入目标项目");
  destSelect.add(new Option("导入到收集箱", ""));
  for (const w of projects) {
    destSelect.add(new Option(w.name + " · " + domainName(w), w.id));
  }
  destSelect.value = source.workspaceId ?? "";

  const selectAllBtn = document.createElement("button");
  selectAllBtn.type = "button";
  selectAllBtn.textContent = "全选可导入";

  const importBtn = document.createElement("button");
  importBtn.type = "button";
  importBtn.className = "primary";
  importBtn.textContent = "导入所选 (0)";
  importBtn.disabled = true;

  destRow.append(destSelect, selectAllBtn, importBtn);

  const errorBox = document.createElement("aside");
  errorBox.setAttribute("role", "alert");

  const listWrap = document.createElement("div");
  listWrap.className = "obsidian-list";

  const chosen = new Map<string, ObsidianIndexedTask>();
  const taskKey = (t: ObsidianIndexedTask) =>
    `${t.relativePath}::${t.line}::${t.lineHash}`;

  function visibleTasks(): ObsidianIndexedTask[] {
    const q = filterInput.value.trim().toLowerCase();
    return result.tasks.filter((t) => {
      if (openOnly.checked && (t.status === "done" || t.status === "archived")) {
        return false;
      }
      const linked = findLinkedTask(items, t);
      if (hideLinked.checked && linked) return false;
      if (!q) return true;
      return [t.relativePath, t.heading, t.title, ...t.tags]
        .join(" ")
        .toLowerCase()
        .includes(q);
    });
  }

  function updateButtons(vis: ObsidianIndexedTask[]) {
    const importable = vis.filter((t) => !findLinkedTask(items, t));
    const allSelected =
      importable.length > 0 && importable.every((t) => chosen.has(taskKey(t)));
    selectAllBtn.textContent = allSelected ? "清空选择" : "全选可导入";
    selectAllBtn.disabled = importable.length === 0;
    importBtn.textContent = `导入所选 (${chosen.size})`;
    importBtn.disabled = chosen.size === 0;
  }

  function renderList() {
    const vis = visibleTasks();
    listWrap.replaceChildren();
    if (!vis.length) {
      const empty = document.createElement("small");
      empty.className = "plan-hint";
      empty.textContent = result.tasks.length
        ? "当前筛选条件下没有可显示的任务行"
        : "所选目录内未发现 Markdown 任务行（如 - [ ] 任务）";
      listWrap.append(empty);
      updateButtons(vis);
      return;
    }

    const grouped = new Map<string, ObsidianIndexedTask[]>();
    for (const t of vis) {
      const arr = grouped.get(t.relativePath) ?? [];
      arr.push(t);
      grouped.set(t.relativePath, arr);
    }

    for (const [relPath, groupTasks] of grouped.entries()) {
      const fileHead = document.createElement("div");
      fileHead.className = "obsidian-file-head";
      const fileLabel = document.createElement("strong");
      fileLabel.textContent = relPath;
      fileLabel.title = relPath;
      const countEl = document.createElement("small");
      countEl.textContent = `${groupTasks.length} 条`;
      fileHead.append(fileLabel, countEl);
      listWrap.append(fileHead);

      for (const t of groupTasks) {
        const linked = findLinkedTask(items, t);
        const key = taskKey(t);
        const row = document.createElement("div");
        row.className = "obsidian-task-row" + (linked ? " linked" : "");

        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.setAttribute("aria-label", `选择 ${t.title}`);
        cb.disabled = Boolean(linked);
        cb.checked = !linked && chosen.has(key);
        cb.onchange = () => {
          if (cb.checked) chosen.set(key, t);
          else chosen.delete(key);
          updateButtons(vis);
        };

        const body = document.createElement("div");
        body.className = "obsidian-task-body";
        const titleEl = document.createElement("span");
        titleEl.textContent = (t.isSubtask ? "↳ " : "") + t.title;
        titleEl.title = t.rawLine;
        const metaEl = document.createElement("small");
        const metaParts = [`L${t.line}`];
        if (t.heading) metaParts.push(t.heading);
        if (t.dueAt) metaParts.push(t.dueAt);
        if (t.status === "done") metaParts.push("已完成");
        else if (t.status === "in_progress") metaParts.push("进行中");
        else if (t.status === "archived") metaParts.push("已取消");
        for (const tag of t.tags.slice(0, 3)) metaParts.push("#" + tag);
        metaEl.textContent = metaParts.join(" · ");
        metaEl.title = metaParts.join(" · ");
        body.append(titleEl, metaEl);

        const actions = document.createElement("div");
        actions.className = "obsidian-row-actions";
        if (linked) {
          const viewBtn = document.createElement("button");
          viewBtn.type = "button";
          viewBtn.textContent = displayCode(linked);
          viewBtn.title = "已在 Quiver 中，点击编辑";
          viewBtn.onclick = () => onEditExisting(linked);
          actions.append(viewBtn);
        }
        const openBtn = document.createElement("button");
        openBtn.type = "button";
        openBtn.textContent = "原文";
        openBtn.title = `打开 ${t.relativePath}:${t.line}`;
        openBtn.onclick = () => {
          void onOpenNote(t).catch((e) => {
            errorBox.textContent = String(e);
          });
        };
        actions.append(openBtn);

        row.append(cb, body, actions);
        listWrap.append(row);
      }
    }
    updateButtons(vis);
  }

  selectAllBtn.onclick = () => {
    const vis = visibleTasks();
    const importable = vis.filter((t) => !findLinkedTask(items, t));
    const allSelected =
      importable.length > 0 && importable.every((t) => chosen.has(taskKey(t)));
    if (allSelected) {
      for (const t of importable) chosen.delete(taskKey(t));
    } else {
      for (const t of importable) chosen.set(taskKey(t), t);
    }
    renderList();
  };

  importBtn.onclick = async () => {
    if (!chosen.size) return;
    errorBox.textContent = "";
    importBtn.disabled = true;
    importBtn.textContent = "导入中…";
    try {
      await onImport([...chosen.values()], destSelect.value || null);
    } catch (e) {
      errorBox.textContent = "导入失败 · " + String(e);
      updateButtons(visibleTasks());
    }
  };

  filterInput.oninput = renderList;
  openOnly.onchange = renderList;
  hideLinked.onchange = renderList;

  root.append(summary, filterInput, toggles, destRow, errorBox, listWrap);
  renderList();
  return root;
}
