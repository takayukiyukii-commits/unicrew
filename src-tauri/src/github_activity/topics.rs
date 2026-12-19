//! 本人が選んだリポジトリに限定して、Issue・PRの本文と検査の状態を一緒に読む。
//! 元の画面用の一覧は変更せず、対象を特定したときだけ本文を取得する。
use super::{
    actions::{self, graph},
    check, github_project, logs,
    review::{id_ok, CHANGED},
    Check, Project, RawCheck, FORMAT, LIMIT,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::time::Duration;

pub(crate) mod write;

const TOPIC: &str = r#"query UnicrewTopic($owner:String!,$name:String!,$number:Int!){
  viewer { login }
  repository(owner:$owner,name:$name){
    id nameWithOwner
    topic:issueOrPullRequest(number:$number){
      kind:__typename
      ... on Node { id }
      ... on Issue {
        number title body url updatedAt closed viewerCanUpdate author{login}
        labels(first:30){totalCount nodes{name}}
        assignees(first:30){totalCount nodes{login}}
        comments(last:10){totalCount nodes{author{login} body updatedAt}}
        related:closedByPullRequestsReferences(first:20,includeClosedPrs:true){totalCount nodes{number url}}
      }
      ... on PullRequest {
        number title body url updatedAt closed viewerCanUpdate author{login}
        labels(first:30){totalCount nodes{name}}
        assignees(first:30){totalCount nodes{login}}
        comments(last:10){totalCount nodes{author{login} body updatedAt}}
        reviews(last:10){totalCount nodes{author{login} body updatedAt state}}
        related:closingIssuesReferences(first:20){totalCount nodes{number url}}
        merged mergedAt isDraft isCrossRepository baseRefName baseRefOid headRefName headRefOid
        mergeable reviewDecision autoMergeRequest{enabledAt} mergeQueueEntry{id}
        commits(last:1){nodes{commit{oid statusCheckRollup{state contexts(first:80){
          totalCount nodes{... on CheckRun{name detailsUrl status conclusion} ... on StatusContext{context state}}
        }}}}}
      }
    }
  }
}"#;

#[derive(Deserialize, Serialize, Debug, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Kind {
    Issue,
    Pull,
}

