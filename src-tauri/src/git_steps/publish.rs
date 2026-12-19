//! 公開先の照合と、本人が確認した1本の履歴の送信。タグ・強制送信・別の接続先は扱わない。
use super::*;
use crate::{
    git_out_env,
    github_activity::{actions, repository},
};
use std::collections::BTreeSet;

const DEST: &str = "GIT_DELIVERY_DESTINATION";
const READ: &str = "GIT_DELIVERY_READ";
const UNKNOWN: &str = "GIT_DELIVERY_UNCERTAIN";
const REVIEW: &str = "GIT_DELIVERY_REVIEW";
const LIMIT: usize = 40;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Target {
    source: Source,
    repository: String,
    transport: String,
    database: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Remote {
    base: String,
    base_head: String,
    head: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
enum Next {
    Push,
    Pull,
    Fetch,
    Diverged,
    Current,
    CreatePull,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Plan {
    target: Target,
    remote: Remote,
    next: Next,
    commits: Vec<String>,
    files: Vec<String>,
}

async fn destination(source: Source) -> Result<Target, String> {
    let place = location(&source).await?;
    let top = &place.top;
    // 外へ送る単位はリポジトリ全体。サブフォルダの範囲だけと誤認させない。
    if !place.prefix.is_empty() || source.head.is_none() || save::private(&source.branch) {
        return Err(DEST.into());
    }
    let fetch = git_out_env(top, &["remote", "get-url", "--all", "origin"], LOCAL)
        .await
        .map_err(|_| DEST)?;
    let push = git_out_env(
        top,
        &["remote", "get-url", "--push", "--all", "origin"],
        LOCAL,
    )
    .await
    .map_err(|_| DEST)?;
    let actual = git_out_env(top, &["config", "--get-all", "remote.origin.url"], LOCAL)
        .await
        .map_err(|_| DEST)?;
    if push != fetch
        || push != actual
        || !label(&push, 512)
        || push.contains(['#', '?'])
        || git_out_env(top, &["config", "--bool", "remote.origin.mirror"], LOCAL)
            .await
            .as_deref()
            == Ok("true")
    {
        return Err(DEST.into());
    }
    let repo = repository(&push).map_err(|_| DEST)?;
    if repo
        .split('/')
        .any(|s| s.starts_with('.') || s.ends_with('.'))
    {
        return Err(DEST.into());
    }
    let transport = if push.starts_with("https://") {
        "https"
    } else {
        "ssh"
    }
    .to_owned();
    if let Ok(up) = branch_switch::upstream(top, &source.branch).await {
        if up != source.branch {
            return Err(DEST.into());
        }
    }
    // 追跡先の解決前でも、設定で別名の上流が選ばれているなら自動で決めない。
    for (key, expected) in [
        ("remote", "origin".to_string()),
        ("merge", format!("refs/heads/{}", source.branch)),
        ("pushRemote", "origin".to_string()),
    ] {
        let key = format!("branch.{}.{key}", source.branch);
        if let Ok(value) = git_out_env(top, &["config", "--get-all", &key], LOCAL).await {
            if value != expected {
                return Err(DEST.into());
            }
        }
    }
    let raw = limited(
        top,
        &[
            "--no-optional-locks",
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=all",
        ],
    )
    .await
    .map_err(|_| BUSY)?;
    if !raw.is_empty() {
        return Err(MOVED.into());
    }
    Ok(Target {
        source,
        repository: repo,
        transport,
        database: place.database.to_str().ok_or(DEST)?.into(),
    })
}

fn remote_state(data: &[u8], branch: &str) -> Result<Remote, String> {
    let mut base = None;
    let mut base_head = None;
    let mut head = None;
    for line in std::str::from_utf8(data).map_err(|_| READ)?.lines() {
        let (value, name) = line.split_once('\t').ok_or(READ)?;
        if name == "HEAD" {
            if let Some(target) = value.strip_prefix("ref: refs/heads/") {
                if !label(target, 220)
                    || save::private(target)
                    || target.starts_with('-')
                    || base.replace(target.to_string()).is_some()
                {
                    return Err(READ.into());
                }
            } else if !oid(value) || base_head.replace(value.to_string()).is_some() {
                return Err(READ.into());
            }
        } else if name == format!("refs/heads/{branch}") {
            if !oid(value) || head.replace(value.to_string()).is_some() {
                return Err(READ.into());
            }
        }
    }
    let remote = Remote {
        base: base.ok_or(READ)?,
        base_head: base_head.ok_or(READ)?,
        head,
    };
    if remote.base == branch && remote.head.as_ref() != Some(&remote.base_head) {
        return Err(READ.into());
    }
    Ok(remote)
}

async fn remote(target: &Target) -> Result<Remote, String> {
    let top = Path::new(&target.source.workspace);
    let name = format!("refs/heads/{}", target.source.branch);
    let data = tokio::time::timeout(
        Duration::from_secs(35),
        limited(
            top,
            &["ls-remote", "--symref", "--", "origin", "HEAD", &name],
        ),
    )
    .await
    .map_err(|_| READ)?
    .map_err(|_| READ)?;
    remote_state(&data, &target.source.branch)
}

// 送信される各コミットで変更した名前を列挙する。最後のコミットで消えたファイルも含める。
async fn review(top: &Path, base: &str, head: &str) -> Result<(Vec<String>, Vec<String>), String> {
    let range = format!("{base}..{head}");
    let hashes = git_out_env(top, &["rev-list", "--max-count=41", &range], LOCAL)
        .await
        .map_err(|_| REVIEW)?;
    let commits = hashes.lines().map(str::to_owned).collect::<Vec<_>>();
    if commits.is_empty() || commits.len() > LIMIT || commits.iter().any(|x| !oid(x)) {
        return Err(REVIEW.into());
    }
    let raw = limited(
        top,
        &[
            "log",
            "--format=",
            "--name-only",
            "-z",
            "--full-history",
            "--root",
            "-m",
            "--no-renames",
            "--no-ext-diff",
            "--no-textconv",
            &range,
        ],
    )
    .await
    .map_err(|_| REVIEW)?;
    let mut files = BTreeSet::new();
    for file in std::str::from_utf8(&raw)
        .map_err(|_| REVIEW)?
        .split('\0')
        .filter(|s| !s.is_empty())
    {
        if !save::file_ok(file) {
            return Err(REVIEW.into());
        }
        files.insert(file.to_string());
        if files.len() > 100 {
            return Err(REVIEW.into());
        }
    }
    // Git管理済みでも、前の版で追加した鍵の疑いがある行を見逃さない。内容を画面やログに出さない。
    let raw = limited(
        top,
        &[
            "log",
            "--format=%B",
            "--no-color",
            "--root",
            "-m",
            "-p",
            "--unified=0",
            "--no-renames",
            "--no-ext-diff",
            "--no-textconv",
            &range,
        ],
    )
    .await
    .map_err(|_| REVIEW)?;
    if save::private(&String::from_utf8_lossy(&raw)) {
        return Err(REVIEW.into());
    }
    Ok((commits, files.into_iter().collect()))
}

async fn compare(target: Target, remote: Remote) -> Result<Plan, String> {
    let top = PathBuf::from(&target.source.workspace);
    let head = target.source.head.clone().ok_or(DEST)?;
    let mut plan = Plan {
        target,
        remote,
        next: Next::Current,
        commits: Vec::new(),
        files: Vec::new(),
    };
    if plan.remote.head.as_deref() == Some(&head) {
        if plan.target.source.branch != plan.remote.base && head != plan.remote.base_head {
            plan.next = Next::CreatePull;
        }
        return Ok(plan);
    }
    let new_branch = plan.remote.head.is_none();
    let from = plan.remote.head.as_ref().unwrap_or(&plan.remote.base_head);
    let comparison = format!("{from}...{head}");
    let Ok(counts) = git_out_env(
        &top,
        &["rev-list", "--left-right", "--count", &comparison],
        LOCAL,
    )
    .await
    else {
        if new_branch {
            return Err(REVIEW.into());
        }
        plan.next = Next::Fetch;
        return Ok(plan);
    };
    let (behind, ahead) = counts.split_once('\t').ok_or(READ)?;
    if !new_branch && behind != "0" {
        plan.next = if ahead == "0" {
            Next::Pull
        } else {
            Next::Diverged
        };
    } else if ahead != "0" {
        if new_branch {
            let ancestor = git_out_env(&top, &["merge-base", from, &head], LOCAL)
                .await
                .map_err(|_| REVIEW)?;
            if !oid(&ancestor) {
                return Err(REVIEW.into());
            }
        }
        let (commits, files) = review(&top, from, &head).await?;
        plan.next = Next::Push;
        plan.commits = commits;
        plan.files = files;
    }
    Ok(plan)
}

async fn plan_for(expected: &Target) -> Result<Plan, String> {
    if &destination(expected.source.clone()).await? != expected {
        return Err(MOVED.into());
    }
    let state = remote(expected).await?;
    let plan = compare(expected.clone(), state).await?;
    if &destination(expected.source.clone()).await? != expected {
        return Err(MOVED.into());
    }
    Ok(plan)
}

async fn push(top: &Path, head: &str, branch: &str) -> Result<(), String> {
    let spec = format!("{head}:refs/heads/{branch}");
    execute(
        top,
        &[
            "push",
            "--porcelain",
            "--no-follow-tags",
            "--recurse-submodules=no",
            "--",
            "origin",
            &spec,
        ],
        None,
        120,
        UNKNOWN,
    )
    .await
}

#[tauri::command]
pub(crate) async fn git_delivery_target(
    window: tauri::WebviewWindow,
    source: Source,
) -> Result<Target, String> {
    if window.label() != "main" {
        return Err(DEST.into());
    }
    destination(source).await
}

#[tauri::command]
pub(crate) async fn git_delivery_plan(
    window: tauri::WebviewWindow,
    target: Target,
) -> Result<Plan, String> {
    if window.label() != "main" {
        return Err(DEST.into());
    }
    plan_for(&target).await
}

#[tauri::command]
pub(crate) async fn git_delivery_push(
    window: tauri::WebviewWindow,
    plan: Plan,
    typed_branch: String,
    english: bool,
) -> Result<bool, String> {
    if !actions::AVAILABLE || window.label() != "main" {
        return Err("GITHUB_LOCAL_ONLY".into());
    }
    let _change = branch_switch::WRITE.try_lock().map_err(|_| BUSY)?;
    let _sending = actions::ACTIVE.try_lock().map_err(|_| BUSY)?;
    let source = &plan.target.source;
    if plan.next != Next::Push || plan_for(&plan.target).await? != plan {
        return Err(MOVED.into());
    }
    let tr = |ja, en| if english { en } else { ja };
    let main = source.branch == plan.remote.base;
    if main && typed_branch != source.branch {
        return Err(MOVED.into());
    }
    let caution = if main {
        tr(
            "既定ブランチを直接更新します。",
            "This updates the default branch directly.",
        )
    } else {
        ""
    };
    let warning=tr("履歴が他の人に見える場合があります。Gitのフックや自動処理が動き、費用が生じる場合があります。",
      "Others may see the history. Git hooks and workflows may run and incur charges.");
    let head = source.head.as_deref().ok_or(DEST)?;
    let from = plan
        .remote
        .head
        .as_deref()
        .unwrap_or(tr("新しいブランチ", "New branch"));
    let message=format!("{caution}\n{warning}\n\n{}\nhttps://github.com/{}\n{}\n{from} → {head}\n{} commits · {} files",
        source.workspace,plan.target.repository,source.branch,plan.commits.len(),plan.files.len());
    let start = std::time::Instant::now();
    if !confirm(
        &window,
        tr("GitHub に送信しますか？", "Push to GitHub?"),
        tr("送信する", "Push"),
        tr("キャンセル", "Cancel"),
        message,
    )
    .await?
    {
        return Ok(false);
    }
    if start.elapsed() > Duration::from_secs(90) || plan_for(&plan.target).await? != plan {
        return Err(MOVED.into());
    }
    push(Path::new(&source.workspace), head, &source.branch).await?;
    if destination(source.clone()).await.map_err(|_| UNKNOWN)? != plan.target
        || remote(&plan.target)
            .await
            .map_err(|_| UNKNOWN)?
            .head
            .as_deref()
            != Some(head)
    {
        return Err(UNKNOWN.into());
    }
    Ok(true)
}

#[cfg(test)]
mod tests;
