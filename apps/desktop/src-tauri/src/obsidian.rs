use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
};

use crate::{is_safe_url, normalize_local_path, spawn_open};

const OBSIDIAN_MAX_FILES: usize = 2000;
const OBSIDIAN_MAX_FILE_BYTES: u64 = 2 * 1024 * 1024;
const OBSIDIAN_MAX_DEPTH: usize = 16;

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut out = String::with_capacity(64);
    for b in digest {
        out.push_str(&format!("{b:02x}"));
    }
    out
}

fn strip_unc_prefix(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        let s = path.to_string_lossy();
        if let Some(rest) = s.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{rest}"));
        }
        if let Some(rest) = s.strip_prefix(r"\\?\") {
            return PathBuf::from(rest);
        }
    }
    path.to_path_buf()
}

fn path_key(path: &Path) -> String {
    let clean = strip_unc_prefix(path);
    #[cfg(windows)]
    {
        clean.to_string_lossy().to_lowercase()
    }
    #[cfg(not(windows))]
    {
        clean.to_string_lossy().into_owned()
    }
}

fn same_or_inside(canon_root: &Path, canon_target: &Path) -> bool {
    let root_clean = strip_unc_prefix(canon_root);
    let target_clean = strip_unc_prefix(canon_target);
    let root_comps: Vec<String> = root_clean
        .components()
        .map(|c| {
            let s = c.as_os_str().to_string_lossy();
            #[cfg(windows)]
            {
                s.to_lowercase()
            }
            #[cfg(not(windows))]
            {
                s.into_owned()
            }
        })
        .collect();
    let target_comps: Vec<String> = target_clean
        .components()
        .map(|c| {
            let s = c.as_os_str().to_string_lossy();
            #[cfg(windows)]
            {
                s.to_lowercase()
            }
            #[cfg(not(windows))]
            {
                s.into_owned()
            }
        })
        .collect();
    target_comps.len() >= root_comps.len() && target_comps[..root_comps.len()] == root_comps[..]
}

fn relative_posix(base: &Path, target: &Path) -> Option<String> {
    let base_clean = strip_unc_prefix(base);
    let target_clean = strip_unc_prefix(target);
    let base_comps: Vec<String> = base_clean
        .components()
        .map(|c| c.as_os_str().to_string_lossy().into_owned())
        .collect();
    let target_comps: Vec<String> = target_clean
        .components()
        .map(|c| c.as_os_str().to_string_lossy().into_owned())
        .collect();
    if target_comps.len() < base_comps.len() {
        return None;
    }
    for (a, b) in base_comps.iter().zip(target_comps.iter()) {
        #[cfg(windows)]
        if a.to_lowercase() != b.to_lowercase() {
            return None;
        }
        #[cfg(not(windows))]
        if a != b {
            return None;
        }
    }
    Some(target_comps[base_comps.len()..].join("/"))
}

fn is_always_excluded_segment(seg: &str) -> bool {
    matches!(
        seg.to_ascii_lowercase().as_str(),
        ".git" | ".obsidian" | ".trash" | "node_modules"
    )
}

fn normalize_rel_posix(raw: &str) -> String {
    let replaced = raw.trim().replace('\\', "/");
    let trimmed = replaced.trim_matches('/');
    let mut out = String::with_capacity(trimmed.len());
    let mut prev_slash = false;
    for ch in trimmed.chars() {
        if ch == '/' {
            if !prev_slash {
                out.push('/');
                prev_slash = true;
            }
        } else {
            out.push(ch);
            prev_slash = false;
        }
    }
    out
}

fn normalize_exclude_dirs(raw: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for item in raw {
        let clean = normalize_rel_posix(item);
        if clean.is_empty() {
            continue;
        }
        if clean
            .split('/')
            .any(|s| s.is_empty() || s == "." || s == "..")
        {
            continue;
        }
        let key = clean.to_lowercase();
        if seen.insert(key) {
            out.push(clean);
        }
    }
    out
}

fn is_path_excluded(rel_posix: &str, exclude_dirs: &[String]) -> bool {
    let clean = normalize_rel_posix(rel_posix);
    if clean.is_empty() {
        return false;
    }
    let segs: Vec<&str> = clean.split('/').collect();
    if segs
        .iter()
        .any(|s| *s == ".." || is_always_excluded_segment(s))
    {
        return true;
    }
    let lower = clean.to_lowercase();
    let lower_segs: Vec<String> = segs.iter().map(|s| s.to_lowercase()).collect();
    for ex in normalize_exclude_dirs(exclude_dirs) {
        let ex_lower = ex.to_lowercase();
        if !ex_lower.contains('/') {
            if lower_segs.iter().any(|s| s == &ex_lower) {
                return true;
            }
        } else if lower == ex_lower || lower.starts_with(&format!("{ex_lower}/")) {
            return true;
        }
    }
    false
}

fn is_valid_calendar_date(s: &str) -> bool {
    let bytes = s.as_bytes();
    if bytes.len() != 10 || bytes[4] != b'-' || bytes[7] != b'-' {
        return false;
    }
    let Ok(y) = s[0..4].parse::<i32>() else {
        return false;
    };
    let Ok(mo) = s[5..7].parse::<u32>() else {
        return false;
    };
    let Ok(d) = s[8..10].parse::<u32>() else {
        return false;
    };
    if !(1..=12).contains(&mo) || d < 1 {
        return false;
    }
    let leap = (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0);
    let max_day = match mo {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if leap {
                29
            } else {
                28
            }
        }
        _ => return false,
    };
    d <= max_day
}

fn collapse_ascii_ws(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut in_ws = false;
    for ch in s.chars() {
        if ch == ' ' || ch == '\t' {
            if !in_ws {
                out.push(' ');
                in_ws = true;
            }
        } else {
            out.push(ch);
            in_ws = false;
        }
    }
    out.trim().to_string()
}

fn strip_html_comments(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(start) = rest.find("<!--") {
        out.push_str(&rest[..start]);
        if let Some(end) = rest[start + 4..].find("-->") {
            out.push(' ');
            rest = &rest[start + 4 + end + 3..];
        } else {
            out.push_str(&rest[start..]);
            return out;
        }
    }
    out.push_str(rest);
    out
}

fn find_dv_due(s: &str) -> Option<(usize, usize, String)> {
    let lower = s.to_ascii_lowercase();
    let mut search_from = 0;
    while let Some(pos) = lower[search_from..].find("[due::") {
        let abs = search_from + pos;
        let after = &s[abs + 6..];
        if let Some(close) = after.find(']') {
            let inner = after[..close].trim();
            if is_valid_calendar_date(inner) {
                return Some((abs, abs + 6 + close + 1, inner.to_string()));
            }
        }
        search_from = abs + 6;
    }
    None
}

