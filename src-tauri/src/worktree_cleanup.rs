//! 片付けの候補を調べる処理と、利用者が一件ずつ確認した後の処理を分ける。
use super::worktree_handoff::{identify, limited, unfinished, Pair};
use super::{git_out_env, git_path, short_hash, worktrees_root};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

const LOCAL: &[(&str, &str)] = &[
    ("GIT_NO_LAZY_FETCH", "1"),
    ("GIT_NO_REPLACE_OBJECTS", "1"),
    ("GIT_OPTIONAL_LOCKS", "0"),
    ("GIT_TERMINAL_PROMPT", "0"),
];
const UNKNOWN: &str = "CLEANUP_UNKNOWN";

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(super) struct Target {
    // 会話を移しても元の会話番号で実行中の接続を確認する。場所は作成時の番号で照合する。
    id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    folder_id: Option<String>,
    pair: Pair,
    start: Option<String>,
    source_branch: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(super) struct Review {
    target: Target,
    head: String,
    source_head: String,
    branch: String,
    merged: bool,
    last_change: u64,
    reason: String,
}

fn real(path: &Path) -> Result<PathBuf, String> {
    path.canonicalize().map_err(|_| UNKNOWN.into())
}

fn modified(path: &Path) -> Result<u64, String> {
    let time = path
        .symlink_metadata()
        .and_then(|m| m.modified())
        .map_err(|_| UNKNOWN)?;
    Ok(time
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| UNKNOWN)?
        .as_millis() as u64)
}

// フォルダの場所は確認用の設定から作り直す。存在しない場所を作ったりリンクをたどって片付けたりしない。
fn location(
    default: &Path,
    parent: Option<&str>,
    source: &Path,
    target: &Target,
) -> Result<(), String> {
    let root = Path::new(&target.pair.root);
    let id = target.folder_id.as_ref().unwrap_or(&target.id);
    if target.id.trim().is_empty()
        || !root.is_absolute()
        || !Path::new(&target.pair.workspace).is_absolute()
        || !Path::new(&target.pair.source).is_absolute()
        || id.len() != 24
        || !id.bytes().all(|c| c.is_ascii_hexdigit())
        || target.pair.branch.split('/').nth(1) != Some(id.as_str())
    {
        return Err(UNKNOWN.into());
    }
    let repo = short_hash(source.to_str().ok_or(UNKNOWN)?);
    let suffix = Path::new(&repo).join(id).join("chat");
    let standard = default.join(&suffix);
    let base = if root == standard {
        real(default)?
    } else {
        let selected = Path::new(parent.ok_or("CLEANUP_PARENT")?);
        if !selected.is_absolute() || selected.join("unicrew-worktrees").join(&suffix) != root {
            return Err("CLEANUP_PARENT".into());
        }
        real(selected)?.join("unicrew-worktrees")
    };
    if real(root)? != base.join(suffix)
        || real(source)?.starts_with(real(root)?)
        || real(root)?.starts_with(real(source)?)
    {
        return Err(UNKNOWN.into());
    }
    Ok(())
}

async fn files_changed(root: &Path) -> Result<&'static str, String> {
    let status = limited(
        root,
        &[
            "-c",
            "core.fsmonitor=false",
            "status",
            "--porcelain=v1",
            "-z",
            "--ignored",
            "--untracked-files=all",
            "--ignore-submodules=none",
        ],
    )
    .await?;
    if !status.is_empty() {
        return Ok(
            if status.starts_with(b"!! ") || status.windows(4).any(|w| w == b"\0!! ") {
                "ignored"
            } else {
                "dirty"
            },
        );
    }
    Ok("")
}

