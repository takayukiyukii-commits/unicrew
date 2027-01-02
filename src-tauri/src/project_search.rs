//! T3 Code 64fe9a63 project.ts と WorkspaceSearchIndex.ts の検索条件・件数を参照。
//! 手元の作業場所だけを検索する。Git に渡すのは固定の一覧取得だけ。検索語は引数にしない。
use super::{
    composer_reference::{link, online_only},
    side_review::relative,
    worktree_handoff::limited,
};
use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeSet, HashMap},
    fs,
    io::Read,
    path::PathBuf,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};
use tokio::sync::Mutex;

const INVALID: &str = "SEARCH_FOLDER";
const CANCELLED: &str = "SEARCH_CANCELLED";
const FILE_LIMIT: u64 = 10 * 1024 * 1024;
const TOTAL_LIMIT: u64 = 192 * 1024 * 1024;
const FILES: usize = 20_000;
const PER_FILE: usize = 100;
const MATCHES: usize = 500;
const FILE_NAMES: usize = 100;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Query {
    query: String,
    case_sensitive: bool,
    whole_word: bool,
    use_regex: bool,
}

impl Query {
    fn pattern(&self) -> Result<(Regex, bool), String> {
        if self.query.is_empty()
            || self.query.encode_utf16().count() > 256
            || self.query.contains(['\0', '\n', '\r'])
        {
            return Err("SEARCH_QUERY".into());
        }
        let compile = |source: &str| {
            RegexBuilder::new(source)
                .case_insensitive(!self.case_sensitive)
                .size_limit(2 * 1024 * 1024)
                .dfa_size_limit(2 * 1024 * 1024)
                .build()
        };
        if self.use_regex {
            if let Ok(pattern) = compile(&self.query) {
                return Ok((pattern, false));
            }
        }
        let escaped = regex::escape(&self.query);
        let pattern = compile(&escaped).map_err(|_| "SEARCH_QUERY")?;
        Ok((pattern, self.use_regex))
    }
}

#[derive(Serialize, Debug, PartialEq)]
struct Range {
    start: usize,
    end: usize,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
struct Hit {
    path: String,
    line_number: usize,
    column: usize,
    line_content: String,
    match_ranges: Vec<Range>,
}

#[derive(Default, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(super) struct Results {
    matches: Vec<Hit>,
    #[serde(skip)]
    names: BTreeSet<(u8, usize, String)>,
    truncated: bool,
    regex_fallback: bool,
    searched: usize,
    skipped: usize,
}

// 長い行の中央でも最初の一致を見せる。JS とエディタが使う UTF-16 の位置に変換する。
fn line_hit(
    path: &str,
    line_number: usize,
    line: &str,
    pattern: &Regex,
    whole: bool,
) -> Option<Hit> {
    let word = |ch: char| ch == '_' || ch.is_alphanumeric();
    let mut found = pattern.find_iter(line).filter(|hit| {
        !hit.is_empty()
            && (!whole
                || !(line[..hit.start()].chars().next_back().is_some_and(word)
                    || line[hit.end()..].chars().next().is_some_and(word)))
    });
    let first = found.next()?;
    let from = line[..first.start()]
        .char_indices()
        .rev()
        .nth(79)
        .map_or(0, |p| p.0);
    let until = line[first.start()..]
        .char_indices()
        .nth(300)
        .map_or(line.len(), |p| first.start() + p.0);
    let mut content = String::new();
    if from > 0 {
        content.push('…');
    }
    let prefix = content.encode_utf16().count();
    content.push_str(&line[from..until]);
    if until < line.len() {
        content.push('…');
    }
    let mut ranges = Vec::new();
    for hit in std::iter::once(first).chain(found).take(100) {
        if hit.start() >= until {
            break;
        }
        let start = prefix + line[from..hit.start()].encode_utf16().count();
        let end = start
            + line[hit.start()..hit.end().min(until)]
                .encode_utf16()
                .count();
        ranges.push(Range { start, end });
    }
    Some(Hit {
        path: path.to_string(),
        line_number,
        column: line[..first.start()].encode_utf16().count() + 1,
        line_content: content,
        match_ranges: ranges,
    })
}