fn find_emoji_due(s: &str) -> Option<(usize, usize, String)> {
    let marker = "📅";
    let mut search_from = 0;
    while let Some(pos) = s[search_from..].find(marker) {
        let abs = search_from + pos;
        let after = &s[abs + marker.len()..];
        let ws_len: usize = after
            .chars()
            .take_while(|c| c.is_whitespace())
            .map(char::len_utf8)
            .sum();
        let date_part = &after[ws_len..];
        if date_part.len() >= 10 && date_part.is_char_boundary(10) {
            let cand = &date_part[..10];
            if is_valid_calendar_date(cand) {
                return Some((abs, abs + marker.len() + ws_len + 10, cand.to_string()));
            }
        }
        search_from = abs + marker.len();
    }
    None
}

fn is_tag_boundary(ch: Option<char>) -> bool {
    matches!(
        ch,
        None | Some(' ' | '\t' | '\r' | '\n' | '(' | '[' | '（' | '【')
    )
}

fn is_tag_stop(ch: char) -> bool {
    matches!(
        ch,
        ' ' | '\t'
            | '\r'
            | '\n'
            | '#'
            | ','
            | ';'
            | ':'
            | '.'
            | '!'
            | '?'
            | ')'
            | '('
            | ']'
            | '['
            | '}'
            | '{'
            | '"'
            | '\''
            | '`'
            | '，'
            | '。'
            | '！'
            | '？'
            | '；'
            | '：'
            | '）'
            | '（'
            | '】'
            | '【'
            | '《'
            | '》'
    )
}

fn extract_task_meta(body: &str) -> (String, Vec<String>, Option<String>) {
    let mut clean = strip_html_comments(body);
    let mut due_at = None;
    if let Some((start, end, date)) = find_dv_due(&clean) {
        due_at = Some(date);
        clean.replace_range(start..end, " ");
    } else if let Some((start, end, date)) = find_emoji_due(&clean) {
        due_at = Some(date);
        clean.replace_range(start..end, " ");
    }

    let chars: Vec<char> = clean.chars().collect();
    let mut tags = Vec::new();
    let mut seen = HashSet::new();
    let mut in_code = false;
    let mut i = 0;
    while i < chars.len() {
        let ch = chars[i];
        if ch == '`' {
            in_code = !in_code;
            i += 1;
            continue;
        }
        if in_code || ch != '#' {
            i += 1;
            continue;
        }
        let prev = if i == 0 { None } else { Some(chars[i - 1]) };
        if !is_tag_boundary(prev) {
            i += 1;
            continue;
        }
        let mut j = i + 1;
        while j < chars.len() && !is_tag_stop(chars[j]) {
            j += 1;
        }
        let tag: String = chars[i + 1..j].iter().collect();
        if !tag.is_empty() && !tag.chars().all(|c| c.is_ascii_digit()) && seen.insert(tag.clone()) {
            tags.push(tag);
        }
        i = j;
    }

    let collapsed = collapse_ascii_ws(&clean);
    let title = if collapsed.is_empty() {
        body.trim().to_string()
    } else {
        collapsed
    };
    (title, tags, due_at)
}

fn parse_fence_open(line: &str) -> Option<(char, usize)> {
    let trimmed = line.trim_start_matches([' ', '\t']);
    let first = trimmed.chars().next()?;
    if first != '`' && first != '~' {
        return None;
    }
    let len = trimmed.chars().take_while(|&c| c == first).count();
    if len < 3 {
        return None;
    }
    let rest = &trimmed[len..];
    if first == '`' && rest.contains('`') {
        return None;
    }
    Some((first, len))
}

fn is_fence_close(line: &str, fence: (char, usize)) -> bool {
    let trimmed = line.trim_start_matches([' ', '\t']);
    let len = trimmed.chars().take_while(|&c| c == fence.0).count();
    if len < fence.1 {
        return false;
    }
    trimmed[len..].trim().is_empty()
}

fn parse_heading(line: &str) -> Option<(usize, String)> {
    let level = line.bytes().take_while(|&b| b == b'#').count();
    if !(1..=6).contains(&level) {
        return None;
    }
    let rest = &line[level..];
    let first = rest.chars().next()?;
    if first != ' ' && first != '\t' {
        return None;
    }
    let body = rest.trim_start_matches([' ', '\t']);
    if body.is_empty() {
        return None;
    }
    let mut text = body.trim_end_matches([' ', '\t']);
    if let Some(stripped) = text.strip_suffix('#') {
        let before_hashes = stripped.trim_end_matches('#');
        if before_hashes.ends_with([' ', '\t']) {
            text = before_hashes.trim_end_matches([' ', '\t']);
        }
    }
    Some((level, text.trim().to_string()))
}

fn parse_task_line(line: &str) -> Option<(usize, char, &str)> {
    let indent_bytes = line
        .bytes()
        .take_while(|&b| b == b' ' || b == b'\t')
        .count();
    let indent_str = &line[..indent_bytes];
    let mut indent = 0;
    for b in indent_str.bytes() {
        indent += if b == b'\t' { 2 } else { 1 };
    }
    let rest = &line[indent_bytes..];
    let after_bullet = if let Some(r) = rest
        .strip_prefix('-')
        .or_else(|| rest.strip_prefix('*'))
        .or_else(|| rest.strip_prefix('+'))
    {
        r
    } else {
        let digits = rest.bytes().take_while(|b| b.is_ascii_digit()).count();
        if digits == 0 {
            return None;
        }
        let after_digits = &rest[digits..];
        after_digits
            .strip_prefix('.')
            .or_else(|| after_digits.strip_prefix(')'))?
    };

    let ws1 = after_bullet
        .bytes()
        .take_while(|&b| b == b' ' || b == b'\t')
        .count();
    if ws1 == 0 {
        return None;
    }
    let after_ws1 = &after_bullet[ws1..];
    let bytes = after_ws1.as_bytes();
    if bytes.len() < 4 || bytes[0] != b'[' || bytes[2] != b']' {
        return None;
    }
    let mark = bytes[1] as char;
    if !matches!(mark, ' ' | 'x' | 'X' | '/' | '-') {
        return None;
    }
    let after_box = &after_ws1[3..];
    let ws2 = after_box
        .bytes()
        .take_while(|&b| b == b' ' || b == b'\t')
        .count();
    if ws2 == 0 {
        return None;
    }
    let body = &after_box[ws2..];
    if body.is_empty() {
        return None;
    }
    Some((indent, mark, body))
}

