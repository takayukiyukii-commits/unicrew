use super::*;
use crate::{git_out, prepare_in, worktree_plan};
use std::fs;

struct Fixture {
    dir: PathBuf,
    source: PathBuf,
    root: PathBuf,
    default: PathBuf,
    target: Target,
    parent: Option<String>,
}

impl Drop for Fixture {
    fn drop(&mut self) {
        if let Err(e) = fs::remove_dir_all(&self.dir) {
            eprintln!("試験専用フォルダを片付けられませんでした: {e}");
        }
    }
}

async fn git(p: &Path, args: &[&str]) -> String {
    git_out(p, args).await.unwrap()
}

async fn commit(p: &Path) {
    git(p, &["add", "."]).await;
    git(
        p,
        &[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "-qm",
            "change",
        ],
    )
    .await;
}

impl Fixture {
    async fn new(custom: bool) -> Self {
        static NEXT: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);
        let dir = std::env::temp_dir().join(format!(
            "crew-cleanup-{}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos(),
            NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
        ));
        fs::create_dir(&dir).unwrap();
        let source = dir.join("original");
        let sub = source.join("docs folder");
        let other = dir.join("parent");
        let default = dir.join("managed");
        fs::create_dir_all(&sub).unwrap();
        fs::create_dir(&other).unwrap();
        git(&source, &["init", "-qb", "local"]).await;
        git(&source, &["config", "core.hooksPath", "no-hooks"]).await;
        git(&source, &["config", "core.autocrlf", "false"]).await;
        fs::write(source.join(".gitignore"), ".env\n").unwrap();
        fs::write(sub.join("file"), "start\n").unwrap();
        commit(&source).await;
        let parent = custom.then(|| other.to_string_lossy().into_owned());
        let id = "ab1234567890ab1234567890".to_string();
        let job = prepare_in(
            default.clone(),
            sub.to_string_lossy().into_owned(),
            id.clone(),
            "chat".into(),
            worktree_plan::Options {
                directory: parent.clone(),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        let root = PathBuf::from(&job.path);
        let target = Target {
            id,
            folder_id: None,
            pair: Pair {
                source: sub.to_string_lossy().into_owned(),
                workspace: job.workspace,
                root: job.path,
                branch: job.branch,
            },
            start: Some(job.start),
            source_branch: job.source_branch,
        };
        Self {
            dir,
            source,
            root,
            default,
            target,
            parent,
        }
    }
    async fn read(&self) -> Review {
        inspect(
            &self.default,
            self.parent.as_deref(),
            self.target.clone(),
            &[],
        )
        .await
        .unwrap()
    }
}

#[tokio::test]
async fn fresh_is_not_merged_and_review_expires_after_another_commit() {
    let f = Fixture::new(false).await;
    let original = f.read().await;
    assert!(!original.merged);
    assert_eq!(original.reason, "");
    assert!(original.last_change > 0);
    verify(&f.default, None, &original, &[]).await.unwrap();
    fs::write(f.root.join("draft"), "new").unwrap();
    commit(&f.root).await;
    assert!(!f.read().await.merged);
    assert!(verify(&f.default, None, &original, &[]).await.is_err());
    git(&f.source, &["merge", "--ff-only", &f.target.pair.branch]).await;
    let merged = f.read().await;
    assert!(merged.merged);
    git(&f.source, &["checkout", "-qb", "same-content"]).await;
    assert!(!f.read().await.merged);
    assert!(verify(&f.default, None, &merged, &[]).await.is_err());
    assert!(f.root.join("draft").exists());
}

#[tokio::test]
async fn ignored_and_untracked_items_and_hidden_edits_are_protected() {
    let f = Fixture::new(false).await;
    let original = f.read().await;
    fs::write(f.root.join(".env"), "test\n").unwrap();
    assert_eq!(f.read().await.reason, "ignored");
    assert!(verify(&f.default, None, &original, &[]).await.is_err());
    assert_eq!(fs::read_to_string(f.root.join(".env")).unwrap(), "test\n");
    let f = Fixture::new(false).await;
    git(
        &f.root,
        &["update-index", "--assume-unchanged", "docs folder/file"],
    )
    .await;
    fs::write(f.root.join("docs folder/file"), "unseen edit\n").unwrap();
    assert_eq!(f.read().await.reason, "hidden");
    fs::write(f.root.join("not tracked"), "local").unwrap();
    assert_eq!(f.read().await.reason, "dirty");
}

#[tokio::test]
async fn tracked_edits_sparse_files_and_empty_folders_are_kept() {
    let f = Fixture::new(false).await;
    fs::write(f.root.join("docs folder/file"), "change").unwrap();
    assert_eq!(f.read().await.reason, "dirty");
    let f = Fixture::new(false).await;
    git(
        &f.root,
        &["update-index", "--skip-worktree", "docs folder/file"],
    )
    .await;
    assert_eq!(f.read().await.reason, "hidden");
    let f = Fixture::new(false).await;
    let ready = f.read().await;
    fs::create_dir(f.root.join("docs folder/empty")).unwrap();
    assert_eq!(f.read().await.reason, "hidden");
    assert!(verify(&f.default, None, &ready, &[]).await.is_err());
    fs::write(f.root.join("docs folder/.env"), "new").unwrap();
    assert_eq!(files_changed(&f.root).await.unwrap(), "ignored");
}

#[tokio::test]
async fn custom_directory_is_bound_to_the_original_repo_branch_and_chat() {
    let f = Fixture::new(true).await;
    let ready = f.read().await;
    assert_eq!(ready.reason, "");
    assert!(verify(&f.default, None, &ready, &[]).await.is_err());
    let mut changed = ready.clone();
    changed.target.id = "b".repeat(24);
    assert!(verify(&f.default, f.parent.as_deref(), &changed, &[])
        .await
        .is_err());
    assert!(verify(
        &f.default,
        f.parent.as_deref(),
        &ready,
        &[f.target.pair.workspace.clone()]
    )
    .await
    .is_err());
    git(&f.source, &["worktree", "lock", &f.target.pair.root]).await;
    assert_eq!(f.read().await.reason, "operation");
    assert!(verify(&f.default, f.parent.as_deref(), &ready, &[])
        .await
        .is_err());
}

#[tokio::test]
async fn relocated_conversation_keeps_its_old_id_and_checks_the_new_folder_id() {
    let mut f = Fixture::new(false).await;
    f.target.folder_id = Some(f.target.id.clone());
    f.target.id = "older-conversation".into();
    let reviewed = f.read().await;
    assert_eq!(reviewed.target.id, "older-conversation");
    assert_eq!(reviewed.target.folder_id, f.target.folder_id);
    for wrong in [None, Some("c".repeat(24))] {
        let mut target = f.target.clone();
        target.folder_id = wrong;
        assert!(inspect(&f.default, None, target, &[]).await.is_err());
    }
}
