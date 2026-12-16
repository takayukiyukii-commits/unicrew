//! 本人が開いたときだけ、手元の記録からフォルダの候補を返す。会話本文・接続番号は取り込まない。
//! T3 Code 64fe9a63 apps/server/src/project/AgentSessionScanner.ts の探索と extractCwd を移植。
//! Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)

use crate::composer_reference::link;
use serde::{Deserialize, Serialize};
use std::{
    cmp::Reverse,
    collections::HashMap,
    fs,
    io::{BufRead, BufReader, Read},
    path::{Component, Path, PathBuf},
    time::{Duration, Instant, SystemTime},
};

const LIMIT: usize = 50;
const FILES: usize = 512;
const HEADER: u64 = 256 * 1024;
const READ_TOTAL: u64 = 32 * 1024 * 1024;
const ENTRIES: usize = 12_000;
const UNAVAILABLE: &str = "FOLDERS_UNAVAILABLE";
static SCANNING: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Source {
    Claude,
    Codex,
}

#[derive(Serialize, Debug)]
pub(crate) struct Folder {
    path: String,
    claude: bool,
    codex: bool,
}

#[derive(Serialize, Debug)]
pub(crate) struct Results {
    folders: Vec<Folder>,
    partial: bool,
}

// 余分な項目は serde が読み飛ばす。入力・応答・ツール結果・表示用の題に含まれるパスは拾わない。
#[derive(Deserialize)]
struct Record {
    #[serde(rename = "type")]
    kind: Option<String>,
    cwd: Option<String>,
    #[serde(rename = "isSidechain")]
    child: Option<bool>,
    payload: Option<Meta>,
}

#[derive(Deserialize)]
struct Meta {
    cwd: Option<String>,
    source: Option<Origin>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Origin {
    Fields(Fields),
    Name(String),
}

#[derive(Deserialize)]
struct Fields {
    #[serde(
        default,
        rename = "subagent",
        alias = "subAgent",
        deserialize_with = "present"
    )]
    child: bool,
}

fn present<'de, D: serde::Deserializer<'de>>(input: D) -> Result<bool, D::Error> {
    serde::de::IgnoredAny::deserialize(input)?;
    Ok(true)
}

enum Entry {
    Path(String),
    Continue,
    Skip,
}

fn extract_cwd(line: &[u8], source: Source) -> Entry {
    let Ok(record) = serde_json::from_slice::<Record>(line) else {
        return Entry::Continue;
    };
    let path = match source {
        Source::Claude if record.child == Some(true) => return Entry::Skip,
        Source::Claude => record.cwd,
        Source::Codex if record.kind.as_deref() == Some("session_meta") => {
            let Some(payload) = record.payload else {
                return Entry::Skip;
            };
            match payload.source {
                Some(Origin::Fields(fields)) if fields.child => return Entry::Skip,
                Some(Origin::Name(s)) if s.eq_ignore_ascii_case("subagent") => return Entry::Skip,
                _ => payload.cwd,
            }
        }
        Source::Codex => return Entry::Continue,
    };
    match path {
        Some(path) if !path.is_empty() => Entry::Path(path),
        _ => Entry::Continue,
    }
}

fn clean_value(path: &str) -> bool {
    path.len() <= 4096
        && !path.is_empty()
        && path == path.trim()
        && !path.chars().any(|c| c.is_control() || matches!(c,
            '\u{061c}' | '\u{200e}' | '\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2066}'..='\u{2069}'))
        && !path.starts_with("//")
        && !path.starts_with(r"\\")
        && !path.split(['/', '\\']).any(|part| matches!(part, "." | ".."))
}

#[cfg(windows)]
fn local_drive(path: &str) -> bool {
    use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;
    let b = path.as_bytes();
    if b.len() < 3
        || !b[0].is_ascii_alphabetic()
        || b[1] != b':'
        || !matches!(b[2], b'\\' | b'/')
        || path[2..].contains([':', '<', '>', '"', '|', '?', '*'])
        || path.split(['/', '\\']).any(|v| v.ends_with(['.', ' ']))
    {
        return false;
    }
    let root = [b[0] as u16, b':' as u16, b'\\' as u16, 0];
    // 外付け・内蔵・メモリ上のドライブだけ。割り当てられた共有ドライブへも接続しない。
    matches!(unsafe { GetDriveTypeW(root.as_ptr()) }, 2 | 3 | 6)
}

#[cfg(not(windows))]
fn local_drive(path: &str) -> bool {
    path.starts_with('/')
        && !path.contains('\\')
        && !path.starts_with("/net/")
        && !path.starts_with("/Network/")
}

