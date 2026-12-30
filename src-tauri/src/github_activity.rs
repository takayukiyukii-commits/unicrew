//! 変更画面から明示的に依頼されたときだけ、GitHub CLI で一覧を読み込む。
use serde::{Deserialize, Serialize};
use std::future::Future;
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncReadExt;

pub(super) mod actions;
pub(super) mod inbox;
pub(super) mod logs;
pub(super) mod pull_list;
pub(super) mod pull_status;
pub(super) mod review;
pub(super) mod sign_in;
pub(super) mod topics;

const LIMIT: u64 = 2 * 1024 * 1024;
const FORMAT: &str = "GITHUB_FORMAT";

pub(super) fn repository(remote: &str) -> Result<String, String> {
    let raw = [
        "https://github.com/",
        "git@github.com:",
        "ssh://git@github.com/",
    ]
    .iter()
    .find_map(|prefix| remote.strip_prefix(prefix))
    .ok_or("GITHUB_ORIGIN")?;
    let path = raw.strip_suffix('/').unwrap_or(raw);
    let repo = path.strip_suffix(".git").unwrap_or(path);
    super::validate_github_repo(repo).map_err(|_| "GITHUB_ORIGIN")?;
    Ok(repo.into())
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub(super) struct Project {
    repo: String,
    search_branch: String,
}

#[tauri::command]
pub(super) async fn github_project(
    workspace: String,
    branch: String,
    head: String,
) -> Result<Project, String> {
    let ws = Path::new(&workspace);
    if branch.is_empty()
        || branch.chars().any(char::is_control)
        || super::branch_switch::position(ws).await? != (branch.clone(), head)
    {
        return Err("BRANCH_CHANGED".into());
    }
    let remote = super::git_out_env(
        ws,
        &["remote", "get-url", "origin"],
        &[("GIT_NO_LAZY_FETCH", "1")],
    )
    .await
    .map_err(|_| "GITHUB_ORIGIN")?;
    let repo = repository(&remote)?;
    // 同じ名前の別の PR を選ばないよう、origin を追跡していればそちらのブランチ名で探す。
    let search_branch = match super::branch_switch::upstream(ws, &branch).await {
        Ok(name) => name,
        Err(code) if code == "BRANCH_UPSTREAM" => branch,
        Err(code) => return Err(code),
    };
    Ok(Project {
        repo,
        search_branch,
    })
}

#[derive(Deserialize, Copy, Clone)]
#[serde(rename_all = "camelCase")]
pub(super) enum Section {
    Pulls,
    Issues,
}

fn args(section: Section, repo: &str, branch: &str) -> Vec<String> {
    let mut args: Vec<String> = match section {
        Section::Pulls => vec!["pr", "list", "--state", "open", "--limit", "20",
            "--json", "number,title,url,baseRefName,baseRefOid,headRefName,headRefOid,isCrossRepository,isDraft,mergeable,reviewDecision,statusCheckRollup,changedFiles,files"],
        Section::Issues => vec!["issue", "list", "--state", "all", "--limit", "100",
            "--json", "number,title,url,state,labels,assignees"],
    }.into_iter().map(str::to_string).collect();
    args.extend(["--repo".into(), format!("github.com/{repo}")]);
    if matches!(section, Section::Pulls) {
        args.push(format!("--head={branch}"));
    }
    args
}

async fn query(args: &[String]) -> Result<Vec<u8>, String> {
    query_limited(args, LIMIT).await
}

fn gh(args: &[String]) -> tokio::process::Command {
    tool("gh", args)
}

/// 質問や更新の案内を挟ませずに gh を動かす形。持ち主が消えたら終わる。標準エラーは捨てる（要るところだけ付け直す）。
/// 試験は、gh の代わりの道具をこの形で起こす。
fn tool(name: &str, args: &[impl AsRef<std::ffi::OsStr>]) -> tokio::process::Command {
    let mut cli = super::build_silent_command(name);
    cli.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .env("GH_HOST", "github.com")
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1")
        .env("GH_NO_EXTENSION_UPDATE_NOTIFIER", "1");
    cli
}

/// 道具を探すところから、画面のほかの処理を止めない場所で始める。PATH に切れた共有フォルダがあると、そこで待たされる。
async fn start(command: impl FnOnce() -> tokio::process::Command + Send + 'static) -> std::io::Result<tokio::process::Child> {
    tokio::task::spawn_blocking(move || command().spawn()).await.map_err(std::io::Error::other)?
}

/// 待つのをやめた後も、gh を動かしておく長さ。
const FINISH: Duration = Duration::from_secs(120);

/// 呼んだ側が待つのをやめても、終わるまで続ける。
/// 新しい gh は、期限の近い鍵を入れ替えてから使う。その途中で止めると鍵を失い、サインインし直しになる。
async fn finish<T: Send + 'static>(work: impl Future<Output = T> + Send + 'static) -> Option<T> {
    tokio::spawn(tokio::time::timeout(FINISH, work)).await.ok()?.ok()
}