pub(super) fn include(name: &str) -> bool {
    relative(name)
        && name.len() <= 4096
        && name.split('/').all(|part| {
            let part = part.to_ascii_lowercase();
            !part.starts_with(".env")
                && !part.ends_with(['.', ' '])
                && !matches!(
                    part.as_str(),
                    ".ssh"
                        | ".aws"
                        | ".gnupg"
                        | ".config"
                        | ".npmrc"
                        | ".netrc"
                        | ".pypirc"
                        | ".credentials"
                        | ".git-credentials"
                        | ".hg"
                        | ".svn"
                        | "node_modules"
                        | "target"
                        | ".next"
                        | ".venv"
                        | "__pycache__"
                        | "credentials.json"
                        | "id_ed25519"
                        | "id_rsa"
                )
                && !matches!(
                    part.rsplit_once('.').map(|p| p.1),
                    Some("key" | "pem" | "p12" | "pfx")
                )
        })
}

enum Scope {
    Content {
        pattern: Regex,
        whole: bool,
        fallback: bool,
    },
    Names(String),
}

#[derive(Serialize)]
pub(super) struct NameMatches {
    paths: Vec<String>,
    truncated: bool,
    skipped: usize,
}

struct Search {
    folder: PathBuf,
    cancel: Arc<AtomicBool>,
    started: Instant,
    scope: Scope,
    bytes: u64,
    visited: usize,
    result: Results,
}

impl Search {
    fn can_scan(&mut self) -> Result<bool, String> {
        if self.cancel.load(Ordering::Relaxed) {
            return Err(CANCELLED.into());
        }
        if self.visited >= FILES
            || self.bytes >= TOTAL_LIMIT
            || self.result.matches.len() >= MATCHES
            || self.started.elapsed() >= Duration::from_secs(15)
        {
            self.result.truncated = true;
            return Ok(false);
        }
        Ok(true)
    }

    /// reading＝中身を読む前に調べる。大きすぎる物と、読むとダウンロードが始まる物を除く。
    fn checked_path(&self, file: &str, reading: bool) -> Option<PathBuf> {
        let mut path = self.folder.clone();
        let mut parts = file.split('/').peekable();
        while let Some(part) = parts.next() {
            path.push(part);
            let meta = fs::symlink_metadata(&path).ok()?;
            if link(&meta) || (parts.peek().is_some() && !meta.is_dir()) {
                return None;
            }
            if parts.peek().is_none()
                && (!meta.is_file()
                    || (reading && (meta.len() > FILE_LIMIT || online_only(&meta))))
            {
                return None;
            }
        }
        if fs::canonicalize(&path).ok()? != path {
            return None;
        }
        Some(path)
    }

    fn read(&mut self, file: &str) -> Option<String> {
        let path = self.checked_path(file, true)?;
        let file = fs::File::open(&path).ok()?;
        if fs::canonicalize(&path).ok()? != path || !file.metadata().ok()?.is_file() {
            return None;
        }
        let mut bytes = Vec::new();
        let limit = FILE_LIMIT.min(TOTAL_LIMIT.saturating_sub(self.bytes));
        file.take(limit + 1).read_to_end(&mut bytes).ok()?;
        self.bytes += bytes.len() as u64;
        if bytes.len() as u64 > limit || bytes.contains(&0) {
            return None;
        }
        String::from_utf8(bytes).ok()
    }

    fn scan(&mut self, file: &str) -> Result<(), String> {
        if !include(file) {
            return Ok(());
        }
        self.visited += 1;
        if let Scope::Names(query) = &self.scope {
            // 名前から探すときは、候補のファイルも含めて本文を一度も開かない。
            if !file.split('/').all(super::composer_reference::normal) {
                return Ok(());
            }
            let lower = file.to_lowercase();
            let name = lower.rsplit('/').next().unwrap_or_default();
            let rank = if name == query {
                0
            } else if name.starts_with(query) {
                1
            } else if name.contains(query) {
                2
            } else if query.contains('/') && lower.contains(query) {
                3
            } else {
                return Ok(());
            };
            let candidate = (rank, file.matches('/').count(), file.to_owned());
            if self.result.names.len() == FILE_NAMES {
                self.result.truncated = true;
                if self
                    .result
                    .names
                    .last()
                    .is_some_and(|worst| *worst <= candidate)
                {
                    return Ok(());
                }
            }
            if self.checked_path(file, false).is_none() {
                self.result.skipped += 1;
                return Ok(());
            }
            self.result.names.insert(candidate);
            if self.result.names.len() > FILE_NAMES {
                self.result.names.pop_last();
            }
            return Ok(());
        }
        let Some(text) = self.read(file) else {
            self.result.skipped += 1;
            return Ok(());
        };
        let Scope::Content { pattern, whole, .. } = &self.scope else {
            return Err(INVALID.into());
        };
        self.result.searched += 1;
        let mut count = 0;
        for (index, line) in text
            .strip_prefix('\u{feff}')
            .unwrap_or(&text)
            .lines()
            .enumerate()
        {
            if (index & 255) == 0 && self.cancel.load(Ordering::Relaxed) {
                return Err(CANCELLED.into());
            }
            if self.started.elapsed() >= Duration::from_secs(15) {
                self.result.truncated = true;
                break;
            }
            // 空一致の繰り返しが非常に長い1行に集中しても次の操作を妨げない。
            if line.len() > 256 * 1024 {
                self.result.truncated = true;
                continue;
            }
            if let Some(hit) = line_hit(file, index + 1, line, pattern, *whole) {
                if count == PER_FILE || self.result.matches.len() >= MATCHES {
                    self.result.truncated = true;
                    break;
                }
                self.result.matches.push(hit);
                count += 1;
            }
        }
        Ok(())
    }

