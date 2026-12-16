//! GitHubの指摘と反応を、選んだリポジトリ・番号・コミットに限って取得する。
use super::{github_project, query, Project, FORMAT};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub(super) const CHANGED: &str = "GITHUB_SUBJECT_CHANGED";
const GRAPH: &str = r#"query UnicrewReview($owner:String!, $name:String!, $number:Int!, $after:String) {
  viewer { login }
  repository(owner:$owner, name:$name) {
    nameWithOwner
    subject: issueOrPullRequest(number:$number) {
      kind:__typename
      ... on Node { id }
      ... on Reactable { reactions:reactionGroups { content mine:viewerHasReacted reactors { totalCount } } }
      ... on Labelable { labels(first:100) { totalCount nodes { id name } } }
      ... on Issue { number url title updatedAt closed viewerCanUpdate
        assignees(first:50) { totalCount nodes { id login } }
      }
      ... on PullRequest {
        number url title updatedAt closed viewerCanUpdate head:headRefOid branch:headRefName fork:isCrossRepository isDraft
        author { login }
        requests:reviewRequests(first:100) { totalCount nodes { requestedReviewer {
          kind:__typename ... on User { id login } ... on Team { id slug }
        } } }
        threads:reviewThreads(first:5,after:$after) {
          totalCount pageInfo { hasNextPage endCursor }
          nodes {
            id path line originalLine diffSide isOutdated isResolved viewerCanResolve viewerCanUnresolve viewerCanReply
            comments(first:5) { totalCount nodes { id author { login } body updatedAt } }
          }
        }
      }
    }
  }
}"#;

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Target {
    pub(super) number: u32,
    pub(super) head: Option<String>,
    pub(super) after: Option<String>,
}

#[derive(Deserialize, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Review {
    pub(super) viewer: String,
    pub(super) revision: String,
    pub(super) subject: Subject,
    pub(super) changes_available: bool,
}

#[derive(Deserialize, Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(super) struct Subject {
    pub kind: String,
    pub id: String,
    pub number: u32,
    pub url: String,
    pub title: String,
    pub updated_at: String,
    pub closed: bool,
    pub viewer_can_update: bool,
    pub author: Option<Login>,
    pub reactions: Vec<Reaction>,
    pub labels: Items<Label>,
    pub assignees: Option<Items<User>>,
    pub head: Option<String>,
    pub branch: Option<String>,
    pub fork: Option<bool>,
    pub is_draft: Option<bool>,
    pub requests: Option<Items<Requested>>,
    pub threads: Option<Threads>,
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(super) struct Count {
    pub total_count: usize,
}
#[derive(Serialize, Deserialize, Debug)]
pub(super) struct Reaction {
    pub content: String,
    pub mine: bool,
    pub reactors: Count,
}
#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(super) struct Items<T> {
    pub total_count: usize,
    pub nodes: Vec<T>,
}
#[derive(Serialize, Deserialize, Debug)]
pub(super) struct Label {
    pub id: String,
    pub name: String,
}
#[derive(Serialize, Deserialize, Debug)]
pub(super) struct User {
    pub id: String,
    pub login: String,
}
#[derive(Serialize, Deserialize, Debug)]
pub(super) struct Login {
    pub login: String,
}
#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(super) struct Requested {
    pub requested_reviewer: Option<Reviewer>,
}
#[derive(Serialize, Deserialize, Debug)]
pub(super) struct Reviewer {
    pub kind: String,
    pub login: Option<String>,
    pub slug: Option<String>,
    pub id: Option<String>,
}
#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(super) struct Threads {
    pub nodes: Vec<Thread>,
    pub page_info: PageInfo,
    pub total_count: usize,
}
#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(super) struct PageInfo {
    pub has_next_page: bool,
    pub end_cursor: Option<String>,
}
#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(super) struct Thread {
    pub id: String,
    pub path: String,
    pub line: Option<u32>,
    pub original_line: Option<u32>,
    pub diff_side: String,
    pub is_outdated: bool,
    pub is_resolved: bool,
    pub viewer_can_resolve: bool,
    pub viewer_can_unresolve: bool,
    pub viewer_can_reply: bool,
    pub comments: Items<Comment>,
}
#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub(super) struct Comment {
    pub id: String,
    pub author: Option<Login>,
    pub body: String,
    pub updated_at: String,
}
#[derive(Deserialize)]
struct Envelope {
    data: Data,
    errors: Option<Vec<serde_json::Value>>,
}
#[derive(Deserialize)]
struct Data {
    viewer: Login,
    repository: Repo,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Repo {
    name_with_owner: String,
    subject: Subject,
}

fn args(project: &Project, target: &Target) -> Result<Vec<String>, String> {
    crate::validate_github_repo(&project.repo).map_err(|_| FORMAT)?;
    if target.number == 0
        || target.number > i32::MAX as u32
        || target
            .head
            .as_ref()
            .is_some_and(|h| !matches!(h.len(), 40 | 64) || !crate::is_hex_oid(h))
        || target
            .after
            .as_ref()
            .is_some_and(|a| target.head.is_none() || !super::pull_list::cursor_ok(a))
    {
        return Err(FORMAT.into());
    }
    let (owner, name) = project.repo.split_once('/').ok_or(FORMAT)?;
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
        "-F".into(),
        format!("number={}", target.number),
    ];
    if let Some(cursor) = &target.after {
        args.extend(["-f".into(), format!("after={cursor}")]);
    }
    Ok(args)
}