// 見つからないだけなら未導入や空の環境。読めない場合は一部だけの結果だと知らせる。
fn check_directory(path: &Path) -> Option<bool> {
    let text = path.to_str()?;
    if !clean_value(text) || !local_drive(text) || !path.is_absolute() || path.parent().is_none() {
        return None;
    }
    let mut dir = PathBuf::new();
    for component in path.components() {
        dir.push(component.as_os_str());
        if matches!(component, Component::Normal(_)) {
            match fs::symlink_metadata(&dir) {
                Ok(meta) if meta.is_dir() && !link(&meta) => (),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Some(false),
                _ => return None,
            }
        }
    }
    Some(true)
}

fn local_directory(path: &Path) -> bool {
    check_directory(path) == Some(true)
}

/// 端末のコマンドから渡されたフォルダも、最近の作業場所と同じ決まりで確かめる（追補635）。
pub(crate) fn local_folder(value: String) -> Option<String> {
    folder_name(value)
}

#[cfg(windows)]
fn plain(value: String) -> String {
    value
        .strip_prefix(r"\\?\")
        .unwrap_or(&value)
        .replace('/', "\\")
}

#[cfg(not(windows))]
fn plain(value: String) -> String {
    value
}

fn folder_name(value: String) -> Option<String> {
    let value = plain(value);
    let path = Path::new(&value);
    if !local_directory(path) {
        return None;
    }
    path.components()
        .collect::<PathBuf>()
        .to_str()
        .map(String::from)
}

pub(crate) fn identity(path: &str) -> String {
    if cfg!(windows) {
        path.to_lowercase()
    } else {
        path.to_owned()
    }
}

struct Candidate {
    source: Source,
    path: PathBuf,
    modified: SystemTime,
}

struct Scan {
    start: Instant,
    entries: usize,
    bytes: u64,
    partial: bool,
    candidates: Vec<Candidate>,
}

impl Scan {
    fn new() -> Self {
        Self {
            start: Instant::now(),
            entries: ENTRIES,
            bytes: READ_TOTAL,
            partial: false,
            candidates: Vec::new(),
        }
    }

    fn timed_out(&mut self) -> bool {
        if self.start.elapsed() > Duration::from_secs(6) {
            self.partial = true;
            return true;
        }
        false
    }

    fn walk(&mut self, source: Source, root: &Path, depth: usize) {
        if self.timed_out() {
            return;
        }
        let Ok(dirs) = fs::read_dir(root) else {
            self.partial = true;
            return;
        };
        let mut children = Vec::new();
        for item in dirs {
            if self.entries == 0 || self.timed_out() {
                self.partial = true;
                break;
            }
            self.entries -= 1;
            let Ok(item) = item else {
                self.partial = true;
                continue;
            };
            let Ok(name) = item.file_name().into_string() else {
                continue;
            };
            if name.starts_with('.') {
                continue;
            }
            let leaf =
                (source == Source::Claude && depth == 1) || (source == Source::Codex && depth == 3);
            if leaf {
                if !name.ends_with(".jsonl")
                    || name.starts_with("agent-")
                    || (source == Source::Codex && !name.starts_with("rollout-"))
                {
                    if source == Source::Codex && name.ends_with(".jsonl.zst") {
                        self.partial = true;
                    }
                    continue;
                }
            } else if source == Source::Codex
                && (name.len() != (if depth == 0 { 4 } else { 2 })
                    || !name.bytes().all(|b| b.is_ascii_digit()))
            {
                continue;
            }
            let Ok(meta) = fs::symlink_metadata(item.path()) else {
                self.partial = true;
                continue;
            };
            if link(&meta) {
                continue;
            }
            if leaf && meta.is_file() && meta.len() > 0 {
                self.candidates.push(Candidate {
                    source,
                    path: item.path(),
                    modified: meta.modified().unwrap_or(SystemTime::UNIX_EPOCH),
                });
            } else if !leaf && meta.is_dir() {
                children.push((meta.modified().ok(), item.path()));
            }
        }
        if source == Source::Codex {
            children.sort_unstable_by(|a, b| b.1.cmp(&a.1));
        } else {
            children.sort_unstable_by(|a, b| b.cmp(a));
        }
        for (_, path) in children {
            if self.entries == 0 || self.timed_out() {
                self.partial = true;
                break;
            }
            self.walk(source, &path, depth + 1);
        }
    }

    fn collect(&mut self, source: Source, root: Option<PathBuf>) {
        let Some(root) = root else {
            self.partial = true;
            return;
        };
        let sub = root.join(match source {
            Source::Claude => "projects",
            Source::Codex => "sessions",
        });
        match check_directory(&sub) {
            Some(true) => self.walk(source, &sub, 0),
            Some(false) => (),
            None => self.partial = true,
        }
    }

    fn read_or_mark<T>(&mut self, value: std::io::Result<T>) -> Option<T> {
        match value {
            Ok(v) => Some(v),
            Err(_) => {
                self.partial = true;
                None
            }
        }
    }

    fn read(&mut self, file: &Candidate) -> Option<String> {
        if !file.path.parent().is_some_and(local_directory) {
            self.partial = true;
            return None;
        }
        let meta = self.read_or_mark(fs::symlink_metadata(&file.path))?;
        if !meta.is_file() || link(&meta) {
            return None;
        }
        let f = self.read_or_mark(fs::File::open(&file.path))?;
        let limit = HEADER.min(self.bytes);
        let mut input = BufReader::new(f.take(limit));
        let mut line = Vec::new();
        for _ in 0..48 {
            line.clear();
            let count = self.read_or_mark(input.read_until(b'\n', &mut line))? as u64;
            self.bytes = self.bytes.saturating_sub(count);
            if count == 0 {
                return None;
            }
            if !line.ends_with(b"\n") && meta.len() > limit {
                break;
            }
            match extract_cwd(
                line.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&line),
                file.source,
            ) {
                Entry::Continue => {}
                Entry::Skip => return None,
                Entry::Path(path) => return folder_name(path),
            }
            // Codex の作業場所は最初の記録だけ。後ろの操作履歴からは取らない。
            if file.source == Source::Codex {
                return None;
            }
        }
        self.partial = true;
        None
    }
}