    fn run(mut self, git: Option<Vec<u8>>) -> Result<Results, String> {
        if let Some(bytes) = git {
            let mut names: Vec<_> = bytes.split(|&b| b == 0).filter(|v| !v.is_empty()).collect();
            names.sort_unstable();
            names.dedup();
            for name in names {
                if !self.can_scan()? {
                    break;
                }
                if let Ok(path) = std::str::from_utf8(name) {
                    self.scan(path)?;
                } else {
                    self.result.skipped += 1;
                }
            }
        } else {
            // Git 未使用のフォルダはリンク・入れ子のリポジトリをたどらない。
            let mut folders = vec![String::new()];
            let mut budget = FILES * 2;
            while let Some(dir) = folders.pop() {
                if budget == 0 {
                    self.result.truncated = true;
                    break;
                }
                if !self.can_scan()? {
                    break;
                }
                let path = self.folder.join(&dir);
                if fs::canonicalize(&path).as_deref().ok() != Some(path.as_path())
                    || (!dir.is_empty() && path.join(".git").symlink_metadata().is_ok())
                {
                    self.result.skipped += 1;
                    continue;
                }
                let Ok(entries) = fs::read_dir(&path) else {
                    if dir.is_empty() {
                        return Err(INVALID.into());
                    }
                    self.result.skipped += 1;
                    continue;
                };
                let mut files = Vec::new();
                for item in entries {
                    if (budget & 255) == 0 && !self.can_scan()? {
                        break;
                    }
                    if budget == 0 {
                        self.result.truncated = true;
                        break;
                    }
                    budget -= 1;
                    let Some(item) = item.ok() else {
                        self.result.skipped += 1;
                        continue;
                    };
                    let Some(name) = item.file_name().to_str().map(str::to_string) else {
                        continue;
                    };
                    let name = if dir.is_empty() {
                        name
                    } else {
                        format!("{dir}/{name}")
                    };
                    if !include(&name) {
                        continue;
                    }
                    let Ok(meta) = fs::symlink_metadata(item.path()) else {
                        self.result.skipped += 1;
                        continue;
                    };
                    if link(&meta) {
                        continue;
                    }
                    if meta.is_dir() {
                        folders.push(name);
                    } else if meta.is_file() {
                        files.push(name);
                    }
                }
                files.sort_unstable();
                for name in files {
                    if !self.can_scan()? {
                        break;
                    }
                    self.scan(&name)?;
                }
            }
        }
        Ok(self.result)
    }
}

async fn search(
    workspace: String,
    options: Query,
    cancel: Arc<AtomicBool>,
) -> Result<Results, String> {
    let (pattern, fallback) = options.pattern()?;
    search_in(
        workspace,
        Scope::Content {
            pattern,
            whole: options.whole_word,
            fallback,
        },
        cancel,
    )
    .await
}

async fn names(
    workspace: String,
    query: String,
    cancel: Arc<AtomicBool>,
) -> Result<NameMatches, String> {
    if query.encode_utf16().count() > 256 || query.chars().any(char::is_control) {
        return Err("SEARCH_QUERY".into());
    }
    let result = search_in(
        workspace,
        Scope::Names(query.trim().replace('\\', "/").to_lowercase()),
        cancel,
    )
    .await?;
    Ok(NameMatches {
        paths: result.names.into_iter().map(|(_, _, path)| path).collect(),
        truncated: result.truncated,
        skipped: result.skipped,
    })
}

