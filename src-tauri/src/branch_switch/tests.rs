use super::{apply, inspect, Plan};
use crate::git_out;
use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};

struct Repo {
    dir: PathBuf,
    top: PathBuf,
    sub: PathBuf,
}

impl Drop for Repo {
    fn drop(&mut self) {
        if let Err(e) = fs::remove_dir_all(&self.dir) {
            eprintln!("試験用フォルダを片付けられませんでした: {e}");
        }
    }
}

impl Repo {
    async fn git(&self, args: &[&str]) -> String {
        git_out(&self.top, args)
            .await
            .unwrap_or_else(|e| panic!("{args:?}: {e}"))
    }

    async fn commit(&self, title: &str) {
        self.git(&["add", "."]).await;
        self.git(&[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "-qm",
            title,
        ])
        .await;
    }

    // 作業場所は下の階層。ブランチを切り替えると上の階層のファイルも変わる。
    async fn new(add_ignored: bool) -> Self {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let dir = std::env::temp_dir().join(format!(
            "unicrew-switch-{}-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir(&dir).unwrap();
        let top = dir.join("work tree");
        let sub = top.join("docs one");
        let repo = Self { dir, top, sub };
        fs::create_dir_all(&repo.sub).unwrap();
        repo.git(&["init", "-q", "-b", "local"]).await;
        repo.git(&["config", "--local", "core.hooksPath", "no-hooks"])
            .await;
        repo.git(&["config", "--local", "core.autocrlf", "false"])
            .await;
        fs::write(repo.top.join(".gitignore"), "private.txt\n").unwrap();
        fs::write(repo.top.join("outside.txt"), "outside\n").unwrap();
        repo.commit("root").await;
        repo.git(&["branch", "without-folder"]).await;
        fs::write(repo.sub.join("a.txt"), "base\n").unwrap();
        repo.commit("base").await;
        repo.git(&["checkout", "-qb", "docs"]).await;
        fs::write(repo.top.join("outside.txt"), "updated\n").unwrap();
        fs::write(repo.sub.join("a.txt"), "changed\n").unwrap();
        fs::write(repo.sub.join("追加 1.txt"), "new\n").unwrap();
        if add_ignored {
            fs::write(repo.top.join("private.txt"), "tracked\n").unwrap();
            repo.git(&["add", "-f", "private.txt"]).await;
        }
        repo.commit("docs").await;
        repo.git(&["checkout", "-q", "local"]).await;
        repo
    }

    // 追跡先の記録だけを一時リポジトリの中で用意する。取得も送信もしない。
    async fn track_docs(&self) {
        self.git(&["remote", "add", "origin", "."]).await;
        self.git(&["update-ref", "refs/remotes/origin/docs", "refs/heads/docs"])
            .await;
        self.git(&["branch", "--set-upstream-to=origin/docs", "local"])
            .await;
    }

    async fn switch_plan(&self) -> Plan {
        let plan = inspect(&self.sub, Some("docs")).await.unwrap();
        assert!(plan.can_apply, "切り替えられるはずです: {plan:?}");
        plan
    }

    async fn unchanged(&self, head: &str) {
        assert_eq!(self.git(&["branch", "--show-current"]).await, "local");
        assert_eq!(self.git(&["rev-parse", "HEAD"]).await, head);
        assert_eq!(
            fs::read_to_string(self.sub.join("a.txt")).unwrap(),
            "base\n"
        );
        assert!(!self.sub.join("追加 1.txt").exists());
    }
}

#[tokio::test]
async fn switch_updates_the_whole_tree_and_keeps_both_local_branches() {
    let repo = Repo::new(false).await;
    let plan = repo.switch_plan().await;
    assert_eq!(plan.branch, "local");
    assert_eq!(
        plan.head,
        repo.git(&["rev-parse", "refs/heads/local"]).await
    );
    assert_eq!(plan.target, "docs");
    assert_eq!(
        plan.commit,
        repo.git(&["rev-parse", "refs/heads/docs"]).await
    );
    assert!(plan.files.iter().any(|file| file == "outside.txt"));
    assert!(plan.files.iter().any(|file| file.ends_with("追加 1.txt")));
    apply(&repo.sub, &plan, &[]).await.unwrap();
    assert_eq!(repo.git(&["branch", "--show-current"]).await, "docs");
    assert_eq!(repo.git(&["rev-parse", "HEAD"]).await, plan.commit);
    assert_eq!(
        repo.git(&["rev-parse", "refs/heads/local"]).await,
        plan.head
    );
    assert_eq!(
        fs::read_to_string(repo.top.join("outside.txt")).unwrap(),
        "updated\n"
    );
    assert_eq!(
        fs::read_to_string(repo.sub.join("追加 1.txt")).unwrap(),
        "new\n"
    );
    assert!(repo.git(&["status", "--porcelain"]).await.is_empty());
}

#[tokio::test]
async fn edits_outside_selected_folder_prevent_switch_even_after_review() {
    let repo = Repo::new(false).await;
    let plan = repo.switch_plan().await;
    let outside = repo.top.join("outside.txt");
    fs::write(&outside, "local edits\n").unwrap();
    assert!(apply(&repo.sub, &plan, &[]).await.is_err());
    repo.git(&["add", "outside.txt"]).await;
    assert!(apply(&repo.sub, &plan, &[]).await.is_err());
    assert_eq!(repo.git(&["show", ":outside.txt"]).await, "local edits");
    assert_eq!(fs::read_to_string(outside).unwrap(), "local edits\n");
    repo.unchanged(&plan.head).await;
}

#[tokio::test]
async fn switch_preserves_untracked_files_and_ignored_files_at_the_destination() {
    let repo = Repo::new(true).await;
    let plan = repo.switch_plan().await;
    let private = repo.top.join("private.txt");
    fs::write(&private, "keep this\n").unwrap();
    assert!(repo.git(&["status", "--porcelain"]).await.is_empty());
    assert!(apply(&repo.sub, &plan, &[]).await.is_err());
    assert_eq!(fs::read_to_string(private).unwrap(), "keep this\n");
    repo.unchanged(&plan.head).await;

    let repo = Repo::new(false).await;
    let plan = repo.switch_plan().await;
    let untracked = repo.sub.join("追加 1.txt");
    fs::write(&untracked, "local draft\n").unwrap();
    assert!(apply(&repo.sub, &plan, &[]).await.is_err());
    assert_eq!(fs::read_to_string(untracked).unwrap(), "local draft\n");
    assert_eq!(repo.git(&["rev-parse", "HEAD"]).await, plan.head);
}

#[tokio::test]
async fn missing_selected_folder_and_nonlocal_targets_are_not_selectable() {
    let repo = Repo::new(false).await;
    let head = repo.git(&["rev-parse", "HEAD"]).await;
    repo.track_docs().await;
    for target in ["without-folder", "origin/docs", "HEAD~1", "unknown"] {
        if let Ok(plan) = inspect(&repo.sub, Some(target)).await {
            assert!(!plan.can_apply, "この候補は選べません: {plan:?}");
            assert!(apply(&repo.sub, &plan, &[]).await.is_err());
        }
    }
    repo.unchanged(&head).await;
}

#[tokio::test]
async fn worktree_places_from_a_subfolder_returns_the_right_worktree_without_its_path() {
    let repo = Repo::new(false).await;
    let other = repo.dir.join("second checkout");
    repo.git(&["worktree", "add", "-q", other.to_str().unwrap(), "docs"]).await;
    for (location, selected) in [(&repo.sub, 0), (&other, 1)] {
        let rows = super::places::worktree_places(location.to_string_lossy().into_owned()).await.unwrap();
        let data = serde_json::to_value(rows).unwrap();
        assert_eq!(data.as_array().unwrap().len(), 2);
        assert_eq!(data[selected]["current"], true);
        assert_eq!(data[1-selected]["current"], false);
        assert_eq!(data[1]["branch"], "docs");
        assert!(!data.to_string().contains("second checkout"));
    }
}

#[tokio::test]
async fn target_claimed_by_another_worktree_after_preview_is_left_alone() {
    let repo = Repo::new(false).await;
    let plan = repo.switch_plan().await;
    let other = repo.dir.join("other");
    repo.git(&["worktree", "add", "-q", other.to_str().unwrap(), "docs"])
        .await;
    assert!(apply(&repo.sub, &plan, &[]).await.is_err());
    repo.unchanged(&plan.head).await;
    assert_eq!(
        git_out(&other, &["branch", "--show-current"])
            .await
            .unwrap(),
        "docs"
    );
}

#[tokio::test]
async fn overlapping_open_folders_and_changed_local_ref_invalidate_confirmation() {
    let repo = Repo::new(false).await;
    let plan = repo.switch_plan().await;
    for other in [&repo.dir, &repo.sub, &repo.sub.join("..")] {
        assert!(
            apply(&repo.sub, &plan, &[other.to_string_lossy().into_owned()])
                .await
                .is_err()
        );
    }
    repo.git(&["update-ref", "refs/heads/docs", "HEAD"]).await;
    assert!(apply(&repo.sub, &plan, &[]).await.is_err());
    repo.unchanged(&plan.head).await;
}

#[tokio::test]
async fn fast_forward_uses_the_reviewed_upstream_commit_and_keeps_the_local_branch() {
    let repo = Repo::new(false).await;
    repo.track_docs().await;
    let plan = inspect(&repo.top, None).await.unwrap();
    assert!(plan.can_apply, "{plan:?}");
    assert_eq!(plan.target, "origin/docs");
    assert_eq!(
        plan.commit,
        repo.git(&["rev-parse", "refs/remotes/origin/docs"]).await
    );
    apply(&repo.top, &plan, &[]).await.unwrap();
    assert_eq!(repo.git(&["branch", "--show-current"]).await, "local");
    assert_eq!(repo.git(&["rev-parse", "HEAD"]).await, plan.commit);
    assert_eq!(
        fs::read_to_string(repo.sub.join("a.txt")).unwrap(),
        "changed\n"
    );
    assert!(repo.git(&["status", "--porcelain"]).await.is_empty());
}

#[tokio::test]
async fn fast_forward_refuses_stale_remote_tracking_data_and_diverged_history() {
    let repo = Repo::new(false).await;
    repo.track_docs().await;
    let plan = inspect(&repo.sub, None).await.unwrap();
    assert!(plan.can_apply, "{plan:?}");
    repo.git(&["update-ref", "refs/remotes/origin/docs", "HEAD"])
        .await;
    assert!(apply(&repo.sub, &plan, &[]).await.is_err());
    repo.unchanged(&plan.head).await;
    repo.git(&["update-ref", "refs/remotes/origin/docs", "refs/heads/docs"])
        .await;
    // 変更ファイルが重ならなくても、自動でマージコミットを作らせない。
    fs::write(repo.top.join("local.txt"), "local only\n").unwrap();
    repo.commit("local change").await;
    let head = repo.git(&["rev-parse", "HEAD"]).await;
    if let Ok(diverged) = inspect(&repo.sub, None).await {
        assert!(!diverged.can_apply, "{diverged:?}");
        assert!(apply(&repo.sub, &diverged, &[]).await.is_err());
    }
    assert!(apply(&repo.sub, &plan, &[]).await.is_err());
    repo.unchanged(&head).await;
    assert_eq!(
        fs::read_to_string(repo.top.join("local.txt")).unwrap(),
        "local only\n"
    );
}

#[tokio::test]
async fn fetch_only_the_explicit_tracking_ref_without_touching_files() {
    let repo = Repo::new(false).await;
    repo.track_docs().await;
    let head = repo.git(&["rev-parse", "HEAD"]).await;
    let record = repo.top.join(".git/FETCH_HEAD");
    fs::write(&record, b"preserve\n").unwrap();
    let other = "refs/remotes/origin/other";
    repo.git(&["update-ref", other, &head]).await;
    let dest = "refs/remotes/origin/docs";
    repo.git(&["update-ref", dest, &head]).await;
    assert!(super::fetch(&repo.sub, "local", &head, "origin/other")
        .await
        .is_err());
    assert_eq!(repo.git(&["rev-parse", dest]).await, head);
    super::fetch(&repo.sub, "local", &head, "origin/docs")
        .await
        .unwrap();
    assert_eq!(
        repo.git(&["rev-parse", dest]).await,
        repo.git(&["rev-parse", "docs"]).await
    );
    assert!(!repo.git(&["branch", "-r"]).await.contains("origin/local"));
    assert_eq!(repo.git(&["rev-parse", other]).await, head);
    assert_eq!(fs::read(&record).unwrap(), b"preserve\n");
    repo.unchanged(&head).await;
    repo.git(&["symbolic-ref", dest, "refs/heads/local"]).await;
    assert_eq!(
        super::fetch(&repo.top, "local", &head, "origin/docs")
            .await
            .unwrap_err(),
        "BRANCH_UPSTREAM"
    );
    repo.unchanged(&head).await;
}

#[tokio::test]
async fn custom_merge_options_never_stage_changes() {
    let repo = Repo::new(false).await;
    repo.track_docs().await;
    let first = inspect(&repo.top, None).await.unwrap();
    assert!(first.can_apply);
    repo.git(&["config", "--local", "branch.local.mergeOptions", "--squash"])
        .await;
    assert_eq!(inspect(&repo.top, None).await.unwrap().reason, "custom");
    assert!(apply(&repo.top, &first, &[]).await.is_err());
    repo.unchanged(&first.head).await;
    assert!(repo.git(&["status", "--porcelain"]).await.is_empty());
}

#[tokio::test]
async fn updating_a_branch_held_by_two_worktrees_is_blocked() {
    let repo = Repo::new(false).await;
    repo.track_docs().await;
    let other = repo.dir.join("second");
    repo.git(&[
        "worktree",
        "add",
        "--detach",
        other.to_str().unwrap(),
        "HEAD",
    ])
    .await;
    git_out(&other, &["symbolic-ref", "HEAD", "refs/heads/local"])
        .await
        .unwrap();
    let plan = inspect(&repo.top, None).await.unwrap();
    assert_eq!(plan.reason, "occupied");
    assert!(!plan.can_apply);
    repo.unchanged(&plan.head).await;
}

#[tokio::test]
async fn sparse_checkout_cannot_remove_the_open_folder() {
    let repo = Repo::new(false).await;
    repo.git(&["checkout", "-qb", "only-b"]).await;
    repo.git(&["mv", "docs one/a.txt", "docs one/b.txt"]).await;
    repo.commit("rename").await;
    repo.git(&["checkout", "-q", "local"]).await;
    let plan = inspect(&repo.sub, Some("only-b")).await.unwrap();
    assert!(plan.can_apply);
    repo.git(&["sparse-checkout", "set", "--no-cone", "/docs one/a.txt"])
        .await;
    assert_eq!(
        inspect(&repo.sub, Some("only-b")).await.unwrap().reason,
        "hidden"
    );
    assert!(apply(&repo.sub, &plan, &[]).await.is_err());
    repo.unchanged(&plan.head).await;
}

#[tokio::test]
async fn github_search_uses_the_reviewed_tracking_branch_and_does_not_contact_origin() {
    let repo = Repo::new(false).await;
    repo.track_docs().await;
    repo.git(&[
        "remote",
        "set-url",
        "origin",
        "https://github.com/team/example.git",
    ])
    .await;
    let head = repo.git(&["rev-parse", "HEAD"]).await;
    let project = crate::github_activity::github_project(
        repo.sub.to_string_lossy().into_owned(),
        "local".into(),
        head.clone(),
    )
    .await
    .unwrap();
    assert_eq!(
        serde_json::to_value(&project).unwrap(),
        serde_json::json!({"repo":"team/example", "searchBranch":"docs"})
    );
    repo.git(&["branch", "--unset-upstream"]).await;
    let result = crate::github_activity::github_project(
        repo.sub.to_string_lossy().into_owned(),
        "local".into(),
        head,
    )
    .await
    .unwrap();
    assert_ne!(result, project);
    assert_eq!(
        serde_json::to_value(&result).unwrap()["searchBranch"],
        "local"
    );
}

// 既定の名前は決め打ちしない。取得元も試験用のフォルダの中だけに用意する。
mod default_branch {
    use super::*;
    use crate::branch_switch::default_branch::{advance, fetch_default, plan};

    async fn fixture() -> (Repo, String, String) {
        let repo = Repo::new(false).await;
        let old = repo.git(&["rev-parse", "local"]).await;
        let next = repo.git(&["rev-parse", "docs"]).await;
        repo.git(&["branch", "stable", &old]).await;
        let bare = repo.dir.join("test origin.git");
        let path = bare.to_str().unwrap();
        repo.git(&["clone", "--bare", "--no-hardlinks", "--quiet", ".", path])
            .await;
        repo.git(&[
            "--git-dir",
            path,
            "symbolic-ref",
            "HEAD",
            "refs/heads/stable",
        ])
        .await;
        repo.git(&["--git-dir", path, "update-ref", "refs/heads/stable", &next])
            .await;
        repo.git(&["remote", "add", "origin", path]).await;
        for branch in ["local", "stable"] {
            let dest = format!("origin/{branch}");
            repo.git(&["update-ref", &format!("refs/remotes/{dest}"), &old])
                .await;
            repo.git(&["branch", "--set-upstream-to", &dest, branch])
                .await;
        }
        repo.git(&[
            "symbolic-ref",
            "refs/remotes/origin/HEAD",
            "refs/remotes/origin/stable",
        ])
        .await;
        (repo, old, next)
    }

    #[tokio::test]
    async fn downloads_and_advances_only_the_unopened_default() {
        let (repo, old, next) = fixture().await;
        let before = plan(&repo.sub).await.unwrap();
        assert_eq!(before.target, "stable");
        assert!(advance(&repo.sub, &before, &next).await.is_err());
        let downloaded = fetch_default(&repo.sub, &before).await.unwrap();
        assert_eq!(next, downloaded);
        assert_eq!(repo.git(&["rev-parse", "stable"]).await, old);
        advance(&repo.sub, &before, &downloaded).await.unwrap();
        assert_eq!(repo.git(&["rev-parse", "stable"]).await, next);
        repo.unchanged(&old).await;
        assert_eq!(repo.git(&["rev-parse", "origin/local"]).await, old);
        assert!(advance(&repo.sub, &before, &downloaded).await.is_err());
        let same = plan(&repo.sub).await.unwrap();
        advance(&repo.sub, &same, &next).await.unwrap();
    }

    #[tokio::test]
    async fn local_edits_or_a_worktree_claim_after_download_stop_the_update() {
        let (repo, old, next) = fixture().await;
        let before = plan(&repo.sub).await.unwrap();
        repo.git(&["update-ref", "refs/remotes/origin/stable", &next])
            .await;
        fs::write(repo.top.join("outside.txt"), "my work").unwrap();
        assert_eq!(
            advance(&repo.sub, &before, &next).await.unwrap_err(),
            "DEFAULT_BUSY"
        );
        assert_eq!(
            fs::read_to_string(repo.top.join("outside.txt")).unwrap(),
            "my work"
        );
        fs::write(repo.top.join("outside.txt"), "outside\n").unwrap();
        let another = repo.dir.join("other place");
        repo.git(&["worktree", "add", "-q", another.to_str().unwrap(), "stable"])
            .await;
        assert_eq!(
            advance(&repo.sub, &before, &next).await.unwrap_err(),
            "DEFAULT_BUSY"
        );
        assert_eq!(repo.git(&["rev-parse", "stable"]).await, old);
        assert_eq!(plan(&another).await.unwrap_err(), "DEFAULT_OPEN");
    }

    #[tokio::test]
    async fn refuses_ahead_diverged_and_reconfigured_branches() {
        let (repo, old, next) = fixture().await;
        let initial = plan(&repo.top).await.unwrap();
        fs::write(repo.top.join("my file"), "local").unwrap();
        repo.commit("my local work").await;
        let newer = repo.git(&["rev-parse", "HEAD"]).await;
        repo.git(&["update-ref", "refs/heads/stable", &newer]).await;
        assert!(advance(&repo.sub, &initial, &old).await.is_err());
        let changed = plan(&repo.top).await.unwrap();
        assert_eq!(
            advance(&repo.top, &changed, &old).await.unwrap_err(),
            "DEFAULT_DIVERGED"
        );
        repo.git(&["update-ref", "refs/remotes/origin/stable", &next])
            .await;
        assert_eq!(
            advance(&repo.top, &changed, &next).await.unwrap_err(),
            "DEFAULT_DIVERGED"
        );
        repo.git(&["branch", "--set-upstream-to=origin/local", "stable"])
            .await;
        assert!(plan(&repo.sub).await.is_err());
        assert_eq!(repo.git(&["rev-parse", "stable"]).await, newer);
    }

    #[tokio::test]
    async fn remote_default_must_still_match_the_recorded_name() {
        let (repo, old, _) = fixture().await;
        let before = plan(&repo.sub).await.unwrap();
        let bare = repo.dir.join("test origin.git");
        repo.git(&[
            "--git-dir",
            bare.to_str().unwrap(),
            "symbolic-ref",
            "HEAD",
            "refs/heads/docs",
        ])
        .await;
        assert_eq!(
            fetch_default(&repo.top, &before).await.unwrap_err(),
            "DEFAULT_CHANGED"
        );
        assert_eq!(repo.git(&["rev-parse", "stable"]).await, old);
        assert_eq!(repo.git(&["rev-parse", "origin/stable"]).await, old);
        repo.git(&[
            "symbolic-ref",
            "refs/remotes/origin/HEAD",
            "refs/remotes/origin/missing",
        ])
        .await;
        assert!(plan(&repo.sub).await.is_err());
    }
}
