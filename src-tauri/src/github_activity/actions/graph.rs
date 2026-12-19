//! GitHub の操作を列挙し、利用者の本文はコマンドの引数に含めず標準入力で渡す。
use super::{Choice, Plan, CHANGED, UNCERTAIN};
use serde_json::{json, Value};
use std::process::Stdio;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const LABEL: &str = r#"query UnicrewLabel($owner:String!,$name:String!,$label:String!) {
  viewer { login } repository(owner:$owner,name:$name) { nameWithOwner label(name:$label) { id name } }
}"#;
const USER: &str = r#"query UnicrewUser($login:String!) {
  viewer { login } user(login:$login) { id login }
}"#;
const TEAM: &str = r#"query UnicrewTeam($owner:String!, $slug:String!) {
  viewer { login } organization(login:$owner) { login team(slug:$slug) { id slug } }
}"#;
const ADD_REACTION: &str = r#"mutation UnicrewReact($input:AddReactionInput!) { result:addReaction(input:$input){ clientMutationId subject{... on Node { id }} } }"#;
const REMOVE_REACTION: &str = r#"mutation UnicrewUnreact($input:RemoveReactionInput!) { result:removeReaction(input:$input){ clientMutationId subject{... on Node { id }} } }"#;
const ADD_LABEL: &str = r#"mutation UnicrewAddLabel($input:AddLabelsToLabelableInput!) { result:addLabelsToLabelable(input:$input){ clientMutationId subject:labelable { ... on Node { id } } } }"#;
const REMOVE_LABEL: &str = r#"mutation UnicrewRemoveLabel($input:RemoveLabelsFromLabelableInput!) { result:removeLabelsFromLabelable(input:$input){ clientMutationId subject:labelable { ... on Node { id } } } }"#;
const ADD_ASSIGNEE: &str = r#"mutation UnicrewAssign($input:AddAssigneesToAssignableInput!) { result:addAssigneesToAssignable(input:$input){ clientMutationId subject:assignable { ... on Node { id } } } }"#;
const REMOVE_ASSIGNEE: &str = r#"mutation UnicrewUnassign($input:RemoveAssigneesFromAssignableInput!) { result:removeAssigneesFromAssignable(input:$input){ clientMutationId subject:assignable { ... on Node { id } } } }"#;
const REVIEWER: &str = r#"mutation UnicrewRequestReview($input:RequestReviewsInput!) { result:requestReviews(input:$input){ clientMutationId subject:pullRequest { id } } }"#;
const REPLY: &str = r#"mutation UnicrewReply($input:AddPullRequestReviewThreadReplyInput!) { result:addPullRequestReviewThreadReply(input:$input) { clientMutationId comment { id subject:pullRequest { id } } } }"#;
const RESOLVE: &str = r#"mutation UnicrewResolve($input:ResolveReviewThreadInput!) { result:resolveReviewThread(input:$input) { clientMutationId thread { id isResolved subject:pullRequest { id } } } }"#;
const REOPEN: &str = r#"mutation UnicrewReopen($input:UnresolveReviewThreadInput!) { result:unresolveReviewThread(input:$input) { clientMutationId thread { id isResolved subject:pullRequest { id } } } }"#;
const REVIEW: &str = r#"mutation UnicrewSubmitReview($input:AddPullRequestReviewInput!) { result:addPullRequestReview(input:$input) { clientMutationId review:pullRequestReview { id state subject:pullRequest { id } commit { oid } } } }"#;

async fn run(payload: &Value) -> Result<Value, String> {
    limited(payload, 65536).await
}

pub(in crate::github_activity) async fn limited(
    payload: &Value,
    limit: u64,
) -> Result<Value, String> {
    let mut cli = crate::build_silent_command("gh");
    cli.args(["api", "--hostname", "github.com", "graphql", "--input", "-"])
        .env("GH_HOST", "github.com")
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1")
        .env("GH_NO_EXTENSION_UPDATE_NOTIFIER", "1")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let mut child = cli.spawn().map_err(|_| "GITHUB_QUERY")?;
    let data = serde_json::to_vec(payload).map_err(|_| "GITHUB_QUERY")?;
    let mut input = child.stdin.take().ok_or("GITHUB_QUERY")?;
    input.write_all(&data).await.map_err(|_| "GITHUB_QUERY")?;
    drop(input);
    let mut bytes = Vec::new();
    child
        .stdout
        .take()
        .ok_or("GITHUB_QUERY")?
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .await
        .map_err(|_| "GITHUB_QUERY")?;
    if bytes.len() as u64 > limit || !child.wait().await.map_err(|_| "GITHUB_QUERY")?.success() {
        return Err("GITHUB_QUERY".into());
    }
    let json: Value = serde_json::from_slice(&bytes).map_err(|_| "GITHUB_QUERY")?;
    if json
        .get("errors")
        .is_some_and(|v| !v.as_array().is_some_and(Vec::is_empty))
    {
        return Err("GITHUB_QUERY".into());
    }
    json.get("data")
        .cloned()
        .ok_or_else(|| "GITHUB_QUERY".into())
}

