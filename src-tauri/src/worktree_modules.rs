//! 新しい作業場所の準備。元の場所や使用中の場所に対する更新命令は公開しない。
use super::{
    branch_switch, build_silent_command, git_out_env, git_raw_env, worktree_origin, worktree_plan,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::Path;
use std::process::Stdio;

const UNREADABLE: &str = "WORKTREE_MODULES_UNAVAILABLE";
const CHANGED: &str = "WORKTREE_MODULES_CHANGED";
const LOCAL: &[(&str, &str)] = &[
    ("GIT_NO_LAZY_FETCH", "1"),
    ("GIT_NO_REPLACE_OBJECTS", "1"),
    ("GIT_OPTIONAL_LOCKS", "0"),
    ("GIT_TERMINAL_PROMPT", "0"),
    ("GCM_INTERACTIVE", "Never"),
    ("GIT_LFS_SKIP_SMUDGE", "1"),
];

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "kebab-case")]
pub(super) enum Mode {
    TopLevel,
    Recursive,
}

#[derive(Debug, Deserialize, Serialize, PartialEq)]
pub(super) struct Plan {
    head: String,
    pub present: bool,
    location: String,
}

#[derive(Debug, Deserialize)]
pub(super) struct Request {
    pub mode: Mode,
    pub plan: Plan,
}

#[derive(Debug, Serialize)]
pub(super) struct ResultInfo {
    pub mode: Mode,
    pub complete: bool,
}

// HEAD の設定ファイルの有無を調べる。接続先と作業中のファイルの内容は画面に渡さない。
async fn inspect(ws: &Path, head: &str) -> Result<Plan, String> {
    let file = git_out_env(
        ws,
        &["ls-tree", "--full-tree", head, "--", ".gitmodules"],
        LOCAL,
    )
    .await
    .map_err(|_| UNREADABLE)?;
    let present = !file.is_empty();
    if present && !(file.starts_with("100644 blob ") || file.starts_with("100755 blob ")) {
        return Err(UNREADABLE.into());
    }
    let path = git_out_env(ws, &["rev-parse", "--absolute-git-dir"], LOCAL)
        .await
        .map_err(|_| UNREADABLE)?;
    let branch = git_out_env(ws, &["branch", "--show-current"], LOCAL)
        .await
        .map_err(|_| UNREADABLE)?;
    let mut id = Sha256::new();
    id.update(path);
    id.update([0]);
    id.update(branch);
    id.update([0]);
    id.update(file);
    Ok(Plan {
        head: head.into(),
        present,
        location: format!("{:x}", id.finalize()),
    })
}

#[tauri::command]
pub(super) async fn worktree_modules_plan(
    workspace: String,
    base: Option<worktree_plan::Base>,
    origin: Option<worktree_origin::Fetched>,
) -> Result<Plan, String> {
    let ws = Path::new(&workspace);
    let head = worktree_plan::start(ws, base.as_ref(), origin.as_ref()).await?;
    inspect(ws, &head).await
}

pub(super) async fn verify(ws: &Path, head: &str, request: &Request) -> Result<(), String> {
    if &inspect(ws, head).await? != &request.plan {
        return Err(CHANGED.into());
    }
    Ok(())
}

// T3 Code 64fe9a63 apps/server/src/vcs/GitVcsDriverCore.ts の updateWorktreeSubmodules を移植。
// Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
// 新規フォルダだけを対象にし、強制的な再取得や、既存の編集を捨てる処理は行わない。
fn update_args(mode: Mode) -> Vec<&'static str> {
    let mut args = vec![
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "submodule.recurse=false",
        "submodule",
        "update",
        "--init",
        "--checkout",
    ];
    if mode == Mode::Recursive {
        args.push("--recursive");
    }
    args
}

async fn status(root: &Path, mode: Mode) -> Result<bool, String> {
    let mut args = vec!["-c", "core.hooksPath=/dev/null", "submodule", "status"];
    if mode == Mode::Recursive {
        args.push("--recursive");
    }
    let raw = git_raw_env(root, &args, LOCAL)
        .await
        .map_err(|_| UNREADABLE)?;
    Ok(raw
        .split(|c| *c == b'\n')
        .filter(|l| !l.is_empty())
        .all(|line| line[0] == b' '))
}

