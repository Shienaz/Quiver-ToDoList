//! Windows desktop surfaces. The embedded path uses child windows behind the
//! icons. Compatibility mode uses non-activating, desktop-owned popup surfaces
//! at the bottom of the application stack. Both let all mouse events through.
use crate::{desktop, State};
use serde_json::{json, Value};
use std::{cell::RefCell, ptr::null_mut, sync::Mutex};
use tauri::{AppHandle, Manager};
use windows_sys::{
    core::w,
    Win32::{
        Foundation::*,
        Graphics::Gdi::*,
        UI::{
            HiDpi::{GetDpiForMonitor, MDT_EFFECTIVE_DPI},
            WindowsAndMessaging::*,
        },
    },
};

#[derive(Debug, Clone, PartialEq)]
struct Screen {
    id: String,
    name: String,
    primary: bool,
    bounds: [i32; 4],
    work: [i32; 4],
    dpi: u32,
}

fn rect(r: RECT) -> [i32; 4] {
    [r.left, r.top, r.right - r.left, r.bottom - r.top]
}

fn wide(s: &[u16]) -> String {
    String::from_utf16_lossy(&s[..s.iter().position(|c| *c == 0).unwrap_or(s.len())])
}

unsafe extern "system" fn collect_screen(m: HMONITOR, _: HDC, _: *mut RECT, ctx: LPARAM) -> i32 {
    let mut info = MONITORINFOEXW::default();
    info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
    if GetMonitorInfoW(m, &mut info.monitorInfo) == 0 {
        return 1;
    }
    let work = rect(info.monitorInfo.rcWork);
    if work[2] <= 0 || work[3] <= 0 {
        return 1;
    }
    let name = wide(&info.szDevice);
    // The adapter number and the HMONITOR can both change on reconnect. Prefer
    // the active monitor's device path and keep the raw path out of settings.
    let mut identity = name.clone();
    let mut dev = DISPLAY_DEVICEW::default();
    dev.cb = std::mem::size_of::<DISPLAY_DEVICEW>() as u32;
    for i in 0..32 {
        if EnumDisplayDevicesW(
            info.szDevice.as_ptr(),
            i,
            &mut dev,
            EDD_GET_DEVICE_INTERFACE_NAME,
        ) == 0
        {
            break;
        }
        if dev.StateFlags & DISPLAY_DEVICE_ACTIVE != 0 && dev.DeviceID[0] != 0 {
            identity = wide(&dev.DeviceID);
            break;
        }
    }
    let (mut dpi, mut dy) = (96, 96);
    if GetDpiForMonitor(m, MDT_EFFECTIVE_DPI, &mut dpi, &mut dy) != 0 {
        dpi = 96;
    }
    let list = &mut *(ctx as *mut Vec<Screen>);
    list.push(Screen {
        id: crate::storage::sha256_hex(identity.as_bytes()),
        name: name.trim_start_matches(r"\\.\DISPLAY").to_string(),
        primary: info.monitorInfo.dwFlags & MONITORINFOF_PRIMARY != 0,
        bounds: rect(info.monitorInfo.rcMonitor),
        work,
        dpi,
    });
    1
}

fn screens() -> Vec<Screen> {
    let mut list = Vec::<Screen>::new();
    unsafe {
        EnumDisplayMonitors(
            null_mut(),
            std::ptr::null(),
            Some(collect_screen),
            &mut list as *mut _ as LPARAM,
        );
    }
    list.sort_by_key(|s| (!s.primary, s.bounds[0], s.bounds[1]));
    list
}

fn selected<'a>(list: &'a [Screen], id: &str) -> Option<&'a Screen> {
    list.iter()
        .find(|s| s.id == id)
        .or_else(|| list.iter().find(|s| s.primary))
        .or_else(|| list.first())
}

pub fn screen_list() -> Value {
    let list = screens();
    let primary = selected(&list, "");
    Value::Array(
        list.iter()
            .map(|s| {
                let [x, y, w, h] = s.bounds;
                let location = match primary {
                    _ if s.primary => "主屏",
                    Some(p) if x + w <= p.bounds[0] => "左侧",
                    Some(p) if x >= p.bounds[0] + p.bounds[2] => "右侧",
                    Some(p) if y < p.bounds[1] => "上方",
                    _ => "下方",
                };
                let scale = (s.dpi as f64 / 96.0)
                    .min(s.work[2] as f64 / 1030.0)
                    .min(s.work[3] as f64 / 620.0)
                    .min(3.0);
                json!({
                    "id": s.id, "primary": s.primary,
                    "width": s.work[2], "height": s.work[3], "scale": scale,
                    "label": format!("显示器 {} · {} · {} × {}",s.name,location,w,h)
                })
            })
            .collect(),
    )
}