fn selection(repo: &str, choice: &Choice) -> Option<(&'static str, Value)> {
    let (owner, name) = repo.split_once('/')?;
    match choice {
        Choice::Label {
            name: label,
            add: true,
        } => Some((LABEL, json!({"owner":owner,"name":name,"label":label}))),
        Choice::Request { login, team: true } => Some((TEAM, json!({"owner":owner,"slug":login}))),
        Choice::Request { login, team: false } | Choice::Assign { login, add: true } => {
            Some((USER, json!({"login":login})))
        }
        _ => None,
    }
}

pub(super) fn checked_id(
    viewer: &str,
    repo: &str,
    choice: &Choice,
    data: &Value,
) -> Result<String, String> {
    if data["viewer"]["login"].as_str() != Some(viewer) {
        return Err(CHANGED.into());
    }
    let id = match choice {
        Choice::Label { name, add: true }
            if data["repository"]["nameWithOwner"]
                .as_str()
                .is_some_and(|v| v.eq_ignore_ascii_case(repo))
                && data["repository"]["label"]["name"] == *name =>
        {
            &data["repository"]["label"]["id"]
        }
        Choice::Request { login, team: true }
            if data["organization"]["login"]
                .as_str()
                .is_some_and(|v| v.eq_ignore_ascii_case(repo.split('/').next().unwrap_or("")))
                && data["organization"]["team"]["slug"] == *login =>
        {
            &data["organization"]["team"]["id"]
        }
        Choice::Request { login, team: false } | Choice::Assign { login, add: true }
            if data["user"]["login"]
                .as_str()
                .is_some_and(|v| v.eq_ignore_ascii_case(login)) =>
        {
            &data["user"]["id"]
        }
        _ => return Err("GITHUB_NAME".into()),
    };
    id.as_str()
        .filter(|v| super::id_ok(v))
        .map(String::from)
        .ok_or_else(|| "GITHUB_NAME".into())
}

pub(super) async fn lookup(
    viewer: &str,
    repo: &str,
    choice: &Choice,
) -> Result<Option<String>, String> {
    let Some((query, vars)) = selection(repo, choice) else {
        return Ok(None);
    };
    let data = run(&json!({"query":query,"variables":vars}))
        .await
        .map_err(|_| "GITHUB_NAME")?;
    checked_id(viewer, repo, choice, &data).map(Some)
}
pub(super) fn mutation(plan: &Plan) -> Value {
    let id = &plan.id;
    let extra = &plan.extra;
    let (query, mut input) = match &plan.choice {
        Choice::React { content, add } => (
            if *add { ADD_REACTION } else { REMOVE_REACTION },
            json!({"subjectId":id,"content":content}),
        ),
        Choice::Label { add, .. } => (
            if *add { ADD_LABEL } else { REMOVE_LABEL },
            json!({"labelableId":id,"labelIds":[extra]}),
        ),
        Choice::Assign { add, .. } => (
            if *add { ADD_ASSIGNEE } else { REMOVE_ASSIGNEE },
            json!({"assignableId":id,"assigneeIds":[extra]}),
        ),
        Choice::Request { team, .. } => {
            let key = if *team { "teamIds" } else { "userIds" };
            (
                REVIEWER,
                json!({"pullRequestId":id, key:[extra],"union":true}),
            )
        }
        Choice::Reply { thread, body } => (
            REPLY,
            json!({"pullRequestReviewThreadId":thread,"body":body}),
        ),
        Choice::Resolve { thread, resolve } => (
            if *resolve { RESOLVE } else { REOPEN },
            json!({"threadId":thread}),
        ),
        Choice::Review { event, body } => (
            REVIEW,
            json!({"pullRequestId":id,"commitOID":plan.head,"event":event,"body":body}),
        ),
    };
    input["clientMutationId"] = json!(plan.ticket);
    json!({"query":query,"variables":{"input":input}})
}
pub(super) fn receipt(plan: &Plan, data: &Value) -> bool {
    let result = &data["result"];
    if result["clientMutationId"] != plan.ticket {
        return false;
    }
    let item = match &plan.choice {
        Choice::Reply { .. } if result["comment"]["id"].is_string() => &result["comment"],
        Choice::Reply { .. } => return false,
        Choice::Resolve { resolve, thread } => {
            if result["thread"]["id"] != *thread || result["thread"]["isResolved"] != *resolve {
                return false;
            }
            &result["thread"]
        }
        Choice::Review { event, .. } => {
            let state = match event.as_str() {
                "APPROVE" => "APPROVED",
                "REQUEST_CHANGES" => "CHANGES_REQUESTED",
                "COMMENT" => "COMMENTED",
                _ => return false,
            };
            if result["review"]["state"] != state
                || result["review"]["commit"]["oid"].as_str() != plan.head.as_deref()
            {
                return false;
            }
            &result["review"]
        }
        _ => result,
    };
    item["subject"]["id"] == plan.id
}
pub(super) async fn apply(plan: &Plan) -> Result<(), String> {
    let data = run(&mutation(plan)).await.map_err(|_| UNCERTAIN)?;
    if receipt(plan, &data) {
        Ok(())
    } else {
        Err(UNCERTAIN.into())
    }
}