async fn protected(root: &Path, others: &[String], last: &mut u64) -> Result<&'static str, String> {
    let top = real(root)?;
    for raw in others {
        let path = Path::new(raw);
        if !path.is_absolute() {
            return Err(UNKNOWN.into());
        }
        if path.try_exists().map_err(|_| UNKNOWN)? {
            let other = real(path)?;
            if other.starts_with(&top) || top.starts_with(&other) {
                return Ok("shared");
            }
        }
    }
    let dir = PathBuf::from(git_path(root, "--absolute-git-dir").await?);
    if unfinished(root).await? {
        return Ok("operation");
    }
    for file in ["locked", "BISECT_START", "index.lock", "HEAD.lock"] {
        if dir.join(file).try_exists().map_err(|_| UNKNOWN)? {
            return Ok("operation");
        }
    }
    if git_out_env(
        root,
        &[
            "config",
            "--type=bool",
            "--default=false",
            "--get",
            "core.sparseCheckout",
        ],
        LOCAL,
    )
    .await?
        != "false"
    {
        return Ok("hidden");
    }
    let changed = files_changed(root).await?;
    if !changed.is_empty() {
        return Ok(changed);
    }
    let entries = limited(root, &["ls-files", "-v", "--stage", "-z"]).await?;
    // 不明な形式、未展開、変更検出を省いたファイル、サブモジュールなどは保持する。
    let stamp = tokio::task::spawn_blocking(move || -> Result<Option<u64>, String> {
        let mut newest = modified(&top)?;
        let mut tracked = std::collections::HashSet::from([top.join(".git")]);
        let mut folders = std::collections::HashSet::new();
        for raw in entries.split(|b| *b == 0).filter(|v| !v.is_empty()) {
            if !(raw.starts_with(b"H 100644 ") || raw.starts_with(b"H 100755 ")) {
                return Ok(None);
            }
            let (_, name) = std::str::from_utf8(raw)
                .map_err(|_| UNKNOWN)?
                .split_once('\t')
                .ok_or(UNKNOWN)?;
            if !super::safe_rel_path(name) || name.contains('\\') {
                return Ok(None);
            }
            let path = top.join(name);
            if !path.is_file() || real(&path)? != path {
                return Ok(None);
            }
            newest = newest.max(modified(&path)?);
            for parent in path.ancestors().skip(1).take_while(|p| *p != top) {
                folders.insert(parent.to_owned());
            }
            tracked.insert(path);
        }
        // Git が警告だけで飛ばした場所、空フォルダやリンクも、内容を確認できなければ残す。
        let mut queue = vec![top.clone()];
        while let Some(dir) = queue.pop() {
            for item in std::fs::read_dir(&dir).map_err(|_| UNKNOWN)? {
                let entry = item.map_err(|_| UNKNOWN)?;
                let path = entry.path();
                let kind = entry.file_type().map_err(|_| UNKNOWN)?;
                if kind.is_dir() && folders.remove(&path) && real(&path)? == path {
                    newest = newest.max(modified(&path)?);
                    queue.push(path);
                } else if !kind.is_file() || !tracked.remove(&path) {
                    return Ok(None);
                }
            }
        }
        if !tracked.is_empty() || !folders.is_empty() {
            return Ok(None);
        }
        for name in ["index", "HEAD", "logs/HEAD"] {
            let file = dir.join(name);
            if file.try_exists().map_err(|_| UNKNOWN)? {
                newest = newest.max(modified(&file)?);
            }
        }
        Ok(Some(newest))
    })
    .await
    .map_err(|_| UNKNOWN)??;
    let Some(stamp) = stamp else {
        return Ok("hidden");
    };
    *last = stamp;
    Ok("")
}

async fn inspect(
    default: &Path,
    parent: Option<&str>,
    target: Target,
    others: &[String],
) -> Result<Review, String> {
    let pair = &target.pair;
    let info = identify(pair).await.map_err(|_| UNKNOWN)?;
    location(default, parent, &info.source, &target)?;
    let root = Path::new(&pair.root);
    let mut last_change = 0;
    let reason = protected(root, others, &mut last_change)
        .await
        .map_err(|_| UNKNOWN)?;
    let mut merged = false;
    if let (Some(start), Some(branch)) = (&target.start, &target.source_branch) {
        if start != &info.worktree_head
            && branch == &info.branch
            && matches!(start.len(), 40 | 64)
            && super::is_hex_oid(start)
        {
            merged = git_out_env(root, &["merge-base", start, &info.worktree_head], LOCAL)
                .await
                .as_ref()
                == Ok(start)
                && git_out_env(
                    root,
                    &["merge-base", &info.worktree_head, &info.head],
                    LOCAL,
                )
                .await
                .as_ref()
                    == Ok(&info.worktree_head);
        }
    }
    Ok(Review {
        target,
        head: info.worktree_head,
        source_head: info.head,
        branch: info.branch,
        merged,
        last_change,
        reason: reason.into(),
    })
}