impl Kind {
    fn name(self) -> &'static str {
        match self {
            Self::Issue => "Issue",
            Self::Pull => "PullRequest",
        }
    }
    fn path(self) -> &'static str {
        match self {
            Self::Issue => "issues",
            Self::Pull => "pull",
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Source {
    workspace: String,
    branch: String,
    head: String,
    project: Project,
}

impl Source {
    async fn verify(&self) -> Result<(), String> {
        if github_project(
            self.workspace.clone(),
            self.branch.clone(),
            self.head.clone(),
        )
        .await?
            != self.project
        {
            return Err(CHANGED.into());
        }
        Ok(())
    }
    fn scope(&self) -> Result<Value, String> {
        let repo = &self.project.repo;
        crate::validate_github_repo(repo).map_err(|_| FORMAT)?;
        let (owner, name) = repo.split_once('/').ok_or(FORMAT)?;
        Ok(json!({"owner":owner,"name":name}))
    }
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Note {
    author: Option<Login>,
    body: String,
    updated_at: String,
    state: Option<String>,
}
#[derive(Deserialize, Serialize)]
struct Related {
    number: u32,
    url: String,
}
#[derive(Deserialize, Serialize)]
struct Login {
    login: String,
}
#[derive(Deserialize, Serialize)]
struct Label {
    name: String,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct List<T> {
    total_count: usize,
    nodes: Vec<T>,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Subject {
    kind: String,
    id: String,
    number: u32,
    url: String,
    title: String,
    body: String,
    updated_at: String,
    closed: bool,
    viewer_can_update: bool,
    author: Option<Login>,
    labels: List<Label>,
    assignees: List<Login>,
    comments: List<Note>,
    reviews: Option<List<Note>>,
    related: Option<List<Related>>,
    merged: Option<bool>,
    merged_at: Option<String>,
    is_draft: Option<bool>,
    is_cross_repository: Option<bool>,
    base_ref_name: Option<String>,
    head_ref_name: Option<String>,
    base_ref_oid: Option<String>,
    head_ref_oid: Option<String>,
    mergeable: Option<String>,
    review_decision: Option<String>,
    auto_merge_request: Option<Enabled>,
    merge_queue_entry: Option<Queue>,
}
#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct Enabled {
    enabled_at: String,
}
#[derive(Deserialize, Serialize)]
struct Queue {
    id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Topic {
    viewer: String,
    revision: String,
    subject: Subject,
    checks: Vec<Check>,
    total_checks: usize,
    rollup: Option<String>,
    changes_available: bool,
}
fn oid(text: &str) -> bool {
    matches!(text.len(), 40 | 64) && crate::is_hex_oid(text)
}
fn validate_repo<'a>(data: &'a Value, repo: &str) -> Result<(&'a str, &'a str), String> {
    let viewer = data["viewer"]["login"]
        .as_str()
        .filter(|v| actions::user_ok(v))
        .ok_or(FORMAT)?;
    let root = &data["repository"];
    if !root["nameWithOwner"]
        .as_str()
        .is_some_and(|s| s.eq_ignore_ascii_case(repo))
    {
        return Err(CHANGED.into());
    }
    let id = root["id"].as_str().filter(|v| id_ok(v)).ok_or(FORMAT)?;
    Ok((viewer, id))
}
fn page_ok<T>(list: &List<T>, limit: usize) -> bool {
    list.nodes.len() == list.total_count.min(limit)
}
fn parse(data: &Value, repo: &str, kind: Kind, number: u32) -> Result<Topic, String> {
    let (viewer, _) = validate_repo(data, repo)?;
    let raw = &data["repository"]["topic"];
    let subject: Subject = serde_json::from_value(raw.clone()).map_err(|_| FORMAT)?;
    if !id_ok(&subject.id)
        || subject.kind != kind.name()
        || subject.number != number
        || number == 0
        || !subject.url.eq_ignore_ascii_case(&format!(
            "https://github.com/{repo}/{}/{number}",
            kind.path()
        ))
        || subject.updated_at.is_empty()
        || !page_ok(&subject.comments, 10)
        || !page_ok(&subject.labels, 30)
        || !page_ok(&subject.assignees, 30)
    {
        return Err(CHANGED.into());
    }
    let mut checks = Vec::new();
    let mut total_checks = 0;
    let mut rollup = None;
    if kind == Kind::Pull {
        let commit = &raw["commits"]["nodes"][0]["commit"];
        let head = subject
            .head_ref_oid
            .as_deref()
            .filter(|v| oid(v))
            .ok_or(FORMAT)?;
        if Some(head) != commit["oid"].as_str()
            || !subject.base_ref_oid.as_deref().is_some_and(oid)
            || subject.is_draft.is_none()
            || subject.is_cross_repository.is_none()
            || subject.merged.is_none()
            || !subject.reviews.as_ref().is_some_and(|v| page_ok(v, 10))
            || subject.base_ref_name.is_none()
            || subject.head_ref_name.is_none()
        {
            return Err(CHANGED.into());
        }
        let status = commit.get("statusCheckRollup").ok_or(FORMAT)?;
        if !status.is_null() {
            rollup = Some(status["state"].as_str().ok_or(FORMAT)?.to_owned());
            let contexts: List<RawCheck> =
                serde_json::from_value(status["contexts"].clone()).map_err(|_| FORMAT)?;
            if !page_ok(&contexts, 80) {
                return Err(FORMAT.into());
            }
            total_checks = contexts.total_count;
            checks = contexts.nodes.into_iter().map(|v| check(v, repo)).collect();
        }
    } else if subject.head_ref_oid.is_some() || subject.merged.is_some() {
        return Err(CHANGED.into());
    }
    let revision = format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(data).map_err(|_| FORMAT)?)
    );
    Ok(Topic {
        viewer: viewer.into(),
        subject,
        checks,
        total_checks,
        rollup,
        revision,
        changes_available: actions::AVAILABLE,
    })
}

async fn read(source: &Source, kind: Kind, number: u32) -> Result<Topic, String> {
    if number == 0 || number > i32::MAX as u32 {
        return Err(FORMAT.into());
    }
    source.verify().await?;
    let mut vars = source.scope()?;
    vars["number"] = json!(number);
    let data = graph::limited(&json!({"query":TOPIC,"variables":vars}), LIMIT).await?;
    let value = parse(&data, &source.project.repo, kind, number)?;
    source.verify().await?;
    Ok(value)
}

#[tauri::command]
pub(crate) async fn github_topic(source: Source, kind: Kind, number: u32) -> Result<Topic, String> {
    tokio::time::timeout(Duration::from_secs(32), read(&source, kind, number))
        .await
        .map_err(|_| "GITHUB_TIMEOUT")?
}

impl Topic {
    fn check_job(&self, job: &logs::Job) -> Result<&str, String> {
        let head = self.subject.head_ref_oid.as_deref().ok_or(CHANGED)?;
        if self
            .checks
            .iter()
            .any(|v| v.state == "failed" && v.job.as_ref() == Some(job))
        {
            Ok(head)
        } else {
            Err(CHANGED.into())
        }
    }
}

#[tauri::command]
pub(crate) async fn github_topic_log(
    source: Source,
    number: u32,
    revision: String,
    job: logs::Job,
) -> Result<logs::Log, String> {
    tokio::time::timeout(Duration::from_secs(45), async {
        let topic = read(&source, Kind::Pull, number).await?;
        if topic.revision != revision {
            return Err(CHANGED.into());
        }
        let log = logs::retrieve(&source.project, &job, topic.check_job(&job)?).await?;
        if read(&source, Kind::Pull, number).await?.revision != revision {
            return Err(CHANGED.into());
        }
        Ok(log)
    })
    .await
    .map_err(|_| "GITHUB_TIMEOUT")?
}

#[cfg(test)]
mod tests;
