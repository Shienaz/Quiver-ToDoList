#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod storage;

use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};
use storage::{
    atomic_with_lock, conditional_write, read_text_retry, remove_with_lock, shard, LockConfig,
    ResultQ,
};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

struct State {
    root: PathBuf,
    key: String,
    _watch: RecommendedWatcher,
}

fn config(a: &AppHandle) -> ResultQ<PathBuf> {
    Ok(a.path().app_config_dir()?.join("settings.json"))
}

fn is_archive_path(p: &Path) -> bool {
    p.components()
        .any(|c| c.as_os_str() == "conflicts_archive")
}

fn setup_state(a: &AppHandle, root: PathBuf, key: String) -> ResultQ<State> {
    if !root.is_absolute() {
        return Err("absolute path required".into());
    }
    fs::create_dir_all(&root)?;
    let app = a.clone();
    let mut watch = notify::recommended_watcher(move |result: notify::Result<notify::Event>| {
        if let Ok(event) = result {
            if !event.kind.is_access()
                && event.paths.iter().any(|p| {
                    !is_archive_path(p) && p.extension().is_some_and(|s| s == "json")
                })
            {
                let _ = app.emit("changed", ());
            }
        }
    })?;
    watch.watch(&root, RecursiveMode::Recursive)?;
    Ok(State {
        root,
        key,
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
        "write" => {
            serde_json::from_str::<Value>(v)?;
            atomic_with_lock(&file, v, cfg)?;
            Ok(Value::Null)
        }
        "conditionalWrite" => {
            let exp = expect.ok_or("missing expect")?;
            conditional_write(root, p, v, exp, cfg)
        }
        "remove" if p.contains(".sync-conflict-") => {
            remove_with_lock(root, p, cfg)?;
            Ok(Value::Null)
        }
        _ => Err("invalid action".into()),
    }
}

fn perform_state_op(a: &AppHandle, s: &mut State, op: &str, p: &str, v: &str) -> ResultQ<Value> {
    match op {
        "settings" => Ok(json!({"root": s.root, "shortcut": s.key})),
        "configure" => {
            let next = setup_state(a, p.into(), v.into())?;
            let hot = a.global_shortcut();
            if v != s.key {
                hot.register(v)?;
            }
            if let Err(e) = atomic_with_lock(
                &config(a)?,
                &json!({"root": p, "shortcut": v}).to_string(),
                LockConfig::default(),
            ) {
                if v != s.key {
                    let _ = hot.unregister(v);
                }
                return Err(e);
            }
            if v != s.key {
                let _ = hot.unregister(s.key.as_str());
            }
            *s = next;
            Ok(Value::Null)
        }
        "pin" => {
            let w = a.get_webview_window("main").ok_or("window")?;
            let on = !w.is_always_on_top()?;
            w.set_always_on_top(on)?;
            Ok(json!(on))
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
fn local(
    app: AppHandle,
    state: tauri::State<Mutex<State>>,
    op: String,
    path: String,
    value: String,
    expect: Option<Value>,
) -> Result<Value, String> {
    if matches!(op.as_str(), "settings" | "configure" | "pin") {
        let mut s = state.lock().map_err(|_| "state")?;
        return perform_state_op(&app, &mut s, &op, &path, &value).map_err(|e| e.to_string());
    }
    let root = {
        let s = state.lock().map_err(|_| "state")?;
        s.root.clone()
    };
    perform_file_op(&root, &op, &path, &value, expect.as_ref()).map_err(|e| e.to_string())
}

fn show(a: &AppHandle, toggle: bool) {
    if let Some(w) = a.get_webview_window("main") {
        if toggle && w.is_visible().unwrap_or(false) {
            let _ = w.hide();
        } else {
            let _ = w.show();
            let _ = w.unminimize();
            let _ = w.set_focus();
            let _ = w.emit("capture", ());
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

    tauri::Builder::default()
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _, e| {
                    if e.state() == ShortcutState::Pressed {
                        show(app, false)
                    }
                })
                .build(),
        )
        .setup(|app| {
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
            if let Err(e) = a.global_shortcut().register(key) {
                eprintln!("{e}")
            }
            a.manage(Mutex::new(setup_state(a, root, key.into())?));
            let display = MenuItem::with_id(a, "show", "显示", true, None::<&str>)?;
            let hide = MenuItem::with_id(a, "hide", "隐藏", true, None::<&str>)?;
            let quit = MenuItem::with_id(a, "quit", "退出", true, None::<&str>)?;
            let menu = Menu::with_items(a, &[&display, &hide, &quit])?;
            TrayIconBuilder::new()
                .icon(a.default_window_icon().unwrap().clone())
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|a, e| match e.id.as_ref() {
                    "quit" => a.exit(0),
                    "show" => show(a, false),
                    "hide" => {
                        if let Some(w) = a.get_webview_window("main") {
                            let _ = w.hide();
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
        .on_window_event(|w, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = w.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![local, pick_folder])
        .run(tauri::generate_context!())
        .expect("Quiver startup")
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
