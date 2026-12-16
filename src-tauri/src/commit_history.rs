//! T3 Code 64fe9a63 apps/server/src/vcs/GitVcsDriverCore.ts の getReviewBranchCommits。
//! Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
//! 手元のブランチと先頭を照合し、履歴は100件ずつ、内容は保存済みの2つの版だけで比べる。
use super::{branch_history::position, git_path, side_review, worktree_handoff::limited, FileDiff};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

const STALE: &str = "BRANCH_CHANGED";
const INVALID: &str = "REVIEW_FILE";
const PAGE: usize = 100;
const FILES: usize = 300;

#[derive(Clone, Debug, Deserialize)]
pub(super) struct Source {
    workspace: String,
    branch: String,
    head: String,
}
#[derive(Debug, Serialize)]
pub(super) struct Page {
    commits: Vec<Commit>,
    more: bool,
    base: Option<String>,
}
#[derive(Debug, Serialize)]
struct Commit {
    id: String,
    title: String,
    date: String,
}
#[derive(Debug, Serialize)]
pub(super) struct Files {
    parent: Option<String>,
    merge: bool,
    files: Vec<Change>,
    truncated: bool,
}
#[derive(Debug, Serialize)]
struct Change {
    file: String,
    state: char,
    readable: bool,
}

fn oid(value: &str) -> bool {
    matches!(value.len(), 40 | 64)
        && value
            .bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}

impl Source {
    async fn verify(&self) -> Result<&Path, String> {
        let ws = Path::new(&self.workspace);
        if !ws.is_absolute() || !ws.is_dir() || !oid(&self.head) {
            return Err(INVALID.into());
        }
        let here = position(ws).await.map_err(|_| STALE)?;
        if here.branch != self.branch || here.head.as_ref() != Some(&self.head) {
            return Err(STALE.into());
        }
        Ok(ws)
    }
}

async fn value(ws: &Path, args: &[&str]) -> Result<String, String> {
    let bytes = limited(ws, args).await?;
    let id = std::str::from_utf8(&bytes).map_err(|_| INVALID)?.trim();
    if !oid(id) {
        return Err(INVALID.into());
    }
    Ok(id.into())
}

async fn base_at(ws: &Path, name: &str) -> Result<String, String> {
    if !name.starts_with("origin/") || name.chars().any(char::is_control) {
        return Err(INVALID.into());
    }
    let reference = format!("refs/remotes/{name}");
    // 参照の解釈は完全な名前だけ。式や末尾の指定を受け付けない。
    limited(ws, &["check-ref-format", &reference]).await?;
    value(ws, &["show-ref", "--verify", "--hash", &reference]).await
}

fn parse(raw: &[u8], base: Option<String>) -> Result<Page, String> {
    let mut commits = Vec::new();
    if !raw.is_empty() {
        let mut fields = raw.strip_suffix(&[0]).ok_or(INVALID)?.split(|b| *b == 0);
        while let Some(id) = fields.next() {
            let id = std::str::from_utf8(id).map_err(|_| INVALID)?;
            let title = String::from_utf8_lossy(fields.next().ok_or(INVALID)?);
            let date = std::str::from_utf8(fields.next().ok_or(INVALID)?).map_err(|_| INVALID)?;
            if !oid(id) || date.is_empty() || date.len() > 40 || date.chars().any(char::is_control)
            {
                return Err(INVALID.into());
            }
            if commits.len() == PAGE {
                return Ok(Page {
                    commits,
                    more: true,
                    base,
                });
            }
            commits.push(Commit {
                id: id.into(),
                title: title.chars().take(240).collect(),
                date: date.into(),
            });
        }
    }
    Ok(Page {
        commits,
        more: false,
        base,
    })
}