pub fn known_monitor(id: &str) -> bool {
    id.is_empty() || screens().iter().any(|s| s.id == id)
}

pub fn editor_visible(w: &tauri::WebviewWindow) -> bool {
    let Ok(handle) = w.hwnd() else {
        return false;
    };
    window_shown(handle.0)
}

fn window_shown(hwnd: HWND) -> bool {
    #[link(name = "dwmapi")]
    extern "system" {
        fn DwmGetWindowAttribute(hwnd: HWND, attr: u32, value: *mut u32, size: u32) -> i32;
    }
    const DWMWA_CLOAKED: u32 = 14;
    unsafe {
        if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 {
            return false;
        }
        let mut cloaked = 0;
        DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, &mut cloaked, 4) != 0 || cloaked == 0
    }
}

#[derive(Clone, Copy, PartialEq)]
struct Shell {
    host: HWND,
    icons: HWND,
    wallpaper: HWND,
    compatibility: bool,
    area: [i32; 4],
}

fn shell(compatibility: bool, area: [i32; 4]) -> Option<Shell> {
    unsafe {
        let host = FindWindowW(w!("Progman"), std::ptr::null());
        if host.is_null() {
            return None;
        }
        let icons = FindWindowExW(host, null_mut(), w!("SHELLDLL_DefView"), std::ptr::null());
        let wallpaper = FindWindowExW(host, icons, w!("WorkerW"), std::ptr::null());
        let compatibility = compatibility || icons.is_null() || wallpaper.is_null();
        let mut origin = POINT {
            x: area[0],
            y: area[1],
        };
        // The host can start at a negative virtual-desktop offset. Only child
        // windows use that coordinate system. Popups use screen coordinates.
        if !compatibility && ScreenToClient(host, &mut origin) == 0 {
            return None;
        }
        Some(Shell {
            host,
            icons,
            wallpaper,
            compatibility,
            area: [origin.x, origin.y, area[2], area[3]],
        })
    }
}

pub fn available() -> bool {
    screens()
        .first()
        .is_some_and(|s| shell(true, s.work).is_some())
}

struct Tile {
    width: i32,
    height: i32,
    pixels: Vec<u8>,
}
struct Frame {
    private: bool,
    tiles: Vec<Tile>,
}

// Header: privacy flag, then one (private) or three (normal) w,h,RGBA tiles.
// All integers are little-endian u32. Reject a partial frame before publishing.
fn decode(mut bytes: &[u8]) -> Option<Frame> {
    fn word(src: &mut &[u8]) -> Option<u32> {
        let n = u32::from_le_bytes(src.get(..4)?.try_into().ok()?);
        *src = &src[4..];
        Some(n)
    }
    let private = match word(&mut bytes)? {
        0 => false,
        1 => true,
        _ => return None,
    };
    let mut tiles = Vec::new();
    for _ in 0..if private { 1 } else { 3 } {
        let (w, h) = (word(&mut bytes)?, word(&mut bytes)?);
        if !(1..=1536).contains(&w) || !(1..=768).contains(&h) {
            return None;
        }
        let len = (w * h * 4) as usize;
        let mut pixels = bytes.get(..len)?.to_vec();
        bytes = &bytes[len..];
        for p in pixels.chunks_exact_mut(4) {
            let a = p[3] as u16;
            p.swap(0, 2);
            for c in &mut p[..3] {
                *c = ((*c as u16 * a + 127) / 255) as u8;
            }
        }
        tiles.push(Tile {
            width: w as i32,
            height: h as i32,
            pixels,
        });
    }
    bytes.is_empty().then_some(Frame { private, tiles })
}

struct Surface(HWND);

