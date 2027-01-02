#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod desktop;
#[cfg(windows)]
mod instance;
#[cfg(windows)]
mod liubai;
mod obsidian;
mod storage;

use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde_json::{json, Map, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};
#[cfg(not(target_os = "windows"))]
use std::process::{Command, Stdio};
#[cfg(test)]
use storage::atomic_with_lock;
use storage::{
    conditional_write, read_text_retry, remove_with_lock, shard, LockConfig,
    ResultQ,
};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager,
};
use tauri_plugin_notification::NotificationExt;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

struct State {
    root: PathBuf,
    key: String,
    prefs: desktop::DesktopPrefs,
    _watch: RecommendedWatcher,
}

fn config(a: &AppHandle) -> ResultQ<PathBuf> {
    Ok(a.path().app_config_dir()?.join("settings.json"))
}

fn is_archive_path(p: &Path) -> bool {
    p.components().any(|c| c.as_os_str() == "conflicts_archive")
}

fn home_dir_path() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
}

fn expand_home(raw: &str) -> PathBuf {
    let trimmed = raw.trim();
    if trimmed == "~" {
        if let Some(home) = home_dir_path() {
            return home;
        }
    } else if let Some(rest) = trimmed.strip_prefix("~/").or_else(|| trimmed.strip_prefix("~\\")) {
        if let Some(home) = home_dir_path() {
            return home.join(rest);
        }
    }
    PathBuf::from(trimmed)
}

fn normalize_local_path(raw: &str) -> Option<PathBuf> {
    let expanded = expand_home(raw);
    if !expanded.is_absolute() {
        return None;
    }
    #[cfg(windows)]
    {
        let normalized = expanded.to_string_lossy().replace('/', "\\");
        Some(PathBuf::from(normalized))
    }
    #[cfg(not(windows))]
    {
        Some(expanded)
    }
}

fn is_safe_url(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || matches!(c, '"' | '<' | '>'))
    {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    if let Some(rest) = lower
        .strip_prefix("http://")
        .or_else(|| lower.strip_prefix("https://"))
    {
        let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
        let host_port = authority.rsplit('@').next().unwrap_or("");
        let host = if let Some(inner) = host_port.strip_prefix('[') {
            inner.split(']').next().unwrap_or("")
        } else {
            host_port.split(':').next().unwrap_or("")
        };
        return !host.is_empty();
    }
    if let Some(rest) = lower.strip_prefix("mailto:") {
        return !rest.is_empty();
    }
    if let Some(rest) = lower.strip_prefix("obsidian://") {
        return !rest.trim_start_matches('/').is_empty();
    }
    false
}

fn read_git_branch(path: &Path) -> Option<String> {
    let meta = fs::metadata(path).ok()?;
    let mut dir = if meta.is_dir() {
        path.to_path_buf()
    } else {
        path.parent()?.to_path_buf()
    };
    for _ in 0..16 {
        let git_entry = dir.join(".git");
        if let Ok(gm) = fs::metadata(&git_entry) {
            let head_path = if gm.is_dir() {
                Some(git_entry.join("HEAD"))
            } else if gm.is_file() {
                fs::read_to_string(&git_entry).ok().and_then(|content| {
                    let line = content.lines().find(|l| !l.trim().is_empty())?.trim();
                    if !line
                        .get(..7)
                        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("gitdir:"))
                    {
                        return None;
                    }
                    let rest = line[7..].trim();
                    if rest.is_empty() {
                        return None;
                    }
                    let p = PathBuf::from(rest);
                    Some(if p.is_absolute() {
                        p.join("HEAD")
                    } else {
                        dir.join(p).join("HEAD")
                    })
                })
            } else {
                None
            };
            if let Some(hp) = head_path {
                if let Ok(head) = fs::read_to_string(hp) {
                    let trimmed = head.trim();
                    if let Some(branch) = trimmed
                        .strip_prefix("ref:")
                        .map(str::trim)
                        .and_then(|r| r.strip_prefix("refs/heads/"))
                    {
                        let b = branch.trim();
                        if !b.is_empty() {
                            return Some(b.to_string());
                        }
                    }
                    if trimmed.len() >= 7
                        && trimmed.len() <= 64
                        && trimmed.chars().all(|c| c.is_ascii_hexdigit())
                    {
                        return Some(format!("HEAD@{}", &trimmed[..7]));
                    }
                }
                return None;
            }
        }
        if !dir.pop() {
            break;
        }
    }
    None
}

fn check_one_resource(item: &Value) -> Value {
    let kind = item["kind"].as_str().unwrap_or("");
    let target = item["target"].as_str().unwrap_or("").trim();
    let recorded = item["recordedBranch"].as_str().unwrap_or("").trim();
    if target.is_empty() {
        return json!({
            "exists": false,
            "kind": "missing",
            "canOpen": false,
            "reason": "资源路径为空"
        });
    }
    if kind == "url" {
        if is_safe_url(target) {
            return json!({
                "exists": true,
                "kind": "url",
                "canOpen": true
            });
        }
        return json!({
            "exists": false,
            "kind": "missing",
            "canOpen": false,
            "reason": "仅支持 http / https / mailto / obsidian 链接"
        });
    }
    if kind == "orca-workspace" {
        return json!({
            "exists": false,
            "kind": "workspace",
            "canOpen": false,
            "reason": "请在 Orca 侧核对工作区状态"
        });
    }
    let Some(resolved) = normalize_local_path(target) else {
        return json!({
            "exists": false,
            "kind": "missing",
            "canOpen": false,
            "reason": "请输入绝对路径或以 ~ 开头的路径"
        });
    };
    match fs::metadata(&resolved) {
        Ok(meta) => {
            let entry_kind = if meta.is_dir() { "dir" } else { "file" };
            let branch = read_git_branch(&resolved);
            let branch_changed = match (&branch, recorded.is_empty()) {
                (Some(b), false) => b != recorded,
                _ => false,
            };
            let mut obj = Map::new();
            obj.insert("exists".into(), json!(true));
            obj.insert("kind".into(), json!(entry_kind));
            if let Some(b) = branch {
                obj.insert("branch".into(), json!(b));
            }
            if branch_changed {
                obj.insert("branchChanged".into(), json!(true));
            }
            obj.insert("canOpen".into(), json!(true));
            Value::Object(obj)
        }
        Err(_) => json!({
            "exists": false,
            "kind": "missing",
            "canOpen": false,
            "reason": "路径不存在或已移动"
        }),
    }
}