#[derive(Clone)]
struct IndexedTask {
    source_id: String,
    relative_path: String,
    line: usize,
    heading: String,
    title: String,
    raw_line: String,
    status: &'static str,
    is_subtask: bool,
    tags: Vec<String>,
    due_at: Option<String>,
    line_hash: String,
    text_hash: String,
    context_hash: String,
    file_hash: String,
    vault_name: Option<String>,
    vault_rel_path: Option<String>,
}

impl IndexedTask {
    fn to_json(&self) -> Value {
        let mut obj = serde_json::Map::new();
        obj.insert("sourceId".into(), json!(self.source_id));
        obj.insert("relativePath".into(), json!(self.relative_path));
        obj.insert("line".into(), json!(self.line));
        obj.insert("heading".into(), json!(self.heading));
        obj.insert("title".into(), json!(self.title));
        obj.insert("rawLine".into(), json!(self.raw_line));
        obj.insert("status".into(), json!(self.status));
        obj.insert("isSubtask".into(), json!(self.is_subtask));
        obj.insert("tags".into(), json!(self.tags));
        obj.insert("dueAt".into(), json!(self.due_at));
        obj.insert("lineHash".into(), json!(self.line_hash));
        obj.insert("textHash".into(), json!(self.text_hash));
        obj.insert("contextHash".into(), json!(self.context_hash));
        obj.insert("fileHash".into(), json!(self.file_hash));
        if let Some(v) = &self.vault_name {
            obj.insert("vaultName".into(), json!(v));
        }
        if let Some(v) = &self.vault_rel_path {
            obj.insert("vaultRelPath".into(), json!(v));
        }
        Value::Object(obj)
    }
}

#[derive(Clone)]
struct ScannedFile {
    relative_path: String,
    abs_path: String,
    file_hash: String,
    tasks: Vec<IndexedTask>,
    vault_name: Option<String>,
    vault_rel_path: Option<String>,
}

#[derive(Clone)]
struct Candidate {
    relative_path: String,
    abs_path: String,
    line: usize,
    heading: String,
    raw_line: String,
    status: &'static str,
    line_hash: String,
    text_hash: String,
    context_hash: String,
    file_hash: String,
    vault_name: Option<String>,
    vault_rel_path: Option<String>,
}

impl Candidate {
    fn from_task(file: &ScannedFile, t: &IndexedTask) -> Self {
        Self {
            relative_path: file.relative_path.clone(),
            abs_path: file.abs_path.clone(),
            line: t.line,
            heading: t.heading.clone(),
            raw_line: t.raw_line.clone(),
            status: t.status,
            line_hash: t.line_hash.clone(),
            text_hash: t.text_hash.clone(),
            context_hash: t.context_hash.clone(),
            file_hash: file.file_hash.clone(),
            vault_name: file.vault_name.clone(),
            vault_rel_path: file.vault_rel_path.clone(),
        }
    }

    fn to_json(&self) -> Value {
        let mut obj = serde_json::Map::new();
        obj.insert("relativePath".into(), json!(self.relative_path));
        obj.insert("absPath".into(), json!(self.abs_path));
        obj.insert("line".into(), json!(self.line));
        obj.insert("heading".into(), json!(self.heading));
        obj.insert("rawLine".into(), json!(self.raw_line));
        obj.insert("status".into(), json!(self.status));
        obj.insert("lineHash".into(), json!(self.line_hash));
        obj.insert("textHash".into(), json!(self.text_hash));
        obj.insert("contextHash".into(), json!(self.context_hash));
        obj.insert("fileHash".into(), json!(self.file_hash));
        if let Some(v) = &self.vault_name {
            obj.insert("vaultName".into(), json!(v));
        }
        if let Some(v) = &self.vault_rel_path {
            obj.insert("vaultRelPath".into(), json!(v));
        }
        Value::Object(obj)
    }
}

fn parse_markdown_tasks(
    content: &str,
    source_id: &str,
    relative_path: &str,
    file_hash: &str,
    vault_name: Option<&str>,
    vault_rel_path: Option<&str>,
) -> Vec<IndexedTask> {
    let normalized = content.strip_prefix('\u{FEFF}').unwrap_or(content);
    let lines: Vec<&str> = normalized
        .split('\n')
        .map(|l| l.strip_suffix('\r').unwrap_or(l))
        .collect();
    let mut out = Vec::new();
    let mut headings: Vec<(usize, String)> = Vec::new();
    let mut in_frontmatter = false;
    let mut fence: Option<(char, usize)> = None;
    let mut in_html_comment = false;

    for (idx, &line) in lines.iter().enumerate() {
        let trimmed = line.trim();
        if idx == 0 && trimmed == "---" {
            in_frontmatter = true;
            continue;
        }
        if in_frontmatter {
            if trimmed == "---" || trimmed == "..." {
                in_frontmatter = false;
            }
            continue;
        }
        if let Some(active_fence) = fence {
            if is_fence_close(line, active_fence) {
                fence = None;
            }
            continue;
        }
        if let Some(opened) = parse_fence_open(line) {
            fence = Some(opened);
            continue;
        }
        if in_html_comment {
            if line.contains("-->") {
                in_html_comment = false;
            }
            continue;
        }
        if let Some((level, text)) = parse_heading(line) {
            while headings.last().is_some_and(|(l, _)| *l >= level) {
                headings.pop();
            }
            if !text.is_empty() {
                headings.push((level, text));
            }
            continue;
        }
        if let Some((indent, mark, body)) = parse_task_line(line) {
            let status = match mark {
                ' ' => "todo",
                '/' => "in_progress",
                '-' => "archived",
                _ => "done",
            };
            let (title, tags, due_at) = extract_task_meta(body);
            let mut prev_non_empty = "";
            let start = idx.saturating_sub(3);
            for p in (start..idx).rev() {
                let t = lines[p].trim();
                if !t.is_empty() {
                    prev_non_empty = t;
                    break;
                }
            }
            let mut next_non_empty = "";
            let end = (idx + 3).min(lines.len().saturating_sub(1));
            for n in (idx + 1)..=end {
                let t = lines[n].trim();
                if !t.is_empty() {
                    next_non_empty = t;
                    break;
                }
            }
            let heading = headings
                .iter()
                .map(|(_, h)| h.as_str())
                .collect::<Vec<_>>()
                .join(" / ");
            let line_hash = sha256_hex(trimmed.as_bytes());
            let text_hash = sha256_hex(collapse_ascii_ws(body).as_bytes());
            let ctx = format!("{prev_non_empty}\n{next_non_empty}");
            let context_hash = sha256_hex(ctx.as_bytes());
            out.push(IndexedTask {
                source_id: source_id.to_string(),
                relative_path: relative_path.to_string(),
                line: idx + 1,
                heading,
                title,
                raw_line: line.to_string(),
                status,
                is_subtask: indent >= 2,
                tags,
                due_at,
                line_hash,
                text_hash,
                context_hash,
                file_hash: file_hash.to_string(),
                vault_name: vault_name.map(str::to_string),
                vault_rel_path: vault_rel_path.map(str::to_string),
            });
            continue;
        }
        if let Some(open_idx) = line.find("<!--") {
            if !line[open_idx + 4..].contains("-->") {
                in_html_comment = true;
            }
        }
    }
    out
}

