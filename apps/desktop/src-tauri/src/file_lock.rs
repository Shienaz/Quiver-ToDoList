use super::{append_suffix, now_ms, unique_owner, LockConfig};
use serde_json::{json, Value};
use std::{
    fs,
    io::{self, ErrorKind},
    path::{Path, PathBuf},
    thread,
    time::{Duration, Instant},
};

pub(super) enum LockError {
    Busy,
    Io(io::Error),
}
pub(super) struct Guard {
    dir: PathBuf,
    owner: String,
}
impl Guard {
    pub fn check(&self) -> io::Result<()> {
        if self.dir.join(&self.owner).is_file() {
            Ok(())
        } else {
            Err(io::Error::other("写入锁已丢失，请重新读取"))
        }
    }
}
impl Drop for Guard {
    fn drop(&mut self) {
        let _ = fs::remove_file(self.dir.join(&self.owner));
        let _ = fs::remove_dir(&self.dir);
    }
}

#[cfg(windows)]
fn dead(pid: u32) -> bool {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, GetLastError, ERROR_INVALID_PARAMETER},
        System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION},
    };
    // A missing PID yields INVALID_PARAMETER. Permission errors are inconclusive.
    unsafe {
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return GetLastError() == ERROR_INVALID_PARAMETER;
        }
        CloseHandle(handle);
        false
    }
}
#[cfg(unix)]
fn dead(pid: u32) -> bool {
    unsafe {
        libc::kill(pid as i32, 0) == -1
            && io::Error::last_os_error().raw_os_error() == Some(libc::ESRCH)
    }
}

// Both hosts retire only the exact marker they inspected. A new owner has
// a different filename and a populated directory cannot be removed by rmdir.
fn reclaim(dir: &Path, stale: u64) -> io::Result<()> {
    let meta = fs::symlink_metadata(dir)?;
    if meta.file_type().is_symlink() {
        return Ok(());
    }
    let token = if meta.is_dir() {
        let mut it = fs::read_dir(dir)?;
        let Some(entry) = it.next() else {
            drop(it);
            return fs::remove_dir(dir);
        };
        if it.next().is_some() {
            return Ok(());
        }
        entry?.path()
    } else {
        dir.to_owned()
    };
    let raw = fs::read_to_string(&token)?;
    let Ok(info) = serde_json::from_str::<Value>(&raw) else {
        if meta.is_file()
            && meta
                .modified()?
                .elapsed()
                .is_ok_and(|v| v.as_millis() > stale as u128)
        {
            fs::remove_file(dir)?
        }
        return Ok(());
    };
    if meta.is_dir() && token.file_name().and_then(|s| s.to_str()) != info["owner"].as_str() {
        return Ok(());
    }
    if let (Some(pid), Some(at)) = (info["pid"].as_u64(), info["createdAt"].as_u64()) {
        if (1..=i32::MAX as u64).contains(&pid)
            && now_ms().saturating_sub(at) > stale
            && dead(pid as u32)
        {
            fs::remove_file(token)?;
            if meta.is_dir() {
                fs::remove_dir(dir)?;
            }
        }
    }
    Ok(())
}

pub(super) fn acquire_file_lock(path: &Path, cfg: LockConfig) -> Result<Guard, LockError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(LockError::Io)?;
    }
    let dir = append_suffix(path, ".lock");
    let owner = unique_owner();
    let stage = append_suffix(&dir, &format!(".{owner}.tmp"));
    fs::create_dir(&stage).map_err(LockError::Io)?;
    let mut guard = Guard { dir: stage, owner };
    let payload = json!({"pid":std::process::id(),"owner":guard.owner,"createdAt":now_ms()});
    fs::write(guard.dir.join(&guard.owner), payload.to_string()).map_err(LockError::Io)?;
    let deadline = Instant::now() + Duration::from_millis(cfg.timeout_ms);
    loop {
        let attempt = if dir.exists() {
            Err(io::Error::from(ErrorKind::AlreadyExists))
        } else {
            fs::rename(&guard.dir, &dir)
        };
        match attempt {
            Ok(()) => {
                guard.dir = dir;
                return Ok(guard);
            }
            Err(e)
                if dir.exists()
                    || matches!(
                        e.kind(),
                        ErrorKind::AlreadyExists
                            | ErrorKind::DirectoryNotEmpty
                            | ErrorKind::NotADirectory
                            | ErrorKind::PermissionDenied
                    ) =>
            {
                let _ = reclaim(&dir, cfg.stale_ms);
            }
            Err(e) => return Err(LockError::Io(e)),
        }
        if Instant::now() >= deadline {
            return Err(LockError::Busy);
        }
        thread::sleep(Duration::from_millis(12 + now_ms() % 25));
    }
}