async fn search_in(
    workspace: String,
    scope: Scope,
    cancel: Arc<AtomicBool>,
) -> Result<Results, String> {
    let raw = PathBuf::from(workspace);
    if !raw.is_absolute() {
        return Err(INVALID.into());
    }
    let folder = tokio::fs::canonicalize(raw).await.map_err(|_| INVALID)?;
    if !folder.is_dir() || folder.parent().is_none() {
        return Err(INVALID.into());
    }
    let fallback = matches!(scope, Scope::Content { fallback: true, .. });
    let mut tracked = false;
    for parent in folder.ancestors() {
        match tokio::fs::symlink_metadata(parent.join(".git")).await {
            Ok(_) => {
                tracked = true;
                break;
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            Err(_) => return Err(INVALID.into()),
        }
    }
    let git = if tracked {
        // 取得失敗時に無視ファイルを含む再帰探索へ落とさない。
        let result = tokio::time::timeout(
            Duration::from_secs(6),
            limited(
                &folder,
                &[
                    "-c",
                    "core.fsmonitor=false",
                    "ls-files",
                    "--cached",
                    "--others",
                    "--exclude-standard",
                    "-z",
                    "--",
                    ".",
                ],
            ),
        )
        .await;
        Some(result.map_err(|_| "SEARCH_GIT")?.map_err(|err| {
            if err == "HANDOFF_SIZE" {
                "SEARCH_SIZE"
            } else {
                "SEARCH_GIT"
            }
        })?)
    } else {
        None
    };
    let scan = Search {
        folder,
        cancel,
        scope,
        started: Instant::now(),
        bytes: 0,
        visited: 0,
        result: Results {
            regex_fallback: fallback,
            ..Results::default()
        },
    };
    tokio::task::spawn_blocking(move || scan.run(git))
        .await
        .map_err(|_| INVALID)?
}

#[derive(Default)]
pub(super) struct SearchState {
    active: Mutex<HashMap<String, (String, Arc<AtomicBool>)>>,
}

impl SearchState {
    async fn start(&self, owner: &str, id: &str) -> Arc<AtomicBool> {
        let cancel = Arc::new(AtomicBool::new(false));
        if let Some((_, old)) = self
            .active
            .lock()
            .await
            .insert(owner.into(), (id.into(), cancel.clone()))
        {
            old.store(true, Ordering::Relaxed);
        }
        cancel
    }

    async fn remove(&self, owner: &str, id: &str) {
        let mut active = self.active.lock().await;
        if let Some((token, cancel)) = active.get(owner) {
            if token == id {
                cancel.store(true, Ordering::Relaxed);
                active.remove(owner);
            }
        }
    }
}

#[tauri::command]
pub(super) async fn project_search(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, SearchState>,
    request_id: String,
    workspace: String,
    options: Query,
) -> Result<Results, String> {
    if request_id.is_empty() || request_id.len() > 64 {
        return Err("SEARCH_QUERY".into());
    }
    let owner = window.label();
    let cancel = state.start(owner, &request_id).await;
    let result = search(workspace, options, cancel).await;
    state.remove(owner, &request_id).await;
    result
}

#[tauri::command]
pub(super) async fn project_file_names(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, SearchState>,
    request_id: String,
    workspace: String,
    channel: String,
    query: String,
) -> Result<NameMatches, String> {
    if window.label() != "main"
        || request_id.is_empty()
        || request_id.len() > 64
        || !matches!(channel.as_str(), "picker" | "reference" | "explorer" | "draft")
    {
        return Err("SEARCH_QUERY".into());
    }
    let owner = format!("{}:{channel}", window.label());
    let cancel = state.start(&owner, &request_id).await;
    let result = names(workspace, query, cancel).await;
    state.remove(&owner, &request_id).await;
    result
}

#[tauri::command]
pub(super) async fn cancel_project_search(
    window: tauri::WebviewWindow,
    state: tauri::State<'_, SearchState>,
    request_id: String,
) -> Result<(), String> {
    state.remove(window.label(), &request_id).await;
    for channel in ["picker", "reference", "explorer", "draft"] {
        state
            .remove(&format!("{}:{channel}", window.label()), &request_id)
            .await;
    }
    Ok(())
}

#[cfg(test)]
mod tests;