impl Surface {
    // Explorer can restart and HWNDs can be recycled. Only touch our own windows.
    fn owned(&self) -> bool {
        let mut pid = 0;
        unsafe {
            GetWindowThreadProcessId(self.0, &mut pid);
        }
        pid == std::process::id()
    }
    fn new(shell: Shell) -> Option<Self> {
        let hwnd = unsafe {
            CreateWindowExW(
                WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW,
                w!("STATIC"),
                w!("Quiver.Liubai"),
                WS_DISABLED
                    | if shell.compatibility {
                        WS_POPUP
                    } else {
                        WS_CHILD
                    },
                0,
                0,
                1,
                1,
                shell.host,
                null_mut(),
                null_mut(),
                std::ptr::null(),
            )
        };
        if hwnd.is_null() {
            eprintln!(
                "Liubai CreateWindowExW: {}",
                std::io::Error::last_os_error()
            );
            return None;
        }
        if shell.compatibility {
            #[link(name = "dwmapi")]
            extern "system" {
                fn DwmSetWindowAttribute(
                    hwnd: isize,
                    attr: u32,
                    value: *const u32,
                    size: u32,
                ) -> i32;
            }
            const DWMWA_EXCLUDED_FROM_PEEK: u32 = 12;
            unsafe {
                DwmSetWindowAttribute(hwnd as isize, DWMWA_EXCLUDED_FROM_PEEK, &1, 4);
            }
        }
        Some(Self(hwnd))
    }

    fn paint(&self, shell: Shell, tile: &Tile, xy: &[u8]) -> bool {
        let [left, top, width, height] = shell.area;
        let (w, h) = (tile.width, tile.height);
        let x = left + (width - w).max(0) * i32::from(xy[0]) / 100;
        let y = top + (height - h).max(0) * i32::from(xy[1]) / 100;
        let mut info = BITMAPINFO::default();
        info.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
        info.bmiHeader.biWidth = w;
        info.bmiHeader.biHeight = -h;
        info.bmiHeader.biPlanes = 1;
        info.bmiHeader.biBitCount = 32;
        let blend = BLENDFUNCTION {
            BlendOp: AC_SRC_OVER as u8,
            BlendFlags: 0,
            SourceConstantAlpha: 255,
            AlphaFormat: AC_SRC_ALPHA as u8,
        };
        unsafe {
            let dc = CreateCompatibleDC(null_mut());
            if dc.is_null() {
                return false;
            }
            let mut bits = null_mut();
            let bmp = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
            let mut ok = false;
            if !bmp.is_null() && !bits.is_null() {
                std::ptr::copy_nonoverlapping(
                    tile.pixels.as_ptr(),
                    bits.cast::<u8>(),
                    tile.pixels.len(),
                );
                let old = SelectObject(dc, bmp);
                if !old.is_null() {
                    ok = UpdateLayeredWindow(
                        self.0,
                        null_mut(),
                        std::ptr::null(),
                        &SIZE { cx: w, cy: h },
                        dc,
                        &POINT { x: 0, y: 0 },
                        0,
                        &blend,
                        ULW_ALPHA,
                    ) != 0;
                    if !ok {
                        eprintln!(
                            "Liubai UpdateLayeredWindow: {}",
                            std::io::Error::last_os_error()
                        );
                    }
                    SelectObject(dc, old);
                }
            }
            if !bmp.is_null() {
                DeleteObject(bmp);
            }
            DeleteDC(dc);
            ok && SetWindowPos(
                self.0,
                if shell.compatibility {
                    HWND_BOTTOM
                } else {
                    shell.icons
                },
                x,
                y,
                w,
                h,
                SWP_NOACTIVATE | SWP_NOOWNERZORDER | SWP_SHOWWINDOW,
            ) != 0
        }
    }
}
impl Drop for Surface {
    fn drop(&mut self) {
        if self.owned() {
            unsafe {
                DestroyWindow(self.0);
            }
        }
    }
}

#[derive(Default)]
struct Scene {
    frame: Option<Frame>,
    windows: Vec<Surface>,
    target: Option<(Shell, [u8; 6])>,
    screens: Vec<Screen>,
}

impl Scene {
    fn suspend(&mut self) {
        self.windows.clear();
        self.target = None;
    }

