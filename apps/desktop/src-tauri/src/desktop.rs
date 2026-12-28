use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(target_os = "macos")]
use tauri::window::{Effect, EffectState, EffectsBuilder};
use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, PhysicalSize, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};

use crate::storage::{atomic_with_lock, LockConfig, ResultQ};

static APPLYING_WIDGET_BOUNDS: AtomicBool = AtomicBool::new(false);

pub fn is_applying_widget_bounds() -> bool {
    APPLYING_WIDGET_BOUNDS.load(Ordering::Acquire)
}

struct BoundsApplyGuard;
impl BoundsApplyGuard {
    fn enter() -> Self {
        APPLYING_WIDGET_BOUNDS.store(true, Ordering::Release);
        Self
    }
}
impl Drop for BoundsApplyGuard {
    fn drop(&mut self) {
        APPLYING_WIDGET_BOUNDS.store(false, Ordering::Release);
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Bounds {
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}

impl Bounds {
    pub fn from_json(v: &Value) -> Option<Self> {
        let x = v.get("x")?.as_i64()? as i32;
        let y = v.get("y")?.as_i64()? as i32;
        let width = v.get("width")?.as_u64()? as u32;
        let height = v.get("height")?.as_u64()? as u32;
        if x <= -8000 || y <= -8000 || width < 260 || height < 48 {
            return None;
        }
        Some(Self {
            x,
            y,
            width,
            height,
        })
    }

    pub fn to_json(self) -> Value {
        json!({
            "x": self.x,
            "y": self.y,
            "width": self.width,
            "height": self.height
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WidgetMaterial {
    Glass,
    Ink,
    Solid,
}

impl WidgetMaterial {
    pub fn parse(raw: &str) -> Option<Self> {
        match raw {
            "glass" => Some(Self::Glass),
            "ink" => Some(Self::Ink),
            "solid" => Some(Self::Solid),
            _ => None,
        }
    }

    fn name(self) -> &'static str {
        match self {
            Self::Glass => "glass",
            Self::Ink => "ink",
            Self::Solid => "solid",
        }
    }
}

#[derive(Clone, Debug)]
pub struct DesktopPrefs {
    pub ink: String,
    pub glass_opacity: u32,
    pub material: WidgetMaterial,
    pub window_layer: String,
    pub mini_pill: bool,
    pub click_through: bool,
    pub privacy_blur: bool,
    pub liubai: bool,
    pub liubai_compatibility: bool,
    pub liubai_monitor: String,
    pub liubai_layout: [u8; 6],
    pub widget_bounds: Option<Bounds>,
}

// Coordinates in percent of the space left after subtracting each block's size.
pub const LIUBAI_DEFAULT: [u8; 6] = [94, 8, 95, 57, 14, 92];

pub fn parse_layout(v: &Value) -> Option<[u8; 6]> {
    serde_json::from_value::<[u8; 6]>(v.clone()).ok().filter(|xy| xy.iter().all(|&n| n <= 100))
}

const GLASS_SCHEMA_VERSION: u64 = 2;

impl Default for DesktopPrefs {
    fn default() -> Self {
        Self {
            ink: "light".into(),
            glass_opacity: 18,
            material: WidgetMaterial::Glass,
            window_layer: "top".into(),
            mini_pill: false,
            click_through: false,
            privacy_blur: false,
            liubai: false,
            liubai_compatibility: true,
            liubai_monitor: String::new(),
            liubai_layout: LIUBAI_DEFAULT,
            widget_bounds: None,
        }
    }
}

pub fn clamp_glass_opacity(raw: u64) -> u32 {
    (raw as u32).clamp(8, 55)
}

pub fn normalize_ink(raw: Option<&str>) -> String {
    match raw {
        Some("dark") => "dark",
        _ => "light",
    }
    .to_string()
}

pub fn normalize_window_layer(raw: Option<&str>) -> String {
    match raw {
        Some("bottom") => "bottom",
        Some("normal") => "normal",
        _ => "top",
    }
    .to_string()
}

pub fn normalize_settings_section(raw: &str) -> &'static str {
    match raw.trim() {
        "obsidian" => "obsidian",
        "reminders" => "reminders",
        "system" => "system",
        _ => "appearance",
    }
}

impl DesktopPrefs {
    pub fn from_settings(v: &Value) -> Self {
        let glass_v2 = v["glassVersion"].as_u64().unwrap_or(0) >= GLASS_SCHEMA_VERSION;
        let ink = normalize_ink(v["ink"].as_str());
        // Respect both the v1 "material" and the v2 solid fallback when upgrading.
        let material = v["widgetMaterial"]
            .as_str()
            .and_then(WidgetMaterial::parse)
            .unwrap_or_else(|| {
                if v["solidFallback"].as_bool().unwrap_or(v["material"] == "solid") {
                    WidgetMaterial::Solid
                } else {
                    WidgetMaterial::Glass
                }
            });
        let glass_opacity = if glass_v2 {
            v["glassOpacity"]
                .as_u64()
                .map(clamp_glass_opacity)
                .unwrap_or(18)
        } else {
            // Migrate smoothly from v1 opaque glass presets into crystal-clear Apple Liquid Glass.
            18
        };
        let window_layer = if let Some(raw_layer) = v["windowLayer"].as_str() {
            normalize_window_layer(Some(raw_layer))
        } else if v["widgetPinned"].as_bool().unwrap_or(true) {
            "top".into()
        } else {
            "normal".into()
        };
        Self {
            ink,
            glass_opacity,
            material,
            window_layer,
            mini_pill: v["miniPill"].as_bool().unwrap_or(false),
            // Never start locked in click-through across restarts so user always has control.
            click_through: false,
            privacy_blur: v["privacyBlur"].as_bool().unwrap_or(false),
            liubai: cfg!(windows) && v["liubai"].as_bool().unwrap_or(false),
            liubai_compatibility: v["liubaiCompatibility"].as_bool().unwrap_or(true),
            liubai_monitor: v["liubaiMonitor"].as_str().unwrap_or_default().to_owned(),
            liubai_layout: parse_layout(&v["liubaiLayout"]).unwrap_or(LIUBAI_DEFAULT),
            widget_bounds: Bounds::from_json(&v["widgetBounds"]),
        }
    }

    pub fn is_pinned(&self) -> bool {
        self.window_layer == "top"
    }

    pub fn editor_layer(&self) -> &str {
        if self.liubai && self.window_layer == "bottom" { "normal" } else { &self.window_layer }
    }

    pub fn state_json(&self, surface: &str) -> Value {
        #[cfg(windows)]
        let screens = crate::liubai::screen_list();
        #[cfg(not(windows))]
        let screens = json!([]);
        json!({
            "surface": surface,
            "widgetMode": surface == "widget",
            "miniPill": self.mini_pill,
            "pinned": self.is_pinned(),
            "windowLayer": self.window_layer,
            "clickThrough": self.click_through,
            "privacyBlur": self.privacy_blur,
            "liubaiAvailable": cfg!(windows),
            "liubai": self.liubai,
            "liubaiCompatibility": self.liubai_compatibility,
            "liubaiMonitor": self.liubai_monitor,
            "liubaiScreens": screens,
            "liubaiLayout": self.liubai_layout,
            "ink": self.ink,
            "glassOpacity": self.glass_opacity,
            "material": self.material.name()
        })
    }

    pub fn merge_into_settings(&self, root: &str, shortcut: &str) -> Value {
        let mut obj = serde_json::Map::new();
        obj.insert("root".into(), json!(root));
        obj.insert("shortcut".into(), json!(shortcut));
        obj.insert("glassVersion".into(), json!(GLASS_SCHEMA_VERSION));
        obj.insert("ink".into(), json!(self.ink));
        obj.insert("glassOpacity".into(), json!(self.glass_opacity));
        obj.insert("widgetMaterial".into(), json!(self.material.name()));
        obj.insert("solidFallback".into(), json!(self.material == WidgetMaterial::Solid));
        obj.insert("windowLayer".into(), json!(self.window_layer));
        obj.insert("widgetPinned".into(), json!(self.is_pinned()));
        obj.insert("miniPill".into(), json!(self.mini_pill));
        obj.insert("privacyBlur".into(), json!(self.privacy_blur));
        obj.insert("liubai".into(), json!(self.liubai));
        obj.insert("liubaiCompatibility".into(), json!(self.liubai_compatibility));
        obj.insert("liubaiMonitor".into(), json!(self.liubai_monitor));
        obj.insert("liubaiLayout".into(), json!(self.liubai_layout));
        if let Some(b) = self.widget_bounds {
            obj.insert("widgetBounds".into(), b.to_json());
        }
        Value::Object(obj)
    }
}

pub fn default_widget_size(mini_pill: bool, scale: f64) -> (u32, u32) {
    let s = if scale.is_finite() && scale > 0.5 && scale < 4.0 {
        scale
    } else {
        1.0
    };
    if mini_pill {
        ((360.0 * s).round() as u32, (62.0 * s).round() as u32)
    } else {
        ((392.0 * s).round() as u32, (620.0 * s).round() as u32)
    }
}

/// Ensures at least an 80x36 top-bar slice of `bounds` intersects an active monitor.
/// If saved monitors were unplugged or coordinates drifted off-screen, recovers onto
/// the primary (first) monitor.
pub fn clamp_bounds_to_monitors(
    bounds: Bounds,
    monitors: &[Bounds],
    default_top_right: bool,
    min_h: u32,
) -> Bounds {
    let min_w = 300u32;
    let Some(&primary) = monitors.first() else {
        return Bounds {
            x: bounds.x.max(0),
            y: bounds.y.max(0),
            width: bounds.width.max(min_w),
            height: bounds.height.max(min_h),
        };
    };

    let w = bounds
        .width
        .max(min_w)
        .min(primary.width.saturating_sub(24).max(min_w));
    let h = bounds
        .height
        .max(min_h)
        .min(primary.height.saturating_sub(48).max(min_h));

    let bar_h = h.min(80) as i64;
    let bx0 = bounds.x as i64;
    let by0 = bounds.y as i64;
    let bx1 = bx0 + w as i64;
    let by1 = by0 + bar_h;

    let visible_on_any = monitors.iter().any(|m| {
        let mx0 = m.x as i64;
        let my0 = m.y as i64;
        let mx1 = mx0 + m.width as i64;
        let my1 = my0 + m.height as i64;
        let ix = bx1.min(mx1) - bx0.max(mx0);
        let iy = by1.min(my1) - by0.max(my0);
        ix >= 80 && iy >= 36
    });

    if visible_on_any {
        return Bounds {
            x: bounds.x,
            y: bounds.y,
            width: w,
            height: h,
        };
    }

    dock_bounds_on_monitor(
        primary,
        w,
        h,
        if default_top_right {
            "top-right"
        } else {
            "center"
        },
    )
}

pub fn dock_bounds_on_monitor(primary: Bounds, w: u32, h: u32, corner: &str) -> Bounds {
    let margin_x = 24u32;
    let margin_top = 36u32;
    let margin_bottom = 64u32;
    let (x, y) = match corner {
        "top-left" => (primary.x + margin_x as i32, primary.y + margin_top as i32),
        "bottom-right" => (
            primary.x + primary.width.saturating_sub(w + margin_x) as i32,
            primary.y + primary.height.saturating_sub(h + margin_bottom) as i32,
        ),
        "center" => (
            primary.x + (primary.width.saturating_sub(w) / 2) as i32,
            primary.y + (primary.height.saturating_sub(h) / 2) as i32,
        ),
        _ => (
            primary.x + primary.width.saturating_sub(w + margin_x) as i32,
            primary.y + margin_top as i32,
        ),
    };
    Bounds {
        x,
        y,
        width: w,
        height: h,
    }
}

pub fn collect_monitors(w: &WebviewWindow) -> Vec<Bounds> {
    let mut out = Vec::new();
    let primary_pos = w
        .primary_monitor()
        .ok()
        .flatten()
        .map(|m| (*m.position(), *m.size()));
    if let Some((pos, size)) = primary_pos {
        out.push(Bounds {
            x: pos.x,
            y: pos.y,
            width: size.width,
            height: size.height,
        });
    }
    if let Ok(list) = w.available_monitors() {
        for m in list {
            let b = Bounds {
                x: m.position().x,
                y: m.position().y,
                width: m.size().width,
                height: m.size().height,
            };
            if !out.contains(&b) {
                out.push(b);
            }
        }
    }
    out
}

pub fn capture_window_bounds(w: &WebviewWindow, allow_pill: bool) -> Option<Bounds> {
    if w.is_minimized().unwrap_or(false) {
        return None;
    }
    let pos = w.outer_position().ok()?;
    let size = w.outer_size().ok()?;
    let min_h = if allow_pill { 44 } else { 260 };
    // Ignore Windows's -32000 minimized sentinel and degenerate dimensions.
    if pos.x <= -8000 || pos.y <= -8000 || size.width < 260 || size.height < min_h {
        return None;
    }
    Some(Bounds {
        x: pos.x,
        y: pos.y,
        width: size.width,
        height: size.height,
    })
}

#[cfg(target_os = "windows")]
fn find_windows_desktop_owner() -> isize {
    #[link(name = "user32.dll", kind = "raw-dylib")]
    extern "system" {
        fn FindWindowW(lp_class_name: *const u16, lp_window_name: *const u16) -> isize;
        fn FindWindowExW(
            hwnd_parent: isize,
            hwnd_child_after: isize,
            lpsz_class: *const u16,
            lpsz_window: *const u16,
        ) -> isize;
        fn EnumWindows(
            lp_enum_func: unsafe extern "system" fn(isize, isize) -> i32,
            l_param: isize,
        ) -> i32;
        fn GetClassNameW(hwnd: isize, lp_class_name: *mut u16, n_max_count: i32) -> i32;
    }

    const PROGMAN: &[u16] = &[b'P' as u16, b'r' as u16, b'o' as u16, b'g' as u16, b'm' as u16, b'a' as u16, b'n' as u16, 0];
    const SHELL_DEFVIEW: &[u16] = &[
        b'S' as u16, b'H' as u16, b'E' as u16, b'L' as u16, b'L' as u16, b'D' as u16, b'L' as u16,
        b'L' as u16, b'_' as u16, b'D' as u16, b'e' as u16, b'f' as u16, b'V' as u16, b'i' as u16,
        b'e' as u16, b'w' as u16, 0,
    ];
    const WORKERW: &[u16] = &[b'W' as u16, b'o' as u16, b'r' as u16, b'k' as u16, b'e' as u16, b'r' as u16, b'W' as u16];

    unsafe extern "system" fn find_workerw_proc(hwnd: isize, lparam: isize) -> i32 {
        let mut buf = [0u16; 32];
        let len = GetClassNameW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
        if len == WORKERW.len() as i32 && &buf[..WORKERW.len()] == WORKERW {
            let def = FindWindowExW(hwnd, 0, SHELL_DEFVIEW.as_ptr(), std::ptr::null());
            if def != 0 {
                *(lparam as *mut isize) = hwnd;
                return 0;
            }
        }
        1
    }

    unsafe {
        // Windows 11 24H2/26H2: SHELLDLL_DefView is hosted directly under Progman.
        let progman = FindWindowW(PROGMAN.as_ptr(), std::ptr::null());
        if progman != 0 && FindWindowExW(progman, 0, SHELL_DEFVIEW.as_ptr(), std::ptr::null()) != 0 {
            return progman;
        }
        // Windows 10 / Windows 11 21H2–23H2: SHELLDLL_DefView may be under a top-level WorkerW.
        let mut workerw: isize = 0;
        EnumWindows(find_workerw_proc, (&mut workerw as *mut isize) as isize);
        if workerw != 0 {
            workerw
        } else {
            progman
        }
    }
}

#[cfg(target_os = "windows")]
fn apply_windows_widget_shell(w: &WebviewWindow, liubai: bool) {
    let Ok(hwnd) = w.hwnd() else {
        return;
    };
    let raw_hwnd = hwnd.0 as isize;

    #[link(name = "user32.dll", kind = "raw-dylib")]
    extern "system" {
        #[cfg(target_pointer_width = "64")]
        fn GetWindowLongPtrW(hwnd: isize, n_index: i32) -> isize;
        #[cfg(target_pointer_width = "64")]
        fn SetWindowLongPtrW(hwnd: isize, n_index: i32, dw_new_long: isize) -> isize;
        #[cfg(target_pointer_width = "32")]
        fn GetWindowLongW(hwnd: isize, n_index: i32) -> isize;
        #[cfg(target_pointer_width = "32")]
        fn SetWindowLongW(hwnd: isize, n_index: i32, dw_new_long: isize) -> isize;
        fn SetWindowPos(
            hwnd: isize,
            hwnd_insert_after: isize,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            u_flags: u32,
        ) -> i32;
    }

    #[link(name = "dwmapi.dll", kind = "raw-dylib")]
    extern "system" {
        fn DwmSetWindowAttribute(
            hwnd: isize,
            dw_attribute: u32,
            pv_attribute: *const u32,
            cb_attribute: u32,
        ) -> i32;
    }

    #[cfg(target_pointer_width = "64")]
    unsafe fn get_long(hwnd: isize, idx: i32) -> isize {
        GetWindowLongPtrW(hwnd, idx)
    }
    #[cfg(target_pointer_width = "64")]
    unsafe fn set_long(hwnd: isize, idx: i32, val: isize) -> isize {
        SetWindowLongPtrW(hwnd, idx, val)
    }
    #[cfg(target_pointer_width = "32")]
    unsafe fn get_long(hwnd: isize, idx: i32) -> isize {
        GetWindowLongW(hwnd, idx)
    }
    #[cfg(target_pointer_width = "32")]
    unsafe fn set_long(hwnd: isize, idx: i32, val: isize) -> isize {
        SetWindowLongW(hwnd, idx, val)
    }

    const GWL_STYLE: i32 = -16;
    const GWL_EXSTYLE: i32 = -20;
    const GWLP_HWNDPARENT: i32 = -8;
    const WS_MINIMIZEBOX: isize = 0x0002_0000;
    const WS_EX_TOOLWINDOW: isize = 0x0000_0080;
    const WS_EX_APPWINDOW: isize = 0x0004_0000;
    const DWMWA_EXCLUDED_FROM_PEEK: u32 = 12;
    const SWP_NOSIZE: u32 = 0x0001;
    const SWP_NOMOVE: u32 = 0x0002;
    const SWP_NOZORDER: u32 = 0x0004;
    const SWP_NOACTIVATE: u32 = 0x0010;
    const SWP_FRAMECHANGED: u32 = 0x0020;

    let _ = w.set_skip_taskbar(true);

    unsafe {
        let mut changed = false;

        // 1. Hide widget from taskbar & Alt+Tab (only lives in system tray).
        let ex = get_long(raw_hwnd, GWL_EXSTYLE);
        let next_ex = (ex | WS_EX_TOOLWINDOW) & !WS_EX_APPWINDOW;
        if next_ex != ex {
            set_long(raw_hwnd, GWL_EXSTYLE, next_ex);
            changed = true;
        }

        // 2. Remove minimize box so Win+M / MinimizeAll cannot minimize the widget.
        let style = get_long(raw_hwnd, GWL_STYLE);
        let next_style = if liubai { style | WS_MINIMIZEBOX } else { style & !WS_MINIMIZEBOX };
        if next_style != style {
            set_long(raw_hwnd, GWL_STYLE, next_style);
            changed = true;
        }

        // 3. Exclude from Aero Peek hover on the Show Desktop taskbar corner.
        let excluded: u32 = u32::from(!liubai);
        let _ = DwmSetWindowAttribute(
            raw_hwnd,
            DWMWA_EXCLUDED_FROM_PEEK,
            &excluded as *const u32,
            std::mem::size_of::<u32>() as u32,
        );

        // 4. Set desktop shell host (Progman / SHELLDLL_DefView WorkerW) as Owner
        //    (GWLP_HWNDPARENT, NOT SetParent child) so Win+D (Show Desktop) never hides
        //    the widget in either pinned or unpinned mode, while preserving full Liquid Glass
        //    blur, dragging, typing, and normal z-order when unpinned.
        // In Liubai the editor is independent. A hidden desktop-owned editor
        // can receive foreground activation when Windows shows the desktop.
        let owner = if liubai { 0 } else { find_windows_desktop_owner() };
        if (liubai || owner != 0) && get_long(raw_hwnd, GWLP_HWNDPARENT) != owner {
            set_long(raw_hwnd, GWLP_HWNDPARENT, owner);
            changed = true;
        }

        if changed {
            let _ = SetWindowPos(
                raw_hwnd,
                0,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
        }
    }
}

pub fn ensure_widget_shell_behavior(w: &WebviewWindow, _liubai: bool) {
    let _ = w.set_skip_taskbar(true);
    #[cfg(target_os = "windows")]
    apply_windows_widget_shell(w, _liubai);
}

pub fn apply_window_layer(w: &WebviewWindow, prefs: &DesktopPrefs) {
    match prefs.editor_layer() {
        "top" => {
            let _ = w.set_always_on_bottom(false);
            let _ = w.set_always_on_top(true);
        }
        "bottom" => {
            let _ = w.set_always_on_top(false);
            let _ = w.set_always_on_bottom(true);
        }
        _ => {
            let _ = w.set_always_on_top(false);
            let _ = w.set_always_on_bottom(false);
        }
    }
    ensure_widget_shell_behavior(w, prefs.liubai);
}

#[cfg(target_os = "windows")]
fn apply_windows_backdrop(w: &WebviewWindow, glass: bool) {
    use std::ffi::c_void;

    let Ok(hwnd) = w.hwnd() else {
        return;
    };
    let raw_hwnd = hwnd.0 as isize;

    #[link(name = "dwmapi.dll", kind = "raw-dylib")]
    extern "system" {
        fn DwmSetWindowAttribute(
            hwnd: isize,
            dw_attribute: u32,
            pv_attribute: *const u32,
            cb_attribute: u32,
        ) -> i32;
    }

    #[link(name = "kernel32.dll", kind = "raw-dylib")]
    extern "system" {
        fn GetModuleHandleA(lp_module_name: *const u8) -> isize;
        fn GetProcAddress(h_module: isize, lp_proc_name: *const u8) -> *const c_void;
    }

    #[repr(C)]
    struct AccentPolicy {
        accent_state: u32,
        accent_flags: u32,
        gradient_color: u32,
        animation_id: u32,
    }

    #[repr(C)]
    struct WindowCompositionAttribData {
        attrib: u32,
        pv_data: *mut c_void,
        cb_data: usize,
    }

    type SetWindowCompositionAttributeFn =
        unsafe extern "system" fn(isize, *mut WindowCompositionAttribData) -> i32;

    const DWMWA_WINDOW_CORNER_PREFERENCE: u32 = 33;
    const DWMWCP_ROUND: u32 = 2;
    const DWMWA_SYSTEMBACKDROP_TYPE: u32 = 38;
    const DWMSBT_NONE: u32 = 1;
    const WCA_ACCENT_POLICY: u32 = 19;
    const ACCENT_DISABLED: u32 = 0;
    const ACCENT_ENABLE_ACRYLICBLURBEHIND: u32 = 4;

    unsafe {
        // Keep clean native Windows 11 rounded corners and explicitly disable
        // DWMWA_SYSTEMBACKDROP_TYPE (which Microsoft forces opaque whenever the window
        // loses focus, e.g. when opening Settings or clicking another app).
        let corner = DWMWCP_ROUND;
        let _ = DwmSetWindowAttribute(
            raw_hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            &corner as *const u32,
            std::mem::size_of::<u32>() as u32,
        );
        let backdrop_none = DWMSBT_NONE;
        let _ = DwmSetWindowAttribute(
            raw_hwnd,
            DWMWA_SYSTEMBACKDROP_TYPE,
            &backdrop_none as *const u32,
            std::mem::size_of::<u32>() as u32,
        );

        let user32 = GetModuleHandleA(b"user32.dll\0".as_ptr());
        if user32 == 0 {
            return;
        }
        let proc = GetProcAddress(user32, b"SetWindowCompositionAttribute\0".as_ptr());
        if proc.is_null() {
            return;
        }
        let set_wca: SetWindowCompositionAttributeFn = std::mem::transmute(proc);

        // CRITICAL (verified empirically on Windows 11 26H2 Build 26300):
        // - `Effect::Acrylic` (DWMSBT_TRANSIENTWINDOW) turns opaque gray on focus loss.
        // - `Effect::Blur` (`window-vibrancy` passes `AccentFlags = 2`) turns solid black.
        // - `ACCENT_ENABLE_ACRYLICBLURBEHIND` with `AccentFlags = 0` and minimal 1/255 alpha
        //   (`0x01000000`, ABGR) renders true neutral real-time Gaussian blur that stays 100%
        //   translucent whether focused or unfocused, with ~6ms drag latency and zero corner bleed.
        let mut policy = if !glass {
            AccentPolicy {
                accent_state: ACCENT_DISABLED,
                accent_flags: 0,
                gradient_color: 0,
                animation_id: 0,
            }
        } else {
            AccentPolicy {
                accent_state: ACCENT_ENABLE_ACRYLICBLURBEHIND,
                accent_flags: 0,
                gradient_color: 0x0100_0000,
                animation_id: 0,
            }
        };
        let mut data = WindowCompositionAttribData {
            attrib: WCA_ACCENT_POLICY,
            pv_data: (&mut policy as *mut AccentPolicy).cast::<c_void>(),
            cb_data: std::mem::size_of::<AccentPolicy>(),
        };
        let _ = set_wca(raw_hwnd, &mut data as *mut WindowCompositionAttribData);
    }
}

pub fn apply_material(w: &WebviewWindow, material: WidgetMaterial) {
    // Ink needs actual desktop pixels behind the text, without full-window acrylic.
    let glass = material == WidgetMaterial::Glass;
    #[cfg(target_os = "windows")]
    {
        apply_windows_backdrop(w, glass);
    }

    #[cfg(target_os = "macos")]
    {
        if !glass {
            let _ = w.set_effects(None);
            return;
        }
        // Use native Apple Liquid Glass Clear on macOS 26+, falling back to always-active HudWindow
        // on macOS 15 and below so the widget never turns opaque when unfocused.
        let eff = EffectsBuilder::new()
            .effects([Effect::LiquidGlassClear, Effect::HudWindow])
            .state(EffectState::Active)
            .radius(18.0)
            .build();
        let _ = w.set_effects(Some(eff));
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let _ = glass;
        let _ = w.set_effects(None);
    }
}

pub fn apply_widget_window(
    w: &WebviewWindow,
    prefs: &mut DesktopPrefs,
    dock_corner: Option<&str>,
    apply_initial_chrome: bool,
    update_material: bool,
) {
    let _guard = BoundsApplyGuard::enter();
    let scale = w.scale_factor().unwrap_or(1.0);
    let monitors = collect_monitors(w);
    let (def_w, def_h) = default_widget_size(prefs.mini_pill, scale);
    let min_w = (300.0 * scale).round() as u32;
    let min_h = if prefs.mini_pill {
        (52.0 * scale).round() as u32
    } else {
        (360.0 * scale).round() as u32
    };

    let target = if let Some(corner) = dock_corner {
        let w_px = if prefs.mini_pill {
            def_w
        } else {
            prefs.widget_bounds.map(|b| b.width).unwrap_or(def_w)
        };
        let h_px = if prefs.mini_pill {
            def_h
        } else {
            prefs.widget_bounds.map(|b| b.height).unwrap_or(def_h)
        };
        if let Some(&primary) = monitors.first() {
            dock_bounds_on_monitor(primary, w_px, h_px, corner)
        } else {
            Bounds {
                x: 40,
                y: 40,
                width: w_px,
                height: h_px,
            }
        }
    } else if prefs.mini_pill {
        let anchor = prefs.widget_bounds.unwrap_or(Bounds {
            x: i32::MIN / 2,
            y: i32::MIN / 2,
            width: def_w,
            height: def_h,
        });
        clamp_bounds_to_monitors(
            Bounds {
                x: anchor.x,
                y: anchor.y,
                width: def_w,
                height: def_h,
            },
            &monitors,
            true,
            min_h,
        )
    } else {
        let seed = prefs.widget_bounds.unwrap_or(Bounds {
            x: i32::MIN / 2,
            y: i32::MIN / 2,
            width: def_w,
            height: def_h,
        });
        clamp_bounds_to_monitors(seed, &monitors, true, min_h)
    };

    if apply_initial_chrome {
        let _ = w.set_decorations(false);
    }
    if prefs.mini_pill {
        let _ = w.set_min_size(Some(PhysicalSize::new(min_w, min_h)));
        let _ = w.set_size(PhysicalSize::new(target.width, target.height));
    } else {
        let _ = w.set_size(PhysicalSize::new(target.width, target.height));
        let _ = w.set_min_size(Some(PhysicalSize::new(min_w, min_h)));
    }
    let _ = w.set_position(PhysicalPosition::new(target.x, target.y));
    let _ = w.set_ignore_cursor_events(prefs.click_through);
    if update_material {
        apply_material(w, prefs.material);
    }
    apply_window_layer(w, prefs);

    if !prefs.mini_pill {
        prefs.widget_bounds = Some(target);
    } else if prefs.widget_bounds.is_none() {
        let (full_w, full_h) = default_widget_size(false, scale);
        prefs.widget_bounds = Some(Bounds {
            x: target.x,
            y: target.y,
            width: full_w,
            height: full_h,
        });
    }
}

pub fn open_or_focus_settings(app: &AppHandle, section: &str) -> ResultQ<()> {
    let sec = normalize_settings_section(section);
    if let Some(win) = app.get_webview_window("settings") {
        let _ = win.show();
        let _ = win.unminimize();
        let _ = win.set_focus();
        let _ = app.emit_to("settings", "settings-section", sec.to_string());
        return Ok(());
    }

    let url = format!("index.html?window=settings&section={sec}");
    let builder = WebviewWindowBuilder::new(app, "settings", WebviewUrl::App(url.into()))
        .title("Quiver · 设置")
        .inner_size(460.0, 650.0)
        .min_inner_size(360.0, 500.0)
        .decorations(true)
        .transparent(false)
        .center();
    let win = builder.build()?;
    let _ = win.set_focus();
    Ok(())
}

pub fn persist_settings(
    cfg_path: &std::path::Path,
    root: &std::path::Path,
    shortcut: &str,
    prefs: &DesktopPrefs,
) -> ResultQ<()> {
    let text = prefs
        .merge_into_settings(&root.to_string_lossy(), shortcut)
        .to_string();
    atomic_with_lock(cfg_path, &text, LockConfig::default())
}

pub fn emit_desktop_state(app: &AppHandle, prefs: &DesktopPrefs) {
    // CRITICAL: In Tauri v2, `window.emit()` broadcasts globally to ALL windows!
    // Always use `app.emit_to(label, ...)` so widget and settings never corrupt each other's surface.
    if app.get_webview_window("main").is_some() {
        let _ = app.emit_to("main", "desktop-state", prefs.state_json("widget"));
    }
    if app.get_webview_window("settings").is_some() {
        let _ = app.emit_to("settings", "desktop-state", prefs.state_json("settings"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn liubai_preserves_widget_preferences_and_bounds_layout() {
        let old = json!({"windowLayer":"bottom","widgetMaterial":"ink"});
        let mut prefs = DesktopPrefs::from_settings(&old);
        assert!(!prefs.liubai);
        assert!(prefs.liubai_compatibility);
        assert!(prefs.liubai_monitor.is_empty());
        prefs.liubai_monitor = "screen-a".to_string();
        prefs.liubai_compatibility = false;
        assert_eq!(prefs.editor_layer(), "bottom");
        prefs.liubai = true;
        assert_eq!(prefs.editor_layer(), "normal");
        prefs.liubai_layout = [0, 17, 100, 92, 10, 9];
        let saved = prefs.merge_into_settings("tasks", "Alt+Shift+Q");
        assert_eq!(saved["windowLayer"], "bottom");
        assert_eq!(saved["widgetMaterial"], "ink");
        let loaded = DesktopPrefs::from_settings(&saved);
        assert_eq!(loaded.liubai, cfg!(windows));
        assert!(!loaded.liubai_compatibility);
        assert_eq!(loaded.liubai_monitor, "screen-a");
        assert_eq!(loaded.liubai_layout, prefs.liubai_layout);
        for bad in [json!([]), json!([0,0,0,0,0,101]), json!([-1,0,20,10,40,23])] {
            assert!(parse_layout(&bad).is_none());
        }
    }

    #[test]
    fn clamp_bounds_recovers_offscreen_widget_after_monitor_unplug() {
        let primary = Bounds {
            x: 0,
            y: 0,
            width: 1920,
            height: 1080,
        };
        let offscreen = Bounds {
            x: 2400,
            y: 120,
            width: 360,
            height: 580,
        };
        let recovered = clamp_bounds_to_monitors(offscreen, &[primary], true, 360);
        assert_eq!(recovered.width, 360);
        assert_eq!(recovered.height, 580);
        assert_eq!(recovered.x, 1920 - 360 - 24);
        assert_eq!(recovered.y, 36);

        let bottom_right = dock_bounds_on_monitor(primary, 360, 580, "bottom-right");
        assert_eq!(bottom_right.x, 1920 - 360 - 24);
        assert_eq!(bottom_right.y, 1080 - 580 - 64);

        let secondary = Bounds {
            x: 1920,
            y: 0,
            width: 2560,
            height: 1440,
        };
        let on_second = Bounds {
            x: 2200,
            y: 100,
            width: 360,
            height: 580,
        };
        assert_eq!(
            clamp_bounds_to_monitors(on_second, &[primary, secondary], true, 360),
            on_second
        );
    }

    #[test]
    fn desktop_prefs_migrates_v1_and_roundtrips_apple_liquid_glass() {
        let legacy_v1 = json!({
            "root": "C:\\Users\\test\\QuiverTasks",
            "shortcut": "Alt+Shift+Q",
            "theme": "dark",
            "material": "liquid",
            "glassOpacity": 76
        });
        let parsed = DesktopPrefs::from_settings(&legacy_v1);
        assert_eq!(parsed.ink, "light");
        assert_eq!(parsed.glass_opacity, 18);
        assert_eq!(parsed.material, WidgetMaterial::Glass);
        assert_eq!(parsed.window_layer, "top");
        assert!(parsed.is_pinned());
        assert!(!parsed.mini_pill);
        assert!(!parsed.click_through);
        assert!(!parsed.privacy_blur);

        let legacy_unpinned = json!({"widgetPinned": false});
        assert_eq!(DesktopPrefs::from_settings(&legacy_unpinned).window_layer, "normal");

        let legacy_solid = json!({"material": "solid"});
        assert_eq!(DesktopPrefs::from_settings(&legacy_solid).material, WidgetMaterial::Solid);

        let mut updated = parsed;
        updated.ink = "dark".into();
        updated.glass_opacity = clamp_glass_opacity(32);
        updated.material = WidgetMaterial::Solid;
        updated.window_layer = "bottom".into();
        updated.mini_pill = true;
        updated.privacy_blur = true;
        updated.click_through = true;
        updated.widget_bounds = Some(Bounds {
            x: 100,
            y: 50,
            width: 392,
            height: 620,
        });
        let merged = updated.merge_into_settings("C:\\Users\\test\\QuiverTasks", "Alt+Shift+Q");
        let reparsed = DesktopPrefs::from_settings(&merged);
        assert_eq!(reparsed.ink, "dark");
        assert_eq!(reparsed.glass_opacity, 32);
        assert_eq!(reparsed.material, WidgetMaterial::Solid);
        assert_eq!(reparsed.window_layer, "bottom");
        assert!(!reparsed.is_pinned());
        assert!(reparsed.mini_pill);
        assert!(reparsed.privacy_blur);
        // Click-through never persists across cold restarts for user safety.
        assert!(!reparsed.click_through);
        assert_eq!(reparsed.widget_bounds, updated.widget_bounds);
    }

    #[test]
    fn widget_material_migrates_and_round_trips_across_surfaces() {
        for (input, expected) in [
            (json!({}), WidgetMaterial::Glass),
            (json!({"solidFallback": true}), WidgetMaterial::Solid),
            (json!({"material": "solid", "solidFallback": false}), WidgetMaterial::Glass),
            (json!({"widgetMaterial": "unknown"}), WidgetMaterial::Glass),
            (json!({"widgetMaterial": "ink", "ink": "dark"}), WidgetMaterial::Ink),
        ] {
            let prefs = DesktopPrefs::from_settings(&input);
            let saved = prefs.merge_into_settings("root", "shortcut");
            let reloaded = DesktopPrefs::from_settings(&saved);
            assert_eq!(reloaded.material, expected);
            assert_eq!(saved["solidFallback"], expected == WidgetMaterial::Solid);
            assert_eq!(reloaded.ink, prefs.ink);
            for surface in ["widget", "settings"] {
                assert_eq!(reloaded.state_json(surface)["material"], expected.name());
            }
        }
    }

    #[test]
    fn bounds_apply_guard_resets_flag_on_drop() {
        assert!(!is_applying_widget_bounds());
        {
            let _g = BoundsApplyGuard::enter();
            assert!(is_applying_widget_bounds());
        }
        assert!(!is_applying_widget_bounds());
    }
}