/// 道具を1回動かして、終わり方と本文を受け取る。
async fn run(
    command: impl FnOnce() -> tokio::process::Command + Send + 'static,
    limit: u64,
) -> Result<(Option<i32>, Vec<u8>), String> {
    let work = finish(async move {
        let mut child = start(command).await.map_err(|error| match error.kind() {
            std::io::ErrorKind::NotFound => "GITHUB_MISSING",
            _ => "GITHUB_QUERY",
        })?;
        let mut data = Vec::new();
        if let Some(output) = child.stdout.take() {
            output.take(limit + 1).read_to_end(&mut data).await.map_err(|_| "GITHUB_QUERY")?;
        }
        if data.len() as u64 > limit {
            return Err("GITHUB_LARGE");
        }
        Ok((child.wait().await.map_err(|_| "GITHUB_QUERY")?.code(), data))
    });
    work.await.unwrap_or(Err("GITHUB_QUERY")).map_err(str::to_owned)
}

async fn query_limited(args: &[String], limit: u64) -> Result<Vec<u8>, String> {
    let args = args.to_vec();
    match run(move || gh(&args), limit).await? {
        (Some(0), data) => Ok(data),
        _ => Err("GITHUB_QUERY".into()),
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawItem {
    number: u32,
    title: String,
    url: String,
    state: Option<String>,
    labels: Option<Vec<Label>>,
    assignees: Option<Vec<Assignee>>,
    head_ref_name: Option<String>,
    head_ref_oid: Option<String>,
    base_ref_name: Option<String>,
    base_ref_oid: Option<String>,
    changed_files: Option<u32>,
    files: Option<Vec<ChangedFile>>,
    is_cross_repository: Option<bool>,
    is_draft: Option<bool>,
    mergeable: Option<String>,
    review_decision: Option<String>,
    status_check_rollup: Option<Vec<RawCheck>>,
}

#[derive(Serialize, Deserialize)]
struct ChangedFile {
    path: String,
    additions: u32,
    deletions: u32,
}

#[derive(Serialize)]
struct Changes {
    base: String,
    total: u32,
    files: Vec<ChangedFile>,
}

#[derive(Deserialize)]
struct Assignee {
    login: Option<String>,
}

#[derive(Deserialize)]
struct Label {
    name: String,
}

#[derive(Deserialize)]
struct RawCheck {
    #[serde(rename = "detailsUrl")]
    details_url: Option<String>,
    name: Option<String>,
    context: Option<String>,
    status: Option<String>,
    conclusion: Option<String>,
    state: Option<String>,
}

#[derive(Serialize)]
struct Check {
    job: Option<logs::Job>,
    name: String,
    state: &'static str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Item {
    number: u32,
    title: String,
    url: String,
    state: &'static str,
    labels: Vec<String>,
    assignees: Option<Vec<String>>,
    base: Option<String>,
    head: Option<String>,
    checks: Vec<Check>,
    conflict: Option<bool>,
    review: Option<&'static str>,
    changes: Option<Changes>,
}

#[derive(Serialize)]
pub(super) struct Activity {
    items: Vec<Item>,
    limited: bool,
}

fn check(raw: RawCheck, repo: &str) -> Check {
    let status = raw
        .conclusion
        .as_deref()
        .filter(|s| !s.is_empty())
        .or(raw.state.as_deref())
        .or(raw.status.as_deref())
        .unwrap_or_default();
    let state = match status {
        "SUCCESS" => "passed",
        "FAILURE" | "ERROR" | "TIMED_OUT" | "ACTION_REQUIRED" | "STARTUP_FAILURE" => "failed",
        "PENDING" | "IN_PROGRESS" | "QUEUED" | "REQUESTED" | "WAITING" | "EXPECTED" => "pending",
        "CANCELLED" | "STALE" => "cancelled",
        "SKIPPED" | "NEUTRAL" => "skipped",
        _ => "unknown",
    };
    Check {
        job: if state == "failed" {
            raw.details_url.as_deref().and_then(|url| logs::job(repo, url))
        } else { None },
        name: raw.name.or(raw.context).unwrap_or_default(),
        state,
    }
}

// gh の結果から表示に必要な項目だけを返す。リンクは確認済みのリポジトリと番号から組み立て直す。
fn parse(data: &[u8], section: Section, repo: &str, branch: &str) -> Result<Activity, String> {
    let raw: Vec<RawItem> = serde_json::from_slice(data).map_err(|_| FORMAT)?;
    let pulls = matches!(section, Section::Pulls);
    let limited = raw.len() >= if pulls { 20 } else { 100 };
    let mut items = Vec::new();
    for row in raw {
        let kind = if pulls { "pull" } else { "issues" };
        let url = format!("https://github.com/{repo}/{kind}/{}", row.number);
        if row.number == 0 || !row.url.eq_ignore_ascii_case(&url) {
            return Err(FORMAT.into());
        }
        let mut item = Item {
            number: row.number,
            title: row.title,
            url,
            state: "open",
            labels: vec![],
            assignees: None,
            base: None,
            head: None,
            checks: vec![],
            conflict: None,
            review: None,
            changes: None,
        };
        if pulls {
            if row.is_cross_repository.ok_or(FORMAT)? || row.head_ref_name.ok_or(FORMAT)? != branch
            {
                continue;
            }
            let head = row.head_ref_oid.ok_or(FORMAT)?;
            if !matches!(head.len(), 40 | 64) || !super::is_hex_oid(&head) {
                return Err(FORMAT.into());
            }
            if let (Some(base), Some(total), Some(files)) =
                (row.base_ref_oid, row.changed_files, row.files)
            {
                // 変更ファイルの一覧は途中で切れることがある。取得数を全件数として扱わない。
                if !matches!(base.len(), 40 | 64)
                    || !super::is_hex_oid(&base)
                    || files.len() > total as usize
                    || files.iter().any(|f| f.path.is_empty())
                {
                    return Err(FORMAT.into());
                }
                item.changes = Some(Changes { base, total, files });
            }
            item.head = Some(head);
            item.base = Some(row.base_ref_name.ok_or(FORMAT)?);
            if row.is_draft.ok_or(FORMAT)? {
                item.state = "draft";
            }
            // 競合の有無は取り込みの許可と別。未判定を「競合なし」と表示しない。
            item.conflict = match row.mergeable.as_deref() {
                Some("CONFLICTING") => Some(true),
                Some("MERGEABLE") => Some(false),
                _ => None,
            };
            item.review = match row.review_decision.as_deref() {
                Some("CHANGES_REQUESTED") => Some("changesRequested"),
                Some("REVIEW_REQUIRED") => Some("required"),
                Some("APPROVED") => Some("approved"),
                _ => None,
            };
            item.checks = row
                .status_check_rollup
                .unwrap_or_default()
                .into_iter()
                .map(|raw| check(raw, repo))
                .collect();
        } else {
            item.state = match row.state.as_deref() {
                Some("OPEN") => "open",
                Some("CLOSED") => "closed",
                _ => return Err(FORMAT.into()),
            };
            // 未取得・読み取れないアカウントと、誰も割り当てていない Issue は区別する。
            item.assignees = row.assignees.and_then(|accounts| {
                accounts.into_iter().map(|a| a.login.filter(|login| {
                    !login.is_empty() && login.len() <= 100 && login.bytes().all(|c|
                        c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'[' | b']'))
                })).collect()
            });
            item.labels = row
                .labels
                .unwrap_or_default()
                .into_iter()
                .map(|l| l.name)
                .collect();
        }
        items.push(item);
    }
    Ok(Activity { items, limited })
}

#[tauri::command]
pub(super) async fn github_activity(
    workspace: String,
    branch: String,
    head: String,
    project: Project,
    section: Section,
) -> Result<Activity, String> {
    let verify = || async {
        if github_project(workspace.clone(), branch.clone(), head.clone()).await? != project {
            return Err("BRANCH_CHANGED".to_owned());
        }
        Ok(())
    };
    verify().await?;
    let args = args(section, &project.repo, &project.search_branch);
    let data = tokio::time::timeout(std::time::Duration::from_secs(30), query(&args))
        .await
        .map_err(|_| "GITHUB_TIMEOUT")??;
    verify().await?;
    parse(&data, section, &project.repo, &project.search_branch)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn only_plain_github_remotes_can_be_shown() {
        for remote in [
            "git@github.com:team/app.git",
            "ssh://git@github.com/team/app",
            "https://github.com/team/app.git/",
        ] {
            assert_eq!(repository(remote).unwrap(), "team/app");
        }
        for remote in [
            "https://name@github.com/team/app",
            "https://github.com/team/app?q=1",
            "https://github.com/other/team/app",
            "https://other/team/app",
            "file:///app",
            "git@github.com:../app",
        ] {
            assert_eq!(repository(remote).unwrap_err(), "GITHUB_ORIGIN");
        }
    }
    #[test]
    fn only_reads_lists_and_keeps_branch_names_out_of_issue_requests() {
        let pulls = args(Section::Pulls, "team/app", "docs/topic");
        assert_eq!(pulls[..2], ["pr", "list"]);
        assert!(pulls.iter().any(|arg| arg.contains("mergeable,reviewDecision")));
        assert_eq!(pulls.last().unwrap(), "--head=docs/topic");
        let issues = args(Section::Issues, "team/app", "docs/topic");
        assert_eq!(issues[..2], ["issue", "list"]);
        assert!(!issues.join(" ").contains("docs/topic"));
        assert!(issues.iter().any(|arg|arg.ends_with("labels,assignees")));
        assert!(issues.contains(&"github.com/team/app".to_string()));
    }
    #[tokio::test]
    async fn a_tool_is_left_to_finish_after_the_wait_is_over() {
        // 1秒ほどかかって、最後に印を残す道具。途中で止めると、印は残らない。
        let place = tempfile::tempdir().unwrap();
        let folder = place.path().to_owned();
        let slow = move || {
            let mut slow = if cfg!(windows) {
                tool("cmd", &["/C", "ping -n 2 127.0.0.1 >NUL & echo done> finished"])
            } else {
                tool("sh", &["-c", "sleep 1; echo done > finished"])
            };
            slow.current_dir(folder);
            slow
        };
        assert!(tokio::time::timeout(Duration::from_millis(200), run(slow, LIMIT)).await.is_err());
        let mark = place.path().join("finished");
        assert!(!mark.exists());
        for _ in 0..100 {
            if mark.exists() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        panic!("待つのをやめたら、道具も止めてしまった");
    }

    #[tokio::test]
    async fn the_way_a_tool_ended_is_told_apart() {
        let shell = |line: &'static str| move || if cfg!(windows) { tool("cmd", &["/C", line]) } else { tool("sh", &["-c", line]) };
        let (code, data) = run(shell("echo ok"), LIMIT).await.unwrap();
        assert_eq!((code, String::from_utf8(data).unwrap().trim()), (Some(0), "ok"));
        assert_eq!(run(shell("exit 4"), LIMIT).await.unwrap(), (Some(4), vec![]));
        assert_eq!(run(shell("echo ok"), 1).await.unwrap_err(), "GITHUB_LARGE");
        assert_eq!(run(|| tool("unicrew-no-such-tool", &[""; 0]), LIMIT).await.unwrap_err(), "GITHUB_MISSING");
    }

    #[test]
    fn review_and_conflicts_are_independent_and_unknown_is_not_approval() {
        for (mergeable, decision, conflict, review) in [
            ("CONFLICTING", "CHANGES_REQUESTED", Some(true), Some("changesRequested")),
            ("CONFLICTING", "APPROVED", Some(true), Some("approved")),
            ("MERGEABLE", "REVIEW_REQUIRED", Some(false), Some("required")),
            ("UNKNOWN", "SOMETHING_ELSE", None, None),
        ] {
            let data = json!([{"number":9,"title":"Update","url":"https://github.com/team/app/pull/9",
                "baseRefName":"main","headRefName":"docs","headRefOid":"b".repeat(40),
                "isDraft":false,"isCrossRepository":false,"mergeable":mergeable,"reviewDecision":decision}]);
            let result = parse(data.to_string().as_bytes(), Section::Pulls, "team/app", "docs").unwrap();
            assert_eq!(result.items[0].conflict, conflict);
            assert_eq!(result.items[0].review, review);
        }
    }

    #[test]
    fn only_matching_heads_are_returned_and_unfamiliar_checks_are_not_green() {
        let pull = json!({"number":3,"title":"Review","url":"https://github.com/Team/app/pull/3",
            "baseRefOid":"a".repeat(40),"changedFiles":102,"files":[{"path":"docs/note.md","additions":3,"deletions":1}],
            "baseRefName":"main","headRefName":"docs","headRefOid":"b".repeat(40),"isDraft":true,"isCrossRepository":false,
            "statusCheckRollup":[{"name":"lint","conclusion":"FAILURE","status":"COMPLETED"},
                {"context":"build","state":"SUCCESS"},{"name":"test","status":"QUEUED","conclusion":""},{"status":"COMPLETED"}]});
        let mut fork = pull.clone();
        fork["isCrossRepository"] = json!(true);
        let mut other = pull.clone();
        other["headRefName"] = json!("another");
        let raw = json!([fork, pull, other]).to_string();
        let result = parse(raw.as_bytes(), Section::Pulls, "team/app", "docs").unwrap();
        assert_eq!(result.items.len(), 1);
        let item = &result.items[0];
        assert_eq!(item.state, "draft");
        let changes = item.changes.as_ref().unwrap();
        assert_eq!(changes.total, 102);
        assert_eq!(changes.files.len(), 1);
        assert_eq!(changes.files[0].path, "docs/note.md");
        assert_eq!(changes.files[0].additions, 3);
        assert_eq!(changes.files[0].deletions, 1);
        assert!(parse(
            raw.replace("\"changedFiles\":102", "\"changedFiles\":0")
                .as_bytes(),
            Section::Pulls,
            "team/app",
            "docs"
        )
        .is_err());
        assert_eq!(item.url, "https://github.com/team/app/pull/3");
        assert_eq!(
            item.checks.iter().map(|c| c.state).collect::<Vec<_>>(),
            ["failed", "passed", "pending", "unknown"]
        );
    }
    #[test]
    fn issues_keep_labels_but_reject_other_repositories_or_bad_numbers() {
        let raw = json!([{"number":9,"title":"修正","url":"https://github.com/team/app/issues/9","state":"CLOSED","labels":[{"name":"UI"}]}]).to_string();
        let issues = |text: &str| parse(text.as_bytes(), Section::Issues, "team/app", "docs");
        let result = issues(&raw).unwrap();
        assert_eq!(result.items[0].state, "closed");
        assert_eq!(result.items[0].labels, ["UI"]);
        assert_eq!(result.items[0].assignees, None);
        let people = |assignees: serde_json::Value| {
            let mut value: serde_json::Value = serde_json::from_str(&raw).unwrap();
            value[0]["assignees"] = assignees;
            issues(&value.to_string()).unwrap().items.remove(0).assignees
        };
        assert_eq!(people(json!([])), Some(vec![]));
        assert_eq!(people(json!([{"login":"team-a","name":"private"},{"login":"bot[bot]"}])),
            Some(vec!["team-a".into(), "bot[bot]".into()]));
        for bad in [json!([{"login":null}]), json!([{"login":"a\nb"}]), json!([{"login":"@none"}])] {
            assert_eq!(people(bad), None);
        }
        for text in [
            raw.replace("app/issues", "other/issues"),
            raw.replace('9', "0"),
            raw.replace("CLOSED", "UNKNOWN"),
        ] {
            assert!(issues(&text).is_err());
        }
    }
}