async fn update(root: &Path, request: &Request, protocols: &str) -> Result<bool, String> {
    // 新しく作った直後でも、開始位置や接続先のファイルが変わっていれば止める。
    let head = git_out_env(root, &["rev-parse", "--verify", "HEAD^{commit}"], LOCAL)
        .await
        .map_err(|_| UNREADABLE)?;
    let changed = git_out_env(
        root,
        &[
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--name-only",
            "HEAD",
            "--",
            ".gitmodules",
        ],
        LOCAL,
    )
    .await
    .map_err(|_| UNREADABLE)?;
    if head != request.plan.head || !changed.is_empty() || !request.plan.present {
        return Err(CHANGED.into());
    }
    let mut cmd = build_silent_command("git");
    cmd.current_dir(root)
        .args(update_args(request.mode))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    for (k, v) in LOCAL {
        cmd.env(k, v);
    }
    cmd.env("GIT_ALLOW_PROTOCOL", protocols);
    let result = tokio::time::timeout(std::time::Duration::from_secs(600), cmd.status())
        .await
        .map_err(|_| UNREADABLE)?
        .map_err(|_| UNREADABLE)?;
    if !result.success() {
        return Ok(false);
    }
    status(root, request.mode).await
}

pub(super) async fn populate(root: &Path, request: &Request) -> ResultInfo {
    // 既に作成したフォルダとブランチは、取得が途中で止まっても必ず呼び出し元へ返す。
    let complete = match update(root, request, "https:ssh").await {
        Ok(ok) => ok,
        Err(error) => {
            eprintln!("別フォルダのサブモジュールを準備できませんでした ({error})");
            false
        }
    };
    ResultInfo {
        mode: request.mode,
        complete,
    }
}