fn scan(claude: Option<PathBuf>, codex: Option<PathBuf>) -> Results {
    let mut scan = Scan::new();
    scan.entries = ENTRIES / 2;
    scan.collect(Source::Claude, claude);
    scan.entries += ENTRIES / 2;
    scan.collect(Source::Codex, codex);
    let mut candidates = std::mem::take(&mut scan.candidates);
    candidates.sort_unstable_by_key(|file| Reverse(file.modified));
    let mut known = HashMap::<String, usize>::new();
    let mut folders: Vec<Folder> = Vec::new();
    for (i, candidate) in candidates.into_iter().enumerate() {
        if i >= FILES || scan.bytes == 0 || scan.timed_out() {
            scan.partial = true;
            break;
        }
        let Some(path) = scan.read(&candidate) else {
            continue;
        };
        let id = identity(&path);
        let index = match known.get(&id) {
            Some(i) => *i,
            None => {
                if folders.len() >= LIMIT {
                    scan.partial = true;
                    continue;
                }
                let i = folders.len();
                known.insert(id, i);
                folders.push(Folder {
                    path,
                    claude: false,
                    codex: false,
                });
                i
            }
        };
        match candidate.source {
            Source::Claude => folders[index].claude = true,
            Source::Codex => folders[index].codex = true,
        }
    }
    Results {
        folders,
        partial: scan.partial,
    }
}

fn configured(value: Option<std::ffi::OsString>, home: &Path, default: &str) -> Option<PathBuf> {
    match value {
        Some(value) if !value.is_empty() => {
            let path = PathBuf::from(value);
            if let Ok(relative) = path.strip_prefix("~") {
                Some(home.join(relative))
            } else {
                path.is_absolute().then_some(path)
            }
        }
        _ => Some(home.join(default)),
    }
}

#[tauri::command]
pub(crate) async fn recent_workspaces(window: tauri::WebviewWindow) -> Result<Results, String> {
    if window.label() != "main" {
        return Err(UNAVAILABLE.into());
    }
    let guard = SCANNING.try_lock().map_err(|_| "FOLDERS_BUSY".to_owned())?;
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = guard;
        let home = dirs::home_dir().ok_or_else(|| UNAVAILABLE.to_owned())?;
        Ok(scan(
            configured(std::env::var_os("CLAUDE_CONFIG_DIR"), &home, ".claude"),
            configured(std::env::var_os("CODEX_HOME"), &home, ".codex"),
        ))
    })
    .await
    .map_err(|_| UNAVAILABLE.to_owned())?
}

#[tauri::command]
pub(crate) async fn recent_workspace_available(
    window: tauri::WebviewWindow,
    folder: String,
) -> Result<bool, String> {
    if window.label() != "main" {
        return Err(UNAVAILABLE.into());
    }
    tauri::async_runtime::spawn_blocking(move || folder_name(folder).is_some())
        .await
        .map_err(|_| UNAVAILABLE.to_owned())
}

/// すでに使っている作業場所が無くなったか。つないだドライブやリンクの先は調べず、無いとは言わない。
fn missing(folder: String) -> bool {
    check_directory(Path::new(&plain(folder))) == Some(false)
}

#[tauri::command]
pub(crate) async fn workspace_missing(
    window: tauri::WebviewWindow,
    folder: String,
) -> Result<bool, String> {
    if window.label() != "main" {
        return Err(UNAVAILABLE.into());
    }
    tauri::async_runtime::spawn_blocking(move || missing(folder))
        .await
        .map_err(|_| UNAVAILABLE.to_owned())
}

#[cfg(test)]
mod tests;
