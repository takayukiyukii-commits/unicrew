use super::*;
use crate::git_out;
use std::fs;

async fn repo() -> tempfile::TempDir {
    let d = tempfile::tempdir().unwrap();
    let p = d.path();
    git_out(p, &["init", "-q", "-b", "work"]).await.unwrap();
    for (k, v) in [
        ("user.name", "QA"),
        ("user.email", "qa@example.invalid"),
        ("commit.gpgsign", "false"),
        ("core.hooksPath", "local-hooks"),
        ("core.autocrlf", "false"),
    ] {
        git_out(p, &["config", "--local", k, v]).await.unwrap();
    }
    d
}

async fn prepare(ws: &Path, items: &[(&str, bool)]) -> Result<Ready, String> {
    let pos = branch_history::position(ws).await.unwrap();
    inspect(Request {
        source: Source {
            workspace: ws.to_str().unwrap().to_owned(),
            branch: pos.branch,
            head: pos.head,
        },
        title: "保存の試験".into(),
        items: items
            .iter()
            .map(|(file, staged)| Choice {
                file: file.to_string(),
                staged: *staged,
            })
            .collect(),
    })
    .await
}

#[tokio::test]
async fn selected_versions_leave_other_staged_and_working_changes_intact() {
    let dir = repo().await;
    let p = dir.path();
    fs::create_dir(p.join("sub")).unwrap();
    for f in ["sub/notes.txt", "sub/delete", "other.txt"] {
        fs::write(p.join(f), "base\n").unwrap();
    }
    git_out(p, &["add", "--", "sub", "other.txt"])
        .await
        .unwrap();
    let before = prepare(
        p,
        &[
            ("sub/notes.txt", true),
            ("sub/delete", true),
            ("other.txt", true),
        ],
    )
    .await
    .unwrap();
    assert!(before.plan.request.source.head.is_none());
    commit(&before).await.unwrap();
    fs::write(p.join("sub/notes.txt"), "staged\n").unwrap();
    fs::write(p.join("other.txt"), "do not include\n").unwrap();
    git_out(p, &["add", "--", "sub/notes.txt", "other.txt"])
        .await
        .unwrap();
    fs::write(p.join("sub/notes.txt"), "newer unsaved\n").unwrap();
    fs::write(p.join("sub/二 つ,目.md"), "new\n").unwrap();
    fs::remove_file(p.join("sub/delete")).unwrap();
    let ready = prepare(
        &p.join("sub"),
        &[
            ("sub/notes.txt", true),
            ("sub/二 つ,目.md", false),
            ("sub/delete", false),
        ],
    )
    .await
    .unwrap();
    assert!(!serde_json::to_string(&ready.plan)
        .unwrap()
        .contains("newer unsaved"));
    let hash = commit(&ready).await.unwrap();
    assert_eq!(git_out(p, &["rev-parse", "HEAD"]).await.unwrap(), hash);
    assert_eq!(
        git_out(p, &["show", "HEAD:sub/notes.txt"]).await.unwrap(),
        "staged"
    );
    assert_eq!(
        git_out(p, &["show", "HEAD:sub/二 つ,目.md"]).await.unwrap(),
        "new"
    );
    assert_eq!(
        git_out(p, &["show", "HEAD:other.txt"]).await.unwrap(),
        "base"
    );
    assert_eq!(
        git_out(p, &["diff", "--cached", "--name-only"])
            .await
            .unwrap(),
        "other.txt"
    );
    assert_eq!(
        git_out(p, &["show", ":other.txt"]).await.unwrap(),
        "do not include"
    );
    assert_eq!(
        git_out(p, &["diff", "--name-only"]).await.unwrap(),
        "sub/notes.txt"
    );
    assert_eq!(
        fs::read_to_string(p.join("sub/notes.txt")).unwrap(),
        "newer unsaved\n"
    );
    assert!(git_out(p, &["show", "HEAD:sub/delete"]).await.is_err());
    assert!(commit(&ready).await.is_err());
}

#[tokio::test]
async fn changed_content_actor_stage_and_scope_are_refused_before_writes() {
    let dir = repo().await;
    let p = dir.path();
    fs::create_dir(p.join("sub")).unwrap();
    fs::write(p.join("a"), "original\n").unwrap();
    let initial = prepare(p, &[("a", false)]).await.unwrap();
    assert!(prepare(&p.join("sub"), &[("a", false)]).await.is_err());
    assert!(prepare(p, &[("a", false), ("a", false)]).await.is_err());
    fs::write(p.join("a"), "surprise\n").unwrap();
    assert!(commit(&initial).await.is_err());
    assert!(!p.join(".git/index").exists());
    fs::write(p.join("a"), "original\n").unwrap();
    git_out(p, &["config", "user.name", "Change"])
        .await
        .unwrap();
    assert!(commit(&initial).await.is_err());
    assert!(!p.join(".git/index").exists());
    git_out(p, &["add", "--", "a"]).await.unwrap();
    assert!(prepare(p, &[("a", false)]).await.is_err());
    let new = prepare(p, &[("a", true)]).await.unwrap();
    fs::write(p.join("a"), "staged elsewhere\n").unwrap();
    git_out(p, &["add", "--", "a"]).await.unwrap();
    assert!(commit(&new).await.is_err());
    assert!(branch_history::position(p).await.unwrap().head.is_none());
}

#[tokio::test]
async fn private_or_ambiguous_files_are_not_accepted() {
    assert!(private(&format!("value = AQ.{}", "x".repeat(32))));
    assert!(!private("read docs/FAQ.md before continuing"));
    let dir = repo().await;
    let p = dir.path();
    fs::write(p.join(".env.test"), "ordinary\n").unwrap();
    fs::write(p.join("notes"), "password=not-a-real-value\n").unwrap();
    for name in [
        ".env.test",
        "notes",
        "../out",
        "a\u{202e}file",
        "a\nb",
        ".git/config",
        "x/credentials.json",
        "id_rsa",
        "sub/.ssh/config",
    ] {
        assert!(prepare(p, &[(name, false)]).await.is_err());
    }
    assert!(branch_history::position(p).await.unwrap().head.is_none());
}