    fn display(
        &mut self,
        prefs: &desktop::DesktopPrefs,
        editor: bool,
        fresh: Option<Frame>,
    ) -> bool {
        if !prefs.liubai {
            *self = Self::default();
            return true;
        }
        if let Some(frame) = fresh {
            if frame.private == prefs.privacy_blur {
                self.frame = Some(frame);
                self.target = None;
            }
        }
        if self
            .frame
            .as_ref()
            .is_some_and(|f| f.private != prefs.privacy_blur)
        {
            self.suspend();
            self.frame = None;
        }
        // Retain the newest frame while editing, so the heartbeat cannot
        // resurrect the desktop behind the editor or lose the last task edit.
        if editor || self.screens.is_empty() {
            self.suspend();
            return true;
        }
        let Some(frame) = self.frame.as_ref() else {
            return true;
        };
        let screen = selected(&self.screens, &prefs.liubai_monitor).unwrap();
        let Some(s) = shell(prefs.liubai_compatibility, screen.work) else {
            return false;
        };
        let layout = prefs.liubai_layout;
        let valid = self.windows.len() == frame.tiles.len()
            && self.windows.iter().all(|w| {
                w.owned()
                    && unsafe {
                        let popup = GetWindowLongW(w.0, GWL_STYLE) as u32 & WS_POPUP != 0;
                        popup == s.compatibility
                            && GetParent(w.0) == s.host
                            && IsWindowVisible(w.0) != 0
                            && IsIconic(w.0) == 0
                    }
            });
        if !valid {
            self.windows.clear();
        }
        if valid
            && self.target == Some((s, layout))
            && (s.compatibility
                || unsafe {
                    // Explorer can re-stack its children after a wallpaper or display change.
                    GetWindow(s.icons, GW_HWNDNEXT) == self.windows.last().unwrap().0
                        && GetWindow(self.windows[0].0, GW_HWNDNEXT) == s.wallpaper
                })
        {
            return true;
        }
        for (i, tile) in frame.tiles.iter().enumerate() {
            if self.windows.len() == i {
                let Some(w) = Surface::new(s) else {
                    return false;
                };
                self.windows.push(w);
            }
            if !self.windows[i].paint(s, tile, &layout[i * 2..]) {
                return false;
            }
        }
        self.target = Some((s, layout));
        true
    }
}

thread_local! {static SCENE: RefCell<Scene> = RefCell::new(Scene::default());}

// Called on the UI thread just before a previously hidden editor is shown.
pub fn suspend() {
    SCENE.with(|scene| scene.borrow_mut().suspend());
}

// Tauri events and IPC can arrive on different threads. Creation, positioning
// and destruction all belong to the thread running the native message loop.
fn update(app: &AppHandle, frame: Option<Frame>) {
    let a = app.clone();
    let _ = app.run_on_main_thread(move || {
        let state = a.state::<Mutex<State>>();
        let Ok(prefs) = state.lock().map(|s| s.prefs.clone()) else {
            return;
        };
        let editor = a
            .get_webview_window("main")
            .is_some_and(|w| editor_visible(&w));
        let list = if prefs.liubai { screens() } else { Vec::new() };
        let (ok, changed) = SCENE.with(|cell| {
            let mut scene = cell.borrow_mut();
            let changed = scene.screens != list;
            scene.screens = list;
            let ok = scene.display(&prefs, editor, frame);
            if !ok {
                *scene = Scene::default();
            }
            (ok, changed)
        });
        if !ok {
            eprintln!("Quiver: 留白桌面层不可用，已恢复编辑窗口");
            let _ = crate::set_liubai(&a, false);
        } else if changed && prefs.liubai {
            desktop::emit_desktop_state(&a, &prefs);
        }
    });
}
pub fn sync(app: &AppHandle) {
    update(app, None);
}