pub(super) fn id_ok(s: &str) -> bool {
    (1..=256).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"+/=._-".contains(&b))
}
fn parse(bytes: &[u8], repo: &str, target: &Target) -> Result<Review, String> {
    let Envelope { data, errors } = serde_json::from_slice(bytes).map_err(|_| FORMAT)?;
    if errors.is_some_and(|e| !e.is_empty()) {
        return Err(FORMAT.into());
    }
    let viewer = data.viewer.login;
    let subject = data.repository.subject;
    let pull = target.head.is_some();
    let (kind, path) = if pull {
        ("PullRequest", "pull")
    } else {
        ("Issue", "issues")
    };
    if !data.repository.name_with_owner.eq_ignore_ascii_case(repo)
        || !id_ok(&subject.id)
        || viewer.is_empty()
        || !viewer
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
        || subject.kind != kind
        || subject.number != target.number
        || subject.head != target.head
        || !subject.url.eq_ignore_ascii_case(&format!(
            "https://github.com/{repo}/{path}/{}",
            target.number
        ))
    {
        return Err(CHANGED.into());
    }
    if subject.labels.total_count < subject.labels.nodes.len()
        || subject.labels.nodes.iter().any(|l| !id_ok(&l.id))
        || subject.threads.is_some() != pull
        || subject.is_draft.is_some() != pull
        || subject.requests.is_some() != pull
        || subject.assignees.is_some() == pull
        || subject.fork.is_some() != pull
        || subject.branch.is_some() != pull
        || subject.updated_at.is_empty()
    {
        return Err(FORMAT.into());
    }
    if let Some(threads) = &subject.threads {
        let mut seen = std::collections::HashSet::new();
        if threads.nodes.len() > 5
            || threads.total_count < threads.nodes.len()
            || (threads.page_info.has_next_page
                && (threads.nodes.is_empty()
                    || threads.page_info.end_cursor == target.after
                    || !threads
                        .page_info
                        .end_cursor
                        .as_deref()
                        .is_some_and(super::pull_list::cursor_ok)))
        {
            return Err(FORMAT.into());
        }
        for t in &threads.nodes {
            if !id_ok(&t.id)
                || !seen.insert(&t.id)
                || t.path.is_empty()
                || !matches!(t.diff_side.as_str(), "LEFT" | "RIGHT")
                || t.comments.nodes.len() > 5
                || t.comments.total_count < t.comments.nodes.len()
                || t.comments.nodes.iter().any(|c| !id_ok(&c.id))
            {
                return Err(FORMAT.into());
            }
        }
    }
    // 別の利用者、別の指摘、更新後の権限・内容を前の確認で操作しない。
    let stable = serde_json::to_vec(&(repo, target, &viewer, &subject)).map_err(|_| FORMAT)?;
    let revision = format!("{:x}", Sha256::digest(&stable));
    Ok(Review {
        viewer,
        subject,
        revision,
        changes_available: super::actions::AVAILABLE,
    })
}

pub(super) async fn read(
    workspace: &str,
    branch: &str,
    head: &str,
    project: &Project,
    target: &Target,
) -> Result<Review, String> {
    let verify = || async {
        if github_project(workspace.into(), branch.into(), head.into()).await? != *project {
            return Err("BRANCH_CHANGED".to_string());
        }
        Ok(())
    };
    verify().await?;
    let args = args(project, target)?;
    let data = tokio::time::timeout(std::time::Duration::from_secs(30), query(&args))
        .await
        .map_err(|_| "GITHUB_TIMEOUT")??;
    verify().await?;
    parse(&data, &project.repo, target)
}