fn spawn_open(target: &str) -> std::io::Result<()> {
    #[cfg(target_os = "windows")]
    {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;

        #[link(name = "shell32.dll", kind = "raw-dylib")]
        extern "system" {
            fn ShellExecuteW(
                hwnd: isize,
                lp_operation: *const u16,
                lp_file: *const u16,
                lp_parameters: *const u16,
                lp_directory: *const u16,
                n_show_cmd: i32,
            ) -> isize;
        }

        const SW_SHOWNORMAL: i32 = 1;
        let op: Vec<u16> = OsStr::new("open").encode_wide().chain(Some(0)).collect();
        let file: Vec<u16> = OsStr::new(target).encode_wide().chain(Some(0)).collect();
        let res = unsafe {
            ShellExecuteW(
                0,
                op.as_ptr(),
                file.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            )
        };
        if res <= 32 {
            return Err(std::io::Error::other(format!(
                "ShellExecuteW failed ({res})"
            )));
        }
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        Command::new("open")
            .arg(target)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
        Ok(())
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        Command::new("xdg-open")
            .arg(target)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()?;
        Ok(())
    }
}

fn open_one_resource(item: &Value) -> Value {
    let kind = item["kind"].as_str().unwrap_or("");
    let target = item["target"].as_str().unwrap_or("").trim();
    if target.is_empty() {
        return json!({ "ok": false, "message": "资源路径为空" });
    }
    if kind == "url" {
        if !is_safe_url(target) {
            return json!({ "ok": false, "message": "不支持的链接协议" });
        }
        return match spawn_open(target) {
            Ok(()) => json!({ "ok": true }),
            Err(e) => json!({ "ok": false, "message": format!("无法打开链接 · {e}") }),
        };
    }
    if kind == "orca-workspace" {
        return json!({ "ok": false, "message": "请使用 Orca 侧栏切换工作区" });
    }
    let Some(resolved) = normalize_local_path(target) else {
        return json!({ "ok": false, "message": "请输入绝对路径或以 ~ 开头的路径" });
    };
    if fs::metadata(&resolved).is_err() {
        return json!({ "ok": false, "message": "路径不存在或已移动，请重新绑定" });
    }
    let target_str = resolved.to_string_lossy().into_owned();
    match spawn_open(&target_str) {
        Ok(()) => json!({ "ok": true }),
        Err(e) => json!({ "ok": false, "message": format!("打开失败 · {e}") }),
    }
}

fn read_all_shards(root: &Path) -> ResultQ<Value> {
    let canon = storage::canonical_root(root);
    let meta = read_text_retry(&canon.join("meta.json"))?;
    let read_dir_map = |sub: &str| -> ResultQ<Map<String, Value>> {
        let dir = canon.join(sub);
        fs::create_dir_all(&dir)?;
        let mut map = Map::new();
        let mut names = fs::read_dir(&dir)?
            .map(|f| f.map(|x| x.file_name().to_string_lossy().to_string()))
            .collect::<std::io::Result<Vec<_>>>()?;
        names.sort();
        for name in names {
            if !name.ends_with(".json") {
                continue;
            }
            if let Some(text) = read_text_retry(&dir.join(&name))? {
                map.insert(name, Value::String(text));
            }
        }
        Ok(map)
    };
    let items = read_dir_map("items")?;
    let workspaces = read_dir_map("workspaces")?;
    Ok(json!({
        "meta": meta,
        "items": items,
        "workspaces": workspaces
    }))
}

fn setup_state(
    a: &AppHandle,
    root: PathBuf,
    key: String,
    prefs: desktop::DesktopPrefs,
) -> ResultQ<State> {
    if !root.is_absolute() {
        return Err("absolute path required".into());
    }
    fs::create_dir_all(&root)?;
    let app = a.clone();
    let mut watch = notify::recommended_watcher(move |result: notify::Result<notify::Event>| {
        if let Ok(event) = result {
            if !event.kind.is_access()
                && event
                    .paths
                    .iter()
                    .any(|p| !is_archive_path(p) && p.extension().is_some_and(|s| s == "json"))
            {
                let _ = app.emit("changed", ());
            }
        }
    })?;
    watch.watch(&root, RecursiveMode::Recursive)?;
    Ok(State {
        root,
        key,
        prefs,
        _watch: watch,
    })
}

