use serde_json::{json, Value};
use std::{
    ffi::OsString,
    fs,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

pub type ResultQ<T> = Result<T, Box<dyn std::error::Error>>;

static OWNER_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Copy, Debug)]
pub struct LockConfig {
    pub timeout_ms: u64,
    pub stale_ms: u64,
}

impl Default for LockConfig {
    fn default() -> Self {
        let timeout_ms = std::env::var("QUIVER_LOCK_TIMEOUT_MS")
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .filter(|&v| v > 0)
            .unwrap_or(5000);
        let stale_ms = std::env::var("QUIVER_LOCK_STALE_MS")
            .ok()
            .and_then(|v| v.parse::<u64>().ok())
            .filter(|&v| v > 0)
            .unwrap_or(10000);
        Self {
            timeout_ms,
            stale_ms,
        }
    }
}

#[path = "file_lock.rs"]
mod file_lock;
use file_lock::{acquire_file_lock, Guard, LockError};
pub fn sha256_hex(data: &[u8]) -> String {
    use sha2::{Digest, Sha256};
    use std::fmt::Write;
    let mut out = String::with_capacity(64);
    for byte in Sha256::digest(data) {
        write!(out, "{byte:02x}").unwrap();
    }
    out
}
fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn unique_owner() -> String {
    let seq = OWNER_SEQ.fetch_add(1, Ordering::Relaxed);
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    format!("rust-{}-{}-{}", std::process::id(), nanos, seq)
}

fn append_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut os: OsString = path.as_os_str().to_os_string();
    os.push(suffix);
    PathBuf::from(os)
}

pub fn canonical_root(root: &Path) -> PathBuf {
    fs::canonicalize(root).unwrap_or_else(|_| root.to_path_buf())
}

