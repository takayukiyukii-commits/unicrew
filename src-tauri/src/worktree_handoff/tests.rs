use super::{apply, preview, Pair};
use crate::{git_out, git_out_env};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

// 各試験専用のリポジトリを作り、利用者の作業場所や Git の共通設定は変更しない。
struct Fixture {
    dir: PathBuf,
    pair: Pair,
}

impl Drop for Fixture {
    fn drop(&mut self) {
        if let Err(error) = fs::remove_dir_all(&self.dir) {
            eprintln!("試験用のフォルダを片付けられませんでした: {error}");
        }
    }
}

async fn git(cwd: &Path, args: &[&str]) -> String {
    git_out(cwd, args).await.unwrap()
}

async fn commit(cwd: &Path, message: &str) {
    // 別のリポジトリを作ったときも初回コミットの ID を同じにする。
    git_out_env(
        cwd,
        &[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "-q",
            "--allow-empty",
            "-m",
            message,
        ],
        &[
            ("GIT_AUTHOR_DATE", "2026-01-01T00:00:00Z"),
            ("GIT_COMMITTER_DATE", "2026-01-01T00:00:00Z"),
        ],
    )
    .await
    .unwrap();
}

impl Fixture {
    async fn new() -> Self {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let dir = std::env::temp_dir().join(format!(
            "unicrew-handoff-{}-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&dir).unwrap();
        let original = dir.join("original");
        let root = dir.join("work tree");
        let scope = "docs one";
        let source = original.join(scope);
        let branch = "custom/job/docs";
        fs::create_dir_all(&source).unwrap();
        git(&original, &["init", "-q", "-b", "local"]).await;
        git(&original, &["config", "--local", "core.autocrlf", "false"]).await;
        git(
            &original,
            &["config", "--local", "core.hooksPath", "no-hooks"],
        )
        .await;
        fs::write(original.join(".gitignore"), "private.txt\n").unwrap();
        fs::write(original.join("outside.txt"), "outside\n").unwrap();
        for file in ["a.txt", "b.txt"] {
            fs::write(source.join(file), "base\n").unwrap();
        }
        git(&original, &["add", "."]).await;
        commit(&original, "initial").await;
        let path = root.to_str().unwrap();
        git(
            &original,
            &["worktree", "add", "-q", "-b", branch, path, "HEAD"],
        )
        .await;
        let pair = Pair {
            source: source.to_str().unwrap().into(),
            workspace: root.join(scope).to_str().unwrap().into(),
            root: path.into(),
            branch: branch.into(),
        };
        Self { dir, pair }
    }

    fn source(&self) -> &Path {
        Path::new(&self.pair.source)
    }

    fn work(&self) -> &Path {
        Path::new(&self.pair.workspace)
    }
}

async fn blocked(pair: &Pair) {
    if let Ok(plan) = preview(pair).await {
        assert!(!plan.can_apply, "適用できない変更のはずです: {plan:?}");
        assert!(apply(pair, &plan).await.is_err());
    }
}

#[tokio::test]
async fn scoped_changes_include_committed_staged_and_unstaged_files() {
    let f = Fixture::new().await;
    let source = f.source();
    let work = f.work();
    let top = Path::new(&f.pair.root);
    // 元のブランチだけで追加された記録を、作業側の削除として扱わない。
    fs::write(source.join("original.txt"), "keep me\n").unwrap();
    git(source, &["add", "original.txt"]).await;
    commit(source, "original only").await;
    fs::write(work.join("a.txt"), "committed\n").unwrap();
    fs::write(top.join("outside.txt"), "other change\n").unwrap();
    git(top, &["add", "."]).await;
    commit(top, "edit").await;
    fs::write(work.join("追加 1.txt"), "staged\n").unwrap();
    git(work, &["add", "追加 1.txt"]).await;
    fs::write(work.join("b.txt"), "unstaged\n").unwrap();
    fs::write(work.join("new.txt"), "untracked\n").unwrap();
    fs::write(work.join("private.txt"), "ignored\n").unwrap();
    let before = git(work, &["status", "--porcelain"]).await;
    let plan = preview(&f.pair).await.unwrap();
    assert!(plan.can_apply);
    assert_eq!(plan.branch, "local");
    assert_eq!(plan.head, git(source, &["rev-parse", "HEAD"]).await);
    assert_eq!(plan.worktree_head, git(work, &["rev-parse", "HEAD"]).await);
    assert_eq!(plan.files.len(), 3);
    assert_eq!(plan.untracked, 1);
    for name in ["outside.txt", "new.txt", "private.txt"] {
        assert!(!plan.patch.contains(name));
    }
    assert!(git(source, &["status", "--porcelain"]).await.is_empty());
    apply(&f.pair, &plan).await.unwrap();
    for (name, expected) in [
        ("a.txt", "committed\n"),
        ("追加 1.txt", "staged\n"),
        ("b.txt", "unstaged\n"),
        ("../outside.txt", "outside\n"),
        ("original.txt", "keep me\n"),
    ] {
        assert_eq!(fs::read_to_string(source.join(name)).unwrap(), expected);
    }
    assert!(!source.join("new.txt").exists());
    assert!(!source.join("private.txt").exists());
    assert_eq!(git(work, &["status", "--porcelain"]).await, before);
    assert_eq!(git(source, &["rev-parse", "HEAD"]).await, plan.head);
    assert!(git(source, &["diff", "--cached", "--name-only"])
        .await
        .is_empty());
    assert!(apply(&f.pair, &plan).await.is_err());
}

#[tokio::test]
async fn same_commit_in_another_repository_or_different_scope_is_rejected() {
    let f = Fixture::new().await;
    let other = Fixture::new().await;
    assert_eq!(
        git(f.source(), &["rev-parse", "HEAD"]).await,
        git(other.source(), &["rev-parse", "HEAD"]).await
    );
    fs::write(f.work().join("a.txt"), "changed\n").unwrap();
    let plan = preview(&f.pair).await.unwrap();
    assert!(plan.can_apply);
    for changed in [
        Pair {
            source: other.pair.source.clone(),
            ..f.pair.clone()
        },
        Pair {
            source: f.source().parent().unwrap().to_str().unwrap().into(),
            ..f.pair.clone()
        },
        Pair {
            workspace: f.pair.root.clone(),
            ..f.pair.clone()
        },
        Pair {
            root: other.pair.root.clone(),
            ..f.pair.clone()
        },
        Pair {
            branch: "custom/job/other".into(),
            ..f.pair.clone()
        },
    ] {
        blocked(&changed).await;
        assert!(apply(&changed, &plan).await.is_err());
    }
    for dir in [f.source(), other.source()] {
        assert!(git(dir, &["status", "--porcelain"]).await.is_empty());
    }
}

#[tokio::test]
async fn confirmation_is_bound_to_both_heads_the_branch_and_working_contents() {
    let f = Fixture::new().await;
    fs::write(f.work().join("a.txt"), "before\n").unwrap();
    let plan = preview(&f.pair).await.unwrap();
    assert!(plan.can_apply);
    let mut edited = plan.clone();
    edited.patch = edited.patch.replace("+before", "+different");
    assert_ne!(edited.patch, plan.patch);
    assert!(apply(&f.pair, &edited).await.is_err());
    commit(f.source(), "source moved").await;
    assert!(apply(&f.pair, &plan).await.is_err());
    let plan = preview(&f.pair).await.unwrap();
    assert!(plan.can_apply);
    commit(f.work(), "work moved").await;
    assert!(apply(&f.pair, &plan).await.is_err());
    let plan = preview(&f.pair).await.unwrap();
    assert!(plan.can_apply);
    git(f.source(), &["branch", "-m", "renamed"]).await;
    assert!(apply(&f.pair, &plan).await.is_err());
    let plan = preview(&f.pair).await.unwrap();
    assert!(plan.can_apply);
    fs::write(f.work().join("a.txt"), "after\n").unwrap();
    assert!(apply(&f.pair, &plan).await.is_err());
    assert_eq!(
        fs::read_to_string(f.source().join("a.txt")).unwrap(),
        "base\n"
    );
}

#[tokio::test]
async fn dirty_destination_preserves_index_working_copy_and_untracked_files() {
    let f = Fixture::new().await;
    fs::write(f.work().join("a.txt"), "incoming\n").unwrap();
    let plan = preview(&f.pair).await.unwrap();
    assert!(plan.can_apply);
    let source = f.source();
    fs::write(source.join("b.txt"), "in index\n").unwrap();
    git(source, &["add", "b.txt"]).await;
    blocked(&f.pair).await;
    fs::write(source.join("b.txt"), "in progress\n").unwrap();
    fs::write(source.join("new.txt"), "personal\n").unwrap();
    assert!(apply(&f.pair, &plan).await.is_err());
    assert_eq!(git(source, &["show", ":docs one/b.txt"]).await, "in index");
    for (name, text) in [
        ("a.txt", "base\n"),
        ("b.txt", "in progress\n"),
        ("new.txt", "personal\n"),
    ] {
        assert_eq!(fs::read_to_string(source.join(name)).unwrap(), text);
    }
}

#[tokio::test]
async fn ignored_file_at_destination_is_never_replaced_by_a_staged_addition() {
    let f = Fixture::new().await;
    fs::write(f.work().join("private.txt"), "incoming\n").unwrap();
    git(f.work(), &["add", "-f", "private.txt"]).await;
    fs::write(f.source().join("private.txt"), "local only\n").unwrap();
    assert!(git(f.source(), &["status", "--porcelain"]).await.is_empty());
    blocked(&f.pair).await;
    assert_eq!(
        fs::read_to_string(f.source().join("private.txt")).unwrap(),
        "local only\n"
    );
}

#[tokio::test]
async fn deletion_or_binary_change_blocks_the_entire_batch() {
    for binary in [false, true] {
        let f = Fixture::new().await;
        fs::write(f.work().join("a.txt"), "safe text\n").unwrap();
        if binary {
            fs::write(f.work().join("b.txt"), b"binary\0data").unwrap();
        } else {
            git(f.work(), &["rm", "--cached", "b.txt"]).await;
        }
        blocked(&f.pair).await;
        for name in ["a.txt", "b.txt"] {
            assert_eq!(fs::read_to_string(f.source().join(name)).unwrap(), "base\n");
        }
    }
}

#[tokio::test]
async fn unfinished_operation_and_invisible_edits_prevent_transfer() {
    let f = Fixture::new().await;
    fs::write(f.work().join("a.txt"), "incoming\n").unwrap();
    let plan = preview(&f.pair).await.unwrap();
    assert!(plan.can_apply);
    git(f.source(), &["update-index", "--assume-unchanged", "a.txt"]).await;
    fs::write(f.source().join("a.txt"), "invisible\n").unwrap();
    assert!(apply(&f.pair, &plan).await.is_err());
    assert_eq!(
        fs::read_to_string(f.source().join("a.txt")).unwrap(),
        "invisible\n"
    );
    let dir = git(f.work(), &["rev-parse", "--absolute-git-dir"]).await;
    fs::write(
        Path::new(&dir).join("MERGE_HEAD"),
        format!("{}\n", plan.head),
    )
    .unwrap();
    assert_eq!(preview(&f.pair).await.unwrap().reason, "unfinished");
    assert!(super::exclusive(&f.pair, &[f.pair.root.clone()]).is_err());
    assert!(super::exclusive(
        &f.pair,
        &[f.source().join("..").to_string_lossy().into_owned()]
    )
    .is_err());
    assert!(super::exclusive(&f.pair, &[]).is_ok());
}

#[tokio::test]
async fn missing_destination_stays_missing_and_unmerged_work_needs_no_marker() {
    let f = Fixture::new().await;
    fs::write(f.work().join("a.txt"), "incoming\n").unwrap();
    git(f.source(), &["update-index", "--skip-worktree", "a.txt"]).await;
    fs::remove_file(f.source().join("a.txt")).unwrap();
    blocked(&f.pair).await;
    assert!(!f.source().join("a.txt").exists());
    let blob = git(f.work(), &["rev-parse", "HEAD:docs one/b.txt"]).await;
    let entries = format!(
        "0 {}\tdocs one/b.txt\n100644 {blob} 2\tdocs one/b.txt\n100644 {blob} 3\tdocs one/b.txt\n",
        "0".repeat(blob.len())
    );
    crate::git_stdin_env(
        f.work(),
        &["update-index", "--index-info"],
        super::LOCAL,
        entries.as_bytes(),
    )
    .await
    .unwrap();
    assert_eq!(preview(&f.pair).await.unwrap().reason, "unfinished");
}

#[tokio::test]
async fn unresolved_file_outside_the_selected_folder_prevents_transfer() {
    let f = Fixture::new().await;
    let root = Path::new(&f.pair.root);
    fs::write(f.work().join("a.txt"), "incoming\n").unwrap();
    let plan = preview(&f.pair).await.unwrap();
    assert!(plan.can_apply);
    let blob = git(root, &["rev-parse", "HEAD:outside.txt"]).await;
    let entries = format!(
        "0 {}\toutside.txt\n100644 {blob} 2\toutside.txt\n100644 {blob} 3\toutside.txt\n",
        "0".repeat(blob.len())
    );
    crate::git_stdin_env(
        root,
        &["update-index", "--index-info"],
        super::LOCAL,
        entries.as_bytes(),
    )
    .await
    .unwrap();
    assert!(git(f.work(), &["ls-files", "-u"]).await.is_empty());
    assert_eq!(preview(&f.pair).await.unwrap().reason, "unfinished");
    assert_eq!(apply(&f.pair, &plan).await.unwrap_err(), "HANDOFF_CHANGED");
    assert_eq!(
        fs::read_to_string(f.source().join("a.txt")).unwrap(),
        "base\n"
    );
}
