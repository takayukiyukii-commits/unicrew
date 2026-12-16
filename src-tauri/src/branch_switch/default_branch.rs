//! 本人が「取得」を押したとき、開いていない既定ブランチだけを早送りする。
//! 作業ファイルと HEAD は書き換えず、取得と反映の間に設定を再確認できるようにする。
use super::{
    clean, download, limited, position, read, resolve, unfinished, unfinished_operation, upstream,
    LOCAL, WRITE,
};
use crate::{build_silent_command, git_path, git_stdin_env};
use serde::{Deserialize, Serialize};
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::process::Stdio;

const SKIP: &str = "DEFAULT_UNAVAILABLE";
const BUSY: &str = "DEFAULT_BUSY";
const CHANGED: &str = "DEFAULT_CHANGED";
const NETWORK: &str = "DEFAULT_FETCH";
const DIVERGED: &str = "DEFAULT_DIVERGED";

#[derive(Serialize, Deserialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DefaultPlan {
    branch: String,
    head: String,
    upstream: String,
    pub(super) target: String,
    previous: String,
    location: String,
}

fn remote_head(raw: &str, name: &str) -> Result<String, String> {
    let mut lines = raw.lines();
    if lines.next() != Some(format!("ref: refs/heads/{name}\tHEAD").as_str()) {
        return Err(CHANGED.into());
    }
    let id = lines
        .next()
        .and_then(|line| line.strip_suffix("\tHEAD"))
        .ok_or(CHANGED)?;
    if lines.next().is_some() || !matches!(id.len(), 40 | 64) || !crate::is_hex_oid(id) {
        return Err(CHANGED.into());
    }
    Ok(id.to_owned())
}

