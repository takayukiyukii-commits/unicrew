//! 承認を得た一件だけを送る。宛先とログイン中の利用者、ブランチ、対象の状態を
//! OS の確認前後で照合する。本文をコマンドラインに載せず、結果不明時には再送しない。
use super::*;
use serde_json::json;

mod credits;

const INVALID: &str = "GITHUB_OPERATION";
const UNCERTAIN: &str = "GITHUB_UNCERTAIN";
const REPO: &str = r#"query UnicrewIssueDestination($owner:String!,$name:String!){
  viewer{login} repository(owner:$owner,name:$name){id nameWithOwner hasIssuesEnabled}
}"#;
const REFS: &str = r#"query UnicrewPullDestination($owner:String!,$name:String!,$head:String!,$base:String!){
  viewer{login} repository(owner:$owner,name:$name){id nameWithOwner
    head:ref(qualifiedName:$head){name target{oid}}
    base:ref(qualifiedName:$base){name target{oid}}
  }
}"#;
const NEW_ISSUE: &str = r#"mutation UnicrewCreateIssue($input:CreateIssueInput!){
  result:createIssue(input:$input){clientMutationId subject:issue{id number url}}
}"#;
const COMMENT: &str = r#"mutation UnicrewIssueComment($input:AddCommentInput!){
  result:addComment(input:$input){clientMutationId subject{id} commentEdge{node{id}}}
}"#;
const CLOSE: &str = r#"mutation UnicrewCloseIssue($input:CloseIssueInput!){
  result:closeIssue(input:$input){clientMutationId subject:issue{id closed}}
}"#;
const REOPEN: &str = r#"mutation UnicrewReopenIssue($input:ReopenIssueInput!){
  result:reopenIssue(input:$input){clientMutationId subject:issue{id closed}}
}"#;
const NEW_PULL: &str = r#"mutation UnicrewCreatePull($input:CreatePullRequestInput!){
  result:createPullRequest(input:$input){clientMutationId subject:pullRequest{id number url headRefOid baseRefName}}
}"#;
const UPDATE: &str = r#"mutation UnicrewChangePull($input:UpdatePullRequestInput!){
  result:updatePullRequest(input:$input){clientMutationId subject:pullRequest{id headRefOid}}
}"#;
const MERGE: &str = r#"mutation UnicrewMerge($input:MergePullRequestInput!){
  result:mergePullRequest(input:$input){clientMutationId subject:pullRequest{id merged headRefOid}}
}"#;
const AUTO: &str = r#"mutation UnicrewEnableMerge($input:EnablePullRequestAutoMergeInput!){
  result:enablePullRequestAutoMerge(input:$input){clientMutationId subject:pullRequest{id headRefOid autoMergeRequest{enabledAt} merged}}
}"#;
const QUEUE: &str = r#"mutation UnicrewQueue($input:EnqueuePullRequestInput!){
  result:enqueuePullRequest(input:$input){clientMutationId mergeQueueEntry{id subject:pullRequest{id headRefOid}}}
}"#;

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum MergeMode {
    Now,
    Auto,
    Queue,
}
#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Method {
    Merge,
    Squash,
    Rebase,
}
impl Method {
    fn value(&self) -> &'static str {
        match self {
            Self::Merge => "MERGE",
            Self::Squash => "SQUASH",
            Self::Rebase => "REBASE",
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
enum Change {
    CreateIssue {
        title: String,
        body: String,
    },
    Comment {
        body: String,
    },
    State {
        closed: bool,
    },
    CreatePull {
        title: String,
        body: String,
        base: String,
        draft: bool,
    },
    UpdatePull {
        title: Option<String>,
        body: Option<String>,
    },
    Merge {
        mode: MergeMode,
        method: Option<Method>,
        #[serde(default, rename = "removeAgentCredits")]
        remove_agent_credits: bool,
    },
    Rerun {
        job: logs::Job,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Expected {
    kind: Kind,
    number: u32,
    revision: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    expires: u64,
    source: Source,
    target: Option<Expected>,
    change: Change,
}

#[derive(PartialEq)]
struct Plan {
    query: &'static str,
    input: Value,
    viewer: String,
    repo: String,
    kind: Kind,
    number: Option<u32>,
    id: Option<String>,
    head: Option<String>,
    message: String,
    revision: String,
}

fn branch(s: &str) -> bool {
    actions::name_ok(s, 240)
        && !s.starts_with('-')
        && !s.ends_with('.')
        && !s.contains("..")
        && !s.contains("@{")
        && !s.contains([' ', '~', '^', ':', '?', '*', '[', '\\'])
        && s.split('/')
            .all(|part| !part.is_empty() && !part.starts_with('.') && !part.ends_with(".lock"))
}

fn changes(title: &str, body: &str) -> bool {
    actions::name_ok(title, 200) && actions::body_ok(body)
}

fn create_plan(
    source: &Source,
    change: &Change,
    data: &Value,
    english: bool,
) -> Result<Plan, String> {
    let project = &source.project;
    let repo = &project.repo;
    let (viewer, repo_id) = validate_repo(data, repo)?;
    let root = &data["repository"];
    let text = |ja, en| if english { en } else { ja };
    let (kind, query, input, operation, head) = match change {
        Change::CreateIssue { title, body }
            if changes(title, body) && root["hasIssuesEnabled"] == true =>
        {
            (
                Kind::Issue,
                NEW_ISSUE,
                json!({"repositoryId":repo_id,"title":title,"body":body}),
                format!(
                    "{}\n\n{title}\n\n{body}",
                    text("Issue を作成", "Create issue")
                ),
                None,
            )
        }
        Change::CreatePull {
            title,
            body,
            base,
            draft,
        } if changes(title, body)
            && branch(base)
            && branch(&project.search_branch)
            && base != &project.search_branch =>
        {
            let remote = &project.search_branch;
            if root["head"]["name"] != *remote
                || root["head"]["target"]["oid"] != source.head
                || root["base"]["name"] != *base
                || !root["base"]["target"]["oid"].as_str().is_some_and(oid)
            {
                return Err(CHANGED.into());
            }
            let label = if *draft {
                text("下書きのPRを作成", "Create draft pull request")
            } else {
                text("レビュー可能なPRを作成", "Create pull request for review")
            };
            let base_id = root["base"]["target"]["oid"].as_str().ok_or(CHANGED)?;
            (
                Kind::Pull,
                NEW_PULL,
                json!({"repositoryId":repo_id,"title":title,"body":body,
              "baseRefName":base,"headRefName":remote,"draft":draft}),
                format!(
                    "{label}\n{remote} ({}) → {base} ({base_id})\n\n{title}\n\n{body}",
                    source.head
                ),
                Some(source.head.clone()),
            )
        }
        _ => return Err(INVALID.into()),
    };
    Ok(Plan {
        query,
        input,
        viewer: viewer.into(),
        repo: repo.clone(),
        kind,
        number: None,
        id: None,
        head,
        message: operation,
        revision: format!(
            "{:x}",
            Sha256::digest(serde_json::to_vec(data).map_err(|_| FORMAT)?)
        ),
    })
}

fn update_plan(
    source: &Source,
    target: &Expected,
    topic: &Topic,
    change: &Change,
    english: bool,
) -> Result<Plan, String> {
    let s = &topic.subject;
    let repo = &source.project.repo;
    if target.revision != topic.revision
        || target.kind.name() != s.kind
        || target.number != s.number
    {
        return Err(CHANGED.into());
    }
    let text = |ja, en| if english { en } else { ja };
    let issue = target.kind == Kind::Issue;
    let active = !issue && !s.closed && s.merged == Some(false);
    let (query, input, message) = match change {
        Change::Comment { body } if issue && actions::body_ok(body) => (
            COMMENT,
            json!({"subjectId":s.id,"body":body}),
            format!("{}\n\n{body}", text("コメントを投稿", "Post a comment")),
        ),
        Change::State { closed } if issue && s.viewer_can_update && *closed != s.closed => {
            let action = if *closed {
                text("Issue を閉じる", "Close issue")
            } else {
                text("Issue を再開", "Reopen issue")
            };
            (
                if *closed { CLOSE } else { REOPEN },
                json!({"issueId":s.id}),
                action.to_string(),
            )
        }
        Change::UpdatePull { title, body }
            if active && s.viewer_can_update && (title.is_some() || body.is_some()) =>
        {
            let mut input = json!({"pullRequestId":s.id});
            let mut message = String::new();
            if let Some(t) = title {
                if !actions::name_ok(t, 200) || t == &s.title {
                    return Err(INVALID.into());
                }
                message.push_str(&format!(
                    "{}\n{t}\n",
                    text("PRの題を置き換える", "Replace pull request title")
                ));
                input["title"] = json!(t);
            }
            if let Some(b) = body {
                if !actions::body_ok(b) || b == &s.body {
                    return Err(INVALID.into());
                }
                message.push_str(&format!(
                    "{}\n{b}",
                    text(
                        "PRの説明全体を置き換える",
                        "Replace entire pull request description"
                    )
                ));
                input["body"] = json!(b);
            }
            (UPDATE, input, message)
        }
        Change::Merge {
            mode,
            method,
            remove_agent_credits,
        } if (!remove_agent_credits || matches!(method, Some(Method::Merge | Method::Squash)))
            && active
            && s.is_draft == Some(false)
            && s.is_cross_repository == Some(false)
            && s.merge_queue_entry.is_none()
            && s.auto_merge_request.is_none() =>
        {
            let head = s.head_ref_oid.as_deref().ok_or(INVALID)?;
            let base = s
                .base_ref_name
                .as_deref()
                .filter(|v| branch(v))
                .ok_or(INVALID)?;
            let base_id = s.base_ref_oid.as_deref().ok_or(INVALID)?;
            let mut input = json!({"pullRequestId":s.id,"expectedHeadOid":head});
            let (query,description)=match (mode,method) {
                (MergeMode::Queue,None)=>(QUEUE,text("マージ待ちに追加。条件が整うと自動で取り込まれます。","Join the merge queue. GitHub can merge automatically.")),
                (MergeMode::Auto,Some(_))=>(AUTO,text("自動マージを有効にします。以後の更新も条件が整えば取り込まれることがあります。","Enable auto-merge. Subsequent commits may also be merged once eligible.")),
                (MergeMode::Now,Some(_)) if s.mergeable.as_deref()==Some("MERGEABLE")
                    && !matches!(s.review_decision.as_deref(),Some("CHANGES_REQUESTED"|"REVIEW_REQUIRED"))
                    && topic.rollup.as_deref().is_none_or(|state|state=="SUCCESS")
                    && topic.checks.iter().all(|v|matches!(v.state,"passed"|"skipped"))
                    && topic.total_checks==topic.checks.len()=>(MERGE,text("今すぐマージします。元に戻すには別の変更が必要です。","Merge now. Reverting will require a separate change.")),
                _=>return Err(INVALID.into())
            };
            if let Some(m) = method {
                input["mergeMethod"] = json!(m.value());
            }
            (
                query,
                input,
                format!(
                    "{description}\n→ {base} ({base_id})\n{}",
                    method.as_ref().map(Method::value).unwrap_or("")
                ),
            )
        }
        Change::Rerun { job } if active && s.is_cross_repository == Some(false) => {
            topic.check_job(job)?;
            let title=text("失敗した検査を再実行します。GitHub Actions の利用料が発生する場合があります。費用を承認した場合のみ送信してください。","Rerun failed jobs. GitHub Actions charges may apply. Send only if the cost has been approved.");
            (
                "rerun",
                json!({"run":job.run,"job":job.id}),
                format!(
                    "{title}\nhttps://github.com/{repo}/actions/runs/{}",
                    job.run
                ),
            )
        }
        _ => return Err(INVALID.into()),
    };
    Ok(Plan {
        query,
        input,
        viewer: topic.viewer.clone(),
        repo: repo.clone(),
        kind: target.kind,
        number: Some(target.number),
        id: Some(s.id.clone()),
        head: s.head_ref_oid.clone(),
        revision: topic.revision.clone(),
        message,
    })
}

impl Request {
    async fn checked(&self, english: bool) -> Result<Plan, String> {
        let source = &self.source;
        if let Some(target) = &self.target {
            let topic = read(source, target.kind, target.number).await?;
            let mut plan = update_plan(source, target, &topic, &self.change, english)?;
            if let Change::Merge {
                remove_agent_credits: true,
                method: Some(method),
                ..
            } = &self.change
            {
                credits::prepare(&mut plan, source, &topic, method, english).await?;
            }
            if let Change::Rerun { job } = &self.change {
                logs::verify_remote(&source.project, job, topic.check_job(job)?).await?;
            }
            return Ok(plan);
        }
        source.verify().await?;
        let mut vars = source.scope()?;
        let query = match &self.change {
            Change::CreateIssue { .. } => REPO,
            Change::CreatePull { base, .. }
                if branch(base) && branch(&source.project.search_branch) =>
            {
                vars["base"] = json!(format!("refs/heads/{base}"));
                vars["head"] = json!(format!("refs/heads/{}", source.project.search_branch));
                REFS
            }
            _ => return Err(INVALID.into()),
        };
        let data = graph::limited(&json!({"query":query,"variables":vars}), 65536).await?;
        create_plan(source, &self.change, &data, english)
    }
}

fn success(plan: &Plan, value: &Value, ticket: &str) -> Result<Value, String> {
    let out = &value["result"];
    if out["clientMutationId"] != ticket {
        return Err(UNCERTAIN.into());
    }
    let subject = if plan.query == QUEUE {
        &out["mergeQueueEntry"]["subject"]
    } else {
        &out["subject"]
    };
    let id = subject["id"]
        .as_str()
        .filter(|v| id_ok(v))
        .ok_or(UNCERTAIN)?;
    if plan.id.as_deref().is_some_and(|expected| expected != id)
        || plan
            .head
            .as_ref()
            .is_some_and(|expected| subject["headRefOid"] != *expected)
    {
        return Err(UNCERTAIN.into());
    }
    let number = if let Some(number) = plan.number {
        number
    } else {
        let value = subject["number"]
            .as_u64()
            .filter(|n| *n > 0 && *n <= i32::MAX as u64)
            .ok_or(UNCERTAIN)?;
        value as u32
    };
    let url = format!(
        "https://github.com/{}/{}/{number}",
        plan.repo,
        plan.kind.path()
    );
    if (plan.number.is_none()
        && !subject["url"]
            .as_str()
            .is_some_and(|raw| raw.eq_ignore_ascii_case(&url)))
        || (plan.query == NEW_PULL && subject["baseRefName"] != plan.input["baseRefName"])
        || (plan.query == COMMENT && !out["commentEdge"]["node"]["id"].as_str().is_some_and(id_ok))
        || (plan.query == CLOSE && subject["closed"] != true)
        || (plan.query == REOPEN && subject["closed"] != false)
        || (plan.query == AUTO
            && subject["merged"] != true
            && subject["autoMergeRequest"]["enabledAt"].as_str().is_none())
        || (plan.query == QUEUE && !out["mergeQueueEntry"]["id"].as_str().is_some_and(id_ok))
        || (plan.query == MERGE && subject["merged"] != true)
    {
        return Err(UNCERTAIN.into());
    }
    Ok(json!({"sent":true,"number":number,"url":url}))
}

async fn apply(plan: Plan) -> Result<Value, String> {
    if plan.query == "rerun" {
        let run = plan.input["run"].as_str().ok_or(INVALID)?;
        // ジョブと実行番号は、取得した検査のURLと実際のジョブ情報の両方で照合済み。
        let path = format!("repos/{}/actions/runs/{run}/rerun-failed-jobs", plan.repo);
        super::super::query(&[
            "api".into(),
            "--hostname".into(),
            "github.com".into(),
            "--method".into(),
            "POST".into(),
            path,
        ])
        .await
        .map_err(|_| UNCERTAIN)?;
        return Ok(json!({"sent":true,"run":run}));
    }
    let ticket = format!(
        "unicrew-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|_| INVALID)?
            .as_nanos()
    );
    let mut input = plan.input.clone();
    input["clientMutationId"] = json!(ticket);
    let output = graph::limited(
        &json!({"query":plan.query,"variables":{"input":input}}),
        65536,
    )
    .await
    .map_err(|_| UNCERTAIN)?;
    success(&plan, &output, &ticket)
}

#[tauri::command]
pub(crate) async fn github_topic_change(
    window: tauri::WebviewWindow,
    request: Request,
    english: bool,
) -> Result<Value, String> {
    if !actions::AVAILABLE || window.label() != "main" {
        return Err("GITHUB_LOCAL_ONLY".into());
    }
    actions::check_deadline(request.expires)?;
    let _guard = actions::ACTIVE.try_lock().map_err(|_| "GITHUB_BUSY")?;
    let before = tokio::time::timeout(Duration::from_secs(38), request.checked(english))
        .await
        .map_err(|_| "GITHUB_TIMEOUT")??;
    let warning = if english {
        "This will change GitHub and may notify other people."
    } else {
        "GitHub 上の内容を変更し、他の人に通知される場合があります。"
    };
    let target = before
        .number
        .map(|n| format!("/{}/{n}", before.kind.path()))
        .unwrap_or_default();
    let head = before.head.as_deref().unwrap_or_default();
    let message = format!(
        "{warning}\n\n@{}\nhttps://github.com/{}{target}\n{head}\n\n{}",
        before.viewer, before.repo, before.message
    );
    if !actions::confirm(&window, english, &message).await? {
        return Ok(json!({"sent":false}));
    }
    actions::check_deadline(request.expires)?;
    let after = tokio::time::timeout(Duration::from_secs(38), request.checked(english))
        .await
        .map_err(|_| "GITHUB_TIMEOUT")??;
    if before != after
        || !window.is_visible().unwrap_or(false)
        || window.is_minimized().unwrap_or(true)
    {
        return Err(CHANGED.into());
    }
    let _branch = crate::branch_switch::WRITE
        .try_lock()
        .map_err(|_| "GITHUB_BUSY")?;
    request.source.verify().await?;
    actions::check_deadline(request.expires)?;
    tokio::time::timeout(Duration::from_secs(30), apply(after))
        .await
        .map_err(|_| UNCERTAIN)?
}

#[cfg(test)]
mod tests;
