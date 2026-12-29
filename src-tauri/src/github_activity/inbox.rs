//! フォルダを選ばなくても見える一覧。本人に関わる物と、登録したプロジェクトの物を1回の問い合わせで集める。
//! 本人が押したときに読むだけで、保存も書き込みもしない。渡されたフォルダは origin だけを調べ、中を探し回らない。
use super::{gh, repository, start, Section, FORMAT, LIMIT};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::HashSet, future::Future, path::Path, process::Stdio, time::Duration};
use tokio::{io::AsyncReadExt, task::JoinSet, time::timeout};

/// 調べるフォルダの数と、1つを待つ時間。遅いディスクや切れた共有フォルダで、一覧を待たせない。
const FOLDERS: usize = 24;
const FOLDER_WAIT: Duration = Duration::from_secs(2);
const READ_WAIT: Duration = Duration::from_secs(20);
const OFFLINE: &str = "GITHUB_OFFLINE";
const SIGN_IN: &str = "GITHUB_SIGNIN";

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Inbox {
    viewer: String,
    /// 会話のフォルダのリポジトリ
    here: Option<String>,
    rows: Vec<Row>,
    /// 読んだ分より多くある
    more: bool,
    /// 見る権限が無いなどで読めなかったリポジトリ
    unread: Vec<String>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
struct Row {
    group: &'static str,
    repo: String,
    number: u32,
    title: String,
    url: String,
    state: &'static str,
    author: Option<String>,
    updated: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Raw {
    number: u32,
    title: String,
    state: String,
    #[serde(default)]
    is_draft: bool,
    updated_at: String,
    author: Option<Login>,
    repository: Name,
}
#[derive(Deserialize)]
struct Login {
    login: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Name {
    name_with_owner: String,
}

async fn origin(folder: String) -> Option<String> {
    if !Path::new(&folder).is_absolute() {
        return None;
    }
    let git = move || {
        let mut git = crate::build_silent_command("git");
        git.current_dir(folder)
            .args(["remote", "get-url", "origin"])
            .env("GIT_NO_LAZY_FETCH", "1")
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        git
    };
    let run = async { start(git).await.ok()?.wait_with_output().await.ok() };
    let out = timeout(FOLDER_WAIT, run).await.ok()??;
    if !out.status.success() {
        return None;
    }
    repository(String::from_utf8_lossy(&out.stdout).trim()).ok()
}

/// 先頭が会話のフォルダ。同じリポジトリの写しがいくつあっても1回だけ読む。
async fn repositories(here: Option<String>, folders: Vec<String>) -> (Option<String>, Vec<String>) {
    let mut jobs = JoinSet::new();
    let asked = here.is_some();
    for (place, folder) in here.into_iter().chain(folders).take(FOLDERS).enumerate() {
        jobs.spawn(async move { (place, origin(folder).await) });
    }
    let mut found = Vec::new();
    while let Some(done) = jobs.join_next().await {
        if let Ok((place, Some(repo))) = done {
            found.push((place, repo));
        }
    }
    found.sort();
    let current = found.first().filter(|(place, _)| asked && *place == 0).map(|(_, repo)| repo.clone());
    let mut seen = HashSet::new();
    let list = found.into_iter().map(|(_, repo)| repo).filter(|repo| seen.insert(repo.to_lowercase())).collect();
    (current, list)
}

fn args(section: Section, closed: bool, repos: &[String], here: bool) -> Result<Vec<String>, String> {
    let (kind, node, list, states, draft) = match (section, closed) {
        (Section::Pulls, false) => ("pr", "PullRequest", "pullRequests", "OPEN", " isDraft"),
        (Section::Pulls, true) => ("pr", "PullRequest", "pullRequests", "CLOSED, MERGED", " isDraft"),
        (Section::Issues, false) => ("issue", "Issue", "issues", "OPEN", ""),
        (Section::Issues, true) => ("issue", "Issue", "issues", "CLOSED", ""),
    };
    let state = if closed { "closed" } else { "open" };
    let item = format!("number title state{draft} updatedAt author {{ login }} repository {{ nameWithOwner }}");
    let mut inputs = String::new();
    let mut parts = String::new();
    let mut values = Vec::new();
    let mut searches = vec![("mine", "involves:@me", 50), ("own", "user:@me", 50)];
    if matches!(section, Section::Pulls) && !closed {
        searches.insert(0, ("review", "review-requested:@me", 30));
    }
    for (name, who, first) in searches {
        inputs.push_str(&format!("${name}:String! "));
        parts.push_str(&format!(
            " {name}: search(query:${name}, type:ISSUE, first:{first}) {{ total: issueCount nodes {{ ... on {node} {{ {item} }} }} }}"
        ));
        values.push(format!("{name}=is:{state} is:{kind} {who} archived:false sort:updated-desc"));
    }
    for (i, repo) in repos.iter().enumerate() {
        crate::validate_github_repo(repo).map_err(|_| FORMAT)?;
        let (owner, name) = repo.split_once('/').ok_or(FORMAT)?;
        inputs.push_str(&format!("$o{i}:String! $n{i}:String! "));
        let first = if here && i == 0 { 50 } else { 20 };
        parts.push_str(&format!(
            " r{i}: repository(owner:$o{i}, name:$n{i}) {{ list: {list}(states:[{states}], first:{first}, orderBy:{{field:UPDATED_AT, direction:DESC}}) {{ total: totalCount nodes {{ {item} }} }} }}"
        ));
        values.push(format!("o{i}={owner}"));
        values.push(format!("n{i}={name}"));
    }
    let mut args: Vec<String> = ["api", "--hostname", "github.com", "graphql", "-f"].map(str::to_owned).into();
    args.push(format!("query=query UnicrewInbox({}) {{ viewer {{ login }}{parts} }}", inputs.trim_end()));
    for value in values {
        args.extend(["-f".to_owned(), value]);
    }
    Ok(args)
}

/// 読めないリポジトリが1つ混ざると gh は失敗で終わるが、ほかの分は返っている。本文があれば読む。
async fn ask(args: Vec<String>) -> Result<Vec<u8>, String> {
    let mut child = start(move || gh(&args)).await.map_err(|error| match error.kind() {
        std::io::ErrorKind::NotFound => "GITHUB_MISSING",
        _ => "GITHUB_QUERY",
    })?;
    let mut data = Vec::new();
    child
        .stdout
        .take()
        .ok_or("GITHUB_QUERY")?
        .take(LIMIT + 1)
        .read_to_end(&mut data)
        .await
        .map_err(|_| "GITHUB_QUERY")?;
    if data.len() as u64 > LIMIT {
        return Err("GITHUB_LARGE".into());
    }
    let status = child.wait().await.map_err(|_| "GITHUB_QUERY")?;
    answer(status.code(), data)
}

/// gh の終わり方。4 はサインインしていない、本文なしの失敗は GitHub まで届いていない。
fn answer(code: Option<i32>, data: Vec<u8>) -> Result<Vec<u8>, String> {
    match code {
        Some(4) => Err(SIGN_IN.into()),
        Some(0) => Ok(data),
        _ if data.is_empty() => Err(OFFLINE.into()),
        _ => Ok(data),
    }
}

/// gh が GitHub の鍵を持っているか。鍵は受け取らず、終わり方だけを見る。1 は、鍵が無いか、期限が切れて使えない。
/// 確かめられなかったときは、持っていることにして、読めなかった理由をそのまま出す。
async fn has_key() -> bool {
    let command = || {
        let mut command = gh(&["auth", "token", "--hostname", "github.com"].map(str::to_owned));
        command.stdout(Stdio::null());
        command
    };
    let code = async { start(command).await.ok()?.wait().await.ok()?.code() };
    timeout(READ_WAIT, code).await.ok().flatten() != Some(1)
}

/// サインインしないまま尋ねても、GitHub は「回数の上限」と答える。返事だけでは見分けられないので、読めなかったときだけ gh に確かめる。
async fn tell(read: Result<Inbox, String>, has_key: impl Future<Output = bool>) -> Result<Inbox, String> {
    match read {
        Err(code) if code == "GITHUB_QUERY" && !has_key.await => Err(SIGN_IN.into()),
        read => read,
    }
}

fn clean(text: &str) -> String {
    text.chars().map(|c| if c.is_control() { ' ' } else { c }).collect()
}

fn parse(bytes: &[u8], section: Section, repos: &[String], here: Option<String>) -> Result<Inbox, String> {
    let body: Value = serde_json::from_slice(bytes).map_err(|_| FORMAT)?;
    if body["status"] == "401" {
        return Err(SIGN_IN.into());
    }
    let data = &body["data"];
    let viewer = data["viewer"]["login"].as_str().filter(|v| !v.trim().is_empty()).ok_or("GITHUB_QUERY")?;
    let mut unread = Vec::new();
    let mut lists = Vec::new();
    for (i, repo) in repos.iter().enumerate() {
        let list = &data[format!("r{i}")]["list"];
        if list["nodes"].is_array() {
            lists.push((if here.is_some() && i == 0 { "here" } else { "other" }, list));
        } else {
            unread.push(repo.clone());
        }
    }
    // 同じ物がいくつもの条件に当たる。本人が先に見たい順に、1回だけ出す。
    for (name, group) in [("review", "review"), ("mine", "mine"), ("own", "other")] {
        lists.push((group, &data[name]));
    }
    let rank = |group: &str| ["here", "review", "mine", "other"].iter().position(|g| *g == group);
    lists.sort_by_key(|(group, _)| rank(group));
    let mut seen = HashSet::new();
    let mut rows = Vec::new();
    let mut more = false;
    let page = if matches!(section, Section::Pulls) { "pull" } else { "issues" };
    for (group, list) in lists {
        let nodes = list["nodes"].as_array().map(Vec::as_slice).unwrap_or_default();
        more |= list["total"].as_u64().unwrap_or(0) > nodes.len() as u64;
        for node in nodes {
            // 見えない物は空で返る。1件が読めないために、ほかの物まで消さない。
            let Ok(raw) = serde_json::from_value::<Raw>(node.clone()) else { continue };
            let repo = raw.repository.name_with_owner;
            if raw.number == 0 || crate::validate_github_repo(&repo).is_err() {
                continue;
            }
            let state = match raw.state.as_str() {
                "OPEN" if raw.is_draft => "draft",
                "OPEN" => "open",
                "MERGED" => "merged",
                "CLOSED" => "closed",
                _ => continue,
            };
            // 開く先は返事の文字列ではなく、確かめた名前と番号から組み立てる。
            let url = format!("https://github.com/{repo}/{page}/{}", raw.number);
            if seen.insert(url.to_lowercase()) {
                rows.push(Row {
                    group,
                    repo,
                    number: raw.number,
                    title: clean(&raw.title),
                    url,
                    state,
                    author: raw.author.map(|a| clean(&a.login)),
                    updated: raw.updated_at,
                });
            }
        }
    }
    // 登録したプロジェクトの分と自分のリポジトリの分は別々に届くので、まとめて新しい順にする（日時は同じ書き方の UTC）。
    rows.sort_by(|a, b| rank(a.group).cmp(&rank(b.group)).then_with(|| b.updated.cmp(&a.updated)));
    Ok(Inbox { viewer: clean(viewer), here, rows, more, unread })
}

#[tauri::command]
pub(crate) async fn github_inbox(
    section: Section,
    closed: bool,
    here: Option<String>,
    folders: Vec<String>,
) -> Result<Inbox, String> {
    let (here, repos) = repositories(here, folders).await;
    let args = args(section, closed, &repos, here.is_some())?;
    let data = timeout(READ_WAIT, ask(args)).await.map_err(|_| "GITHUB_TIMEOUT")??;
    tell(parse(&data, section, &repos, here), has_key()).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn node(repo: &str, number: u32, updated: &str) -> Value {
        json!({"number":number,"title":format!("Change {number}"),"state":"OPEN","isDraft":false,
            "updatedAt":updated,"author":{"login":"someone"},"repository":{"nameWithOwner":repo}})
    }
    fn read(body: &Value, repos: &[&str], here: Option<&str>) -> Result<Inbox, String> {
        let repos: Vec<_> = repos.iter().map(|r| r.to_string()).collect();
        parse(&serde_json::to_vec(body).unwrap(), Section::Pulls, &repos, here.map(str::to_owned))
    }

    #[test]
    fn one_read_only_request_covers_the_person_and_every_project() {
        let repos = ["team/one".to_owned(), "team/two".to_owned()];
        let list = args(Section::Pulls, false, &repos, true).unwrap();
        assert_eq!(&list[..5], &["api", "--hostname", "github.com", "graphql", "-f"]);
        let query = &list[5];
        assert!(query.starts_with("query=query UnicrewInbox(") && !query.contains("mutation"));
        assert!(query.contains("review: search") && query.contains("r1: repository"));
        assert_eq!(query.matches('{').count(), query.matches('}').count());
        assert!(list.contains(&"mine=is:open is:pr involves:@me archived:false sort:updated-desc".to_owned()));
        assert!(list.contains(&"n1=two".to_owned()));
        // 閉じた物と課題では、レビューの依頼を尋ねない。
        let closed = args(Section::Issues, true, &[], false).unwrap();
        assert!(!closed[5].contains("review") && closed[5].contains("... on Issue") && !closed[5].contains("isDraft"));
        assert!(closed.contains(&"own=is:closed is:issue user:@me archived:false sort:updated-desc".to_owned()));
        for bad in ["-other/name", "one", "a/b/c", "a/b\n"] {
            assert!(args(Section::Pulls, false, &[bad.to_owned()], false).is_err());
        }
    }

    #[test]
    fn the_conversation_comes_first_and_nothing_is_listed_twice() {
        let body = json!({"data":{"viewer":{"login":"me"},
            "review":{"total":1,"nodes":[node("team/b",2,"2026-12-01T00:00:00Z")]},
            "mine":{"total":3,"nodes":[node("Team/A",1,"2026-12-05T00:00:00Z"),node("team/b",2,"2026-12-01T00:00:00Z"),
                node("team/c",3,"2026-12-02T00:00:00Z")]},
            "own":{"total":90,"nodes":[node("me/x",9,"2026-12-04T00:00:00Z")]},
            "r0":{"list":{"total":1,"nodes":[node("team/a",1,"2026-12-05T00:00:00Z")]}},
            "r1":{"list":{"total":1,"nodes":[node("team/d",7,"2026-12-09T00:00:00Z")]}}}});
        let inbox = read(&body, &["team/a", "team/d"], Some("team/a")).unwrap();
        let shown: Vec<_> = inbox.rows.iter().map(|r| (r.group, r.repo.as_str(), r.number)).collect();
        assert_eq!(shown, [("here", "team/a", 1), ("review", "team/b", 2), ("mine", "team/c", 3),
            ("other", "team/d", 7), ("other", "me/x", 9)]);
        assert!(inbox.more && inbox.unread.is_empty());
        assert_eq!(inbox.rows[0].url, "https://github.com/team/a/pull/1");
        // 会話のフォルダが GitHub につながっていなければ、登録したプロジェクトとして出す。
        assert!(read(&body, &["team/a", "team/d"], None).unwrap().rows.iter().all(|r| r.group != "here"));
    }

    #[test]
    fn one_unreadable_repository_or_row_does_not_hide_the_rest() {
        let mut draft = node("me/x", 4, "2026-12-01T00:00:00Z");
        draft["isDraft"] = json!(true);
        draft["title"] = json!("Two\nlines");
        draft["author"] = Value::Null;
        let mut unknown = node("me/x", 5, "2026-12-01T00:00:00Z");
        unknown["state"] = json!("OTHER");
        let body = json!({"data":{"viewer":{"login":"me"},"review":null,"r0":null,
            "mine":{"total":4,"nodes":[null,{},draft,unknown]},"own":null},
            "errors":[{"type":"NOT_FOUND","path":["r0"]}]});
        let inbox = read(&body, &["team/gone"], Some("team/gone")).unwrap();
        assert_eq!(inbox.unread, ["team/gone"]);
        assert_eq!(inbox.rows.len(), 1);
        assert_eq!((inbox.rows[0].state, inbox.rows[0].title.as_str()), ("draft", "Two lines"));
        assert!(inbox.rows[0].author.is_none());
    }

    #[test]
    fn signing_in_and_being_offline_are_told_apart() {
        assert_eq!(answer(Some(4), vec![]).unwrap_err(), SIGN_IN);
        assert_eq!(answer(Some(1), vec![]).unwrap_err(), OFFLINE);
        assert!(answer(Some(1), b"{}".to_vec()).is_ok() && answer(Some(0), vec![]).is_ok());
        let expired = json!({"message":"Bad credentials","status":"401"});
        assert_eq!(read(&expired, &[], None).unwrap_err(), SIGN_IN);
        assert_eq!(read(&json!({"data":null,"errors":[{"type":"RATE_LIMITED"}]}), &[], None).unwrap_err(), "GITHUB_QUERY");
        assert_eq!(parse(b"<html>", Section::Pulls, &[], None).unwrap_err(), FORMAT);
    }

    #[tokio::test]
    async fn a_person_who_never_signed_in_is_asked_to_sign_in() {
        // サインインしないまま尋ねたときの、GitHub の実際の返事（2026-12-29・IP は例示用）。
        let limit = || json!({"message":"API rate limit exceeded for 203.0.113.5. (But here's the good news: Authenticated requests get a higher rate limit. Check out the documentation for more details.)",
            "documentation_url":"https://docs.github.com/rest/overview/resources-in-the-rest-api#rate-limiting"});
        assert_eq!(tell(read(&limit(), &[], None), async { false }).await.unwrap_err(), SIGN_IN);
        // 鍵のある人の上限は、少し待てば直る。
        assert_eq!(tell(read(&limit(), &[], None), async { true }).await.unwrap_err(), "GITHUB_QUERY");
        // 理由がほかにはっきりしているときと、読めたときは、鍵を確かめない。
        assert_eq!(tell(Err(OFFLINE.into()), async { unreachable!() }).await.unwrap_err(), OFFLINE);
        assert!(tell(read(&json!({"data":{"viewer":{"login":"me"}}}), &[], None), async { unreachable!() }).await.is_ok());
    }

    #[tokio::test]
    async fn folders_without_a_github_repository_are_skipped() {
        let root = tempfile::tempdir().unwrap();
        let plain = root.path().join("plain");
        let code = root.path().join("code");
        for folder in [&plain, &code] {
            std::fs::create_dir(folder).unwrap();
        }
        for args in [&["init", "-q"][..], &["remote", "add", "origin", "git@github.com:team/One.git"]] {
            assert!(std::process::Command::new("git").current_dir(&code).args(args).status().unwrap().success());
        }
        // 一時フォルダの親がたまたま Git の中でも、外のリポジトリを拾わない。
        assert!(std::process::Command::new("git").current_dir(&plain).args(["init", "-q"]).status().unwrap().success());
        let path = |p: &Path| p.to_string_lossy().into_owned();
        let gone = path(&root.path().join("gone"));
        let (here, repos) = repositories(Some(path(&plain)), vec![path(&code), gone.clone(), "relative".into(), path(&code)]).await;
        assert_eq!((here, repos), (None, vec!["team/One".to_owned()]));
        let (here, repos) = repositories(Some(path(&code)), vec![path(&plain), gone]).await;
        assert_eq!((here.as_deref(), repos.len()), (Some("team/One"), 1));
    }

    #[tokio::test]
    #[ignore = "手元の GitHub CLI のサインインで、実際に1回ずつ読む（件数だけを出す）"]
    async fn reads_the_signed_in_account() {
        assert!(has_key().await);
        for section in [Section::Pulls, Section::Issues] {
            for closed in [false, true] {
                let start = std::time::Instant::now();
                let inbox = github_inbox(section, closed, None, vec![env!("CARGO_MANIFEST_DIR").into()]).await.unwrap();
                println!("rows {} more {} unread {} ms {}", inbox.rows.len(), inbox.more, inbox.unread.len(), start.elapsed().as_millis());
            }
        }
    }
}
