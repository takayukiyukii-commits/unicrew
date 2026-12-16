//! GitHub への操作は1件ずつ、OSの確認と前後の再照合を通す。AIや自動化からは送らない。
use super::{
    review::{self, id_ok, Review, Target, CHANGED},
    Project,
};
use serde::Deserialize;
use std::time::Duration;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tokio::sync::{oneshot, Mutex};

mod graph;
#[cfg(test)]
mod tests;

// 公開文書の確認が済むまでは、配布用の実行ファイルから書き込めない。
pub(super) const AVAILABLE: bool = cfg!(debug_assertions);
const INVALID: &str = "GITHUB_OPERATION";
const UNCERTAIN: &str = "GITHUB_UNCERTAIN";
static ACTIVE: Mutex<()> = Mutex::const_new(());

#[derive(Clone, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(crate) enum Choice {
    React { content: String, add: bool },
    Label { name: String, add: bool },
    Assign { login: String, add: bool },
    Request { login: String, team: bool },
    Reply { thread: String, body: String },
    Resolve { thread: String, resolve: bool },
    Review { event: String, body: String },
}
#[derive(PartialEq)]
struct Plan {
    ticket: String,
    id: String,
    head: Option<String>,
    extra: Option<String>,
    choice: Choice,
    message: String,
}

fn visible(value: &str, multiline: bool) -> bool {
    !value.chars().any(|c| {
        (c.is_control() && !(multiline && c == '\n'))
            || matches!(c, '\u{ad}' | '\u{34f}' | '\u{61c}'|'\u{180e}'|'\u{200b}'..='\u{200f}'|
            '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}'|'\u{feff}'|'\u{e0000}'..='\u{e007f}')
    })
}

fn name_ok(name: &str, limit: usize) -> bool {
    !name.trim().is_empty()
        && name.trim() == name
        && name.encode_utf16().count() <= limit
        && visible(name, false)
}
fn user_ok(name: &str) -> bool {
    name_ok(name, 100)
        && !name.starts_with('-')
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
}
fn body_ok(body: &str) -> bool {
    !body.trim().is_empty() && body.encode_utf16().count() <= 1200 && visible(body, true)
}
fn reaction(value: &str, english: bool) -> Option<&'static str> {
    let names = match value {
        "THUMBS_UP" => ("いいね", "Thumbs up"),
        "THUMBS_DOWN" => ("よくないね", "Thumbs down"),
        "LAUGH" => ("笑い", "Laugh"),
        "HOORAY" => ("お祝い", "Hooray"),
        "CONFUSED" => ("困惑", "Confused"),
        "HEART" => ("ハート", "Heart"),
        "ROCKET" => ("ロケット", "Rocket"),
        "EYES" => ("注目", "Eyes"),
        _ => return None,
    };
    Some(if english { names.1 } else { names.0 })
}