#[tauri::command]
pub(super) async fn worktree_modules_status(
    workspace: String,
    root: String,
    branch: String,
    mode: Mode,
) -> Result<bool, String> {
    let _guard = branch_switch::WRITE
        .try_lock()
        .map_err(|_| "BRANCH_SHARED")?;
    super::check_worktree(workspace, root.clone(), branch, None)
        .await
        .map_err(|_| CHANGED)?;
    status(Path::new(&root), mode).await
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::{git_out, prepare_in};
    use std::{fs, path::PathBuf};

    async fn git(p: &Path, args: &[&str]) -> String {
        let mut all = vec![
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "commit.gpgsign=false",
            "-c",
            "user.email=git@example.invalid",
            "-c",
            "user.name=Test",
        ];
        all.extend_from_slice(args);
        git_out(p, &all).await.unwrap()
    }
    async fn repository(dir: &Path, name: &str, child: Option<&Path>) -> PathBuf {
        let p = dir.join(name);
        fs::create_dir(&p).unwrap();
        git(&p, &["init", "-q", "-b", "dev"]).await;
        fs::create_dir(p.join("folder")).unwrap();
        fs::write(p.join("folder/file.txt"), name).unwrap();
        git(&p, &["add", "folder"]).await;
        if let Some(dep) = child {
            let hash = git(dep, &["rev-parse", "HEAD"]).await;
            let url = dep.to_string_lossy().replace('\\', "/");
            fs::write(
                p.join(".gitmodules"),
                format!("[submodule \"parts\"]\n\tpath = parts\n\turl = {url}\n"),
            )
            .unwrap();
            git(&p, &["add", ".gitmodules"]).await;
            git(
                &p,
                &[
                    "update-index",
                    "--add",
                    "--cacheinfo",
                    &format!("160000,{hash},parts"),
                ],
            )
            .await;
        }
        git(&p, &["commit", "-qm", "new"]).await;
        p
    }

    #[test]
    fn only_recursive_opt_in_and_never_force() {
        let top = update_args(Mode::TopLevel);
        let nested = update_args(Mode::Recursive);
        assert!(top.contains(&"--checkout"));
        assert!(!top.contains(&"--recursive"));
        assert!(nested.contains(&"--recursive"));
        assert!(nested.contains(&"--init"));
        assert!(!nested.contains(&"--force"));
        for value in ["none", "local", "all", "", "--force"] {
            assert!(serde_json::from_value::<Mode>(serde_json::json!(value)).is_err());
        }
    }

    #[tokio::test]
    async fn local_detection_has_no_effect_and_binds_the_approved_head() {
        let dir = tempfile::tempdir().unwrap();
        let leaf = repository(dir.path(), "leaf", None).await;
        let parent = repository(dir.path(), "work", Some(&leaf)).await;
        let empty = worktree_modules_plan(leaf.to_string_lossy().into_owned(), None, None)
            .await
            .unwrap();
        assert!(!empty.present);
        let plan = worktree_modules_plan(
            parent.join("folder").to_string_lossy().into_owned(),
            None,
            None,
        )
        .await
        .unwrap();
        assert!(plan.present);
        assert!(!serde_json::to_string(&plan).unwrap().contains("leaf"));
        let req = Request {
            plan,
            mode: Mode::TopLevel,
        };
        verify(&parent, &req.plan.head, &req).await.unwrap();
        git(&parent, &["checkout", "-q", "-b", "other"]).await;
        assert_eq!(
            verify(&parent, &req.plan.head, &req).await.unwrap_err(),
            CHANGED
        );
        assert!(!parent.join("parts/folder/file.txt").exists());
    }

    #[tokio::test]
    async fn three_levels_initialize_only_requested_scope_in_the_new_folder() {
        let dir = tempfile::tempdir().unwrap();
        let leaf = repository(dir.path(), "leaf", None).await;
        let middle = repository(dir.path(), "with space", Some(&leaf)).await;
        let root = repository(dir.path(), "main", Some(&middle)).await;
        let source = root.join("folder").to_string_lossy().into_owned();
        let plan = worktree_modules_plan(source.clone(), None, None)
            .await
            .unwrap();
        let out = dir.path().join("out");
        fs::create_dir(&out).unwrap();
        let fresh = prepare_in(
            out.clone(),
            source.clone(),
            "fresh".into(),
            "chat".into(),
            Default::default(),
        )
        .await
        .unwrap();
        let job = PathBuf::from(&fresh.path);
        assert!(fresh.modules.is_none());
        assert!(!job.join("parts/folder/file.txt").exists());
        let mut request = Request {
            plan,
            mode: Mode::TopLevel,
        };
        assert!(!status(&job, Mode::TopLevel).await.unwrap());
        // 取得先のテストはこの一時フォルダ内だけ。通常版ではローカルのパスから取得しない。
        assert!(update(&job, &request, "file").await.unwrap());
        assert_eq!(
            fs::read_to_string(job.join("parts/folder/file.txt")).unwrap(),
            "with space"
        );
        assert!(!job.join("parts/parts/folder/file.txt").exists());
        assert!(!status(&job, Mode::Recursive).await.unwrap());
        request.mode = Mode::Recursive;
        assert!(update(&job, &request, "file").await.unwrap());
        assert_eq!(
            fs::read_to_string(job.join("parts/parts/folder/file.txt")).unwrap(),
            "leaf"
        );
        assert!(!root.join("parts/folder/file.txt").exists());
        fs::write(job.join(".gitmodules"), "moved").unwrap();
        assert_eq!(update(&job, &request, "file").await.unwrap_err(), CHANGED);
    }

    #[tokio::test]
    async fn blocked_local_dependency_keeps_new_folder_and_reports_failure() {
        let dir = tempfile::tempdir().unwrap();
        let leaf = repository(dir.path(), "leaf", None).await;
        let repo = repository(dir.path(), "base", Some(&leaf)).await;
        let source = repo.to_string_lossy().into_owned();
        let plan = worktree_modules_plan(source.clone(), None, None)
            .await
            .unwrap();
        let out = dir.path().join("out");
        fs::create_dir(&out).unwrap();
        let job = prepare_in(
            out,
            source,
            "job".into(),
            "chat".into(),
            worktree_plan::Options {
                modules: Some(Request {
                    plan,
                    mode: Mode::TopLevel,
                }),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert!(job
            .modules
            .is_some_and(|result| !result.complete && result.mode == Mode::TopLevel));
        assert!(Path::new(&job.path).join("folder/file.txt").exists());
        assert!(!Path::new(&job.path).join("parts/folder/file.txt").exists());
    }
}
