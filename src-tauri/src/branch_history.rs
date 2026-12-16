//! 「変更」パネルの直近の履歴。比較には手元にある参照だけを使う。
use serde::Serialize;
use std::path::Path;

#[derive(Debug, PartialEq, Serialize)]
pub(super) struct History {
    branch: String,
    comparison: Option<Comparison>,
    commits: Vec<Commit>,
}

#[derive(Debug, PartialEq, Serialize)]
struct Comparison {
    base: String,
    ahead: u64,
    behind: u64,
}

#[derive(Debug, PartialEq, Serialize)]
struct Commit {
    id: String,
    title: String,
}

async fn local(ws: &Path, args: &[&str]) -> Result<String, String> {
    super::git_out_env(
        ws,
        args,
        &[
            ("GIT_NO_LAZY_FETCH", "1"),
            ("GIT_OPTIONAL_LOCKS", "0"),
            ("LC_ALL", "C"),
        ],
    )
    .await
}

async fn compare(ws: &Path, head: &str) -> Result<Comparison, String> {
    // 浅い履歴では分岐点が欠けることがあるため、正確な件数として表示しない。
    if local(ws, &["rev-parse", "--is-shallow-repository"]).await? != "false" {
        return Err("履歴が一部しかありません".into());
    }
    let reference = local(ws, &["symbolic-ref", "-q", "refs/remotes/origin/HEAD"])
        .await
        .unwrap_or_else(|_| "refs/remotes/origin/main".into());
    let base = reference
        .strip_prefix("refs/remotes/")
        .filter(|s| s.starts_with("origin/"))
        .ok_or("比較先がありません")?;
    let diff = format!("{head}...{reference}");
    let counts = local(ws, &["rev-list", "--left-right", "--count", &diff, "--"]).await?;
    let (a, b) = counts
        .split_once('\t')
        .ok_or("比較結果を読み取れませんでした")?;
    Ok(Comparison {
        base: base.to_owned(),
        ahead: a.parse().map_err(|_| "進んだ件数を読み取れませんでした")?,
        behind: b.parse().map_err(|_| "遅れた件数を読み取れませんでした")?,
    })
}

#[derive(Debug, PartialEq)]
pub(super) struct Position {
    pub(super) branch: String,
    pub(super) head: Option<String>,
}

pub(super) async fn position(ws: &Path) -> Result<Position, String> {
    let branch = local(ws, &["branch", "--show-current"]).await?;
    // 最初のコミット前でもブランチ名は表示できる。
    let head = local(ws, &["rev-parse", "--quiet", "--verify", "HEAD^{commit}"])
        .await
        .ok();
    Ok(Position { branch, head })
}

pub(super) async fn finish(ws: &Path, start: Position) -> Result<History, String> {
    let mut history = History {
        branch: start.branch.clone(),
        comparison: None,
        commits: Vec::new(),
    };
    if let Some(head) = &start.head {
        match recent(ws, head).await {
            Ok(commits) => {
                history.commits = commits;
                history.comparison = compare(ws, head).await.ok();
            }
            Err(e) => eprintln!("コミットの履歴を読み込めませんでした: {e}"),
        }
    }
    if start != position(ws).await? {
        return Err("BRANCH_CHANGED".into());
    }
    Ok(history)
}

async fn recent(ws: &Path, head: &str) -> Result<Vec<Commit>, String> {
    let output = local(
        ws,
        &[
            "log",
            "-10",
            "--no-show-signature",
            "--no-notes",
            "--no-decorate",
            "--format=%H%x09%s",
            head,
            "--",
        ],
    )
    .await?;
    let mut commits = Vec::new();
    for line in output.lines() {
        let (id, title) = line.split_once('\t').unwrap_or((line, ""));
        if id.len() < 40 || !id.bytes().all(|c| c.is_ascii_hexdigit()) {
            return Err("コミット番号を読み取れませんでした".into());
        }
        commits.push(Commit {
            id: id.to_owned(),
            title: title.chars().take(240).collect(),
        });
    }
    Ok(commits)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git_out;

    async fn read(ws: &Path) -> Result<History, String> {
        finish(ws, position(ws).await?).await
    }

    #[tokio::test]
    async fn compares_against_local_default_and_handles_detached_head() {
        let dir = std::env::temp_dir().join(format!(
            "unicrew-history-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir(&dir).unwrap();
        git_out(&dir, &["init", "-q", "-b", "task"]).await.unwrap();
        let empty = crate::workspace_status(dir.to_string_lossy().into_owned())
            .await
            .unwrap()
            .history
            .unwrap();
        assert_eq!(empty.branch, "task");
        assert!(empty.commits.is_empty());
        let unborn = position(&dir).await.unwrap();
        let root = &dir;
        let commit = |title: &'static str| async move {
            git_out(
                root,
                &[
                    "-c",
                    "user.name=Test",
                    "-c",
                    "user.email=test@example.invalid",
                    "-c",
                    "commit.gpgsign=false",
                    "commit",
                    "--allow-empty",
                    "-m",
                    title,
                ],
            )
            .await
            .unwrap();
        };
        commit("開始").await;
        assert_eq!(finish(&dir, unborn).await.unwrap_err(), "BRANCH_CHANGED");
        assert!(read(&dir).await.unwrap().comparison.is_none());
        git_out(&dir, &["update-ref", "refs/remotes/origin/main", "HEAD"])
            .await
            .unwrap();
        commit("手元の変更").await;
        let start = position(&dir).await.unwrap();
        git_out(&dir, &["branch", "-m", "alternate"]).await.unwrap();
        assert_eq!(finish(&dir, start).await.unwrap_err(), "BRANCH_CHANGED");
        git_out(&dir, &["branch", "-m", "task"]).await.unwrap();
        let h = read(&dir).await.unwrap();
        assert_eq!(h.branch, "task");
        assert_eq!(h.commits[0].title, "手元の変更");
        assert_eq!(
            h.comparison,
            Some(Comparison {
                base: "origin/main".into(),
                ahead: 1,
                behind: 0
            })
        );
        git_out(&dir, &["checkout", "-q", "--detach", "HEAD~1"])
            .await
            .unwrap();
        commit("別の変更").await;
        commit("もう一つ").await;
        git_out(&dir, &["update-ref", "refs/remotes/origin/stable", "HEAD"])
            .await
            .unwrap();
        git_out(
            &dir,
            &[
                "symbolic-ref",
                "refs/remotes/origin/HEAD",
                "refs/remotes/origin/stable",
            ],
        )
        .await
        .unwrap();
        assert!(read(&dir).await.unwrap().branch.is_empty());
        git_out(&dir, &["checkout", "-q", "task"]).await.unwrap();
        assert_eq!(
            read(&dir).await.unwrap().comparison,
            Some(Comparison {
                base: "origin/stable".into(),
                ahead: 1,
                behind: 2
            })
        );
        for _ in 0..11 {
            commit("続き").await;
        }
        assert_eq!(read(&dir).await.unwrap().commits.len(), 10);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