fn perform_file_op(
    root: &Path,
    op: &str,
    p: &str,
    v: &str,
    expect: Option<&Value>,
) -> ResultQ<Value> {
    let cfg = LockConfig::default();
    if op == "readAll" {
        return read_all_shards(root);
    }
    if op == "checkResources" {
        let parsed: Value = serde_json::from_str(v)?;
        let arr = parsed.as_array().ok_or("invalid resources batch")?;
        if arr.len() > 40 {
            return Err("too many resources".into());
        }
        let out: Vec<Value> = arr.iter().map(check_one_resource).collect();
        return Ok(Value::Array(out));
    }
    if op == "openResource" {
        let parsed: Value = serde_json::from_str(v)?;
        return Ok(open_one_resource(&parsed));
    }
    if op == "scanObsidianSource" {
        let parsed: Value = serde_json::from_str(v)?;
        return Ok(obsidian::scan_obsidian_source(&parsed));
    }
    if op == "verifyObsidianNote" {
        let parsed: Value = serde_json::from_str(v)?;
        return Ok(obsidian::verify_obsidian_note(&parsed));
    }
    if op == "openObsidianNote" {
        let parsed: Value = serde_json::from_str(v)?;
        return Ok(obsidian::open_obsidian_note(&parsed));
    }
    if op == "list" && matches!(p, "items" | "workspaces") {
        let dir = storage::canonical_root(root).join(p);
        fs::create_dir_all(&dir)?;
        let names = fs::read_dir(dir)?
            .map(|f| f.map(|x| x.file_name().to_string_lossy().to_string()))
            .collect::<std::io::Result<Vec<_>>>()?;
        return Ok(json!(names));
    }
    let file = shard(root, p)?;
    match op {
        "read" => match read_text_retry(&file)? {
            Some(text) => Ok(json!(text)),
            None => Ok(Value::Null),
        },
        "conditionalWrite" => {
            let exp = expect.ok_or("missing expect")?;
            conditional_write(root, p, v, exp, cfg)
        }
        "remove" if p.contains(".sync-conflict-") => Ok(json!(remove_with_lock(root, p, v, cfg)?)),
        _ => Err("invalid action".into()),
    }
}

static PERSIST_MUTEX: Mutex<()> = Mutex::new(());

fn schedule_persist_settings(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _io_guard = match PERSIST_MUTEX.lock() {
            Ok(g) => g,
            Err(e) => e.into_inner(),
        };
        let snap = {
            let state = app.state::<Mutex<State>>();
            let Ok(s) = state.lock() else {
                return;
            };
            (s.root.clone(), s.key.clone(), s.prefs.clone())
        };
        if let Ok(cfg) = config(&app) {
            let _ = desktop::persist_settings(&cfg, &snap.0, &snap.1, &snap.2);
        }
    });
}

fn sync_scene(_app: &AppHandle) {
    #[cfg(windows)]
    liubai::sync(_app);
}

fn in_liubai(app: &AppHandle) -> bool {
    app.try_state::<Mutex<State>>()
        .is_some_and(|state| state.lock().is_ok_and(|s| s.prefs.liubai))
}

fn editor_visible(w: &tauri::WebviewWindow) -> bool {
    #[cfg(windows)]
    { liubai::editor_visible(w) }
    #[cfg(not(windows))]
    { w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false) }
}

fn reveal_editor(app: &AppHandle, capture: bool) {
    let a = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Some(w) = a.get_webview_window("main") else {return;};
        let active = in_liubai(&a);
        desktop::ensure_widget_shell_behavior(&w, active);
        #[cfg(windows)]
        if active { liubai::suspend(); }
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
        if active { sync_scene(&a); }
        if capture { let _ = a.emit_to("main", "capture", ()); }
    });
}

fn set_liubai(app: &AppHandle, enabled: bool) -> ResultQ<desktop::DesktopPrefs> {
    if enabled {
        #[cfg(windows)]
        if !liubai::available() {
            return Err("暂未检测到可用的 Windows 桌面图层，已保留原外观".into());
        }
        #[cfg(not(windows))]
        return Err("留白原型仅支持 Windows".into());
    }
    let state = app.state::<Mutex<State>>();
    let w = app.get_webview_window("main").ok_or("window")?;
    let prefs = {
        let mut s = state.lock().map_err(|_| "state")?;
        s.prefs.liubai = enabled;
        s.prefs.click_through = false;
        s.prefs.clone()
    };
    if enabled {
        w.hide()?;
    }
    w.set_ignore_cursor_events(false)?;
    desktop::apply_window_layer(&w, &prefs);
    sync_scene(app);
    if !enabled {
        w.show()?;
    }
    schedule_persist_settings(app);
    desktop::emit_desktop_state(app, &prefs);
    Ok(prefs)
}

/// Applies widget geometry/state WITHOUT holding `Mutex<State>` across any Tauri/Win32 window
/// call (preventing AB-BA / reentrant deadlocks when `SetWindowPos` synchronously fires
/// `WindowEvent::Resized` / `Moved` / `Focused` on the Windows GUI thread).
fn apply_widget_bounds_off_lock(
    app: &AppHandle,
    state: &Mutex<State>,
    dock_corner: Option<&str>,
    apply_material: bool,
    reveal_and_focus: bool,
) -> desktop::DesktopPrefs {
    let mut prefs = match state.lock() {
        Ok(s) => s.prefs.clone(),
        Err(e) => e.into_inner().prefs.clone(),
    };
    if let Some(w) = app.get_webview_window("main") {
        desktop::apply_widget_window(&w, &mut prefs, dock_corner, false, apply_material);
        if reveal_and_focus {
            reveal_editor(app, false);
        }
    }
    let final_prefs = {
        let mut s = match state.lock() {
            Ok(g) => g,
            Err(e) => e.into_inner(),
        };
        if !prefs.mini_pill {
            s.prefs.widget_bounds = prefs.widget_bounds;
        }
        s.prefs.clone()
    };
    schedule_persist_settings(app);
    desktop::emit_desktop_state(app, &final_prefs);
    final_prefs
}