pub fn present(app: &AppHandle, bytes: &[u8]) -> Result<(), String> {
    let frame = decode(bytes).ok_or("invalid desktop frame")?;
    update(app, Some(frame));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn screen(id: &str, primary: bool, x: i32) -> Screen {
        Screen {
            id: id.into(),
            name: id.into(),
            primary,
            bounds: [x, 0, 1920, 1080],
            work: [x, 0, 1920, 1032],
            dpi: 96,
        }
    }

    #[test]
    fn monitor_selection_survives_reorder_disconnect_and_return() {
        let main = screen("main", true, 0);
        let left = screen("left", false, -1920);
        let mut list = vec![left.clone(), main.clone()];
        assert_eq!(selected(&list, ""), Some(&main));
        assert_eq!(selected(&list, "left"), Some(&left));
        list.remove(0);
        assert_eq!(selected(&list, "left"), Some(&main));
        list.push(left.clone());
        assert_eq!(selected(&list, "left").unwrap().work[0], -1920);
        assert_eq!(selected(&[], "left"), None);
    }

    #[test]
    fn editor_retains_newest_frame_without_reopening_surfaces() {
        let mut prefs = desktop::DesktopPrefs {
            liubai: true,
            ..Default::default()
        };
        let mut scene = Scene {
            screens: vec![screen("a", true, 0)],
            ..Default::default()
        };
        for n in [1, 2] {
            let frame = Frame {
                private: false,
                tiles: vec![Tile {
                    width: 1,
                    height: 1,
                    pixels: vec![n; 4],
                }],
            };
            assert!(scene.display(&prefs, true, Some(frame)));
            assert!(scene.display(&prefs, true, None));
            assert!(scene.windows.is_empty());
            assert_eq!(scene.frame.as_ref().unwrap().tiles[0].pixels[0], n);
        }
        prefs.privacy_blur = true;
        assert!(scene.display(&prefs, true, None));
        assert!(scene.frame.is_none());
        prefs.liubai = false;
        assert!(scene.display(&prefs, false, None));
        assert!(scene.windows.is_empty());
    }
    #[test]
    fn validate_frame_and_premultiply() {
        let mut data = vec![1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 255, 64, 32, 128];
        let frame = decode(&data).unwrap();
        assert_eq!(frame.tiles[0].pixels, [16, 32, 128, 128]);
        for n in 0..data.len() {
            assert!(decode(&data[..n]).is_none());
        }
        data[0] = 0;
        assert!(decode(&data).is_none());
        data[0] = 1;
        data[7] = 255;
        assert!(decode(&data).is_none());
    }

    #[test]
    #[ignore = "requires an interactive Windows desktop with two displays"]
    fn native_switch_and_editor_exclusion() {
        // The test binary does not run Tauri's normal DPI initialization.
        use windows_sys::Win32::UI::HiDpi::{
            SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
        };
        unsafe {
            SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        }
        let list = screens();
        assert!(list.len() >= 2);
        assert_ne!(list[0].id, list[1].id);
        let mut prefs = desktop::DesktopPrefs {
            liubai: true,
            ..Default::default()
        };
        let mut scene = Scene {
            screens: list.clone(),
            ..Default::default()
        };
        // A transparent test window exercises real visibility, without stealing focus.
        let mut host = shell(true, list[0].work).unwrap();
        let editor = Surface::new(host).unwrap();
        let tile = || Tile {
            width: 128,
            height: 64,
            pixels: vec![0; 128 * 64 * 4],
        };
        let mut fresh = Some(Frame {
            private: false,
            tiles: vec![tile(), tile(), tile()],
        });
        for i in [0, 1, 0, 1] {
            let display = &list[i];
            prefs.liubai_monitor = display.id.clone();
            assert!(scene.display(&prefs, window_shown(editor.0), fresh.take()));
            assert_eq!(scene.windows.len(), 3);
            let [x, y, w, h] = display.work;
            for win in &scene.windows {
                let mut r = RECT::default();
                assert_ne!(unsafe { GetWindowRect(win.0, &mut r) }, 0);
                assert!(r.left >= x && r.top >= y && r.right <= x + w && r.bottom <= y + h);
                assert!(window_shown(win.0));
            }
            let previous: Vec<_> = scene.windows.iter().map(|w| w.0).collect();
            host.area = display.work;
            assert!(editor.paint(host, &tile(), &[0, 0]));
            assert!(window_shown(editor.0));
            for _ in 0..3 {
                assert!(scene.display(&prefs, window_shown(editor.0), None));
                assert!(scene.windows.is_empty());
                assert!(previous.iter().all(|&h| unsafe { IsWindow(h) == 0 }));
            }
            unsafe {
                ShowWindow(editor.0, SW_HIDE);
            }
            assert!(!window_shown(editor.0));
            println!(
                "display {} work {:?} dpi {}: 3 -> 0",
                display.name, display.work, display.dpi
            );
        }
        assert!(scene.display(&prefs, false, None));
        assert_eq!(scene.windows.len(), 3);
        prefs.liubai = false;
        assert!(scene.display(&prefs, false, None));
        assert!(scene.windows.is_empty());
    }
}