fn detect_vault(canon_root: &Path, override_name: Option<&str>) -> (Option<String>, String) {
    let override_clean = override_name.map(str::trim).filter(|s| !s.is_empty());
    let mut dir = strip_unc_prefix(canon_root);
    for _ in 0..OBSIDIAN_MAX_DEPTH {
        if fs::metadata(dir.join(".obsidian")).is_ok_and(|m| m.is_dir()) {
            let name = override_clean.map(str::to_string).or_else(|| {
                dir.file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .filter(|s| !s.is_empty())
            });
            let prefix = relative_posix(&dir, canon_root)
                .map(|r| normalize_rel_posix(&r))
                .unwrap_or_default();
            return (name, prefix);
        }
        if !dir.pop() {
            break;
        }
    }
    (override_clean.map(str::to_string), String::new())
}

fn make_vault_rel(
    vault_name: Option<&str>,
    vault_rel_prefix: &str,
    rel_posix: &str,
) -> Option<String> {
    vault_name?;
    if vault_rel_prefix.is_empty() {
        Some(rel_posix.to_string())
    } else {
        Some(format!("{vault_rel_prefix}/{rel_posix}"))
    }
}

fn resolve_canonical_folder(folder_path: &str) -> Result<PathBuf, String> {
    let Some(normalized) = normalize_local_path(folder_path) else {
        return Err("请输入绝对路径或以 ~ 开头的目录路径".into());
    };
    let meta = fs::metadata(&normalized).map_err(|_| "所选 Obsidian 目录不存在或无法访问")?;
    if !meta.is_dir() {
        return Err("所选路径不是文件夹".into());
    }
    fs::canonicalize(&normalized).map_err(|_| "所选 Obsidian 目录不存在或无法访问".into())
}

struct CollectedVault {
    canon_root: PathBuf,
    vault_name: Option<String>,
    files: Vec<ScannedFile>,
    excluded_entries: usize,
    skipped_symlinks: usize,
    truncated: bool,
}

fn collect_markdown_files(
    source_id: &str,
    folder_path: &str,
    exclude_dirs: &[String],
    vault_override: Option<&str>,
) -> Result<CollectedVault, String> {
    let canon_root = resolve_canonical_folder(folder_path)?;
    let excludes = normalize_exclude_dirs(exclude_dirs);
    let (vault_name, vault_rel_prefix) = detect_vault(&canon_root, vault_override);

    let mut files = Vec::new();
    let mut visited = HashSet::new();
    visited.insert(path_key(&canon_root));
    let mut excluded_entries = 0usize;
    let mut skipped_symlinks = 0usize;
    let mut truncated = false;

    #[allow(clippy::too_many_arguments)]
    fn walk(
        dir: &Path,
        rel_dir: &str,
        depth: usize,
        canon_root: &Path,
        source_id: &str,
        excludes: &[String],
        vault_name: Option<&str>,
        vault_rel_prefix: &str,
        visited: &mut HashSet<String>,
        files: &mut Vec<ScannedFile>,
        excluded_entries: &mut usize,
        skipped_symlinks: &mut usize,
        truncated: &mut bool,
    ) {
        if depth > OBSIDIAN_MAX_DEPTH || files.len() >= OBSIDIAN_MAX_FILES {
            if files.len() >= OBSIDIAN_MAX_FILES {
                *truncated = true;
            }
            return;
        }
        let Ok(read_dir) = fs::read_dir(dir) else {
            return;
        };
        let mut entries: Vec<(String, PathBuf, bool)> = Vec::new();
        for item in read_dir.flatten() {
            let name = item.file_name().to_string_lossy().into_owned();
            let is_symlink = item.file_type().is_ok_and(|t| t.is_symlink());
            entries.push((name, item.path(), is_symlink));
        }
        entries.sort_by(|a, b| a.0.to_lowercase().cmp(&b.0.to_lowercase()).then(a.0.cmp(&b.0)));

        for (entry_name, full_path, is_symlink) in entries {
            if files.len() >= OBSIDIAN_MAX_FILES {
                *truncated = true;
                return;
            }
            if is_always_excluded_segment(&entry_name) {
                continue;
            }
            let rel_posix = if rel_dir.is_empty() {
                entry_name.clone()
            } else {
                format!("{rel_dir}/{entry_name}")
            };
            if is_path_excluded(&rel_posix, excludes) {
                *excluded_entries += 1;
                continue;
            }
            let canon_entry = match fs::canonicalize(&full_path) {
                Ok(p) => p,
                Err(_) => {
                    if is_symlink {
                        *skipped_symlinks += 1;
                    }
                    continue;
                }
            };
            if !same_or_inside(canon_root, &canon_entry) {
                *skipped_symlinks += 1;
                continue;
            }
            if let Some(canon_rel) = relative_posix(canon_root, &canon_entry) {
                if !canon_rel.is_empty() && is_path_excluded(&canon_rel, excludes) {
                    *excluded_entries += 1;
                    continue;
                }
            }
            let Ok(meta) = fs::metadata(&canon_entry) else {
                continue;
            };
            if meta.is_dir() {
                let key = path_key(&canon_entry);
                if visited.insert(key) {
                    walk(
                        &canon_entry,
                        &rel_posix,
                        depth + 1,
                        canon_root,
                        source_id,
                        excludes,
                        vault_name,
                        vault_rel_prefix,
                        visited,
                        files,
                        excluded_entries,
                        skipped_symlinks,
                        truncated,
                    );
                }
                continue;
            }
            if !meta.is_file() || !entry_name.to_ascii_lowercase().ends_with(".md") {
                continue;
            }
            if meta.len() > OBSIDIAN_MAX_FILE_BYTES {
                continue;
            }
            let Ok(bytes) = fs::read(&canon_entry) else {
                continue;
            };
            let Ok(content) = std::str::from_utf8(&bytes) else {
                continue;
            };
            let file_hash = sha256_hex(&bytes);
            let vault_rel = make_vault_rel(vault_name, vault_rel_prefix, &rel_posix);
            let tasks = parse_markdown_tasks(
                content,
                source_id,
                &rel_posix,
                &file_hash,
                vault_name,
                vault_rel.as_deref(),
            );
            files.push(ScannedFile {
                relative_path: rel_posix,
                abs_path: strip_unc_prefix(&canon_entry).to_string_lossy().into_owned(),
                file_hash,
                tasks,
                vault_name: vault_name.map(str::to_string),
                vault_rel_path: vault_rel,
            });
        }
    }

    walk(
        &canon_root,
        "",
        0,
        &canon_root,
        source_id,
        &excludes,
        vault_name.as_deref(),
        &vault_rel_prefix,
        &mut visited,
        &mut files,
        &mut excluded_entries,
        &mut skipped_symlinks,
        &mut truncated,
    );

    Ok(CollectedVault {
        canon_root,
        vault_name,
        files,
        excluded_entries,
        skipped_symlinks,
        truncated,
    })
}