fn perform_state_op(
    a: &AppHandle,
    caller: &str,
    state: &Mutex<State>,
    op: &str,
    p: &str,
    v: &str,
) -> ResultQ<Value> {
    let surface = if caller == "settings" {
        "settings"
    } else {
        "widget"
    };
    match op {
        "settings" => {
            let s = state.lock().map_err(|_| "state")?;
            Ok(json!({"root": s.root, "shortcut": s.key}))
        }
        "configure" => {
            let p = p.trim();
            let (old_key, prefs) = {
                let s = state.lock().map_err(|_| "state")?;
                (s.key.clone(), s.prefs.clone())
            };
            let next = setup_state(a, p.into(), v.into(), prefs.clone())?;
            let hot = a.global_shortcut();
            if v != old_key {
                hot.register(v)?;
            }
            if let Err(e) = desktop::persist_settings(&config(a)?, Path::new(p), v, &prefs) {
                if v != old_key {
                    let _ = hot.unregister(v);
                }
                return Err(e);
            }
            if v != old_key {
                let _ = hot.unregister(old_key.as_str());
            }
            {
                let mut s = state.lock().map_err(|_| "state")?;
                *s = next;
            }
            // Refresh both windows if data directory changed.
            let _ = a.emit("changed", ());
            Ok(Value::Null)
        }
        "pin" => {
            let target_label = if caller == "settings" {
                "settings"
            } else {
                "main"
            };
            let w = a.get_webview_window(target_label).ok_or("window")?;
            if target_label == "main" {
                let (on, prefs) = {
                    let mut s = state.lock().map_err(|_| "state")?;
                    let next_top = !s.prefs.is_pinned();
                    s.prefs.window_layer = if next_top { "top" } else { "normal" }.into();
                    (next_top, s.prefs.clone())
                };
                desktop::apply_window_layer(&w, &prefs);
                schedule_persist_settings(a);
                desktop::emit_desktop_state(a, &prefs);
                Ok(json!(on))
            } else {
                let on = !w.is_always_on_top()?;
                w.set_always_on_top(on)?;
                Ok(json!(on))
            }
        }
        "setWindowLayer" => {
            let layer = desktop::normalize_window_layer(Some(p));
            let prefs = {
                let mut s = state.lock().map_err(|_| "state")?;
                s.prefs.window_layer = layer.clone();
                s.prefs.clone()
            };
            if let Some(w) = a.get_webview_window("main") {
                desktop::apply_window_layer(&w, &prefs);
            }
            schedule_persist_settings(a);
            desktop::emit_desktop_state(a, &prefs);
            Ok(prefs.state_json(surface))
        }
        "setLiubai" => Ok(set_liubai(a, p == "true")?.state_json(surface)),
        "setLiubaiLayout" | "setLiubaiCompatibility" | "setLiubaiMonitor" => {
            #[cfg(windows)]
            if op == "setLiubaiMonitor" && !liubai::known_monitor(p) {
                return Err("该显示器已断开，请重新选择".into());
            }
            let prefs = {
                let mut s = state.lock().map_err(|_| "state")?;
                if op == "setLiubaiMonitor" {
                    s.prefs.liubai_monitor = p.to_owned();
                } else if op == "setLiubaiCompatibility" {
                    s.prefs.liubai_compatibility = p.parse::<bool>()?;
                } else {
                    s.prefs.liubai_layout = desktop::parse_layout(&serde_json::from_str(p)?).ok_or("invalid layout")?;
                }
                s.prefs.clone()
            };
            sync_scene(a);
            schedule_persist_settings(a);
            desktop::emit_desktop_state(a, &prefs);
            Ok(prefs.state_json(surface))
        }
        "desktopState" => {
            let prefs = state.lock().map_err(|_| "state")?.prefs.clone();
            Ok(prefs.state_json(surface))
        }
        "focusWidget" => {
            reveal_editor(a, false);
            Ok(Value::Null)
        }
        "openSettings" => {
            desktop::open_or_focus_settings(a, p)?;
            Ok(Value::Null)
        }
        "setMiniPill" => {
            let enabled = p == "true" || v == "true";
            let w = a.get_webview_window("main").ok_or("window")?;
            let cur_bounds = if enabled {
                desktop::capture_window_bounds(&w, false)
            } else {
                None
            };
            {
                let mut s = state.lock().map_err(|_| "state")?;
                if !s.prefs.mini_pill && enabled {
                    if let Some(cur) = cur_bounds {
                        s.prefs.widget_bounds = Some(cur);
                    }
                }
                s.prefs.mini_pill = enabled;
            }
            let prefs = apply_widget_bounds_off_lock(a, state, None, false, false);
            Ok(prefs.state_json(surface))
        }
        "setInk" => {
            let prefs = {
                let mut s = state.lock().map_err(|_| "state")?;
                s.prefs.ink = desktop::normalize_ink(Some(p));
                s.prefs.clone()
            };
            schedule_persist_settings(a);
            desktop::emit_desktop_state(a, &prefs);
            Ok(prefs.state_json(surface))
        }
        "setMaterial" => {
            let material = desktop::WidgetMaterial::parse(p).ok_or("invalid widget material")?;
            let prefs = {
                let mut s = state.lock().map_err(|_| "state")?;
                s.prefs.material = material;
                s.prefs.clone()
            };
            if let Some(w) = a.get_webview_window("main") {
                desktop::apply_material(&w, prefs.material);
            }
            schedule_persist_settings(a);
            desktop::emit_desktop_state(a, &prefs);
            Ok(prefs.state_json(surface))
        }
        "setGlassOpacity" => {
            let prefs = {
                let mut s = state.lock().map_err(|_| "state")?;
                if let Ok(n) = p.parse::<u64>() {
                    s.prefs.glass_opacity = desktop::clamp_glass_opacity(n);
                }
                s.prefs.clone()
            };
            schedule_persist_settings(a);
            desktop::emit_desktop_state(a, &prefs);
            Ok(prefs.state_json(surface))
        }
        "setClickThrough" => {
            let enabled = p == "true" || v == "true";
            let prefs = {
                let mut s = state.lock().map_err(|_| "state")?;
                s.prefs.click_through = enabled;
                s.prefs.clone()
            };
            if let Some(w) = a.get_webview_window("main") {
                let _ = w.set_ignore_cursor_events(enabled);
                desktop::ensure_widget_shell_behavior(&w, in_liubai(w.app_handle()));
            }
            desktop::emit_desktop_state(a, &prefs);
            Ok(prefs.state_json(surface))
        }
        "setPrivacyBlur" => {
            let enabled = p == "true" || v == "true";
            let prefs = {
                let mut s = state.lock().map_err(|_| "state")?;
                s.prefs.privacy_blur = enabled;
                s.prefs.clone()
            };
            sync_scene(a);
            schedule_persist_settings(a);
            desktop::emit_desktop_state(a, &prefs);
            Ok(prefs.state_json(surface))
        }
        "dockWindow" => {
            let corner = match p {
                "top-left" => "top-left",
                "bottom-right" => "bottom-right",
                "center" => "center",
                _ => "top-right",
            };
            let prefs = apply_widget_bounds_off_lock(a, state, Some(corner), false, true);
            Ok(prefs.state_json(surface))
        }
        "resetPosition" => {
            {
                let mut s = state.lock().map_err(|_| "state")?;
                s.prefs.click_through = false;
                s.prefs.mini_pill = false;
                s.prefs.widget_bounds = None;
            }
            let prefs = apply_widget_bounds_off_lock(a, state, Some("top-right"), false, true);
            Ok(prefs.state_json(surface))
        }
        "startDrag" => {
            let target_label = if caller == "settings" {
                "settings"
            } else {
                "main"
            };
            let w = a.get_webview_window(target_label).ok_or("window")?;
            w.start_dragging()?;
            Ok(Value::Null)
        }
        "hideWindow" => {
            let target_label = if caller == "settings" {
                "settings"
            } else {
                "main"
            };
            let w = a.get_webview_window(target_label).ok_or("window")?;
            if target_label == "main" {
                let cur = desktop::capture_window_bounds(&w, false);
                if let Some(cur) = cur {
                    if let Ok(mut s) = state.lock() {
                        if !s.prefs.mini_pill {
                            s.prefs.widget_bounds = Some(cur);
                        }
                    }
                }
                schedule_persist_settings(a);
            }
            w.hide()?;
            if target_label == "main" {
                sync_scene(a);
            }
            Ok(Value::Null)
        }
        "setTrayStatus" => {
            let label = if p.trim().is_empty() {
                "Quiver".to_string()
            } else {
                p.trim().to_string()
            };
            if let Some(w) = a.get_webview_window("main") {
                let _ = w.set_title(&label);
            }
            if let Some(tray) = a.tray_by_id("main-tray") {
                let _ = tray.set_tooltip(Some(label));
            }
            Ok(Value::Null)
        }
        _ => Err("invalid action".into()),
    }
}