#[tauri::command]
pub(super) async fn worktree_inspect(
    app: AppHandle,
    parent: Option<String>,
    target: Target,
    mut other_workspaces: Vec<String>,
) -> Result<Review, String> {
    other_workspaces.extend(super::pty::open_folders()?);
    inspect(
        &worktrees_root(&app)?,
        parent.as_deref(),
        target,
        &other_workspaces,
    )
    .await
}

async fn verify(
    default: &Path,
    parent: Option<&str>,
    expected: &Review,
    others: &[String],
) -> Result<(), String> {
    if !expected.reason.is_empty()
        || inspect(default, parent, expected.target.clone(), others).await? != *expected
    {
        return Err("CLEANUP_CHANGED".into());
    }
    // 時刻や履歴の確認中に作られた無視ファイルも、最後にもう一度調べる。
    let pair = &expected.target.pair;
    let info = identify(pair).await.map_err(|_| UNKNOWN)?;
    let root = Path::new(&pair.root);
    if info.head != expected.source_head
        || info.branch != expected.branch
        || info.worktree_head != expected.head
        || unfinished(root).await?
        || !files_changed(root).await?.is_empty()
    {
        return Err("CLEANUP_CHANGED".into());
    }
    Ok(())
}

#[tauri::command]
pub(super) async fn worktree_remove(
    app: AppHandle,
    parent: Option<String>,
    state: tauri::State<'_, super::AgentState>,
    expected: Review,
    mut other_workspaces: Vec<String>,
) -> Result<(), String> {
    let _write = super::branch_switch::WRITE
        .try_lock()
        .map_err(|_| "CLEANUP_BUSY")?;
    if app.webview_windows().len() != 1 {
        return Err("CLEANUP_BUSY".into());
    }
    let prefix = format!("office.{}.", expected.target.id);
    let folder_prefix = expected
        .target
        .folder_id
        .as_ref()
        .map(|id| format!("office.{id}."));
    let in_use = |k: &String| {
        k.starts_with(&prefix) || folder_prefix.as_ref().is_some_and(|p| k.starts_with(p))
    };
    let root = Path::new(&expected.target.pair.root);
    let busy = |sessions: &std::collections::HashMap<_, _>| {
        sessions.keys().any(in_use) || super::working_in(sessions, root)
    };
    if busy(&*state.sessions.lock().await) {
        return Err("CLEANUP_BUSY".into());
    }
    other_workspaces.extend(super::pty::open_folders()?);
    verify(
        &worktrees_root(&app)?,
        parent.as_deref(),
        &expected,
        &other_workspaces,
    )
    .await?;
    if busy(&*state.sessions.lock().await)
        || super::pty::open_folders()?
            .iter()
            .any(|dir| !other_workspaces.contains(dir))
    {
        return Err("CLEANUP_BUSY".into());
    }
    if app.webview_windows().len() != 1 {
        return Err("CLEANUP_BUSY".into());
    }
    let pair = &expected.target.pair;
    // 手元のブランチは残す。強制削除やフォルダの直接削除は使わない。
    git_out_env(
        Path::new(&pair.source),
        &[
            "-c",
            "core.hooksPath=/dev/null",
            "worktree",
            "remove",
            "--",
            &pair.root,
        ],
        LOCAL,
    )
    .await
    .map_err(|_| "CLEANUP_CHANGED")?;
    Ok(())
}

#[cfg(test)]
mod tests;