#[tauri::command]
pub(super) async fn commit_page(
    source: Source,
    offset: u32,
    against: Option<String>,
    expected: Option<String>,
) -> Result<Page, String> {
    let ws = source.verify().await?;
    let base = match against.as_deref() {
        Some(name) => Some(base_at(ws, name).await?),
        None => None,
    };
    if expected.is_some() && expected != base {
        return Err(STALE.into());
    }
    let range = if let Some(reference) = &base {
        let shared = value(ws, &["merge-base", reference, &source.head]).await?;
        format!("{shared}..{}", source.head)
    } else {
        source.head.clone()
    };
    let bytes = limited(
        ws,
        &[
            "log",
            "-z",
            "--no-notes",
            "--no-show-signature",
            "--no-decorate",
            "--format=%H%x00%s%x00%cI",
            &format!("--max-count={}", PAGE + 1),
            &format!("--skip={offset}"),
            &range,
            "--",
        ],
    )
    .await?;
    if let Some(name) = against.as_deref() {
        if Some(base_at(ws, name).await?) != base {
            return Err(STALE.into());
        }
    }
    source.verify().await?;
    parse(&bytes, base)
}

fn changed_files(raw: &[u8], prefix: &str) -> Result<(Vec<Change>, bool), String> {
    if raw.is_empty() {
        return Ok((vec![], false));
    }
    let mut fields = raw.strip_suffix(&[0]).ok_or(INVALID)?.split(|b| *b == 0);
    let mut files = Vec::new();
    let mut truncated = false;
    while let Some(item) = fields.next() {
        let meta = std::str::from_utf8(item).map_err(|_| INVALID)?;
        let parts: Vec<_> = meta.strip_prefix(':').ok_or(INVALID)?.split(' ').collect();
        let [before, after, _, _, op] = parts.as_slice() else {
            return Err(INVALID.into());
        };
        if !matches!(*op, "A" | "M" | "D" | "T") {
            return Err(INVALID.into());
        }
        let raw_name = fields.next().ok_or(INVALID)?;
        let Ok(file) = std::str::from_utf8(raw_name) else {
            truncated = true;
            continue;
        };
        let rel = file.strip_prefix(prefix).ok_or(INVALID)?;
        if !side_review::relative(rel) || files.len() == FILES {
            truncated = true;
            continue;
        }
        let readable = [*before, *after]
            .iter()
            .all(|m| matches!(*m, "000000" | "100644" | "100755"));
        files.push(Change {
            file: file.into(),
            state: op.chars().next().ok_or(INVALID)?,
            readable,
        });
    }
    Ok((files, truncated))
}

async fn inspect(source: &Source, commit: &str) -> Result<(PathBuf, Files), String> {
    let ws = source.verify().await?;
    if !oid(commit) {
        return Err(INVALID.into());
    }
    let top = PathBuf::from(git_path(ws, "--show-toplevel").await?);
    let prefix = git_path(ws, "--show-prefix").await?;
    limited(&top, &["merge-base", "--is-ancestor", commit, &source.head])
        .await
        .map_err(|_| STALE)?;
    // 浅い取得の境界を最初の記録と取り違えない。元のコミットから親を確認する。
    let header = limited(&top, &["cat-file", "commit", commit]).await?;
    let mut parents = header
        .split(|b| *b == b'\n')
        .take_while(|s| !s.is_empty())
        .filter_map(|l| l.strip_prefix(b"parent "));
    let parent = parents
        .next()
        .map(|s| {
            std::str::from_utf8(s)
                .ok()
                .filter(|v| oid(v))
                .map(str::to_owned)
                .ok_or(INVALID)
        })
        .transpose()?;
    let merge = parents.next().is_some();
    let mut args = vec![
        "--literal-pathspecs",
        "diff-tree",
        "--raw",
        "-r",
        "-z",
        "--no-commit-id",
        "--no-renames",
        "--no-ext-diff",
        "--no-textconv",
        "--ignore-submodules=none",
    ];
    args.push(parent.as_deref().unwrap_or("--root"));
    args.extend([commit, "--"]);
    if !prefix.is_empty() {
        args.push(&prefix);
    }
    let raw = limited(&top, &args).await?;
    let (files, truncated) = changed_files(&raw, &prefix)?;
    source.verify().await?;
    Ok((
        top,
        Files {
            files,
            parent,
            merge,
            truncated,
        },
    ))
}

