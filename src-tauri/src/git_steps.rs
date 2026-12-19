//! 変更画面の本人操作専用。手元への保存と外部への送信を分離する。
use super::{
    branch_history, branch_switch, git_path,
    worktree_handoff::{limited, unfinished},
};
use serde::{Deserialize, Serialize};
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};

pub(super) mod publish;
pub(super) mod save;

const INVALID: &str = "GIT_SELECTION_INVALID";
const MOVED: &str = "GIT_SELECTION_CHANGED";
const BUSY: &str = "GIT_SELECTION_BUSY";
const UNCERTAIN: &str = "GIT_COMMIT_UNCERTAIN";
const LOCAL: &[(&str, &str)] = &[
    ("GIT_NO_LAZY_FETCH", "1"),
    ("GIT_OPTIONAL_LOCKS", "0"),
    ("GIT_NO_REPLACE_OBJECTS", "1"),
    ("GIT_TERMINAL_PROMPT", "0"),
    ("GCM_INTERACTIVE", "Never"),
    ("GIT_LITERAL_PATHSPECS", "1"),
];

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(super) struct Source {
    workspace: String,
    branch: String,
    head: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Location {
    top: PathBuf,
    prefix: String,
    database: PathBuf,
}

fn label(s: &str, n: usize) -> bool {
    !s.is_empty()&&s.trim()==s&&s.len()<=n&&!s.chars().any(|c|c.is_control()||matches!(c,
    '\u{ad}'|'\u{61c}'|'\u{200b}'..='\u{200f}'|'\u{2028}'..='\u{202e}'|'\u{2060}'..='\u{206f}'|'\u{feff}'))
}

fn oid(s: &str) -> bool {
    matches!(s.len(), 40 | 64) && super::is_hex_oid(s)
}

async fn location(source: &Source) -> Result<Location, String> {
    let ws = Path::new(&source.workspace);
    if !ws.is_absolute()
        || !ws.is_dir()
        || !label(&source.workspace, 1024)
        || !label(&source.branch, 220)
        || source.branch.starts_with('-')
        || source.head.as_ref().is_some_and(|h| !oid(h))
        || [
            "GIT_INDEX_FILE",
            "GIT_DIR",
            "GIT_COMMON_DIR",
            "GIT_WORK_TREE",
            "GIT_OBJECT_DIRECTORY",
            "GIT_NAMESPACE",
        ]
        .iter()
        .any(|k| std::env::var_os(k).is_some())
    {
        return Err(INVALID.into());
    }
    let top = PathBuf::from(git_path(ws, "--show-toplevel").await.map_err(|_| INVALID)?);
    let database = PathBuf::from(
        git_path(ws, "--absolute-git-dir")
            .await
            .map_err(|_| INVALID)?,
    );
    let prefix = git_path(ws, "--show-prefix").await.map_err(|_| INVALID)?;
    if !top.is_absolute()
        || !database.is_absolute()
        || !database.is_dir()
        || prefix.chars().any(char::is_control)
        || top.join(&prefix).canonicalize().map_err(|_| INVALID)?
            != ws.canonicalize().map_err(|_| INVALID)?
        || unfinished(&top).await.map_err(|_| BUSY)?
        || ["index.lock", "HEAD.lock", "BISECT_START"]
            .iter()
            .any(|name| database.join(name).exists())
    {
        return Err(BUSY.into());
    }
    let position = branch_history::position(ws).await.map_err(|_| MOVED)?;
    if position.branch != source.branch || position.head != source.head {
        return Err(MOVED.into());
    }
    Ok(Location {
        top,
        prefix,
        database,
    })
}

// 不明な失敗は、コマンドや出力をエラー文に含めずに上に伝える。タイムアウト時の再実行はしない。
async fn execute(
    top: &Path,
    args: &[&str],
    index: Option<&Path>,
    timeout: u64,
    failure: &str,
) -> Result<(), String> {
    let mut cmd = super::build_silent_command("git");
    cmd.current_dir(top)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    for (k, v) in LOCAL {
        cmd.env(k, v);
    }
    if let Some(path) = index {
        cmd.env("GIT_INDEX_FILE", path);
    }
    let status = tokio::time::timeout(Duration::from_secs(timeout), cmd.status())
        .await
        .map_err(|_| failure)?
        .map_err(|_| failure)?;
    if !status.success() {
        return Err(failure.into());
    }
    Ok(())
}

async fn confirm(
    window: &tauri::WebviewWindow,
    title: &str,
    accept: &str,
    cancel: &str,
    message: String,
) -> Result<bool, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    window
        .dialog()
        .message(message)
        .parent(window)
        .title(title)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            accept.into(),
            cancel.into(),
        ))
        .show(move |answer| {
            let _ = tx.send(answer);
        });
    rx.await.map_err(|_| BUSY.into())
}