async fn advertised(top: &Path, target: &str) -> Result<String, String> {
    let mut cmd = build_silent_command("git");
    cmd.current_dir(top)
        .args([
            "-c",
            "core.hooksPath=/dev/null",
            "ls-remote",
            "--symref",
            "--exit-code",
            "origin",
            "HEAD",
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    for (k, v) in LOCAL {
        cmd.env(k, v);
    }
    let out = tokio::time::timeout(std::time::Duration::from_secs(30), cmd.output())
        .await
        .map_err(|_| NETWORK)?
        .map_err(|_| NETWORK)?;
    if !out.status.success() {
        return Err(NETWORK.into());
    }
    remote_head(
        std::str::from_utf8(&out.stdout).map_err(|_| NETWORK)?,
        target,
    )
}

async fn unused(top: &Path, name: &str) -> Result<(), String> {
    let list = limited(top, &["worktree", "list", "--porcelain", "-z"])
        .await
        .map_err(|_| BUSY)?;
    check_worktrees(&list, name)
}

fn check_worktrees(list: &[u8], name: &str) -> Result<(), String> {
    // 大文字・小文字だけが違う名前も同じ場所を指すことがある。
    let target = name.to_uppercase();
    // 他の作業場所での付け替え途中や、一覧が不完全な場合にも手を付けない。
    if !list.starts_with(b"worktree ")
        || list.split(|&v| v == 0).any(|item| {
            if let Some(branch) = item.strip_prefix(b"branch refs/heads/") {
                return std::str::from_utf8(branch)
                    .map_or(true, |opened| opened.to_uppercase() == target);
            }
            item == b"detached" || item.starts_with(b"prunable")
        })
    {
        return Err(BUSY.into());
    }
    Ok(())
}

#[test]
fn recognizes_open_branch_even_with_different_case() {
    let list = b"worktree C:/a\0branch refs/heads/topic\0\0worktree C:/b\0branch refs/heads/Stable\0\0";
    assert_eq!(check_worktrees(list, "stable").unwrap_err(), BUSY);
    assert!(check_worktrees(list, "stable-2").is_ok());
    assert!(check_worktrees(b"worktree C:/a\0branch refs/heads/\xff\0\0", "any").is_err());
}

async fn ready(top: &Path, name: &str) -> Result<(), String> {
    if !clean(top).await.map_err(|_| BUSY)?
        || unfinished(top).await.map_err(|_| BUSY)?
        || unfinished_operation(top).await?
    {
        return Err(BUSY.into());
    }
    let files = limited(top, &["ls-files", "-v", "-z"])
        .await
        .map_err(|_| BUSY)?;
    if files
        .split(|&v| v == 0)
        .any(|line| !line.is_empty() && !line.starts_with(b"H "))
    {
        return Err(BUSY.into());
    }
    unused(top, name).await
}

pub(super) async fn plan(ws: &Path) -> Result<DefaultPlan, String> {
    let top = PathBuf::from(git_path(ws, "--show-toplevel").await.map_err(|_| SKIP)?);
    let (branch, head) = position(&top).await?;
    let reference = read(
        &top,
        &[
            "symbolic-ref",
            "-q",
            "--no-recurse",
            "refs/remotes/origin/HEAD",
        ],
    )
    .await
    .map_err(|_| SKIP)?;
    let target = reference.strip_prefix("refs/remotes/origin/").ok_or(SKIP)?;
    if target == branch {
        return Err("DEFAULT_OPEN".into());
    }
    let previous = resolve(&top, target, false).await.map_err(|_| SKIP)?;
    let tracking = upstream(&top, target).await.map_err(|_| SKIP)?;
    if tracking != target {
        return Err(SKIP.into());
    }
    resolve(&top, &format!("origin/{target}"), true)
        .await
        .map_err(|_| SKIP)?;
    let upstream = upstream(&top, &branch).await.map_err(|_| SKIP)?;
    // URL やローカルの接続設定を画面・保存先に渡さない。
    let mut key = std::collections::hash_map::DefaultHasher::new();
    top.hash(&mut key);
    read(&top, &["remote", "get-url", "origin"])
        .await?
        .hash(&mut key);
    ready(&top, target).await?;
    Ok(DefaultPlan {
        branch,
        head,
        upstream,
        target: target.into(),
        previous,
        location: format!("{:016x}", key.finish()),
    })
}

async fn unchanged(ws: &Path, expected: &DefaultPlan) -> Result<(), String> {
    if plan(ws).await? != *expected {
        return Err(CHANGED.into());
    }
    Ok(())
}

pub(super) async fn fetch_default(ws: &Path, expected: &DefaultPlan) -> Result<String, String> {
    unchanged(ws, expected).await?;
    let current = advertised(ws, &expected.target).await?;
    let name = format!("origin/{}", expected.target);
    if resolve(ws, &name, true).await? != current {
        unchanged(ws, expected).await?;
        download(ws, &expected.target).await.map_err(|_| NETWORK)?;
        // 取得中にリモートの既定名か先端が変わっていたら、古い枝は進めない。
        if advertised(ws, &expected.target).await? != current {
            return Err(CHANGED.into());
        }
    }
    if resolve(ws, &name, true).await? != current {
        return Err(CHANGED.into());
    }
    Ok(current)
}

pub(super) async fn advance(ws: &Path, expected: &DefaultPlan, commit: &str) -> Result<(), String> {
    unchanged(ws, expected).await?;
    let name = &expected.target;
    if resolve(ws, &format!("origin/{name}"), true).await? != commit {
        return Err(CHANGED.into());
    }
    if commit == expected.previous {
        return Ok(());
    }
    let base = read(ws, &["merge-base", &expected.previous, commit])
        .await
        .map_err(|_| DIVERGED)?;
    if base != expected.previous {
        return Err(DIVERGED.into());
    }
    let top = PathBuf::from(git_path(ws, "--show-toplevel").await.map_err(|_| SKIP)?);
    ready(&top, name).await?;
    // 名前と更新前のコミットを同じ処理で検査し、いずれかが変われば全体を取りやめる。
    // symref-verify を使えない Git では更新しない。参照名は完全な名前と NUL 区切りを使う。
    // Git は HEAD とその参照先を一緒にロックできない。現在のコミットを直前に検査し、
    // 取引中は HEAD が元の枝を指し続けていることを検証する。
    if position(&top).await? != (expected.branch.clone(), expected.head.clone()) {
        return Err(CHANGED.into());
    }
    let branch = &expected.branch;
    let previous = &expected.previous;
    let transaction = format!(
        "symref-verify HEAD\0refs/heads/{branch}\0\
         symref-verify refs/remotes/origin/HEAD\0refs/remotes/origin/{name}\0\
         verify refs/remotes/origin/{name}\0{commit}\0\
         update refs/heads/{name}\0{commit}\0{previous}\0"
    );
    git_stdin_env(
        &top,
        &[
            "-c",
            "core.hooksPath=/dev/null",
            "update-ref",
            "--no-deref",
            "--stdin",
            "-z",
            "-m",
            "UNICREW fast-forward",
        ],
        LOCAL,
        transaction.as_bytes(),
    )
    .await
    .map_err(|_| "DEFAULT_NOT_APPLIED")?;
    Ok(())
}

#[tauri::command]
pub(crate) async fn branch_default_plan(
    workspace: String,
    branch: String,
    head: String,
) -> Result<DefaultPlan, String> {
    let result = plan(Path::new(&workspace)).await?;
    if result.branch != branch || result.head != head {
        return Err(CHANGED.into());
    }
    Ok(result)
}

#[tauri::command]
pub(crate) async fn branch_default_fetch(
    workspace: String,
    expected: DefaultPlan,
) -> Result<String, String> {
    let _guard = WRITE.try_lock().map_err(|_| BUSY)?;
    fetch_default(Path::new(&workspace), &expected).await
}

#[tauri::command]
pub(crate) async fn branch_default_apply(
    workspace: String,
    expected: DefaultPlan,
    commit: String,
) -> Result<(), String> {
    let _guard = WRITE.try_lock().map_err(|_| BUSY)?;
    crate::project_action::ensure_idle(Path::new(&workspace)).map_err(|_| BUSY)?;
    advance(Path::new(&workspace), &expected, &commit).await
}