#[tauri::command]
pub(super) async fn commit_files(source: Source, commit: String) -> Result<Files, String> {
    Ok(inspect(&source, &commit).await?.1)
}

#[tauri::command]
pub(super) async fn commit_content(
    source: Source,
    commit: String,
    file: String,
) -> Result<FileDiff, String> {
    let (top, delta) = inspect(&source, &commit).await?;
    if !delta.files.iter().any(|f| f.file == file && f.readable) {
        return Err(INVALID.into());
    }
    let old = match delta.parent.as_deref() {
        Some(parent) => side_review::saved(&top, &file, Some(parent)).await?,
        None => None,
    };
    let new = side_review::saved(&top, &file, Some(&commit)).await?;
    if old.is_none() && new.is_none() {
        return Err(INVALID.into());
    }
    source.verify().await?;
    Ok(FileDiff {
        original: old.unwrap_or_default(),
        modified: new.unwrap_or_default(),
        binary: false,
        too_large: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git_out;
    use std::fs;

    #[test]
    fn complete_rows_only_and_extra_row_means_more() {
        let id = "7".repeat(40);
        let row = format!("{id}\0行\tの名前\x002026-12-13T16:40:14+09:00\0");
        let page = parse(row.repeat(PAGE + 1).as_bytes(), None).unwrap();
        assert!(page.more);
        assert_eq!(page.commits.len(), 100);
        assert_eq!(page.commits[0].title, "行\tの名前");
        assert!(!parse(row.repeat(PAGE).as_bytes(), None).unwrap().more);
        assert!(parse(row.trim_end_matches('\0').as_bytes(), None).is_err());
        assert!(parse(b"HEAD\0title\0date\0", None).is_err());
        assert!(parse(b"\0", None).is_err());
        assert!(parse(&[], None).unwrap().commits.is_empty());
        let raw = b":000000 120000 00 11 A\0sub/link\0:100644 100644 11 22 M\0sub/x.txt\0";
        let (files, truncated) = changed_files(raw, "sub/").unwrap();
        assert!(!truncated);
        assert!(!files[0].readable && files[1].readable);
        assert!(changed_files(raw, "other/").is_err());
        assert!(changed_files(&raw[..raw.len() - 1], "sub/").is_err());
    }
    async fn commit(root: &Path, title: &str) -> String {
        git_out(root, &["-c", "core.autocrlf=false", "add", "--", "."])
            .await
            .unwrap();
        git_out(
            root,
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.invalid",
                "-c",
                "core.hooksPath=/dev/null",
                "commit",
                "--no-gpg-sign",
                "--quiet",
                "-m",
                title,
            ],
        )
        .await
        .unwrap();
        git_out(root, &["rev-parse", "HEAD"]).await.unwrap()
    }
    #[tokio::test]
    async fn saved_revisions_exclude_working_changes_and_neighbors() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let sub = root.join("docs");
        fs::create_dir(&sub).unwrap();
        git_out(root, &["init", "--template=", "-q", "-b", "task"])
            .await
            .unwrap();
        let doc = sub.join("あ い.md");
        let path = "docs/あ い.md";
        fs::write(&doc, b"one\n").unwrap();
        fs::write(root.join("outside"), b"private").unwrap();
        let first = commit(root, "start").await;
        git_out(root, &["update-ref", "refs/remotes/origin/main", &first])
            .await
            .unwrap();
        fs::write(&doc, b"two\n").unwrap();
        fs::write(root.join("outside"), b"not in scope").unwrap();
        let second = commit(root, "変更").await;
        fs::write(&doc, b"working").unwrap();
        let s = Source {
            workspace: sub.to_string_lossy().into_owned(),
            branch: "task".into(),
            head: second.clone(),
        };
        let page = commit_page(s.clone(), 0, None, None).await.unwrap();
        assert_eq!(page.commits.len(), 2);
        assert_eq!(page.commits[0].title, "変更");
        assert_eq!(
            commit_page(s.clone(), 1, None, None).await.unwrap().commits[0].id,
            first
        );
        let base = Some("origin/main".to_owned());
        let own = commit_page(s.clone(), 0, base.clone(), None).await.unwrap();
        assert_eq!(own.commits.len(), 1);
        assert_eq!(own.base.as_ref(), Some(&first));
        let added = commit_files(s.clone(), first.clone()).await.unwrap();
        assert!(added.parent.is_none());
        assert_eq!(added.files.len(), 1);
        assert_eq!(added.files[0].state, 'A');
        let start = commit_content(s.clone(), first.clone(), path.into())
            .await
            .unwrap();
        assert_eq!(start.original, "");
        assert_eq!(start.modified, "one\n");
        let files = commit_files(s.clone(), second.clone()).await.unwrap();
        assert_eq!(files.files.len(), 1);
        assert_eq!(files.files[0].file, path);
        assert_eq!(files.parent.as_ref(), Some(&first));
        let v = commit_content(s.clone(), second.clone(), path.into())
            .await
            .unwrap();
        assert_eq!(
            (v.original.as_str(), v.modified.as_str()),
            ("one\n", "two\n")
        );
        for name in ["outside", "docs/../outside", "docs/not-there"] {
            assert!(commit_content(s.clone(), second.clone(), name.into())
                .await
                .is_err());
        }
        assert!(commit_files(s.clone(), "HEAD".into()).await.is_err());
        assert!(commit_files(s.clone(), "0".repeat(40)).await.is_err());
        assert_eq!(fs::read(&doc).unwrap(), b"working");
        git_out(root, &["update-ref", "refs/remotes/origin/main", &second])
            .await
            .unwrap();
        assert_eq!(
            commit_page(s.clone(), 0, base, own.base).await.unwrap_err(),
            STALE
        );
        assert!(
            commit_page(s.clone(), 0, Some("origin/main~1".into()), None)
                .await
                .is_err()
        );
        git_out(root, &["branch", "-m", "other"]).await.unwrap();
        assert_eq!(
            commit_files(s.clone(), second.clone()).await.unwrap_err(),
            STALE
        );
        assert_eq!(commit_page(s, 0, None, None).await.unwrap_err(), STALE);
    }

    #[tokio::test]
    async fn merge_reads_deletion_from_first_parent_and_preserves_file() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        git_out(root, &["init", "--template=", "-q", "-b", "topic"])
            .await
            .unwrap();
        fs::write(root.join("keep"), b"keep").unwrap();
        let base = commit(root, "base").await;
        let tree = git_out(root, &["rev-parse", "HEAD^{tree}"]).await.unwrap();
        fs::write(root.join("only.txt"), b"parent\n").unwrap();
        let previous = commit(root, "new").await;
        // 合流と削除の履歴だけを作る。手元のファイルや index はそのまま。
        let merge = git_out(
            root,
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.invalid",
                "-c",
                "commit.gpgsign=false",
                "commit-tree",
                &tree,
                "-p",
                &previous,
                "-p",
                &base,
                "-m",
                "merge",
            ],
        )
        .await
        .unwrap();
        git_out(root, &["update-ref", "refs/heads/topic", &merge, &previous])
            .await
            .unwrap();
        let source = Source {
            workspace: root.to_string_lossy().into_owned(),
            branch: "topic".into(),
            head: merge.clone(),
        };
        let delta = commit_files(source.clone(), merge.clone()).await.unwrap();
        assert!(delta.merge);
        assert_eq!(delta.parent, Some(previous));
        assert_eq!(delta.files.len(), 1);
        assert_eq!(delta.files[0].state, 'D');
        assert!(commit_content(source.clone(), merge.clone(), "keep".into())
            .await
            .is_err());
        let view = commit_content(source, merge, "only.txt".into())
            .await
            .unwrap();
        assert_eq!(view.original, "parent\n");
        assert!(view.modified.is_empty());
        assert_eq!(fs::read(root.join("only.txt")).unwrap(), b"parent\n");
    }
}
