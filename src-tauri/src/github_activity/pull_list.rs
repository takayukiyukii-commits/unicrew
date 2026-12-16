//! 1件の作業用ブランチに限定せず、本人が開いた一覧を50件ずつ読む。
//! 表示用データと会話に結び付けるデータは分ける。PRの本文やコメントは取得しない。
use super::{github_project, query, Project, FORMAT};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

const GRAPH: &str = r#"query UnicrewPullList($owner:String!, $name:String!, $after:String) {
  viewer { login }
  repository(owner:$owner, name:$name) {
    nameWithOwner
    pullRequests(first:50, after:$after, orderBy:{field:UPDATED_AT, direction:DESC}) {
      pageInfo { hasNextPage endCursor }
      nodes {
        number title url state isDraft headRefName baseRefName headRefOid isCrossRepository
        author { login }
        headRepository { nameWithOwner }
        reviewDecision
        labels(first:30) { totalCount nodes { name } }
        reviewRequests(first:30) { totalCount nodes { requestedReviewer {
          __typename ... on User { login } ... on Team { slug }
        } } }
      }
    }
  }
}"#;

#[derive(Deserialize)]
struct Response {
    errors: Option<Vec<serde_json::Value>>,
    data: Data,
}
#[derive(Deserialize)]
struct Data {
    viewer: Login,
    repository: Repo,
}
#[derive(Deserialize)]
struct Login {
    login: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Repo {
    name_with_owner: String,
    pull_requests: Rows,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Rows {
    page_info: Info,
    nodes: Vec<Raw>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Info {
    has_next_page: bool,
    end_cursor: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Raw {
    number: u32,
    title: String,
    url: String,
    state: String,
    is_draft: bool,
    author: Option<Login>,
    head_ref_name: String,
    head_ref_oid: String,
    base_ref_name: String,
    head_repository: Option<Origin>,
    is_cross_repository: bool,
    review_decision: Option<String>,
    labels: Connection<super::Label>,
    review_requests: Connection<Request>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Origin {
    name_with_owner: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Connection<T> {
    total_count: usize,
    nodes: Vec<T>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Request {
    requested_reviewer: Option<Reviewer>,
}
#[derive(Deserialize)]
struct Reviewer {
    #[serde(rename = "__typename")]
    kind: String,
    login: Option<String>,
    slug: Option<String>,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Page {
    viewer: String,
    rows: Vec<Row>,
    next_cursor: Option<String>,
}
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
struct Row {
    number: u32,
    title: String,
    url: String,
    state: &'static str,
    author: Option<String>,
    head: String,
    branch: String,
    base: String,
    fork: bool,
    origin: Option<String>,
    labels: Vec<String>,
    reviewers: Vec<String>,
    teams: Vec<String>,
    partial: bool,
    review: Option<&'static str>,
}

pub(super) fn cursor_ok(value: &str) -> bool {
    (1..=1024).contains(&value.len())
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"+/=_.-".contains(&b))
}

fn args(repo: &str, after: Option<&str>) -> Result<Vec<String>, String> {
    crate::validate_github_repo(repo).map_err(|_| FORMAT)?;
    let (owner, name) = repo.split_once('/').ok_or(FORMAT)?;
    let mut args = vec![
        "api".into(),
        "--hostname".into(),
        "github.com".into(),
        "graphql".into(),
        "-f".into(),
        format!("query={GRAPH}"),
        "-f".into(),
        format!("owner={owner}"),
        "-f".into(),
        format!("name={name}"),
    ];
    if let Some(cursor) = after {
        if !cursor_ok(cursor) {
            return Err(FORMAT.into());
        }
        args.extend(["-f".into(), format!("after={cursor}")]);
    }
    Ok(args)
}

fn plain(value: &str) -> bool {
    !value.trim().is_empty() && !value.chars().any(char::is_control)
}
fn parse(bytes: &[u8], repo: &str, after: Option<&str>) -> Result<Page, String> {
    let response: Response = serde_json::from_slice(bytes).map_err(|_| FORMAT)?;
    let viewer = response.data.viewer.login;
    let repository = response.data.repository;
    let Rows { page_info, nodes } = repository.pull_requests;
    if response.errors.is_some_and(|errors| !errors.is_empty())
        || !plain(&viewer)
        || !repository.name_with_owner.eq_ignore_ascii_case(repo)
        || nodes.len() > 50
    {
        return Err(FORMAT.into());
    }
    let next_cursor = if page_info.has_next_page {
        let cursor = page_info.end_cursor.ok_or(FORMAT)?;
        if nodes.is_empty() || !cursor_ok(&cursor) || Some(cursor.as_str()) == after {
            return Err(FORMAT.into());
        }
        Some(cursor)
    } else {
        None
    };
    let mut numbers = HashSet::new();
    let mut rows = Vec::with_capacity(nodes.len());
    for row in nodes {
        let url = format!("https://github.com/{repo}/pull/{}", row.number);
        if row.number == 0
            || !numbers.insert(row.number)
            || !row.url.eq_ignore_ascii_case(&url)
            || !plain(&row.head_ref_name)
            || !plain(&row.base_ref_name)
            || !matches!(row.head_ref_oid.len(), 40 | 64)
            || !crate::is_hex_oid(&row.head_ref_oid)
            || row.labels.nodes.len() > row.labels.total_count
            || row.review_requests.nodes.len() > row.review_requests.total_count
        {
            return Err(FORMAT.into());
        }
        let state = match row.state.as_str() {
            "OPEN" if row.is_draft => "draft",
            "OPEN" => "open",
            "CLOSED" => "closed",
            "MERGED" => "merged",
            _ => return Err(FORMAT.into()),
        };
        let review = match row.review_decision.as_deref() {
            Some("APPROVED") => Some("approved"),
            Some("CHANGES_REQUESTED") => Some("changesRequested"),
            Some("REVIEW_REQUIRED") => Some("required"),
            _ => None,
        };
        let author = row.author.map(|a| a.login);
        let origin = row.head_repository.map(|r| r.name_with_owner);
        if origin
            .as_ref()
            .is_some_and(|r| crate::validate_github_repo(r).is_err())
            || author.as_ref().is_some_and(|x| !plain(x))
        {
            return Err(FORMAT.into());
        }
        let mut partial = row.labels.nodes.len() < row.labels.total_count
            || row.review_requests.nodes.len() < row.review_requests.total_count;
        let labels: Vec<_> = row.labels.nodes.into_iter().map(|l| l.name).collect();
        let mut reviewers = Vec::new();
        let mut teams = Vec::new();
        for request in row.review_requests.nodes {
            match request.requested_reviewer {
                Some(Reviewer {
                    kind,
                    login: Some(login),
                    ..
                }) if kind == "User" && plain(&login) => reviewers.push(login),
                Some(Reviewer {
                    kind,
                    slug: Some(slug),
                    ..
                }) if kind == "Team" && plain(&slug) => teams.push(slug),
                _ => partial = true,
            }
        }
        rows.push(Row {
            number: row.number,
            title: row.title,
            url,
            state,
            author,
            head: row.head_ref_oid,
            branch: row.head_ref_name,
            base: row.base_ref_name,
            fork: row.is_cross_repository,
            origin,
            labels,
            reviewers,
            teams,
            partial,
            review,
        });
    }
    Ok(Page {
        viewer,
        rows,
        next_cursor,
    })
}

#[tauri::command]
pub(crate) async fn github_pull_list(
    workspace: String,
    branch: String,
    head: String,
    project: Project,
    after: Option<String>,
) -> Result<Page, String> {
    let verify = || async {
        if github_project(workspace.clone(), branch.clone(), head.clone()).await? != project {
            return Err("BRANCH_CHANGED".to_owned());
        }
        Ok(())
    };
    verify().await?;
    let args = args(&project.repo, after.as_deref())?;
    let data = tokio::time::timeout(std::time::Duration::from_secs(30), query(&args))
        .await
        .map_err(|_| "GITHUB_TIMEOUT")??;
    verify().await?;
    parse(&data, &project.repo, after.as_deref())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    const REPO: &str = "test/project";
    fn fixture() -> Value {
        json!({"data":{"viewer":{"login":"owner"},"repository":{"nameWithOwner":"Test/project","pullRequests":{
            "pageInfo":{"hasNextPage":true,"endCursor":"Y3Vyc29yPT0="},
            "nodes":[{
              "number":37,"title":"Test update","url":"https://github.com/Test/project/pull/37",
              "state":"OPEN","isDraft":false,"author":{"login":"someone"},"headRefName":"same",
              "headRefOid":"b".repeat(40),"baseRefName":"main","isCrossRepository":true,
              "headRepository":{"nameWithOwner":"someone/project"},"reviewDecision":"REVIEW_REQUIRED",
              "labels":{"totalCount":1,"nodes":[{"name":"work"}]},
              "reviewRequests":{"totalCount":2,"nodes":[
                {"requestedReviewer":{"__typename":"User","login":"owner"}},
                {"requestedReviewer":{"__typename":"Team","slug":"editors"}}]}
            }]
        }}}})
    }
    fn read(value: &Value, after: Option<&str>) -> Result<Page, String> {
        parse(&serde_json::to_vec(value).unwrap(), REPO, after)
    }
    #[test]
    fn read_only_graphql_with_separate_variables_and_opaque_cursor() {
        let first = args(REPO, None).unwrap();
        assert_eq!(&first[..4], &["api", "--hostname", "github.com", "graphql"]);
        assert!(first[5].starts_with("query=query UnicrewPullList"));
        assert!(!first[5].contains("mutation"));
        assert!(!first.iter().any(|s| s.starts_with("after=")));
        assert_eq!(
            args(REPO, Some("YQ==")).unwrap().last().unwrap(),
            "after=YQ=="
        );
        for bad in ["", "unrelated/repo/more", "-other/name", "bad/repo\n"] {
            assert!(args(bad, None).is_err());
        }
        for bad in ["", "  ", "a\nb", "@private", &"a".repeat(1025)] {
            assert!(args(REPO, Some(bad)).is_err());
        }
    }
    #[test]
    fn history_forks_reviewers_and_unknown_values_stay_distinct() {
        let mut body = fixture();
        let page = read(&body, None).unwrap();
        assert_eq!(page.viewer, "owner");
        assert_eq!(page.next_cursor.as_deref(), Some("Y3Vyc29yPT0="));
        let row = &page.rows[0];
        assert!(row.fork && !row.partial);
        assert_eq!(row.reviewers, ["owner"]);
        assert_eq!(row.teams, ["editors"]);
        assert_eq!(row.state, "open");
        assert_eq!(row.review, Some("required"));
        assert_eq!(row.url, "https://github.com/test/project/pull/37");
        for (state, expected) in [
            ("OPEN", "draft"),
            ("MERGED", "merged"),
            ("CLOSED", "closed"),
        ] {
            let node = &mut body["data"]["repository"]["pullRequests"]["nodes"][0];
            node["state"] = json!(state);
            node["isDraft"] = json!(true);
            node["labels"]["totalCount"] = json!(5);
            node["author"] = Value::Null;
            node["headRepository"] = Value::Null;
            node["reviewDecision"] = json!("OTHER");
            let page = read(&body, None).unwrap();
            let row = &page.rows[0];
            assert!(
                row.partial && row.origin.is_none() && row.author.is_none() && row.review.is_none()
            );
            assert_eq!(row.state, expected);
        }
    }
    #[test]
    fn never_display_another_repository_or_partial_errors_as_success() {
        assert!(read(&fixture(), Some("Y3Vyc29yPT0=")).is_err());
        for (field, value) in [
            ("number", json!(0)),
            ("headRefOid", json!("bad")),
            ("url", json!("https://github.com/test/project/pull/370")),
            ("state", json!("UNKNOWN")),
        ] {
            let mut body = fixture();
            body["data"]["repository"]["pullRequests"]["nodes"][0][field] = value;
            assert!(read(&body, None).is_err());
        }
        let mut body = fixture();
        body["data"]["repository"]["nameWithOwner"] = json!("other/project");
        assert!(read(&body, None).is_err());
        let mut body = fixture();
        body["errors"] = json!([{"message":"unexpected"}]);
        assert!(read(&body, None).is_err());
        let mut body = fixture();
        let rows = body["data"]["repository"]["pullRequests"]["nodes"]
            .as_array_mut()
            .unwrap();
        rows.push(rows[0].clone());
        assert!(read(&body, None).is_err());
    }
}
