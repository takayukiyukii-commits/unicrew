//! 変更一覧に添える行数。ステージ前後は混ぜず、内容や一時コピーを残さない。
use super::{
    branch_history, classify_git_error, git_path, parse_numstat_z, side_review, status_paths,
    worktree_handoff::limited, StatusList,
};
use serde::Serialize;
use std::{collections::HashMap, path::Path};

#[derive(Debug, Serialize, PartialEq)]
pub(super) struct Count {
    added: usize,
    deleted: usize,
    binary: bool,
}

const LOCAL: &[&str] = &[
    "-c",
    "core.fsmonitor=false",
    "-c",
    "core.untrackedCache=false",
    "--no-optional-locks",
];

async fn counts(ws: &Path, cached: bool) -> Result<HashMap<String, Count>, String> {
    let mut args = LOCAL.to_vec();
    args.extend([
        "diff",
        "--no-renames",
        "--no-ext-diff",
        "--no-textconv",
        "--no-relative",
        "--no-color",
        "--ignore-submodules=all",
        "--numstat",
        "-z",
    ]);
    if cached {
        args.push("--cached");
    }
    args.extend(["--", "."]);
    let raw = limited(ws, &args).await?;
    let mut result = HashMap::new();
    for (path, added, deleted, binary, _) in parse_numstat_z(&raw) {
        result.insert(
            path,
            Count {
                added: added as usize,
                deleted: deleted as usize,
                binary,
            },
        );
    }
    Ok(result)
}

pub(super) async fn populate(ws: &Path, status: &mut StatusList) {
    if status.paths.is_empty() {
        return;
    }
    let mut remaining = 8 * 1024 * 1024;
    let mut attempts = 120;
    for cached in [true, false] {
        if !status.paths.iter().any(|x| {
            if cached {
                x.staged
            } else {
                x.working && !x.untracked
            }
        }) {
            continue;
        }
        match counts(ws, cached).await {
            Err(_) => {
                eprintln!("Git の変更行数を取得できませんでした。件数不明のまま一覧を表示します")
            }
            Ok(mut all) => {
                for entry in &mut status.paths {
                    if entry.conflict {
                        continue;
                    }
                    if cached && entry.staged {
                        entry.staged_lines = all.remove(&entry.file);
                    } else if !cached && entry.working && !entry.untracked {
                        entry.working_lines = all.remove(&entry.file);
                    }
                }
            }
        }
    }
    if !status.paths.iter().any(|x| x.untracked) {
        return;
    }
    let Ok(prefix) = git_path(ws, "--show-prefix").await else {
        eprintln!("変更したファイルの位置を確認できませんでした");
        return;
    };
    for entry in status
        .paths
        .iter_mut()
        .filter(|p| p.untracked && !p.conflict)
    {
        if remaining == 0 || attempts == 0 {
            break;
        }
        let Some(name) = entry.file.strip_prefix(&prefix) else {
            continue;
        };
        if !super::project_search::include(name) || !super::device_changes::allowed_path(name) {
            continue;
        }
        attempts -= 1;
        let limit = remaining.min(512 * 1024);
        let raw = match side_review::working_bytes(ws, name, limit).await {
            Ok(Some(raw)) => raw,
            // 保護対象・巨大ファイル・消えたファイル等は0行とせず、未計測と表示する。
            Ok(None) | Err(_) => continue,
        };
        remaining -= raw.len();
        let binary = raw.contains(&0) || std::str::from_utf8(&raw).is_err();
        let added = if binary {
            0
        } else {
            raw.iter().filter(|&&b| b == b'\n').count()
                + usize::from(!raw.is_empty() && !raw.ends_with(b"\n"))
        };
        entry.working_lines = Some(Count {
            added,
            deleted: 0,
            binary,
        });
    }
}

async fn read(ws: &Path) -> Result<StatusList, String> {
    if !ws.is_absolute() {
        return Err("REVIEW_FILE".into());
    }
    let start = branch_history::position(ws)
        .await
        .map_err(classify_git_error)?;
    let mut args = LOCAL.to_vec();
    args.extend([
        "status",
        "--porcelain=v1",
        "-z",
        "--no-renames",
        "--untracked-files=all",
        "--",
        ".",
    ]);
    let raw = limited(ws, &args).await?;
    let mut status = status_paths(&raw)?;
    populate(ws, &mut status).await;
    status.history = Some(branch_history::finish(ws, start).await?);
    Ok(status)
}

#[tauri::command]
pub(super) async fn workspace_change_list(
    window: tauri::WebviewWindow,
    workspace: String,
) -> Result<StatusList, String> {
    if window.label() != "main" {
        return Err("REVIEW_FILE".into());
    }
    read(Path::new(&workspace)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git_out;
    use std::fs;

    fn lines(added: usize, deleted: usize) -> Option<Count> {
        Some(Count {
            added,
            deleted,
            binary: false,
        })
    }

    #[tokio::test]
    async fn count_the_right_side_without_staging_or_reading_other_folders() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let sub = root.join("sub");
        fs::create_dir(&sub).unwrap();
        git_out(root, &["init", "-q", "-b", "qa"]).await.unwrap();
        fs::write(sub.join("a b"), "first\nsecond\n").unwrap();
        fs::write(sub.join("old"), "original\n").unwrap();
        git_out(root, &["add", "--", "sub"]).await.unwrap();
        let initial = read(&sub).await.unwrap();
        assert_eq!(initial.paths[0].staged_lines, lines(2, 0));
        git_out(
            root,
            &[
                "-c",
                "user.name=QA",
                "-c",
                "user.email=qa@example.invalid",
                "-c",
                "commit.gpgsign=false",
                "commit",
                "-qm",
                "Initial",
            ],
        )
        .await
        .unwrap();
        fs::write(sub.join("a b"), "first\n").unwrap();
        git_out(root, &["add", "--", "sub/a b"]).await.unwrap();
        fs::write(sub.join("a b"), "first\nthird\nfourth\n").unwrap();
        git_out(root, &["rm", "-q", "--", "sub/old"]).await.unwrap();
        fs::write(sub.join("old"), "new\nno final LF").unwrap();
        fs::write(sub.join("new"), "a\r\nb\r\n").unwrap();
        fs::write(sub.join("zero"), "").unwrap();
        fs::write(sub.join("data.bin"), [0, 1, 2]).unwrap();
        fs::write(sub.join(".env.qa"), "ordinary\n").unwrap();
        fs::write(root.join("outside"), "no").unwrap();
        let before = fs::read(root.join(".git/index")).unwrap();
        let list = read(&sub).await.unwrap();
        assert_eq!(fs::read(root.join(".git/index")).unwrap(), before);
        assert!(list.paths.iter().all(|p| p.file.starts_with("sub/")));
        let item = |name: &str| {
            list.paths
                .iter()
                .find(|p| p.file == format!("sub/{name}"))
                .unwrap()
        };
        assert_eq!(item("a b").staged_lines, lines(0, 1));
        assert_eq!(item("a b").working_lines, lines(2, 0));
        assert_eq!(item("old").staged_lines, lines(0, 1));
        assert_eq!(item("old").working_lines, lines(2, 0));
        assert_eq!(item("new").working_lines, lines(2, 0));
        assert_eq!(item("zero").working_lines, lines(0, 0));
        assert!(item("data.bin").working_lines.as_ref().unwrap().binary);
        assert!(item(".env.qa").working_lines.is_none());
        let text = serde_json::to_string(&list).unwrap();
        assert!(!text.contains("no final LF") && !text.contains("third"));
    }
}