#[tauri::command]
async fn pick_folder(window: tauri::WebviewWindow) -> Option<String> {
    rfd::AsyncFileDialog::new()
        .set_parent(&window)
        .pick_folder()
        .await
        .map(|folder| folder.path().to_string_lossy().into_owned())
}

#[tauri::command]
async fn pick_file(window: tauri::WebviewWindow) -> Option<String> {
    rfd::AsyncFileDialog::new()
        .set_parent(&window)
        .pick_file()
        .await
        .map(|file| file.path().to_string_lossy().into_owned())
}

#[tauri::command]
fn notify_reminder(app: AppHandle, body: String, title: Option<String>) -> Result<(), String> {
    app.notification()
        .builder()
        .title(title.as_deref().filter(|t| !t.trim().is_empty()).unwrap_or("Quiver"))
        .body(body)
        .show()
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn liubai_frame(
    app: AppHandle,
    window: tauri::WebviewWindow,
    request: tauri::ipc::Request<'_>,
) -> Result<(), String> {
    if window.label() != "main" || !in_liubai(&app) {
        return Ok(());
    }
    let tauri::ipc::InvokeBody::Raw(_bytes) = request.body() else {
        return Err("expected pixels".into());
    };
    #[cfg(windows)]
    liubai::present(&app, _bytes)?;
    Ok(())
}

#[tauri::command]
async fn local(
    app: AppHandle,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Mutex<State>>,
    op: String,
    path: String,
    value: String,
    expect: Option<Value>,
) -> Result<Value, String> {
    if matches!(
        op.as_str(),
        "settings"
            | "configure"
            | "pin"
            | "desktopState"
            | "setLiubai"
            | "setLiubaiLayout"
            | "setLiubaiCompatibility"
            | "setLiubaiMonitor"
            | "focusWidget"
            | "openSettings"
            | "setMiniPill"
            | "setWindowLayer"
            | "setInk"
            | "setMaterial"
            | "setGlassOpacity"
            | "setClickThrough"
            | "setPrivacyBlur"
            | "dockWindow"
            | "resetPosition"
            | "startDrag"
            | "hideWindow"
            | "setTrayStatus"
    ) {
        return perform_state_op(&app, window.label(), state.inner(), &op, &path, &value)
            .map_err(|e| e.to_string());
    }
    let root = {
        let s = state.lock().map_err(|_| "state")?;
        s.root.clone()
    };
    tauri::async_runtime::spawn_blocking(move || {
        perform_file_op(&root, &op, &path, &value, expect.as_ref()).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn show(a: &AppHandle, toggle: bool) {
    if let Some(w) = a.get_webview_window("main") {
        if toggle && editor_visible(&w) {
            let _ = w.hide();
            sync_scene(a);
        } else {
            let needs_restore = {
                let state = a.state::<Mutex<State>>();
                let mut changed = false;
                if let Ok(mut s) = state.lock() {
                    if s.prefs.click_through || s.prefs.mini_pill {
                        s.prefs.click_through = false;
                        s.prefs.mini_pill = false;
                        changed = true;
                    }
                }
                changed
            };
            if needs_restore {
                let state = a.state::<Mutex<State>>();
                let _ = apply_widget_bounds_off_lock(a, state.inner(), None, false, false);
            }
            reveal_editor(a, true);
        }
    }
}

#[cfg(debug_assertions)]
fn maybe_run_storage_cli() -> bool {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) != Some("--quiver-storage-cli") {
        return false;
    }
    let run = || -> ResultQ<Value> {
        let mut input = String::new();
        std::io::Read::read_to_string(&mut std::io::stdin(), &mut input)?;
        let req: Value = serde_json::from_str(&input)?;
        let root = PathBuf::from(req["root"].as_str().ok_or("missing root")?);
        let op = req["op"].as_str().ok_or("missing op")?;
        let path = req["path"].as_str().unwrap_or("");
        let value = req["value"].as_str().unwrap_or("");
        let expect = req.get("expect").filter(|v| !v.is_null());
        perform_file_op(&root, op, path, value, expect)
    };
    match run() {
        Ok(val) => {
            println!("{}", val);
            true
        }
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(1);
        }
    }
}

fn main() {
    #[cfg(debug_assertions)]
    if maybe_run_storage_cli() {
        return;
    }

    let context = tauri::generate_context!();
    #[cfg(windows)]
    let Some(instance_event) = instance::acquire(&context.config().identifier)
        .expect("register Quiver desktop instance") else { return; };

    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, e| {
                    if e.state() != ShortcutState::Pressed {
                        return;
                    }
                    let label = shortcut.to_string();
                    if label.eq_ignore_ascii_case("alt+shift+KeyL")
                        || label.eq_ignore_ascii_case("alt+shift+l")
                    {
                        if in_liubai(app) {
                            show(app, true);
                            return;
                        }
                        let prefs = {
                            let state = app.state::<Mutex<State>>();
                            let Ok(mut s) = state.lock() else {
                                return;
                            };
                            s.prefs.click_through = !s.prefs.click_through;
                            s.prefs.clone()
                        };
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.set_ignore_cursor_events(prefs.click_through);
                            desktop::ensure_widget_shell_behavior(&w, in_liubai(w.app_handle()));
                            if !prefs.click_through {
                                let _ = w.show();
                                let _ = w.set_focus();
                            }
                        }
                        desktop::emit_desktop_state(app, &prefs);
                        return;
                    }
                    show(app, false);
                })
                .build(),
        )
        .setup(move |app| {
            let a = app.handle();
            let cfg = config(a)?;
            let settings: Value = if cfg.exists() {
                serde_json::from_str(&fs::read_to_string(cfg)?)?
            } else {
                Value::Null
            };
            let root = settings["root"]
                .as_str()
                .map(PathBuf::from)
                .unwrap_or(a.path().home_dir()?.join("QuiverTasks"));
            let key = settings["shortcut"].as_str().unwrap_or("Alt+Shift+Q");
            let mut prefs = desktop::DesktopPrefs::from_settings(&settings);
            #[cfg(windows)]
            if prefs.liubai && !liubai::available() {
                prefs.liubai = false;
            }
            if let Some(w) = a.get_webview_window("main") {
                desktop::apply_widget_window(&w, &mut prefs, None, true, true);
                if !prefs.liubai {
                    w.show()?;
                }
            }
            if let Err(e) = a.global_shortcut().register(key) {
                eprintln!("{e}")
            }
            let _ = a.global_shortcut().register("Alt+Shift+L");
            a.manage(Mutex::new(setup_state(a, root, key.into(), prefs)?));
            #[cfg(windows)]
            instance::listen(a.clone(), instance_event);
            let heartbeat = a.clone();
            std::thread::spawn(move || loop {
                for _ in 0..3 {
                    std::thread::sleep(std::time::Duration::from_secs(10));
                    if in_liubai(&heartbeat) {
                        sync_scene(&heartbeat);
                        let _ = heartbeat.emit_to("main", "liubai-tick", ());
                    }
                }
                let _ = heartbeat.emit_to("main", "reminder-tick", ());
            });
            let display = MenuItem::with_id(a, "show", "打开 Quiver", true, None::<&str>)?;
            #[cfg(windows)]
            let canvas = MenuItem::with_id(a, "liubai", "切换留白桌面 / 挂件", true, None::<&str>)?;
            let pill = MenuItem::with_id(a, "toggle_pill", "切换极简胶囊条", true, None::<&str>)?;
            let bottom = MenuItem::with_id(a, "toggle_bottom", "切换始终置于最底端", true, None::<&str>)?;
            let ink = MenuItem::with_id(a, "toggle_ink", "切换文字反色（白字/深字）", true, None::<&str>)?;
            let open_cfg = MenuItem::with_id(a, "open_settings", "打开设置", true, None::<&str>)?;
            let unlock = MenuItem::with_id(a, "toggle_lock", "切换穿透 / 留白编辑 (Alt+Shift+L)", true, None::<&str>)?;
            let reset_pos = MenuItem::with_id(a, "reset_pos", "重置挂件到主屏右上角", true, None::<&str>)?;
            let hide = MenuItem::with_id(a, "hide", "收起编辑窗口", true, None::<&str>)?;
            let quit = MenuItem::with_id(a, "quit", "退出", true, None::<&str>)?;
            let menu = Menu::with_items(
                a,
                &[&display, #[cfg(windows)] &canvas, &pill, &bottom, &ink, &open_cfg, &unlock, &reset_pos, &hide, &quit],
            )?;
            TrayIconBuilder::with_id("main-tray")
                .icon(a.default_window_icon().unwrap().clone())
                .tooltip("Quiver")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|a, e| match e.id.as_ref() {
                    "quit" => a.exit(0),
                    "show" => show(a, false),
                    "liubai" => {
                        if let Err(err) = set_liubai(a, !in_liubai(a)) {
                            let _ = a.notification().builder().title("Quiver").body(err.to_string()).show();
                        }
                    }
                    "toggle_pill" => {
                        let cur_bounds = a
                            .get_webview_window("main")
                            .and_then(|w| desktop::capture_window_bounds(&w, false));
                        {
                            let state = a.state::<Mutex<State>>();
                            if let Ok(mut s) = state.lock() {
                                if !s.prefs.mini_pill {
                                    if let Some(cur) = cur_bounds {
                                        s.prefs.widget_bounds = Some(cur);
                                    }
                                }
                                s.prefs.mini_pill = !s.prefs.mini_pill;
                            };
                        }
                        let state = a.state::<Mutex<State>>();
                        let _ = apply_widget_bounds_off_lock(a, state.inner(), None, false, true);
                    }
                    "toggle_bottom" => {
                        let prefs = {
                            let state = a.state::<Mutex<State>>();
                            let Ok(mut s) = state.lock() else {
                                return;
                            };
                            s.prefs.window_layer = if s.prefs.window_layer == "bottom" {
                                "normal".into()
                            } else {
                                "bottom".into()
                            };
                            s.prefs.clone()
                        };
                        if let Some(w) = a.get_webview_window("main") {
                            desktop::apply_window_layer(&w, &prefs);
                        }
                        schedule_persist_settings(a);
                        desktop::emit_desktop_state(a, &prefs);
                    }
                    "toggle_ink" => {
                        let prefs = {
                            let state = a.state::<Mutex<State>>();
                            let Ok(mut s) = state.lock() else {
                                return;
                            };
                            s.prefs.ink = if s.prefs.ink == "dark" {
                                "light".into()
                            } else {
                                "dark".into()
                            };
                            s.prefs.clone()
                        };
                        schedule_persist_settings(a);
                        desktop::emit_desktop_state(a, &prefs);
                    }
                    "open_settings" => {
                        let app = a.clone();
                        tauri::async_runtime::spawn(async move {
                            let _ = desktop::open_or_focus_settings(&app, "appearance");
                        });
                    }
                    "toggle_lock" => {
                        if in_liubai(a) {
                            show(a, true);
                            return;
                        }
                        let prefs = {
                            let state = a.state::<Mutex<State>>();
                            let Ok(mut s) = state.lock() else {
                                return;
                            };
                            s.prefs.click_through = !s.prefs.click_through;
                            s.prefs.clone()
                        };
                        if let Some(w) = a.get_webview_window("main") {
                            let _ = w.set_ignore_cursor_events(prefs.click_through);
                            desktop::ensure_widget_shell_behavior(&w, in_liubai(w.app_handle()));
                            if !prefs.click_through {
                                let _ = w.show();
                                let _ = w.set_focus();
                            }
                        }
                        desktop::emit_desktop_state(a, &prefs);
                    }
                    "reset_pos" => {
                        {
                            let state = a.state::<Mutex<State>>();
                            if let Ok(mut s) = state.lock() {
                                s.prefs.click_through = false;
                                s.prefs.mini_pill = false;
                                s.prefs.widget_bounds = None;
                            };
                        }
                        let state = a.state::<Mutex<State>>();
                        let _ = apply_widget_bounds_off_lock(
                            a,
                            state.inner(),
                            Some("top-right"),
                            false,
                            true,
                        );
                    }
                    "hide" => {
                        if let Some(w) = a.get_webview_window("main") {
                            let _ = w.hide();
                            sync_scene(a);
                        }
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, e| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = e
                    {
                        show(tray.app_handle(), true)
                    }
                })
                .build(a)?;
            Ok(())
        })
        .on_window_event(|w, event| match event {
            tauri::WindowEvent::CloseRequested { api, .. } => {
                if w.label() == "main" {
                    api.prevent_close();
                    let cur = w
                        .app_handle()
                        .get_webview_window("main")
                        .and_then(|web| desktop::capture_window_bounds(&web, false));
                    if let Some(cur) = cur {
                        if let Ok(mut s) = w.app_handle().state::<Mutex<State>>().try_lock() {
                            if !s.prefs.mini_pill {
                                s.prefs.widget_bounds = Some(cur);
                            }
                        }
                    }
                    schedule_persist_settings(w.app_handle());
                    let _ = w.hide();
                    sync_scene(w.app_handle());
                }
            }
            tauri::WindowEvent::Moved(pos) => {
                if w.label() != "main" || desktop::is_applying_widget_bounds() {
                    return;
                }
                if pos.x <= -8000 || pos.y <= -8000 {
                    return;
                }
                if let Ok(mut s) = w.app_handle().state::<Mutex<State>>().try_lock() {
                    if let Some(b) = s.prefs.widget_bounds.as_mut() {
                        b.x = pos.x;
                        b.y = pos.y;
                    }
                }
            }
            tauri::WindowEvent::Resized(size) => {
                if w.label() != "main" || desktop::is_applying_widget_bounds() {
                    return;
                }
                if in_liubai(w.app_handle()) {
                    sync_scene(w.app_handle());
                }
                if size.width < 260 || size.height < 260 {
                    return;
                }
                if let Ok(mut s) = w.app_handle().state::<Mutex<State>>().try_lock() {
                    if !s.prefs.mini_pill {
                        if let Some(b) = s.prefs.widget_bounds.as_mut() {
                            b.width = size.width;
                            b.height = size.height;
                        }
                    }
                }
            }
            tauri::WindowEvent::Focused(true) => {
                if w.label() == "main" && !desktop::is_applying_widget_bounds() {
                    if let Some(web) = w.app_handle().get_webview_window("main") {
                        desktop::ensure_widget_shell_behavior(&web, in_liubai(w.app_handle()));
                        if in_liubai(w.app_handle()) {
                            sync_scene(w.app_handle());
                        }
                    }
                }
            }
            tauri::WindowEvent::Focused(false) => {
                if w.label() == "main" && !desktop::is_applying_widget_bounds() {
                    schedule_persist_settings(w.app_handle());
                    if in_liubai(w.app_handle()) {
                        sync_scene(w.app_handle());
                    }
                }
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![local, liubai_frame, pick_folder, pick_file, notify_reminder])
        .run(context)
        .expect("Quiver startup")
}

#[test]
fn storage_rpc_rejects_unguarded_writes() {
    let tmp = tempfile::tempdir().unwrap();
    let path = "meta.json";
    let initial = r#"{"revision":1}"#;
    let next = r#"{"revision":2}"#;
    let call = |op, data, expect: Option<&Value>| perform_file_op(tmp.path(), op, path, data, expect);
    assert!(call("conditionalWrite", initial, Some(&json!({"mode":"create"}))).unwrap()["ok"] == true);
    assert!(call("write", next, None).is_err());
    assert!(call("conditionalWrite", next, Some(&json!({"mode":"unconditional"}))).is_err());
    assert!(call("conditionalWrite", next, Some(&json!({"mode":"update","revision":1}))).is_err());
    assert_eq!(call("read", "", None).unwrap(), initial);
}

#[test]
fn atomic_and_paths() {
    let tmp = tempfile::tempdir().unwrap();
    let f = shard(tmp.path(), "items/item_a.json").unwrap();
    let cfg = LockConfig::default();
    atomic_with_lock(&f, "{\"a\":1}", cfg).unwrap();
    atomic_with_lock(&f, "{\"a\":2}", cfg).unwrap();
    assert_eq!(fs::read_to_string(f).unwrap(), "{\"a\":2}");
    assert!(shard(tmp.path(), "items/../bad.json").is_err())
}

#[test]
fn resources_check_branch_and_read_all() {
    let tmp = tempfile::tempdir().unwrap();
    let repo = tmp.path().join("repo");
    let git = repo.join(".git");
    fs::create_dir_all(&git).unwrap();
    fs::write(git.join("HEAD"), "ref: refs/heads/exp-retrieval\n").unwrap();
    let note = repo.join("notes.md");
    fs::write(&note, "# notes").unwrap();

    // Detect git branch and branch drift without shell execution
    let checked = check_one_resource(&json!({
        "kind": "repo",
        "target": repo.to_string_lossy(),
        "recordedBranch": "main"
    }));
    assert_eq!(checked["exists"], json!(true));
    assert_eq!(checked["kind"], json!("dir"));
    assert_eq!(checked["branch"], json!("exp-retrieval"));
    assert_eq!(checked["branchChanged"], json!(true));

    // Worktree .git file pointer also resolves branch
    let wt = tmp.path().join("wt");
    let wt_git = tmp.path().join("wt-gitdir");
    fs::create_dir_all(&wt).unwrap();
    fs::create_dir_all(&wt_git).unwrap();
    fs::write(wt_git.join("HEAD"), "ref: refs/heads/paper-draft\n").unwrap();
    fs::write(
        wt.join(".git"),
        format!("gitdir: {}\n", wt_git.to_string_lossy()),
    )
    .unwrap();
    assert_eq!(read_git_branch(&wt).as_deref(), Some("paper-draft"));

    // Missing path and unsafe URL are cleanly rejected
    let missing = check_one_resource(&json!({
        "kind": "file",
        "target": tmp.path().join("moved.md").to_string_lossy()
    }));
    assert_eq!(missing["exists"], json!(false));
    assert_eq!(missing["canOpen"], json!(false));
    let bad_url = check_one_resource(&json!({
        "kind": "url",
        "target": "javascript:alert(1)"
    }));
    assert_eq!(bad_url["exists"], json!(false));
    for invalid in ["https://", "http://", "mailto:", "obsidian://", "https://a.com bad"] {
        assert!(!is_safe_url(invalid), "expected invalid url: {invalid}");
    }
    assert!(is_safe_url("http://[::1]:8080/ok"));
    let ok_url = check_one_resource(&json!({
        "kind": "url",
        "target": "obsidian://open?vault=notes"
    }));
    assert_eq!(ok_url["exists"], json!(true));

    // Relative paths are rejected instead of resolving against process CWD
    let rel = check_one_resource(&json!({
        "kind": "file",
        "target": "relative.md"
    }));
    assert_eq!(rel["exists"], json!(false));
    assert_eq!(open_one_resource(&json!({"kind": "file", "target": "-flag"}))["ok"], json!(false));

    // Deeply nested files (>5 levels) and SHA-256 detached HEAD (64 hex) resolve cleanly
    let deep = repo.join("a").join("b").join("c").join("d").join("e").join("f").join("g");
    fs::create_dir_all(&deep).unwrap();
    let deep_file = deep.join("deep.md");
    fs::write(&deep_file, "ok").unwrap();
    assert_eq!(read_git_branch(&deep_file).as_deref(), Some("exp-retrieval"));

    let sha256_repo = tmp.path().join("sha256-repo");
    fs::create_dir_all(sha256_repo.join(".git")).unwrap();
    fs::write(
        sha256_repo.join(".git").join("HEAD"),
        "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\n",
    )
    .unwrap();
    assert_eq!(read_git_branch(&sha256_repo).as_deref(), Some("HEAD@0123456"));

    // Mixed-case Gitdir pointer with trailing lines resolves cleanly
    fs::write(
        wt.join(".git"),
        format!("Gitdir: {}\nextra-ignored-line\n", wt_git.to_string_lossy()),
    )
    .unwrap();
    assert_eq!(read_git_branch(&wt).as_deref(), Some("paper-draft"));

    // readAll bundles meta, items, workspaces cleanly
    let store_root = tmp.path().join("store");
    let cfg = LockConfig::default();
    atomic_with_lock(&shard(&store_root, "meta.json").unwrap(), "{\"revision\":1}", cfg).unwrap();
    atomic_with_lock(
        &shard(&store_root, "items/item_01J00000000000000000000001.json").unwrap(),
        "{\"id\":\"item_01J00000000000000000000001\"}",
        cfg,
    )
    .unwrap();
    let bundle = read_all_shards(&store_root).unwrap();
    assert_eq!(bundle["meta"], json!("{\"revision\":1}"));
    assert!(bundle["items"]["item_01J00000000000000000000001.json"].is_string());
}
