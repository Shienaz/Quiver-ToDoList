#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde_json::{json, Value};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};
type ResultQ<T> = Result<T, Box<dyn std::error::Error>>;
struct State {
    root: PathBuf,
    key: String,
    _watch: RecommendedWatcher,
}
fn config(a: &AppHandle) -> ResultQ<PathBuf> {
    Ok(a.path().app_config_dir()?.join("settings.json"))
}
fn atomic(path: &Path, value: &str) -> ResultQ<()> {
    let parent = path.parent().ok_or("invalid path")?;
    fs::create_dir_all(parent)?;
    let mut f = tempfile::NamedTempFile::new_in(parent)?;
    f.write_all(value.as_bytes())?;
    f.as_file().sync_all()?;
    f.persist(path)?;
    Ok(())
}
fn shard(root: &Path, p: &str) -> ResultQ<PathBuf> {
    if p == "meta.json" {
        return Ok(root.join(p));
    }
    let (dir, file) = p.split_once('/').ok_or("invalid path")?;
    if !matches!(dir, "items" | "workspaces" | "conflicts_archive")
        || !file.ends_with(".json")
        || !file
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-.".contains(&b))
    {
        return Err("invalid shard".into());
    }
    Ok(root.join(dir).join(file))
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
                && event
                    .paths
                    .iter()
                    .any(|p| p.extension().is_some_and(|s| s == "json"))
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
fn perform(a: &AppHandle, s: &mut State, op: &str, p: &str, v: &str) -> ResultQ<Value> {
    match op {
        "settings" => return Ok(json!({"root":s.root,"shortcut":s.key})),
        "configure" => {
            let next = setup_state(a, p.into(), v.into())?;
            let hot = a.global_shortcut();
            if v != s.key {
                hot.register(v)?;
            }
            if let Err(e) = atomic(&config(a)?, &json!({"root":p,"shortcut":v}).to_string()) {
                if v != s.key {
                    let _ = hot.unregister(v);
                }
                return Err(e);
            }
            if v != s.key {
                let _ = hot.unregister(s.key.as_str());
            }
            *s = next;
            return Ok(Value::Null);
        }
        "pin" => {
            let w = a.get_webview_window("main").ok_or("window")?;
            let on = !w.is_always_on_top()?;
            w.set_always_on_top(on)?;
            return Ok(json!(on));
        }
        "list" if matches!(p, "items" | "workspaces") => {
            let dir = s.root.join(p);
            fs::create_dir_all(&dir)?;
            let names = fs::read_dir(dir)?
                .map(|f| f.map(|x| x.file_name().to_string_lossy().to_string()))
                .collect::<std::io::Result<Vec<_>>>()?;
            return Ok(json!(names));
        }
        _ => {}
    }
    let file = shard(&s.root, p)?;
    match op {
        "read" => match fs::read_to_string(file) {
            Ok(text) => return Ok(json!(text)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => (),
            Err(e) => return Err(e.into()),
        },
        "write" => atomic(&file, v)?,
        "remove" if p.contains(".sync-conflict-") => fs::remove_file(file)?,
        _ => return Err("invalid action".into()),
    }
    Ok(Value::Null)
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
) -> Result<Value, String> {
    let mut s = state.lock().map_err(|_| "state")?;
    perform(&app, &mut s, &op, &path, &value).map_err(|e| e.to_string())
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
fn main() {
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
    atomic(&f, "first").unwrap();
    atomic(&f, "second").unwrap();
    assert_eq!(fs::read_to_string(f).unwrap(), "second");
    assert!(shard(tmp.path(), "items/../bad.json").is_err())
}