fn parse_exclude_array(val: &Value) -> Vec<String> {
    val.as_array()
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default()
}

fn iso_now() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs();
    // Civil date conversion from Unix epoch seconds (Howard Hinnant algorithm).
    let days = (secs / 86400) as i64;
    let rem = secs % 86400;
    let hh = rem / 3600;
    let mm = (rem % 3600) / 60;
    let ss = rem % 60;
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    format!("{year:04}-{m:02}-{d:02}T{hh:02}:{mm:02}:{ss:02}.000Z")
}

pub fn scan_obsidian_source(source: &Value) -> Value {
    let source_id = source["id"].as_str().unwrap_or("").to_string();
    let folder_path = source["folderPath"].as_str().unwrap_or("");
    let exclude_dirs = parse_exclude_array(&source["excludeDirs"]);
    let vault_override = source["vaultName"].as_str();
    let scanned_at = iso_now();

    match collect_markdown_files(&source_id, folder_path, &exclude_dirs, vault_override) {
        Ok(collected) => {
            let tasks: Vec<Value> = collected
                .files
                .iter()
                .flat_map(|f| f.tasks.iter().map(IndexedTask::to_json))
                .collect();
            let mut obj = serde_json::Map::new();
            obj.insert("sourceId".into(), json!(source_id));
            obj.insert(
                "rootPath".into(),
                json!(strip_unc_prefix(&collected.canon_root).to_string_lossy()),
            );
            if let Some(v) = collected.vault_name {
                obj.insert("vaultName".into(), json!(v));
            }
            obj.insert("scannedFiles".into(), json!(collected.files.len()));
            obj.insert("excludedEntries".into(), json!(collected.excluded_entries));
            obj.insert("skippedSymlinks".into(), json!(collected.skipped_symlinks));
            obj.insert("truncated".into(), json!(collected.truncated));
            obj.insert("scannedAt".into(), json!(scanned_at));
            obj.insert("tasks".into(), Value::Array(tasks));
            Value::Object(obj)
        }
        Err(err) => json!({
            "sourceId": source_id,
            "rootPath": folder_path,
            "scannedFiles": 0,
            "excludedEntries": 0,
            "skippedSymlinks": 0,
            "truncated": false,
            "scannedAt": scanned_at,
            "tasks": [],
            "error": err
        }),
    }
}

fn narrow_candidates(
    candidates: Vec<Candidate>,
    context_hash: &str,
    heading: &str,
) -> Vec<Candidate> {
    if candidates.len() <= 1 {
        return candidates;
    }
    let by_ctx: Vec<Candidate> = candidates
        .iter()
        .filter(|c| c.context_hash == context_hash)
        .cloned()
        .collect();
    if by_ctx.len() == 1 {
        return by_ctx;
    }
    let pool = if !by_ctx.is_empty() {
        by_ctx
    } else {
        candidates
    };
    if !heading.is_empty() {
        let by_heading: Vec<Candidate> = pool
            .iter()
            .filter(|c| c.heading == heading)
            .cloned()
            .collect();
        if by_heading.len() == 1 {
            return by_heading;
        }
    }
    pool
}

fn verify_result_from_hit(
    status: &str,
    can_open: bool,
    file_changed: bool,
    line_moved: bool,
    match_kind: &str,
    hit: &Candidate,
    include_candidates: bool,
    reason: Option<String>,
) -> Value {
    let mut obj = serde_json::Map::new();
    obj.insert("status".into(), json!(status));
    obj.insert("canOpen".into(), json!(can_open));
    obj.insert("fileChanged".into(), json!(file_changed));
    obj.insert("lineMoved".into(), json!(line_moved));
    obj.insert("matchKind".into(), json!(match_kind));
    obj.insert("currentPath".into(), json!(hit.relative_path));
    obj.insert("currentAbsPath".into(), json!(hit.abs_path));
    obj.insert("currentLine".into(), json!(hit.line));
    obj.insert("currentHeading".into(), json!(hit.heading));
    obj.insert("currentRawLine".into(), json!(hit.raw_line));
    obj.insert("currentStatus".into(), json!(hit.status));
    obj.insert("currentFileHash".into(), json!(hit.file_hash));
    obj.insert("currentLineHash".into(), json!(hit.line_hash));
    obj.insert("currentTextHash".into(), json!(hit.text_hash));
    obj.insert("currentContextHash".into(), json!(hit.context_hash));
    if let Some(v) = &hit.vault_name {
        obj.insert("vaultName".into(), json!(v));
    }
    if let Some(v) = &hit.vault_rel_path {
        obj.insert("vaultRelPath".into(), json!(v));
    }
    if include_candidates {
        obj.insert("candidates".into(), json!([hit.to_json()]));
    }
    if let Some(r) = reason {
        obj.insert("reason".into(), json!(r));
    }
    Value::Object(obj)
}