pub fn shard(root: &Path, p: &str) -> ResultQ<PathBuf> {
    let base = canonical_root(root);
    if p == "meta.json" {
        return Ok(base.join(p));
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
    Ok(base.join(dir).join(file))
}

pub fn read_text_retry(path: &Path) -> ResultQ<Option<String>> {
    for attempt in 0..7u64 {
        match fs::read_to_string(path) {
            Ok(text) => return Ok(Some(text)),
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(e) if e.kind() == ErrorKind::PermissionDenied && attempt < 6 => {
                thread::sleep(Duration::from_millis(15 * (attempt + 1)));
            }
            Err(e) => return Err(e.into()),
        }
    }
    unreachable!()
}

fn atomic_locked(
    path: &Path,
    value: &str,
    guard: &Guard,
    project_guard: Option<&Guard>,
) -> ResultQ<()> {
    let parent = path.parent().ok_or("invalid path")?;
    fs::create_dir_all(parent)?;
    let mut f = tempfile::NamedTempFile::new_in(parent)?;
    f.write_all(value.as_bytes())?;
    f.as_file().sync_all()?;

    let mut attempt: u64 = 0;
    loop {
        if let Some(extra) = project_guard {
            extra.check()?;
        }
        guard.check()?;
        match f.persist(path) {
            Ok(_) => return Ok(()),
            Err(err) if err.error.kind() == ErrorKind::PermissionDenied && attempt < 8 => {
                attempt += 1;
                f = err.file;
                thread::sleep(Duration::from_millis(20 * attempt));
            }
            Err(err) => return Err(err.error.into()),
        }
    }
}

pub fn atomic_with_lock(path: &Path, value: &str, cfg: LockConfig) -> ResultQ<()> {
    let guard = match acquire_file_lock(path, cfg) {
        Ok(g) => g,
        Err(LockError::Busy) => return Err("文件正被另一端占用，请稍后重试".into()),
        Err(LockError::Io(e)) => return Err(e.into()),
    };
    atomic_locked(path, value, &guard, None)
}

pub fn remove_with_lock(
    root: &Path,
    rel_path: &str,
    expected_hash: &str,
    cfg: LockConfig,
) -> ResultQ<bool> {
    let file = shard(root, rel_path)?;
    let guard = match acquire_file_lock(&file, cfg) {
        Ok(g) => g,
        Err(LockError::Busy) => return Err("文件正被另一端占用，请稍后重试".into()),
        Err(LockError::Io(e)) => return Err(e.into()),
    };
    let Some(raw) = read_text_retry(&file)? else {
        return Ok(false);
    };
    if sha256_hex(raw.as_bytes()) != expected_hash {
        return Ok(false);
    }
    let dir = canonical_root(root).join("conflicts_archive");
    fs::create_dir_all(&dir)?;
    let archive = dir.join(format!(
        "{}-{}",
        unique_owner(),
        file.file_name().unwrap().to_string_lossy()
    ));
    guard.check()?;
    fs::rename(&file, &archive)?;
    Ok(sha256_hex(&fs::read(archive)?) == expected_hash)
}

fn orca_ids(w: &Value) -> Vec<&str> {
    if !w["deletedAt"].is_null() {
        return vec![];
    }
    w["bindings"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|b| b["type"] == "orca-workspace")
        .filter_map(|b| b["workspaceId"].as_str())
        .filter(|s| !s.is_empty())
        .collect()
}
fn binding_exists(file: &Path, next: &str) -> ResultQ<bool> {
    let w: Value = serde_json::from_str(next)?;
    let ids = orca_ids(&w);
    if ids.is_empty() {
        return Ok(false);
    }
    for entry in fs::read_dir(file.parent().ok_or("invalid path")?)? {
        let other = entry?.path();
        if other == file
            || !other.extension().is_some_and(|x| x == "json")
            || other
                .file_name()
                .is_some_and(|n| n.to_string_lossy().contains(".sync-conflict-"))
        {
            continue;
        }
        let Some(body) = read_text_retry(&other)? else {
            continue;
        };
        let row: Value = serde_json::from_str(&body)?;
        if orca_ids(&row).iter().any(|id| ids.contains(id)) {
            return Ok(true);
        }
    }
    Ok(false)
}

fn parse_version_header(text: &str) -> (Option<u64>, Option<String>, bool) {
    match serde_json::from_str::<Value>(text) {
        Ok(Value::Object(map)) => {
            let rev = map.get("revision").and_then(|v| v.as_u64());
            let deleted_at = map
                .get("deletedAt")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            (rev, deleted_at, true)
        }
        _ => (None, None, false),
    }
}

fn reject(
    reason: &str,
    current_text: Option<&str>,
    current_hash: Option<&str>,
    current_revision: Option<u64>,
    message: &str,
) -> Value {
    json!({
        "ok": false,
        "reason": reason,
        "currentText": current_text,
        "currentHash": current_hash,
        "currentRevision": current_revision,
        "message": message,
    })
}

pub fn conditional_write(
    root: &Path,
    rel_path: &str,
    next_text: &str,
    expect: &Value,
    cfg: LockConfig,
) -> ResultQ<Value> {
    let file = shard(root, rel_path)?;
    let mode = expect
        .get("mode")
        .and_then(|v| v.as_str())
        .ok_or("invalid expect mode")?;

    let workspace = rel_path.starts_with("workspaces/") && !rel_path.contains(".sync-conflict-");
    let guard_path = if workspace {
        file.with_file_name(".bindings")
    } else {
        file.clone()
    };
    let guard = match acquire_file_lock(&guard_path, cfg) {
        Ok(g) => g,
        Err(LockError::Busy) => {
            return Ok(reject(
                "busy",
                None,
                None,
                None,
                "文件正被另一端占用，请稍后重试",
            ))
        }
        Err(LockError::Io(e)) => return Err(e.into()),
    };

    // Keep the shared project guard until the item is published. Same order as Node.
    let project_guard = if rel_path.starts_with("items/") && expect["checkProject"] == true {
        let next: Value = serde_json::from_str(next_text)?;
        let id = next["workspaceId"].as_str().ok_or("无效项目")?;
        if !id.starts_with("ws_") || id.len() != 29 {
            return Err("无效项目".into());
        }
        let project = shard(root, &format!("workspaces/{id}.json"))?;
        let lock = acquire_file_lock(&project.with_file_name(".bindings"), cfg)
            .map_err(|_| "项目正在更新，请稍后重试")?;
        let raw = read_text_retry(&project)?.ok_or("目标项目已不存在，请重新选择")?;
        let target: Value = serde_json::from_str(&raw)?;
        if target["id"] != id || !target["deletedAt"].is_null() || !target["archivedAt"].is_null() {
            return Err("目标项目不可用，请重新选择".into());
        }
        Some(lock)
    } else {
        None
    };
    let current_text = read_text_retry(&file)?;
    let (next_rev, next_deleted_at, next_valid) = parse_version_header(next_text);
    if !next_valid {
        let ch = current_text.as_deref().map(|s| sha256_hex(s.as_bytes()));
        let cr = current_text
            .as_deref()
            .and_then(|s| parse_version_header(s).0);
        return Ok(reject(
            "corrupt",
            current_text.as_deref(),
            ch.as_deref(),
            cr,
            "待写入内容不是有效 JSON",
        ));
    }
    let next_hash = sha256_hex(next_text.as_bytes());

    if workspace && binding_exists(&file, next_text)? {
        return Ok(reject("conflict", None, None, None, "Orca 工作区已绑定"));
    }
    match mode {
        "unconditional" => {
            atomic_locked(&file, next_text, &guard, project_guard.as_ref())?;
            Ok(json!({
                "ok": true,
                "text": next_text,
                "hash": next_hash,
                "revision": next_rev,
            }))
        }
        "create" => {
            if let Some(cur) = current_text.as_deref() {
                let ch = sha256_hex(cur.as_bytes());
                let (cr, _, _) = parse_version_header(cur);
                return Ok(reject(
                    "exists",
                    Some(cur),
                    Some(&ch),
                    cr,
                    "记录已存在，未覆盖写入",
                ));
            }
            atomic_locked(&file, next_text, &guard, project_guard.as_ref())?;
            Ok(json!({
                "ok": true,
                "text": next_text,
                "hash": next_hash,
                "revision": next_rev,
            }))
        }
        "update" => {
            let Some(cur) = current_text.as_deref() else {
                return Ok(reject("deleted", None, None, None, "此任务已在另一端删除"));
            };
            let ch = sha256_hex(cur.as_bytes());
            let (cur_rev_opt, cur_deleted_at, cur_valid) = parse_version_header(cur);
            let Some(cur_rev) = cur_rev_opt.filter(|_| cur_valid) else {
                return Ok(reject(
                    "corrupt",
                    Some(cur),
                    Some(&ch),
                    None,
                    "无法读取最新版本，已停止覆盖写入",
                ));
            };

            let exp_rev = expect
                .get("revision")
                .and_then(|v| v.as_u64())
                .ok_or("invalid revision")?;
            let exp_hash = expect.get("hash").and_then(|v| v.as_str());
            let base_deleted = expect.get("baseDeletedAt").and_then(|v| v.as_str());
            let allow_deleted = expect
                .get("allowDeleted")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);

            let rev_match = cur_rev == exp_rev;
            let hash_match = exp_hash.map(|h| h == ch).unwrap_or(true);
            let deleted_changed_to_deleted = cur_deleted_at.is_some()
                && (base_deleted != cur_deleted_at.as_deref()
                    || (next_deleted_at.is_none() && !allow_deleted));

            if !rev_match || !hash_match {
                if deleted_changed_to_deleted {
                    return Ok(reject(
                        "deleted",
                        Some(cur),
                        Some(&ch),
                        Some(cur_rev),
                        "此任务已在另一端删除",
                    ));
                }
                return Ok(reject(
                    "conflict",
                    Some(cur),
                    Some(&ch),
                    Some(cur_rev),
                    "此任务已在另一端更新",
                ));
            }

            if deleted_changed_to_deleted {
                return Ok(reject(
                    "deleted",
                    Some(cur),
                    Some(&ch),
                    Some(cur_rev),
                    "此任务已在另一端删除",
                ));
            }

            atomic_locked(&file, next_text, &guard, project_guard.as_ref())?;
            Ok(json!({
                "ok": true,
                "text": next_text,
                "hash": next_hash,
                "revision": next_rev,
            }))
        }
        _ => Err("invalid expect mode".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sha256_matches_nist_vectors() {
        assert_eq!(
            sha256_hex(b""),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            sha256_hex(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn reject_archived_project_at_publish() {
        let tmp = tempfile::tempdir().unwrap();
        let cfg = LockConfig::default();
        let path = "items/item_01J00000000000000000000001.json";
        let id = "ws_01J00000000000000000000001";
        let project = format!("workspaces/{id}.json");
        let next = json!({"workspaceId":id,"revision":1}).to_string();
        let guard = json!({"mode":"create","checkProject":true});
        assert!(conditional_write(tmp.path(), path, &next, &guard, cfg).is_err());
        for archived in [true, false] {
            let archived_at = if archived {
                json!("2026-12-01T00:00:00Z")
            } else {
                Value::Null
            };
            let row = json!({"id":id,"revision":1,"archivedAt":archived_at}).to_string();
            atomic_with_lock(&shard(tmp.path(), &project).unwrap(), &row, cfg).unwrap();
            let result = conditional_write(tmp.path(), path, &next, &guard, cfg);
            if archived {
                assert!(result.is_err());
                assert!(!shard(tmp.path(), path).unwrap().exists());
            } else {
                assert_eq!(result.unwrap()["ok"], true);
            }
        }
    }

    #[test]
    fn conditional_write_blocks_stale_and_deleted_and_external_edits() {
        let tmp = tempfile::tempdir().unwrap();
        let cfg = LockConfig {
            timeout_ms: 1000,
            stale_ms: 500,
        };
        let path = "items/item_01J00000000000000000000001.json";

        let v1 = json!({"id":"item_01J00000000000000000000001","revision":1,"notes":"","dueAt":null,"deletedAt":null}).to_string();
        let r1 = conditional_write(tmp.path(), path, &v1, &json!({"mode":"create"}), cfg).unwrap();
        assert_eq!(r1["ok"], true);
        let h1 = r1["hash"].as_str().unwrap().to_string();

        // Duplicate create fails with exists
        let dup = conditional_write(tmp.path(), path, &v1, &json!({"mode":"create"}), cfg).unwrap();
        assert_eq!(dup["ok"], false);
        assert_eq!(dup["reason"], "exists");

        // Update with matching revision + hash succeeds
        let v2a = json!({"id":"item_01J00000000000000000000001","revision":2,"notes":"note by A","dueAt":null,"deletedAt":null}).to_string();
        let r2 = conditional_write(
            tmp.path(),
            path,
            &v2a,
            &json!({"mode":"update","revision":1,"hash":h1,"baseDeletedAt":null}),
            cfg,
        )
        .unwrap();
        assert_eq!(r2["ok"], true);
        let h2 = r2["hash"].as_str().unwrap().to_string();

        // Stale update from rev 1 fails with conflict and returns rev 2
        let v2b = json!({"id":"item_01J00000000000000000000001","revision":2,"notes":"","dueAt":"2027-01-01","deletedAt":null}).to_string();
        let stale = conditional_write(
            tmp.path(),
            path,
            &v2b,
            &json!({"mode":"update","revision":1,"hash":h1,"baseDeletedAt":null}),
            cfg,
        )
        .unwrap();
        assert_eq!(stale["ok"], false);
        assert_eq!(stale["reason"], "conflict");
        assert_eq!(stale["currentRevision"], 2);
        assert_eq!(stale["currentHash"], h2);

        // External edit without bumping revision is caught via hash mismatch
        let ext = json!({"id":"item_01J00000000000000000000001","revision":2,"notes":"external edit","dueAt":null,"deletedAt":null}).to_string();
        atomic_with_lock(&shard(tmp.path(), path).unwrap(), &ext, cfg).unwrap();
        let v3 = json!({"id":"item_01J00000000000000000000001","revision":3,"notes":"my edit","dueAt":null,"deletedAt":null}).to_string();
        let ext_conflict = conditional_write(
            tmp.path(),
            path,
            &v3,
            &json!({"mode":"update","revision":2,"hash":h2,"baseDeletedAt":null}),
            cfg,
        )
        .unwrap();
        assert_eq!(ext_conflict["ok"], false);
        assert_eq!(ext_conflict["reason"], "conflict");

        // Soft delete blocks stale update with reason = deleted
        let ext_hash = ext_conflict["currentHash"].as_str().unwrap();
        let v3_del = json!({"id":"item_01J00000000000000000000001","revision":3,"notes":"external edit","dueAt":null,"deletedAt":"2026-12-16T00:00:00.000Z"}).to_string();
        let r3 = conditional_write(
            tmp.path(),
            path,
            &v3_del,
            &json!({"mode":"update","revision":2,"hash":ext_hash,"baseDeletedAt":null}),
            cfg,
        )
        .unwrap();
        assert_eq!(r3["ok"], true);
        let h3 = r3["hash"].as_str().unwrap();

        let del_conflict = conditional_write(
            tmp.path(),
            path,
            &v3,
            &json!({"mode":"update","revision":2,"hash":ext_hash,"baseDeletedAt":null}),
            cfg,
        )
        .unwrap();
        assert_eq!(del_conflict["ok"], false);
        assert_eq!(del_conflict["reason"], "deleted");

        // Explicit restore with allowDeleted=true succeeds
        let v4 = json!({"id":"item_01J00000000000000000000001","revision":4,"notes":"restored","dueAt":null,"deletedAt":null}).to_string();
        let blocked=conditional_write(tmp.path(),path,&v4,&json!({"mode":"update","revision":3,"hash":h3,"baseDeletedAt":"2026-12-16T00:00:00.000Z"}),cfg).unwrap();
        assert_eq!(blocked["reason"], "deleted");
        let r4 = conditional_write(
            tmp.path(),
            path,
            &v4,
            &json!({"mode":"update","revision":3,"hash":h3,"baseDeletedAt":"2026-12-16T00:00:00.000Z","allowDeleted":true}),
            cfg,
        )
        .unwrap();
        assert_eq!(r4["ok"], true);
    }

    #[test]
    fn stale_lock_is_reclaimed_and_busy_lock_returns_busy() {
        let tmp = tempfile::tempdir().unwrap();
        let path = "items/item_01J00000000000000000000002.json";
        let file = shard(tmp.path(), path).unwrap();
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        let lock = append_suffix(&file, ".lock");

        // Fresh lock held -> returns busy on short timeout
        fs::write(
            &lock,
            json!({"pid": 999999, "owner": "other", "createdAt": now_ms()}).to_string(),
        )
        .unwrap();
        let busy = conditional_write(
            tmp.path(),
            path,
            &json!({"id":"item_01J00000000000000000000002","revision":1}).to_string(),
            &json!({"mode":"create"}),
            LockConfig {
                timeout_ms: 80,
                stale_ms: 10000,
            },
        )
        .unwrap();
        assert_eq!(busy["ok"], false);
        assert_eq!(busy["reason"], "busy");

        // Stale lock -> reclaimed automatically
        fs::write(
            &lock,
            json!({"pid": 999999, "owner": "dead", "createdAt": now_ms().saturating_sub(5000)})
                .to_string(),
        )
        .unwrap();
        let ok = conditional_write(
            tmp.path(),
            path,
            &json!({"id":"item_01J00000000000000000000002","revision":1}).to_string(),
            &json!({"mode":"create"}),
            LockConfig {
                timeout_ms: 1000,
                stale_ms: 100,
            },
        )
        .unwrap();
        assert_eq!(ok["ok"], true);
        assert!(!lock.exists());
    }

    #[test]
    fn corrupt_target_stops_overwrite() {
        let tmp = tempfile::tempdir().unwrap();
        let path = "items/item_01J00000000000000000000003.json";
        let file = shard(tmp.path(), path).unwrap();
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        fs::write(&file, "{broken json").unwrap();

        let res = conditional_write(
            tmp.path(),
            path,
            &json!({"id":"item_01J00000000000000000000003","revision":2}).to_string(),
            &json!({"mode":"update","revision":1}),
            LockConfig::default(),
        )
        .unwrap();
        assert_eq!(res["ok"], false);
        assert_eq!(res["reason"], "corrupt");
        assert_eq!(fs::read_to_string(&file).unwrap(), "{broken json");
    }
}