#[tauri::command]
pub(crate) async fn github_review(
    workspace: String,
    branch: String,
    head: String,
    project: Project,
    target: Target,
) -> Result<Review, String> {
    read(&workspace, &branch, &head, &project, &target).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    const REPO: &str = "a/trip";
    fn target() -> Target {
        Target {
            head: Some("a".repeat(40)),
            number: 42,
            after: None,
        }
    }
    fn sample() -> Value {
        serde_json::from_str(r#"{"data":{"viewer":{"login":"yuki"},"repository":{"nameWithOwner":"A/trip",
        "subject":{"kind":"PullRequest","id":"pr_42","number":42,"url":"https://github.com/a/trip/pull/42","title":"Test",
            "closed":false,"isDraft":false,"viewerCanUpdate":false,"updatedAt":"2026-12-13T01:00:00Z","head":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            "branch":"next","fork":false,"author":{"login":"writer"},
            "reactions":[{"content":"HEART","mine":false,"reactors":{"totalCount":3}}],
            "labels":{"totalCount":1,"nodes":[{"id":"L_1","name":"fix"}]},
            "requests":{"totalCount":1,"nodes":[{"requestedReviewer":{"kind":"User","id":"U_9","login":"sample"}}]},
            "threads":{"totalCount":6,"pageInfo":{"hasNextPage":true,"endCursor":"after-A"},"nodes":[
             {"id":"thread_1","path":"src/a.txt","line":null,"originalLine":19,"diffSide":"LEFT","isOutdated":true,
              "isResolved":false,"viewerCanReply":true,"viewerCanResolve":false,"viewerCanUnresolve":false,
              "comments":{"totalCount":1,"nodes":[{"id":"R_1","author":null,"body":"Line one\nLine two","updatedAt":"1"}]}}]}
        }}}}"#).unwrap()
    }
    fn read_sample(value: &Value, t: &Target) -> Result<Review, String> {
        parse(&serde_json::to_vec(value).unwrap(), REPO, t)
    }

    #[test]
    fn review_selection_binds_repo_pull_number_head_and_page() {
        let t = target();
        let project = Project {
            repo: REPO.into(),
            search_branch: "abc".into(),
        };
        let opts = args(&project, &t).unwrap();
        assert!(opts.iter().any(|x| x == "number=42"));
        assert!(opts.iter().all(|x| !x.contains("mutation")));
        assert!(!opts.iter().any(|x| x.contains("Line one")));
        let mut other = t.clone();
        other.head = Some("b".repeat(40));
        assert_eq!(read_sample(&sample(), &other).unwrap_err(), CHANGED);
        other = t.clone();
        other.number = 43;
        assert!(read_sample(&sample(), &other).is_err());
        other = t.clone();
        other.after = Some("after-A".into());
        assert!(read_sample(&sample(), &other).is_err());
        other.after = Some("bad\n".into());
        assert!(args(&project, &other).is_err());
        other = t.clone();
        other.head = None;
        assert!(read_sample(&sample(), &other).is_err());
        let mut data = sample();
        data["data"]["repository"]["nameWithOwner"] = json!("b/trip");
        assert!(read_sample(&data, &t).is_err());
    }

    #[test]
    fn resolution_does_not_follow_outdated_and_revision_includes_rights_and_comment() {
        let t = target();
        let review = read_sample(&sample(), &t).unwrap();
        let a = &review.subject.threads.as_ref().unwrap().nodes[0];
        assert!(a.is_outdated && !a.is_resolved && a.viewer_can_reply && !a.viewer_can_resolve);
        assert_eq!(a.line, None);
        assert_eq!(a.original_line, Some(19));
        assert_eq!(a.comments.nodes[0].body, "Line one\nLine two");
        for path in [
            "/data/viewer/login",
            "/data/repository/subject/threads/nodes/0/comments/nodes/0/body",
        ] {
            let mut changed = sample();
            *changed.pointer_mut(path).unwrap() = json!("different");
            assert_ne!(read_sample(&changed, &t).unwrap().revision, review.revision);
        }
        let mut changed = sample();
        changed["data"]["repository"]["subject"]["threads"]["nodes"][0]["viewerCanReply"] =
            json!(false);
        assert_ne!(read_sample(&changed, &t).unwrap().revision, review.revision);
    }

    #[test]
    fn issue_has_no_review_threads_or_head_and_cannot_use_a_pr_url() {
        let mut value = sample();
        let o = &mut value["data"]["repository"]["subject"];
        for key in ["threads", "requests", "isDraft", "head", "branch", "fork"] {
            o.as_object_mut().unwrap().remove(key);
        }
        o["kind"] = json!("Issue");
        o["assignees"] = json!({"totalCount":0,"nodes":[]});
        let mut t = target();
        t.head = None;
        assert!(read_sample(&value, &t).is_err());
        value["data"]["repository"]["subject"]["url"] =
            json!("https://github.com/a/trip/issues/42");
        let review = read_sample(&value, &t).unwrap();
        assert!(review.subject.threads.is_none());
        assert_eq!(review.subject.reactions[0].reactors.total_count, 3);
        value["errors"] = json!([{"message":"partial response"}]);
        assert!(read_sample(&value, &t).is_err());
    }
}