pub fn verify_obsidian_note(payload: &Value) -> Value {
    let source = &payload["source"];
    let link = &payload["link"];
    let source_id = source["id"].as_str().unwrap_or("");
    let folder_path = source["folderPath"].as_str().unwrap_or("");
    let exclude_dirs = parse_exclude_array(&source["excludeDirs"]);
    let vault_override = source["vaultName"].as_str();

    let rel_raw = link["relativePath"].as_str().unwrap_or("");
    let clean_rel = normalize_rel_posix(rel_raw);
    if clean_rel.is_empty()
        || clean_rel.split('/').any(|s| s == ".." || s == ".")
    {
        return json!({
            "status": "excluded",
            "canOpen": false,
            "fileChanged": false,
            "lineMoved": false,
            "reason": "笔记相对路径非法或超出索引范围"
        });
    }
    if is_path_excluded(&clean_rel, &exclude_dirs) {
        return json!({
            "status": "excluded",
            "canOpen": false,
            "fileChanged": false,
            "lineMoved": false,
            "reason": "该笔记路径位于已排除的私密目录内或超出索引范围，已拒绝访问"
        });
    }

    let collected = match collect_markdown_files(source_id, folder_path, &exclude_dirs, vault_override) {
        Ok(c) => c,
        Err(err) => {
            return json!({
                "status": "error",
                "canOpen": false,
                "fileChanged": false,
                "lineMoved": false,
                "reason": err
            });
        }
    };

    // Reject if the original path on disk is a symlink pointing outside root or into an excluded dir.
    let mut direct = collected.canon_root.clone();
    for seg in clean_rel.split('/') {
        direct.push(seg);
    }
    if let Ok(canon_direct) = fs::canonicalize(&direct) {
        if !same_or_inside(&collected.canon_root, &canon_direct)
            || relative_posix(&collected.canon_root, &canon_direct)
                .is_some_and(|r| !r.is_empty() && is_path_excluded(&r, &exclude_dirs))
        {
            return json!({
                "status": "excluded",
                "canOpen": false,
                "fileChanged": false,
                "lineMoved": false,
                "reason": "该笔记路径位于已排除的私密目录内或超出索引范围，已拒绝访问"
            });
        }
    }

    let link_line = link["line"].as_u64().unwrap_or(0) as usize;
    let link_file_hash = link["fileHash"].as_str().unwrap_or("");
    let link_line_hash = link["lineHash"].as_str().unwrap_or("");
    let link_text_hash = link["textHash"].as_str().unwrap_or("");
    let link_context_hash = link["contextHash"].as_str().unwrap_or("");
    let link_heading = link["heading"].as_str().unwrap_or("");
    let target_rel_lower = clean_rel.to_lowercase();

    if let Some(original) = collected
        .files
        .iter()
        .find(|f| normalize_rel_posix(&f.relative_path).to_lowercase() == target_rel_lower)
    {
        let file_changed = original.file_hash != link_file_hash;
        let same_line_hits: Vec<Candidate> = original
            .tasks
            .iter()
            .filter(|t| t.line_hash == link_line_hash)
            .map(|t| Candidate::from_task(original, t))
            .collect();
        let has_exact_line = !same_line_hits.is_empty();
        let same_matches = if has_exact_line {
            same_line_hits
        } else {
            original
                .tasks
                .iter()
                .filter(|t| t.text_hash == link_text_hash)
                .map(|t| Candidate::from_task(original, t))
                .collect()
        };

        if let Some(at_line) = original.tasks.iter().find(|t| {
            t.line == link_line && (t.line_hash == link_line_hash || t.text_hash == link_text_hash)
        }) {
            let trusted = !file_changed
                || same_matches.len() <= 1
                || at_line.context_hash == link_context_hash;
            if trusted {
                let hit = Candidate::from_task(original, at_line);
                let reason = if file_changed {
                    Some("原笔记内容有改动，但对应任务行仍精确匹配".to_string())
                } else {
                    None
                };
                return verify_result_from_hit(
                    "exact",
                    true,
                    file_changed,
                    false,
                    "exact",
                    &hit,
                    false,
                    reason,
                );
            }
        }

        if !same_matches.is_empty() {
            let narrowed = narrow_candidates(same_matches, link_context_hash, link_heading);
            if narrowed.len() == 1 {
                let hit = &narrowed[0];
                return verify_result_from_hit(
                    "line-moved",
                    true,
                    file_changed,
                    true,
                    if has_exact_line {
                        "line-hash"
                    } else {
                        "text-context"
                    },
                    hit,
                    true,
                    Some(format!(
                        "原笔记中任务行已由第 {link_line} 行移至第 {} 行",
                        hit.line
                    )),
                );
            }
            let mut obj = serde_json::Map::new();
            obj.insert("status".into(), json!("ambiguous"));
            obj.insert("canOpen".into(), json!(false));
            obj.insert("fileChanged".into(), json!(file_changed));
            obj.insert("lineMoved".into(), json!(true));
            obj.insert("matchKind".into(), json!("line-hash"));
            obj.insert("currentPath".into(), json!(original.relative_path));
            obj.insert("currentAbsPath".into(), json!(original.abs_path));
            obj.insert("currentFileHash".into(), json!(original.file_hash));
            if let Some(v) = &original.vault_name {
                obj.insert("vaultName".into(), json!(v));
            }
            if let Some(v) = &original.vault_rel_path {
                obj.insert("vaultRelPath".into(), json!(v));
            }
            obj.insert(
                "candidates".into(),
                Value::Array(narrowed.iter().map(Candidate::to_json).collect()),
            );
            obj.insert(
                "reason".into(),
                json!("原笔记内存在多条相同任务行，已暂停自动跳转，请手动确认位置"),
            );
            return Value::Object(obj);
        }

        // Check if task line moved to another allowed file.
        let mut cross_line_hits = Vec::new();
        for f in &collected.files {
            if std::ptr::eq(f, original) {
                continue;
            }
            for t in &f.tasks {
                if t.line_hash == link_line_hash {
                    cross_line_hits.push(Candidate::from_task(f, t));
                }
            }
        }
        let cross_exact = !cross_line_hits.is_empty();
        let cross_hits = if cross_exact {
            cross_line_hits
        } else {
            let mut out = Vec::new();
            for f in &collected.files {
                if std::ptr::eq(f, original) {
                    continue;
                }
                for t in &f.tasks {
                    if t.text_hash == link_text_hash && t.context_hash == link_context_hash {
                        out.push(Candidate::from_task(f, t));
                    }
                }
            }
            out
        };
        if cross_hits.len() == 1 {
            let hit = &cross_hits[0];
            return json!({
                "status": "relocated",
                "canOpen": false,
                "fileChanged": true,
                "lineMoved": true,
                "matchKind": if cross_exact { "line-hash" } else { "text-context" },
                "candidates": [hit.to_json()],
                "reason": format!("原文件未找到该任务行，但在 {}:{} 找到唯一匹配，请确认后更新定位", hit.relative_path, hit.line)
            });
        }
        if cross_hits.len() > 1 {
            return json!({
                "status": "ambiguous",
                "canOpen": false,
                "fileChanged": true,
                "lineMoved": true,
                "matchKind": "line-hash",
                "candidates": cross_hits.iter().map(Candidate::to_json).collect::<Vec<_>>(),
                "reason": "原文件未找到该任务行，且目录内存在多处匹配，请手动确认目标"
            });
        }

        let mut obj = serde_json::Map::new();
        obj.insert("status".into(), json!("missing-line"));
        obj.insert("canOpen".into(), json!(true));
        obj.insert("fileChanged".into(), json!(file_changed));
        obj.insert("lineMoved".into(), json!(false));
        obj.insert("currentPath".into(), json!(original.relative_path));
        obj.insert("currentAbsPath".into(), json!(original.abs_path));
        obj.insert("currentFileHash".into(), json!(original.file_hash));
        if let Some(v) = &original.vault_name {
            obj.insert("vaultName".into(), json!(v));
        }
        if let Some(v) = &original.vault_rel_path {
            obj.insert("vaultRelPath".into(), json!(v));
        }
        obj.insert(
            "reason".into(),
            json!("原笔记仍存在，但未找到对应任务行（可能已被删除或大幅改写）；Quiver 任务已保留"),
        );
        return Value::Object(obj);
    }

    // Original file path missing: relocate ONLY by content/line hashes, NEVER by filename!
    let mut hash_candidates = Vec::new();
    for f in &collected.files {
        if f.file_hash != link_file_hash {
            continue;
        }
        let hit = f
            .tasks
            .iter()
            .find(|t| t.line == link_line && t.line_hash == link_line_hash)
            .or_else(|| f.tasks.iter().find(|t| t.line_hash == link_line_hash));
        if let Some(t) = hit {
            hash_candidates.push(Candidate::from_task(f, t));
        }
    }
    if hash_candidates.len() == 1 {
        let hit = &hash_candidates[0];
        return json!({
            "status": "relocated",
            "canOpen": false,
            "fileChanged": false,
            "lineMoved": hit.line != link_line,
            "matchKind": "file-hash",
            "candidates": [hit.to_json()],
            "reason": format!("原笔记已移动或重命名为 {}（内容哈希一致），请确认更新定位", hit.relative_path)
        });
    }
    if hash_candidates.len() > 1 {
        return json!({
            "status": "ambiguous",
            "canOpen": false,
            "fileChanged": false,
            "lineMoved": false,
            "matchKind": "file-hash",
            "candidates": hash_candidates.iter().map(Candidate::to_json).collect::<Vec<_>>(),
            "reason": "目录内存在多份内容完全相同的笔记，已暂停自动跳转，请手动选择"
        });
    }

    let mut line_hits = Vec::new();
    for f in &collected.files {
        for t in &f.tasks {
            if t.line_hash == link_line_hash {
                line_hits.push(Candidate::from_task(f, t));
            }
        }
    }
    let has_line_hits = !line_hits.is_empty();
    let content_hits = if has_line_hits {
        line_hits
    } else {
        let mut out = Vec::new();
        for f in &collected.files {
            for t in &f.tasks {
                if t.text_hash == link_text_hash && t.context_hash == link_context_hash {
                    out.push(Candidate::from_task(f, t));
                }
            }
        }
        out
    };

    if content_hits.len() == 1 {
        let hit = &content_hits[0];
        return json!({
            "status": "relocated",
            "canOpen": false,
            "fileChanged": true,
            "lineMoved": hit.line != link_line,
            "matchKind": if has_line_hits { "line-hash" } else { "text-context" },
            "candidates": [hit.to_json()],
            "reason": format!("原路径已失效，在 {}:{} 找到唯一匹配候选，请确认后更新定位", hit.relative_path, hit.line)
        });
    }
    if content_hits.len() > 1 {
        return json!({
            "status": "ambiguous",
            "canOpen": false,
            "fileChanged": true,
            "lineMoved": true,
            "matchKind": "line-hash",
            "candidates": content_hits.iter().map(Candidate::to_json).collect::<Vec<_>>(),
            "reason": "原路径已失效，且目录内找到多处匹配候选，请手动确认位置，避免误跳"
        });
    }

    json!({
        "status": "missing",
        "canOpen": false,
        "fileChanged": true,
        "lineMoved": false,
        "reason": "原笔记已移动、重命名、删除或位于已排除目录内，未找到可靠匹配；Quiver 任务已保留，不会按同名文件误跳"
    })
}

