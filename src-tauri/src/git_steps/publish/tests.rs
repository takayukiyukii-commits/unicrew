use super::*;
use crate::git_out;
use std::fs;

async fn git(p: &Path, args: &[&str]) -> String {
    git_out(p, args).await.unwrap()
}

async fn initial() -> (tempfile::TempDir, String) {
    let dir = tempfile::tempdir().unwrap();
    let p = dir.path();
    git(p, &["init", "-q", "-b", "main"]).await;
    for (k, v) in [
        ("user.name", "QA"),
        ("user.email", "qa@example.invalid"),
        ("commit.gpgsign", "false"),
        ("core.hooksPath", "qa-only"),
    ] {
        git(p, &["config", k, v]).await;
    }
    fs::write(p.join("report"), "day 1\n").unwrap();
    git(p, &["add", "--", "report"]).await;
    git(p, &["commit", "-qm", "base"]).await;
    let head = git(p, &["rev-parse", "HEAD"]).await;
    (dir, head)
}

async fn record(p: &Path, file: &str, text: &str) -> String {
    fs::write(p.join(file), text).unwrap();
    git(p, &["add", "--", file]).await;
    git(p, &["commit", "-qm", "update"]).await;
    git(p, &["rev-parse", "HEAD"]).await
}

fn target(dir: &Path, branch: &str, head: &str) -> Target {
    Target {
        source: Source {
            workspace: dir.to_string_lossy().into_owned(),
            head: Some(head.into()),
            branch: branch.into(),
        },
        repository: "sample/test".into(),
        transport: "https".into(),
        database: "unused".into(),
    }
}

#[test]
fn symref_required_and_malformed_remote_is_not_an_empty_branch() {
    let a = "a".repeat(40);
    let b = "b".repeat(40);
    let bare = format!("ref: refs/heads/main\tHEAD\n{a}\tHEAD\n");
    assert_eq!(remote_state(bare.as_bytes(), "topic").unwrap().head, None);
    assert!(remote_state(bare.as_bytes(), "main").is_err());
    let full = format!("{bare}{b}\trefs/heads/topic\n");
    assert_eq!(
        remote_state(full.as_bytes(), "topic").unwrap().head,
        Some(b)
    );
    assert!(remote_state(format!("{bare}bad\trefs/heads/topic\n").as_bytes(), "topic").is_err());
    assert!(remote_state(b"", "topic").is_err());
    assert!(remote_state(format!("{full}{full}").as_bytes(), "topic").is_err());
}

#[tokio::test]
async fn verified_origin_only_and_no_network_during_local_preview() {
    let (dir, first) = initial().await;
    let p = dir.path();
    let s = target(p, "main", &first).source;
    assert!(destination(s.clone()).await.is_err());
    git(
        p,
        &["remote", "add", "origin", "https://github.com/qa/crew.git"],
    )
    .await;
    assert_eq!(destination(s.clone()).await.unwrap().repository, "qa/crew");
    git(
        p,
        &[
            "config",
            "remote.origin.pushurl",
            "https://github.com/qa/else.git",
        ],
    )
    .await;
    assert!(destination(s.clone()).await.is_err());
    git(p, &["config", "--unset", "remote.origin.pushurl"]).await;
    git(p, &["config", "branch.main.remote", "fork"]).await;
    assert!(destination(s.clone()).await.is_err());
    git(p, &["config", "--unset", "branch.main.remote"]).await;
    fs::write(p.join("new"), "edit").unwrap();
    assert!(destination(s.clone()).await.is_err());
}

#[tokio::test]
async fn review_tracks_every_commit_and_both_directions_before_push() {
    let (dir, base) = initial().await;
    let p = dir.path();
    git(p, &["switch", "-qc", "feature"]).await;
    let remote = Remote {
        base: "main".into(),
        base_head: base.clone(),
        head: None,
    };
    let a = record(p, "report", "day 2\n").await;
    let b = record(p, "new.txt", "extra\n").await;
    let t = target(p, "feature", &b);
    let new = compare(t.clone(), remote.clone()).await.unwrap();
    assert_eq!(new.next, Next::Push);
    assert_eq!(new.commits, [b.clone(), a.clone()]);
    assert_eq!(new.files, ["new.txt", "report"]);
    let published = Remote {
        head: Some(b.clone()),
        ..remote.clone()
    };
    assert_eq!(
        compare(t.clone(), published.clone()).await.unwrap().next,
        Next::CreatePull
    );
    assert_eq!(
        compare(target(p, "feature", &a), published.clone())
            .await
            .unwrap()
            .next,
        Next::Pull
    );
    assert_eq!(
        compare(
            target(p, "main", &base),
            Remote {
                head: Some(base.clone()),
                ..remote.clone()
            }
        )
        .await
        .unwrap()
        .next,
        Next::Current
    );
    assert_eq!(
        compare(
            t.clone(),
            Remote {
                head: Some("a".repeat(40)),
                ..remote.clone()
            }
        )
        .await
        .unwrap()
        .next,
        Next::Fetch
    );
    git(p, &["switch", "-qc", "other", &base]).await;
    let other = record(p, "other", "more\n").await;
    assert_eq!(
        compare(target(p, "other", &other), published)
            .await
            .unwrap()
            .next,
        Next::Diverged
    );
    record(p, "leak", "password=not-a-credential").await;
    let end = record(p, "leak", "removed\n").await;
    assert!(compare(target(p, "other", &end), remote).await.is_err());
}

#[tokio::test]
async fn local_peer_accepts_one_branch_only_and_refuses_non_fast_forward() {
    let (dir, base) = initial().await;
    let p = dir.path();
    let peer = tempfile::tempdir().unwrap();
    git(peer.path(), &["init", "--bare", "-q", "-b", "main"]).await;
    git(
        p,
        &["remote", "add", "origin", peer.path().to_str().unwrap()],
    )
    .await;
    assert!(destination(target(p, "main", &base).source).await.is_err());
    git(p, &["tag", "-a", "release-test", "-m", "qa"]).await;
    git(p, &["config", "push.followTags", "true"]).await;
    git(
        p,
        &[
            "config",
            "remote.origin.push",
            "refs/heads/main:refs/heads/other",
        ],
    )
    .await;
    push(p, &base, "main").await.unwrap();
    git(p, &["switch", "-qc", "topic/sub"]).await;
    let head = record(p, "report", "new\n").await;
    push(p, &head, "topic/sub").await.unwrap();
    assert!(push(p, &base, "topic/sub").await.is_err());
    let t = target(p, "topic/sub", &head);
    assert_eq!(
        remote(&t).await.unwrap(),
        Remote {
            base: "main".into(),
            base_head: base,
            head: Some(head)
        }
    );
    assert_eq!(
        git(peer.path(), &["for-each-ref", "--format=%(refname)"]).await,
        "refs/heads/main\nrefs/heads/topic/sub"
    );
}
