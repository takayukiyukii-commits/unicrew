//! 選んだ分だけを専用の仮インデックスに組み立て、通常の git commit で記録する。
use super::*;
use crate::{device_changes, git_out_env, project_search, side_review, status_paths};
use sha2::{Digest, Sha256};

const STAGING: &str = "GIT_SELECTION_STAGED";
const SECRET: &str = "GIT_SELECTION_PRIVATE";
const MAX: usize = 12;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Choice {
    file: String,
    staged: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    source: Source,
    items: Vec<Choice>,
    title: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Plan {
    request: Request,
    fingerprint: String,
    author: String,
    committer: String,
}

#[derive(Clone, Debug, PartialEq)]
struct Entry {
    mode: String,
    oid: String,
}

#[derive(Debug, PartialEq)]
struct Ready {
    plan: Plan,
    location: Location,
    versions: Vec<Option<Entry>>,
}

async fn identity(top: &Path, key: &str) -> Result<String, String> {
    let text = git_out_env(top, &["var", key], LOCAL)
        .await
        .map_err(|_| "GIT_SELECTION_AUTHOR")?;
    let id = text
        .rsplitn(3, ' ')
        .nth(2)
        .filter(|s| label(s, 240))
        .ok_or("GIT_SELECTION_AUTHOR")?;
    Ok(id.to_owned())
}

pub(super) fn private(text: &str) -> bool {
    if text.contains("AIza")
        || text.match_indices("AQ.").any(|(at, _)| {
            !text[..at].ends_with(|c: char| c.is_ascii_alphanumeric())
                && text[at + 3..]
                    .bytes()
                    .take_while(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
                    .take(12)
                    .count()
                    == 12
        })
    {
        return true;
    }
    let lower = text.to_ascii_lowercase();
    [
        "-----begin private key",
        "-----begin rsa private",
        "-----begin openssh private",
        "github_pat_",
        "authorization: bearer ",
        "authorization: basic ",
        "password=",
        "access_token=",
        "api_key=",
        "client_secret=",
        "xoxb-",
        "sk-proj-",
        "ghp_",
        "gho_",
        "ghs_",
    ]
    .iter()
    .any(|part| lower.contains(part))
        || text.split_whitespace().any(|word| {
            word.split_once("://").is_some_and(|(_, tail)| {
                tail.split('/')
                    .next()
                    .is_some_and(|host| host.contains('@'))
            })
        })
}

pub(super) fn file_ok(file: &str) -> bool {
    label(file, 400)
        && side_review::relative(file)
        && project_search::include(file)
        && device_changes::allowed_path(file)
        && !private(file)
}

// HEAD とインデックスの両方で通常ファイルだけを扱う。削除は None として区別する。
async fn entry(top: &Path, file: &str) -> Result<Option<Entry>, String> {
    let data = limited(
        top,
        &[
            "--literal-pathspecs",
            "ls-files",
            "--stage",
            "-z",
            "--",
            file,
        ],
    )
    .await
    .map_err(|_| INVALID)?;
    if data.is_empty() {
        return Ok(None);
    }
    let (info, path) = std::str::from_utf8(&data)
        .ok()
        .and_then(|s| s.strip_suffix('\0'))
        .and_then(|s| s.split_once('\t'))
        .ok_or(INVALID)?;
    let fields: Vec<_> = info.split(' ').collect();
    if path != file
        || fields.len() != 3
        || !matches!(fields[0], "100644" | "100755")
        || !oid(fields[1])
        || fields[2] != "0"
    {
        return Err(INVALID.into());
    }
    Ok(Some(Entry {
        mode: fields[0].into(),
        oid: fields[1].into(),
    }))
}

async fn staged_version(top: &Path, file: &str) -> Result<Option<Entry>, String> {
    let version = entry(top, file).await?;
    if let Some(item) = &version {
        let bytes = limited(top, &["cat-file", "blob", &item.oid])
            .await
            .map_err(|_| INVALID)?;
        if private(&String::from_utf8_lossy(&bytes)) {
            return Err(SECRET.into());
        }
    }
    Ok(version)
}

async fn working_version(
    top: &Path,
    file: &str,
    old: Option<Entry>,
) -> Result<Option<Entry>, String> {
    let bytes = side_review::working_bytes(top, file, 2 * 1024 * 1024)
        .await
        .map_err(|_| INVALID)?;
    let Some(bytes) = bytes else {
        return Ok(None);
    };
    if private(&String::from_utf8_lossy(&bytes)) {
        return Err(SECRET.into());
    }
    // 有効なフィルター・改行変換を含め、Git が実際に保存する版と比較する。ここでは書き込まない。
    let hash = git_out_env(top, &["hash-object", "--", file], LOCAL)
        .await
        .map_err(|_| INVALID)?;
    if !oid(&hash) {
        return Err(INVALID.into());
    }
    let mode = old.map_or_else(|| "100644".to_owned(), |old| old.mode);
    #[cfg(unix)]
    let mode = {
        use std::os::unix::fs::PermissionsExt;
        if git_out_env(top, &["config", "--bool", "core.filemode"], LOCAL)
            .await
            .as_deref()
            == Ok("true")
        {
            if std::fs::metadata(top.join(file))
                .map_err(|_| MOVED)?
                .permissions()
                .mode()
                & 0o111
                != 0
            {
                "100755"
            } else {
                "100644"
            }
            .into()
        } else {
            mode
        }
    };
    Ok(Some(Entry { mode, oid: hash }))
}

async fn inspect(request: Request) -> Result<Ready, String> {
    if request.items.is_empty()
        || request.items.len() > MAX
        || !label(&request.title, 450)
        || private(&request.title)
    {
        return Err(INVALID.into());
    }
    let location = location(&request.source).await?;
    let top = &location.top;
    let mut seen = std::collections::HashSet::new();
    let mut versions = Vec::new();
    let mut fingerprint = Sha256::new();
    fingerprint.update(serde_json::to_vec(&(&request, &location)).map_err(|_| INVALID)?);
    for item in &request.items {
        let path = &item.file;
        if !seen.insert(path.to_lowercase())
            || !file_ok(path)
            || !path.starts_with(&location.prefix)
        {
            return Err(INVALID.into());
        }
        let raw = limited(
            top,
            &[
                "--literal-pathspecs",
                "--no-optional-locks",
                "status",
                "--porcelain=v1",
                "-z",
                "--no-renames",
                "--untracked-files=all",
                "--",
                path,
            ],
        )
        .await
        .map_err(|_| INVALID)?;
        let status = status_paths(&raw)?;
        if status.paths.len() != 1
            || status.paths[0].file != *path
            || status.paths[0].conflict
            || item.staged != status.paths[0].staged
        {
            return Err(MOVED.into());
        }
        let current = entry(top, path).await?;
        let selected = if item.staged {
            staged_version(top, path).await?
        } else {
            working_version(top, path, current.clone()).await?
        };
        if !item.staged && selected == current {
            return Err(MOVED.into());
        }
        for value in [&current, &selected] {
            if let Some(e) = value {
                fingerprint.update(&e.mode);
                fingerprint.update(&e.oid);
            }
            fingerprint.update([0]);
        }
        versions.push(selected);
    }
    let author = identity(top, "GIT_AUTHOR_IDENT").await?;
    let committer = identity(top, "GIT_COMMITTER_IDENT").await?;
    let plan = Plan {
        request,
        fingerprint: format!("{:x}", fingerprint.finalize()),
        author,
        committer,
    };
    Ok(Ready {
        plan,
        location,
        versions,
    })
}

async fn read_index(top: &Path, args: &[&str], path: &Path) -> Result<String, String> {
    let mut env = LOCAL.to_vec();
    env.push(("GIT_INDEX_FILE", path.to_str().ok_or(INVALID)?));
    git_out_env(top, args, &env)
        .await
        .map_err(|_| STAGING.into())
}

async fn commit(before: &Ready) -> Result<String, String> {
    if &inspect(before.plan.request.clone()).await? != before {
        return Err(MOVED.into());
    }
    let plan = &before.plan;
    let request = &plan.request;
    let top = &before.location.top;
    let temp = tempfile::tempdir().map_err(|_| INVALID)?;
    let index = temp.path().join("selection");
    let seed = request.source.head.as_deref().unwrap_or("--empty");
    read_index(top, &["read-tree", seed], &index).await?;
    let mut stage = vec!["add", "--"];
    for choice in &request.items {
        if !choice.staged {
            stage.push(&choice.file);
        }
    }
    // 保存する直前まで本物のインデックスは動かさない。すでに選ばれていたファイルに add しない。
    if stage.len() > 2 {
        execute(top, &stage, None, 45, STAGING).await?;
    }
    for (item, expected) in request.items.iter().zip(&before.versions) {
        if &staged_version(top, &item.file).await.map_err(|_| STAGING)? != expected {
            return Err(STAGING.into());
        }
        match expected {
            Some(part) => {
                let info = format!("{},{},{}", part.mode, part.oid, item.file);
                read_index(
                    top,
                    &["update-index", "--add", "--cacheinfo", &info],
                    &index,
                )
                .await?;
            }
            None => {
                // 削除を表す操作。対象はこの処理専用の仮インデックス。作業ファイルには触れない。
                read_index(
                    top,
                    &["update-index", "--force-remove", "--", &item.file],
                    &index,
                )
                .await?;
            }
        }
    }
    let tree = read_index(top, &["write-tree"], &index).await?;
    if !oid(&tree)
        || location(&request.source).await.map_err(|_| STAGING)? != before.location
        || identity(top, "GIT_AUTHOR_IDENT")
            .await
            .map_err(|_| STAGING)?
            != plan.author
        || identity(top, "GIT_COMMITTER_IDENT")
            .await
            .map_err(|_| STAGING)?
            != plan.committer
    {
        return Err(STAGING.into());
    }
    // 既存のフックと署名の設定を尊重する。失敗しても勝手に再試行したり元の変更を戻したりしない。
    execute(
        top,
        &[
            "commit",
            "--quiet",
            "--cleanup=verbatim",
            "-m",
            &request.title,
        ],
        Some(&index),
        120,
        UNCERTAIN,
    )
    .await?;
    let position = branch_history::position(top).await.map_err(|_| UNCERTAIN)?;
    let head = position.head.ok_or(UNCERTAIN)?;
    let actual = git_out_env(top, &["show", "-s", "--format=%T%n%P", &head], LOCAL)
        .await
        .map_err(|_| UNCERTAIN)?;
    let expected = if let Some(base) = &request.source.head {
        format!("{tree}\n{base}")
    } else {
        tree
    };
    if position.branch != request.source.branch || actual != expected {
        return Err(UNCERTAIN.into());
    }
    Ok(head)
}

#[tauri::command]
pub(crate) async fn git_save_plan(
    window: tauri::WebviewWindow,
    request: Request,
) -> Result<Plan, String> {
    if window.label() != "main" {
        return Err(INVALID.into());
    }
    tokio::time::timeout(Duration::from_secs(45), inspect(request))
        .await
        .map_err(|_| BUSY)?
        .map(|r| r.plan)
}

#[tauri::command]
pub(crate) async fn git_save_selection(
    window: tauri::WebviewWindow,
    plan: Plan,
    english: bool,
) -> Result<Option<String>, String> {
    if window.label() != "main" {
        return Err(INVALID.into());
    }
    let _lock = branch_switch::WRITE.try_lock().map_err(|_| BUSY)?;
    let before = inspect(plan.request.clone()).await?;
    if before.plan != plan {
        return Err(MOVED.into());
    }
    let tr = |ja, en| if english { en } else { ja };
    let files = plan
        .request
        .items
        .iter()
        .map(|v| {
            format!(
                "{}  {}",
                if v.staged {
                    tr("ステージ", "Staged")
                } else {
                    tr("手元の編集", "Working copy")
                },
                v.file
            )
        })
        .collect::<Vec<_>>()
        .join("\n");
    let source = &plan.request.source;
    let warning=tr("選択した版だけをコミットします。手元の編集は先にステージします。Git のフックや署名が動く場合があります。失敗時はステージした分が残ることがあります。",
        "Commit only the selected versions. Working changes are staged first. Git hooks and signing may run. Staged files may remain if the commit fails.");
    let message = format!(
        "{warning}\n\n{}\n{}  {}\n{}\n{}\n\n{}\n\n{files}",
        source.workspace,
        source.branch,
        source.head.as_deref().unwrap_or(""),
        plan.author,
        plan.committer,
        plan.request.title
    );
    let expires = std::time::Instant::now();
    if !confirm(
        &window,
        tr(
            "この変更を手元に保存しますか？",
            "Save these changes locally?",
        ),
        tr("コミットする", "Commit"),
        tr("キャンセル", "Cancel"),
        message,
    )
    .await?
    {
        return Ok(None);
    }
    if expires.elapsed() > Duration::from_secs(90) {
        return Err(MOVED.into());
    }
    commit(&before).await.map(Some)
}

#[cfg(test)]
mod tests;