fn encode_uri_component(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.as_bytes() {
        let keep = b.is_ascii_alphanumeric()
            || matches!(b, b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')');
        if keep {
            out.push(*b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

pub fn open_obsidian_note(req: &Value) -> Value {
    let folder_path = req["folderPath"].as_str().unwrap_or("");
    let rel_raw = req["relativePath"].as_str().unwrap_or("");
    let mode = req["mode"].as_str().unwrap_or("obsidian");
    let exclude_dirs = parse_exclude_array(&req["excludeDirs"]);
    let vault_override = req["vaultName"].as_str().map(str::trim).filter(|s| !s.is_empty());
    let vault_rel_override = req["vaultRelPath"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let canon_root = match resolve_canonical_folder(folder_path) {
        Ok(p) => p,
        Err(e) => return json!({ "ok": false, "message": e }),
    };

    let clean_rel = normalize_rel_posix(rel_raw);
    if clean_rel.is_empty()
        || clean_rel.split('/').any(|s| s == ".." || s == ".")
    {
        return json!({ "ok": false, "message": "笔记路径超出所选目录范围" });
    }
    if is_path_excluded(&clean_rel, &exclude_dirs) {
        return json!({ "ok": false, "message": "该笔记位于已排除的私密目录内，已拒绝打开" });
    }

    let mut target = canon_root.clone();
    for seg in clean_rel.split('/') {
        target.push(seg);
    }
    let canon_target = match fs::canonicalize(&target) {
        Ok(p) => p,
        Err(_) => return json!({ "ok": false, "message": "笔记文件不存在或已移动，请重新核验定位" }),
    };
    if !same_or_inside(&canon_root, &canon_target) {
        return json!({ "ok": false, "message": "目标路径超出所选索引目录，已阻止打开" });
    }
    if let Some(canon_rel) = relative_posix(&canon_root, &canon_target) {
        if !canon_rel.is_empty() && is_path_excluded(&canon_rel, &exclude_dirs) {
            return json!({ "ok": false, "message": "目标笔记位于已排除的私密目录内，已拒绝打开" });
        }
    }
    if !fs::metadata(&canon_target).is_ok_and(|m| m.is_file()) {
        return json!({ "ok": false, "message": "目标路径不是有效的笔记文件" });
    }

    let clean_abs = strip_unc_prefix(&canon_target)
        .to_string_lossy()
        .into_owned();

    if mode == "obsidian" {
        let (detected_vault, vault_prefix) = detect_vault(&canon_root, vault_override);
        let vault_name = vault_override.map(str::to_string).or(detected_vault);
        let vault_rel = vault_rel_override
            .map(normalize_rel_posix)
            .or_else(|| make_vault_rel(vault_name.as_deref(), &vault_prefix, &clean_rel));
        let uri = match (vault_name.as_deref(), vault_rel.as_deref()) {
            (Some(v), Some(f)) if !v.is_empty() && !f.is_empty() => format!(
                "obsidian://open?vault={}&file={}",
                encode_uri_component(v),
                encode_uri_component(f)
            ),
            _ => format!("obsidian://open?path={}", encode_uri_component(&clean_abs)),
        };
        if !is_safe_url(&uri) {
            return json!({ "ok": false, "message": "生成的 Obsidian 链接无效" });
        }
        return match spawn_open(&uri) {
            Ok(()) => json!({ "ok": true, "via": "obsidian" }),
            Err(e) => json!({ "ok": false, "via": "obsidian", "message": format!("无法打开 Obsidian · {e}") }),
        };
    }

    match spawn_open(&clean_abs) {
        Ok(()) => json!({ "ok": true, "via": "file" }),
        Err(e) => json!({ "ok": false, "via": "file", "message": format!("打开失败 · {e}") }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn obsidian_readonly_scan_excludes_private_and_relocates_without_filename_misjump() {
        let tmp = tempfile::tempdir().unwrap();
        let vault = tmp.path().join("MyVault");
        fs::create_dir_all(vault.join(".obsidian")).unwrap();
        let research = vault.join("Research");
        let private_dir = research.join("Private");
        fs::create_dir_all(&private_dir).unwrap();

        let note_content = "---\ntags: [meta]\n---\n# 检索实验\n```md\n- [ ] 代码块内不索引\n```\n- [ ] 核对候选数量 #实验 [due:: 2027-01-15]\n  - [x] 子任务完成\n";
        let note_path = research.join("exp.md");
        fs::write(&note_path, note_content).unwrap();
        let before_hash = sha256_hex(&fs::read(&note_path).unwrap());

        fs::write(private_dir.join("diary.md"), "- [ ] 私人日记绝不索引\n").unwrap();

        let source = json!({
            "id": "obs_01J00000000000000000000001",
            "folderPath": research.to_string_lossy(),
            "excludeDirs": ["Private"]
        });

        let scanned = scan_obsidian_source(&source);
        assert_eq!(scanned["vaultName"], json!("MyVault"));
        assert_eq!(scanned["scannedFiles"], json!(1));
        assert_eq!(scanned["excludedEntries"], json!(1));
        let tasks = scanned["tasks"].as_array().unwrap();
        assert_eq!(tasks.len(), 2);
        assert_eq!(tasks[0]["title"], json!("核对候选数量 #实验"));
        assert_eq!(tasks[0]["dueAt"], json!("2027-01-15"));
        assert_eq!(tasks[0]["tags"], json!(["实验"]));
        assert_eq!(tasks[0]["heading"], json!("检索实验"));
        assert_eq!(tasks[0]["line"], json!(8));
        assert_eq!(tasks[0]["vaultRelPath"], json!("Research/exp.md"));
        assert_eq!(tasks[1]["isSubtask"], json!(true));
        assert_eq!(tasks[1]["status"], json!("done"));

        // Verify original file hash is untouched.
        assert_eq!(sha256_hex(&fs::read(&note_path).unwrap()), before_hash);

        let link = json!({
            "type": "obsidian-note",
            "sourceId": "obs_01J00000000000000000000001",
            "rootPath": research.to_string_lossy(),
            "relativePath": "exp.md",
            "line": tasks[0]["line"],
            "heading": tasks[0]["heading"],
            "rawLine": tasks[0]["rawLine"],
            "lineHash": tasks[0]["lineHash"],
            "textHash": tasks[0]["textHash"],
            "contextHash": tasks[0]["contextHash"],
            "fileHash": tasks[0]["fileHash"],
            "vaultName": "MyVault",
            "vaultRelPath": "Research/exp.md"
        });

        // Exact match before move
        let v1 = verify_obsidian_note(&json!({ "source": source, "link": link }));
        assert_eq!(v1["status"], json!("exact"));
        assert_eq!(v1["canOpen"], json!(true));

        // Move & rename file; also create a DIFFERENT file with the same name exp.md in a subfolder!
        let moved = research.join("archive").join("exp-renamed.md");
        fs::create_dir_all(moved.parent().unwrap()).unwrap();
        fs::rename(&note_path, &moved).unwrap();
        let decoy_dir = research.join("decoy");
        fs::create_dir_all(&decoy_dir).unwrap();
        fs::write(decoy_dir.join("exp.md"), "# 另一个同名文件\n- [ ] 完全不同的任务\n").unwrap();

        let v2 = verify_obsidian_note(&json!({ "source": source, "link": link }));
        assert_eq!(v2["status"], json!("relocated"));
        assert_eq!(v2["matchKind"], json!("file-hash"));
        assert_eq!(v2["canOpen"], json!(false));
        assert_eq!(v2["candidates"][0]["relativePath"], json!("archive/exp-renamed.md"));

        // Duplicate moved file -> ambiguous, must NOT auto-jump!
        fs::write(research.join("copy.md"), note_content).unwrap();
        let v3 = verify_obsidian_note(&json!({ "source": source, "link": link }));
        assert_eq!(v3["status"], json!("ambiguous"));
        assert_eq!(v3["canOpen"], json!(false));
        assert_eq!(v3["candidates"].as_array().unwrap().len(), 2);

        // Remove both real files, leave only same-name decoy -> missing, NEVER misjump to decoy!
        fs::remove_file(&moved).unwrap();
        fs::remove_file(research.join("copy.md")).unwrap();
        let v4 = verify_obsidian_note(&json!({ "source": source, "link": link }));
        assert_eq!(v4["status"], json!("missing"));
        assert_eq!(v4["canOpen"], json!(false));

        // Private excluded path is rejected on verify and open
        let priv_link = json!({
            "type": "obsidian-note",
            "sourceId": "obs_01J00000000000000000000001",
            "rootPath": research.to_string_lossy(),
            "relativePath": "Private/diary.md",
            "line": 1,
            "rawLine": "- [ ] 私人日记绝不索引",
            "lineHash": "00",
            "textHash": "00",
            "contextHash": "00",
            "fileHash": "00"
        });
        let v_priv = verify_obsidian_note(&json!({ "source": source, "link": priv_link }));
        assert_eq!(v_priv["status"], json!("excluded"));
        assert_eq!(v_priv["canOpen"], json!(false));

        let open_priv = open_obsidian_note(&json!({
            "folderPath": research.to_string_lossy(),
            "relativePath": "Private/diary.md",
            "excludeDirs": ["Private"],
            "mode": "file"
        }));
        assert_eq!(open_priv["ok"], json!(false));

        // Path traversal outside folderPath is rejected
        let open_escape = open_obsidian_note(&json!({
            "folderPath": research.to_string_lossy(),
            "relativePath": "../.obsidian/app.json",
            "excludeDirs": ["Private"],
            "mode": "file"
        }));
        assert_eq!(open_escape["ok"], json!(false));
    }
}