fn prepare(
    review: &Review,
    revision: &str,
    choice: &Choice,
    english: bool,
    ticket: &str,
) -> Result<Plan, String> {
    if revision != review.revision {
        return Err(CHANGED.into());
    }
    let s = &review.subject;
    let mut extra = None;
    let text = |ja: &'static str, en: &'static str| if english { en } else { ja };
    let author = |login: &str| {
        s.author
            .as_ref()
            .is_some_and(|who| who.login.eq_ignore_ascii_case(login))
    };
    let open_pr = s.kind == "PullRequest" && !s.closed && s.is_draft == Some(false);
    let operation = match choice {
        Choice::React { content, add } => {
            let name = reaction(content, english).ok_or(INVALID)?;
            if s.reactions.iter().any(|r| r.content == *content && r.mine) == *add {
                return Err(CHANGED.into());
            }
            let label = if *add {
                text("反応を付ける", "Add reaction")
            } else {
                text("自分の反応を外す", "Remove my reaction")
            };
            format!("{label}  {name}")
        }
        Choice::Label { name, add } => {
            if !s.viewer_can_update
                || !name_ok(name, 100)
                || s.labels.nodes.len() != s.labels.total_count
            {
                return Err(INVALID.into());
            }
            let known = s.labels.nodes.iter().find(|l| l.name == *name);
            if known.is_some() == *add {
                return Err(CHANGED.into());
            }
            extra = known.map(|l| l.id.clone());
            let label = if *add {
                text("ラベルを付ける", "Add label")
            } else {
                text("ラベルを外す", "Remove label")
            };
            format!("{label}  {name}")
        }
        Choice::Assign { login, add } => {
            let users = s.assignees.as_ref().ok_or(INVALID)?;
            if !s.viewer_can_update || !user_ok(login) || users.nodes.len() != users.total_count {
                return Err(INVALID.into());
            }
            let known = users
                .nodes
                .iter()
                .find(|u| u.login.eq_ignore_ascii_case(login));
            if known.is_some() == *add {
                return Err(CHANGED.into());
            }
            extra = known.map(|u| u.id.clone());
            let label = if *add {
                text("Issue を割り当てる", "Assign issue to")
            } else {
                text("Issue の割り当てを外す", "Unassign issue from")
            };
            format!("{label}  @{login}")
        }
        Choice::Request { login, team } => {
            let r = s.requests.as_ref().ok_or(INVALID)?;
            if !open_pr
                || !s.viewer_can_update
                || !user_ok(login)
                || (!*team && author(login))
                || r.nodes.len() != r.total_count
                || r.nodes.iter().any(|v| {
                    v.requested_reviewer.as_ref().is_some_and(|who| {
                        (if *team { &who.slug } else { &who.login })
                            .as_ref()
                            .is_some_and(|u| u.eq_ignore_ascii_case(login))
                    })
                })
            {
                return Err(INVALID.into());
            }
            let label = if *team {
                text("チームにレビューを依頼", "Request a team review from")
            } else {
                text("レビューを依頼", "Request review from")
            };
            format!("{label}  @{login}")
        }
        Choice::Reply { thread, .. } | Choice::Resolve { thread, .. } => {
            let t = s
                .threads
                .as_ref()
                .and_then(|threads| threads.nodes.iter().find(|v| v.id == *thread))
                .ok_or(CHANGED)?;
            if s.closed || !name_ok(&t.path, 300) || t.comments.nodes.is_empty() {
                return Err(INVALID.into());
            }
            let line = t
                .line
                .or(t.original_line)
                .map(|l| format!(":{l}"))
                .unwrap_or_default();
            let where_ = format!("{}{line}  [{thread}]", t.path);
            match choice {
                Choice::Reply { body, .. } if t.viewer_can_reply && body_ok(body) => {
                    let action = text("指摘に返信する", "Reply to review thread");
                    format!("{action}\n{where_}\n\n{body}")
                }
                Choice::Resolve { resolve, .. }
                    if *resolve && !t.is_resolved && t.viewer_can_resolve =>
                {
                    format!(
                        "{}\n{where_}",
                        text("この指摘を解決済みにする", "Resolve this thread")
                    )
                }
                Choice::Resolve { resolve, .. }
                    if !*resolve && t.is_resolved && t.viewer_can_unresolve =>
                {
                    format!(
                        "{}\n{where_}",
                        text("この指摘を未解決に戻す", "Reopen this thread")
                    )
                }
                _ => return Err(INVALID.into()),
            }
        }
        Choice::Review { event, body } => {
            if !open_pr || !body_ok(body) {
                return Err(INVALID.into());
            }
            let own = s.author.is_none() || author(&review.viewer);
            let action = match event.as_str() {
                "COMMENT" => text("PR にコメントする", "Comment on this PR"),
                "APPROVE" if !own => text("この PR を承認する", "Approve this PR"),
                "REQUEST_CHANGES" if !own => {
                    text("この PR に修正を求める", "Request changes on this PR")
                }
                _ => return Err(INVALID.into()),
            };
            format!("{action}\n\n{body}")
        }
    };
    if extra.as_deref().is_some_and(|id| !id_ok(id)) {
        return Err(INVALID.into());
    }
    let head = s
        .head
        .as_ref()
        .map(|value| format!("\n{value}"))
        .unwrap_or_default();
    let warning = text(
        "GitHub 上に反映され、通知されることがあります。",
        "This changes GitHub and may notify other people.",
    );
    let message = format!(
        "{warning}\n\n@{}\n{}{head}\n\n{operation}",
        review.viewer, s.url
    );
    Ok(Plan {
        ticket: ticket.into(),
        id: s.id.clone(),
        head: s.head.clone(),
        extra,
        choice: choice.clone(),
        message,
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Change {
    workspace: String,
    branch: String,
    head: String,
    project: Project,
    target: Target,
    revision: String,
    choice: Choice,
}
impl Change {
    async fn verified(&self, english: bool, ticket: &str) -> Result<Plan, String> {
        let review = review::read(
            &self.workspace,
            &self.branch,
            &self.head,
            &self.project,
            &self.target,
        )
        .await?;
        let mut plan = prepare(&review, &self.revision, &self.choice, english, ticket)?;
        if let Some(id) = graph::lookup(&review.viewer, &self.project.repo, &self.choice).await? {
            plan.extra = Some(id);
        }
        Ok(plan)
    }
}

async fn confirm(
    window: &tauri::WebviewWindow,
    english: bool,
    plan: &Plan,
) -> Result<bool, String> {
    let (title, ok, cancel) = if english {
        ("Send to GitHub?", "Send to GitHub", "Cancel")
    } else {
        ("GitHub に送信しますか？", "GitHub に送る", "キャンセル")
    };
    let (tx, rx) = oneshot::channel();
    window
        .dialog()
        .message(plan.message.clone())
        .parent(window)
        .title(title)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(
            ok.into(),
            cancel.into(),
        ))
        .show(move |answer| {
            let _ = tx.send(answer);
        });
    rx.await.map_err(|_| INVALID.into())
}

#[tauri::command]
pub(crate) async fn github_review_change(
    window: tauri::WebviewWindow,
    change: Change,
    english: bool,
) -> Result<bool, String> {
    if !AVAILABLE {
        return Err("GITHUB_LOCAL_ONLY".into());
    }
    let _guard = ACTIVE.try_lock().map_err(|_| "GITHUB_BUSY")?;
    let ticket = format!(
        "unicrew-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|_| INVALID)?
            .as_nanos()
    );
    let before = tokio::time::timeout(Duration::from_secs(45), change.verified(english, &ticket))
        .await
        .map_err(|_| "GITHUB_TIMEOUT")??;
    if !confirm(&window, english, &before).await? {
        return Ok(false);
    }
    let after = tokio::time::timeout(Duration::from_secs(45), change.verified(english, &ticket))
        .await
        .map_err(|_| "GITHUB_TIMEOUT")??;
    if before != after || !window.is_visible().unwrap_or(false) {
        return Err(CHANGED.into());
    }
    let _branch = crate::branch_switch::WRITE
        .try_lock()
        .map_err(|_| "GITHUB_BUSY")?;
    if super::github_project(change.workspace, change.branch, change.head).await? != change.project
    {
        return Err(CHANGED.into());
    }
    // 送信後に結果が分からないときは自動で繰り返さず、画面から再取得を促す。
    tokio::time::timeout(Duration::from_secs(30), graph::apply(&after))
        .await
        .map_err(|_| UNCERTAIN)??;
    Ok(true)
}
