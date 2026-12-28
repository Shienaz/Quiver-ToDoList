//! Only one desktop renderer per Windows session and application profile.
use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use windows_sys::Win32::{
    Foundation::{GetLastError, ERROR_ALREADY_EXISTS, WAIT_OBJECT_0},
    System::Threading::{CreateEventW, SetEvent, WaitForSingleObject, INFINITE},
};

pub fn acquire(identifier: &str) -> std::io::Result<Option<OwnedHandle>> {
    let name: Vec<u16> = format!("Local\\{identifier}.ShowEditor\0")
        .encode_utf16()
        .collect();
    unsafe {
        let raw = CreateEventW(std::ptr::null(), 0, 0, name.as_ptr());
        if raw.is_null() {
            return Err(std::io::Error::last_os_error());
        }
        let exists = GetLastError() == ERROR_ALREADY_EXISTS;
        let event = OwnedHandle::from_raw_handle(raw);
        if exists {
            if SetEvent(raw) == 0 {
                return Err(std::io::Error::last_os_error());
            }
            return Ok(None);
        }
        Ok(Some(event))
    }
}

pub fn listen(app: tauri::AppHandle, event: OwnedHandle) {
    std::thread::spawn(move || {
        while unsafe { WaitForSingleObject(event.as_raw_handle(), INFINITE) } == WAIT_OBJECT_0 {
            crate::reveal_editor(&app, false);
        }
    });
}

#[test]
fn second_launch_notifies_the_first_instance() {
    let id = format!("quiver.test.{}", std::process::id());
    let first = acquire(&id).unwrap().unwrap();
    assert!(acquire(&id).unwrap().is_none());
    assert_eq!(
        unsafe { WaitForSingleObject(first.as_raw_handle(), 250) },
        WAIT_OBJECT_0
    );
    drop(first);
    assert!(acquire(&id).unwrap().is_some());
}
