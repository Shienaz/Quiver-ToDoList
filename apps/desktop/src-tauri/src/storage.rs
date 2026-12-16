use serde_json::{json, Value};
use std::{
    ffi::OsString,
    fs::{self, OpenOptions},
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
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

pub fn sha256_hex(data: &[u8]) -> String {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];

    let bit_len = (data.len() as u64) * 8;
    let mut padded = Vec::with_capacity(((data.len() + 9 + 63) / 64) * 64);
    padded.extend_from_slice(data);
    padded.push(0x80);
    while (padded.len() + 8) % 64 != 0 {
        padded.push(0);
    }
    padded.extend_from_slice(&bit_len.to_be_bytes());

    let mut h: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];

    for chunk in padded.chunks_exact(64) {
        let mut w = [0u32; 64];
        for i in 0..16 {
            w[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = w[i - 15].rotate_right(7) ^ w[i - 15].rotate_right(18) ^ (w[i - 15] >> 3);
            let s1 = w[i - 2].rotate_right(17) ^ w[i - 2].rotate_right(19) ^ (w[i - 2] >> 10);
            w[i] = w[i - 16]
                .wrapping_add(s0)
                .wrapping_add(w[i - 7])
                .wrapping_add(s1);
        }
        let [mut a, mut b, mut c, mut d, mut e, mut f, mut g, mut hh] = h;
        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ ((!e) & g);
            let t1 = hh
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(w[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let t2 = s0.wrapping_add(maj);

            hh = g;
            g = f;
            f = e;
            e = d.wrapping_add(t1);
            d = c;
            c = b;
            b = a;
            a = t1.wrapping_add(t2);
        }
        h[0] = h[0].wrapping_add(a);
        h[1] = h[1].wrapping_add(b);
        h[2] = h[2].wrapping_add(c);
        h[3] = h[3].wrapping_add(d);
        h[4] = h[4].wrapping_add(e);
        h[5] = h[5].wrapping_add(f);
        h[6] = h[6].wrapping_add(g);
        h[7] = h[7].wrapping_add(hh);
    }

    let mut out = String::with_capacity(64);
    for word in h {
        use std::fmt::Write as _;
        let _ = write!(&mut out, "{:08x}", word);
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

enum LockError {
    Busy,
    Io(std::io::Error),
}

struct FileLockGuard {
    lock_path: PathBuf,
    owner: String,
}

impl Drop for FileLockGuard {
    fn drop(&mut self) {
        if let Ok(raw) = fs::read_to_string(&self.lock_path) {
            if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                if val.get("owner").and_then(|v| v.as_str()) == Some(self.owner.as_str()) {
                    let _ = fs::remove_file(&self.lock_path);
                }
            }
        }
    }
}

fn try_reclaim_stale_lock(lock_path: &Path, stale_ms: u64) -> bool {
    let created_from_json = fs::read_to_string(lock_path)
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .and_then(|v| v.get("createdAt").and_then(|t| t.as_u64()));

    let mtime_ms = fs::metadata(lock_path)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64);

    let Some(ts) = created_from_json.or(mtime_ms) else {
        return false;
    };

    let age = now_ms().saturating_sub(ts);
    if age <= stale_ms {
        return false;
    }

    let stale_tmp = append_suffix(lock_path, &format!(".stale.{}", unique_owner()));
    if fs::rename(lock_path, &stale_tmp).is_ok() {
        let _ = fs::remove_file(&stale_tmp);
        return true;
    }
    false
}

fn acquire_file_lock(path: &Path, cfg: LockConfig) -> Result<FileLockGuard, LockError> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(LockError::Io)?;
    }
    let lock_path = append_suffix(path, ".lock");
    let owner = unique_owner();
    let deadline = Instant::now() + Duration::from_millis(cfg.timeout_ms);
    let mut attempt: u64 = 0;

    loop {
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&lock_path)
        {
            Ok(mut file) => {
                let payload = json!({
                    "pid": std::process::id(),
                    "owner": owner,
                    "createdAt": now_ms()
                })
                .to_string();
                if let Err(e) = file
                    .write_all(payload.as_bytes())
                    .and_then(|_| file.sync_all())
                {
                    drop(file);
                    let _ = fs::remove_file(&lock_path);
                    return Err(LockError::Io(e));
                }
                return Ok(FileLockGuard { lock_path, owner });
            }
            Err(e) if e.kind() == ErrorKind::AlreadyExists => {
                if try_reclaim_stale_lock(&lock_path, cfg.stale_ms) {
                    continue;
                }
            }
            Err(e) if e.kind() == ErrorKind::PermissionDenied => {
                // Transient on Windows during concurrent lock removal/rename.
            }
            Err(e) => return Err(LockError::Io(e)),
        }

        if Instant::now() >= deadline {
            return Err(LockError::Busy);
        }
        attempt += 1;
        let wait_ms = (10 + attempt * 5).min(50) + (now_ms() % 10);
        thread::sleep(Duration::from_millis(wait_ms));
    }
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

pub fn atomic_locked(path: &Path, value: &str) -> ResultQ<()> {
    let parent = path.parent().ok_or("invalid path")?;
    fs::create_dir_all(parent)?;
    let mut f = tempfile::NamedTempFile::new_in(parent)?;
    f.write_all(value.as_bytes())?;
    f.as_file().sync_all()?;

    let mut attempt: u64 = 0;
    loop {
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
    let _guard = match acquire_file_lock(path, cfg) {
        Ok(g) => g,
        Err(LockError::Busy) => return Err("文件正被另一端占用，请稍后重试".into()),
        Err(LockError::Io(e)) => return Err(e.into()),
    };
    atomic_locked(path, value)
}

pub fn remove_with_lock(root: &Path, rel_path: &str, cfg: LockConfig) -> ResultQ<()> {
    let file = shard(root, rel_path)?;
    let _guard = match acquire_file_lock(&file, cfg) {
        Ok(g) => g,
        Err(LockError::Busy) => return Err("文件正被另一端占用，请稍后重试".into()),
        Err(LockError::Io(e)) => return Err(e.into()),
    };
    match fs::remove_file(file) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.into()),
    }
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

    let _guard = match acquire_file_lock(&file, cfg) {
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

    let current_text = read_text_retry(&file)?;
    let (next_rev, _, next_valid) = parse_version_header(next_text);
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

    match mode {
        "unconditional" => {
            atomic_locked(&file, next_text)?;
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
            atomic_locked(&file, next_text)?;
            Ok(json!({
                "ok": true,
                "text": next_text,
                "hash": next_hash,
                "revision": next_rev,
            }))
        }
        "update" => {
            let Some(cur) = current_text.as_deref() else {
                return Ok(reject(
                    "deleted",
                    None,
                    None,
                    None,
                    "此任务已在另一端删除",
                ));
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
            let base_deleted = expect
                .get("baseDeletedAt")
                .and_then(|v| v.as_str())
                .is_some();
            let allow_deleted = expect
                .get("allowDeleted")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);

            let rev_match = cur_rev == exp_rev;
            let hash_match = exp_hash.map(|h| h == ch).unwrap_or(true);
            let deleted_changed_to_deleted =
                cur_deleted_at.is_some() && !base_deleted && !allow_deleted;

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

            atomic_locked(&file, next_text)?;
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
            json!({"pid": 999999, "owner": "dead", "createdAt": now_ms().saturating_sub(5000)}).to_string(),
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
