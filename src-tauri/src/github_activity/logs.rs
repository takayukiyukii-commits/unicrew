//! PR の失敗した検査から、同じリポジトリの Actions の記録だけをその場で開く。
use super::{github_activity, query, query_limited, Activity, Project, Section};
use serde::{Deserialize, Serialize};

const CHANGED: &str = "GITHUB_JOB_CHANGED";
const UNAVAILABLE: &str = "GITHUB_JOB_MISSING";
const MAX_BYTES: u64 = 8 * 1024 * 1024;
const MAX_LINES: usize = 400;
const MAX_CHARS: usize = 64 * 1024;

// JavaScript を通しても桁が落ちないよう番号を文字列で渡す。
#[derive(Debug, Serialize, Deserialize, PartialEq, Eq)]
pub(crate) struct Job {
    pub(super) run: String,
    pub(super) id: String,
}

#[derive(Deserialize)]
struct Metadata {
    id: u64,
    run_id: u64,
    head_sha: String,
    status: String,
    conclusion: Option<String>,
}

#[derive(Serialize)]
pub(crate) struct Log {
    text: String,
    truncated: bool,
    filtered: bool,
}

fn positive(value: &str) -> bool {
    value
        .parse::<u64>()
        .is_ok_and(|n| n > 0 && n.to_string() == value)
}

pub(super) fn job(repo: &str, url: &str) -> Option<Job> {
    let path = url.split(['?', '#']).next()?;
    let prefix = format!("https://github.com/{repo}/");
    if !path.get(..prefix.len())?.eq_ignore_ascii_case(&prefix) {
        return None;
    }
    let parts: Vec<_> = path[prefix.len()..].split('/').collect();
    let (run, id) = match parts.as_slice() {
        ["actions", "runs", run, "job", id] | ["runs", run, "jobs", id] => (*run, *id),
        _ => return None,
    };
    if !positive(run) || !positive(id) {
        return None;
    }
    Some(Job {
        run: run.into(),
        id: id.into(),
    })
}

fn verify_check(activity: &Activity, number: u32, head: &str, job: &Job) -> Result<(), String> {
    if activity.items.iter().any(|item| {
        item.number == number
            && item.head.as_deref() == Some(head)
            && item
                .checks
                .iter()
                .any(|check| check.state == "failed" && check.job.as_ref() == Some(job))
    }) {
        Ok(())
    } else {
        Err(CHANGED.into())
    }
}

fn verify_job(data: &[u8], job: &Job, head: &str) -> Result<(), String> {
    let meta: Metadata = serde_json::from_slice(data).map_err(|_| UNAVAILABLE)?;
    if meta.id.to_string() != job.id
        || meta.run_id.to_string() != job.run
        || meta.head_sha != head
        || meta.status != "completed"
        || !matches!(
            meta.conclusion.as_deref(),
            Some("failure" | "timed_out" | "startup_failure" | "action_required")
        )
    {
        return Err(CHANGED.into());
    }
    Ok(())
}

fn api_args(repo: &str, id: &str, log: bool) -> Vec<String> {
    let endpoint = format!(
        "repos/{repo}/actions/jobs/{id}{}",
        if log { "/logs" } else { "" }
    );
    vec![
        "api".into(),
        "--hostname".into(),
        "github.com".into(),
        "--method".into(),
        "GET".into(),
        endpoint,
    ]
}

// 端末の制御文字と、明らかに非公開の値を含む行を画面に渡さない。完全な秘匿は保証しない。
fn display(data: &[u8]) -> Result<Log, String> {
    let raw = std::str::from_utf8(data).map_err(|_| UNAVAILABLE)?;
    if raw.trim().is_empty() || raw.contains('\0') {
        return Err(UNAVAILABLE.into());
    }
    let text = crate::strip_ansi_simple(raw);
    let mut filtered = false;
    let mut truncated = false;
    let mut lines = std::collections::VecDeque::new();
    let mut size = 0;
    let mut private_block = false;
    for line in text.lines() {
        let mut clean: String = line.chars().filter(|&c| {
            c == '\t' || (!c.is_control() && !matches!(c, '\u{061c}' | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{feff}'))
        }).collect();
        let lower = clean.to_ascii_lowercase();
        if lower.contains("-----begin ") && lower.contains("private key") {
            private_block = true;
        }
        if private_block
            || [
                "authorization:",
                "authorization=",
                "bearer ",
                "password",
                "passwd",
                "secret",
                "_token",
                "token:",
                "token=",
                "token =",
                "token\"",
                "token'",
                "api_key",
                "api-key",
                "apikey",
                "private_key",
                "cookie:",
                "://",
                "ghp_",
                "github_pat_",
                "::add-mask::",
            ]
            .iter()
            .any(|s| lower.contains(s))
        {
            filtered = true;
            clean = "[…]".into();
        }
        if lower.contains("-----end ") && lower.contains("private key") {
            private_block = false;
        }
        if clean.len() > MAX_CHARS {
            let mut start = clean.len() - MAX_CHARS;
            while !clean.is_char_boundary(start) {
                start += 1;
            }
            clean.drain(..start);
            truncated = true;
        }
        size += clean.len();
        lines.push_back(clean);
        while size > MAX_CHARS || lines.len() > MAX_LINES {
            size -= lines.pop_front().unwrap().len();
            truncated = true;
        }
    }
    Ok(Log {
        text: lines.into_iter().collect::<Vec<_>>().join("\n"),
        truncated,
        filtered,
    })
}

pub(super) async fn verify_remote(project: &Project, job: &Job, head: &str) -> Result<(), String> {
    if !positive(&job.run) || !positive(&job.id) {
        return Err(CHANGED.into());
    }
    let meta = query(&api_args(&project.repo, &job.id, false))
        .await
        .map_err(|_| UNAVAILABLE)?;
    verify_job(&meta, job, head)
}

pub(super) async fn retrieve(project: &Project, job: &Job, head: &str) -> Result<Log, String> {
    verify_remote(project, job, head).await?;
    let data = query_limited(&api_args(&project.repo, &job.id, true), MAX_BYTES)
        .await
        .map_err(|code| {
            if code == "GITHUB_LARGE" {
                "GITHUB_JOB_LARGE"
            } else {
                UNAVAILABLE
            }
        })?;
    display(&data)
}

#[tauri::command]
pub(crate) async fn github_job_log(
    workspace: String,
    branch: String,
    head: String,
    project: Project,
    number: u32,
    job: Job,
) -> Result<Log, String> {
    if number == 0 || !positive(&job.run) || !positive(&job.id) {
        return Err(CHANGED.into());
    }
    // 外部のリンクは開かない。手元の追跡先、PR、検査番号、コミットを再照合する。
    let verify = || async {
        let activity = github_activity(
            workspace.clone(),
            branch.clone(),
            head.clone(),
            project.clone(),
            Section::Pulls,
        )
        .await?;
        verify_check(&activity, number, &head, &job)
    };
    tokio::time::timeout(std::time::Duration::from_secs(45), async {
        verify().await?;
        let log = retrieve(&project, &job, &head).await?;
        // 読み込み中に PR が更新されたり、検査がやり直されたりした場合は古いログを出さない。
        verify().await?;
        Ok(log)
    })
    .await
    .map_err(|_| "GITHUB_TIMEOUT")?
}

#[cfg(test)]
mod tests;
