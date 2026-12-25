//! 「変更」のブランチ操作。確認用の読み取り、追跡先の取得、作業ファイルの変更を分ける。
use super::worktree_handoff::{destinations, limited, unfinished};
use super::{git_out_env, git_path, safe_rel_path};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Stdio;

pub(super) mod default_branch;
pub(super) mod places;

const LOCAL: &[(&str, &str)] = &[
    ("GIT_NO_LAZY_FETCH", "1"),
    ("GIT_OPTIONAL_LOCKS", "0"),
    ("GIT_LFS_SKIP_SMUDGE", "1"),
    ("GIT_NO_REPLACE_OBJECTS", "1"),
    ("GIT_TERMINAL_PROMPT", "0"),
    ("GCM_INTERACTIVE", "Never"),
    ("LC_ALL", "C"),
];

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Plan {
    workspace: String,
    root: String,
    branch: String,
    head: String,
    target: String,
    commit: String,
    update: bool,
    files: Vec<String>,
    added: Vec<String>,
    removed: Vec<String>,
    can_apply: bool,
    reason: String,
}

fn real(path: &Path) -> Result<PathBuf, String> {
    path.canonicalize().map_err(|_| "BRANCH_LOCATION".into())
}

async fn read(ws: &Path, args: &[&str]) -> Result<String, String> {
    git_out_env(ws, args, LOCAL)
        .await
        .map_err(|_| "BRANCH_GIT".into())
}

pub(super) async fn position(top: &Path) -> Result<(String, String), String> {
    let branch = read(top, &["branch", "--show-current"]).await?;
    if branch.is_empty() {
        return Err("BRANCH_DETACHED".into());
    }
    let head = read(top, &["rev-parse", "--verify", "HEAD^{commit}"])
        .await
        .map_err(|_| "BRANCH_EMPTY")?;
    Ok((branch, head))
}

// 既定の origin のみに限定し、Git が解決した参照と設定上のブランチ名が一致するときだけ使う。
pub(super) async fn upstream(top: &Path, branch: &str) -> Result<String, String> {
    let reference = format!("refs/heads/{branch}");
    let raw = read(
        top,
        &[
            "for-each-ref",
            "--format=%(upstream)%09%(upstream:remotename)%09%(upstream:remoteref)",
            &reference,
        ],
    )
    .await?;
    let mut fields = raw.split('\t');
    let tracking = fields.next().ok_or("BRANCH_UPSTREAM")?;
    let remote = fields.next().ok_or("BRANCH_UPSTREAM")?;
    let name = fields
        .next()
        .and_then(|s| s.strip_prefix("refs/heads/"))
        .ok_or("BRANCH_UPSTREAM")?;
    if name.is_empty()
        || name == "HEAD"
        || remote != "origin"
        || fields.next().is_some()
        || tracking != format!("refs/remotes/origin/{name}")
        || name.chars().any(char::is_control)
    {
        return Err("BRANCH_UPSTREAM".into());
    }
    Ok(name.to_owned())
}

async fn resolve(top: &Path, name: &str, update: bool) -> Result<String, String> {
    if name.is_empty()
        || name.starts_with('-')
        || name == "HEAD"
        || name == "@"
        || name.chars().any(char::is_control)
    {
        return Err("BRANCH_TARGET".into());
    }
    let space = if update { "remotes" } else { "heads" };
    let reference = format!("refs/{space}/{name}");
    // 完全な名前で引き、同名のタグや省略形を手元のブランチと取り違えない。
    read(top, &["check-ref-format", &reference])
        .await
        .map_err(|_| "BRANCH_TARGET")?;
    let value = read(
        top,
        &[
            "for-each-ref",
            "--format=%(refname)%09%(objectname)%09%(objecttype)%09%(symref)",
            &reference,
        ],
    )
    .await?;
    let fields: Vec<_> = value.split('\t').collect();
    if fields.len() != 3
        || fields[0] != reference
        || fields[2] != "commit"
        || !super::is_hex_oid(fields[1])
    {
        return Err("BRANCH_TARGET".into());
    }
    Ok(fields[1].into())
}

fn changes(data: &[u8], plan: &mut Plan) -> Result<(), String> {
    let text = std::str::from_utf8(data).map_err(|_| "BRANCH_FORMAT")?;
    let mut parts = text.split_terminator('\0');
    while let Some(meta) = parts.next() {
        let file = parts.next().ok_or("BRANCH_FORMAT")?;
        if !safe_rel_path(file)
            || file.contains('\\')
            || file.chars().any(char::is_control)
            || file
                .split('/')
                .any(|part| part.eq_ignore_ascii_case(".git"))
        {
            return Err("BRANCH_FORMAT".into());
        }
        let fields: Vec<_> = meta.split_whitespace().collect();
        match fields.as_slice() {
            [":000000", "100644" | "100755", _, _, "A"] => plan.added.push(file.into()),
            [":100644" | ":100755", "000000", _, _, "D"] => plan.removed.push(file.into()),
            [":100644" | ":100755", "100644" | "100755", _, _, "M"] => (),
            _ => return Err("BRANCH_FORMAT".into()),
        }
        plan.files.push(file.into());
        if plan.files.len() > 500 {
            return Err("BRANCH_SIZE".into());
        }
    }
    Ok(())
}

async fn clean(top: &Path) -> Result<bool, String> {
    let status = limited(
        top,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=normal",
            "--ignore-submodules=none",
        ],
    )
    .await?;
    Ok(status.is_empty())
}

async fn reason(top: &Path, prefix: &str, plan: &Plan) -> Result<&'static str, String> {
    if !plan.update && plan.target == plan.branch {
        return Ok("current");
    }
    if plan.update {
        if plan.head == plan.commit {
            return Ok("current");
        }
        let base = read(top, &["merge-base", &plan.head, &plan.commit])
            .await
            .map_err(|_| "BRANCH_BASE")?;
        if base == plan.commit {
            return Ok("ahead");
        }
        if base != plan.head {
            return Ok("diverged");
        }
        // 個別のマージ設定でステージだけを変更する等、早送り以外の動作を避ける。
        let key = format!("branch.{}.mergeOptions", plan.branch);
        if git_out_env(top, &["config", "--get", &key], LOCAL)
            .await
            .is_ok()
        {
            return Ok("custom");
        }
    }
    let occupied = limited(top, &["worktree", "list", "--porcelain", "-z"]).await?;
    let name = if plan.update {
        &plan.branch
    } else {
        &plan.target
    };
    let item = format!("branch refs/heads/{name}");
    let count = occupied
        .split(|&v| v == 0)
        .filter(|part| *part == item.as_bytes())
        .count();
    if count != usize::from(plan.update) {
        return Ok("occupied");
    }
    if unfinished(top).await? || unfinished_operation(top).await? {
        return Ok("unfinished");
    }
    if !clean(top).await? {
        return Ok("dirty");
    }
    // 部分的に展開中は、移動先に同名のディレクトリがあっても実際には消えることがある。
    if read(
        top,
        &[
            "config",
            "--type=bool",
            "--default=false",
            "--get",
            "core.sparseCheckout",
        ],
    )
    .await?
        != "false"
    {
        return Ok("hidden");
    }
    if !prefix.is_empty() {
        let sub = format!("{}:{}", plan.commit, prefix.trim_end_matches('/'));
        if read(top, &["cat-file", "-t", &sub]).await.as_deref() != Ok("tree") {
            return Ok("missing");
        }
    }
    if !destinations(top, &plan.files, &plan.added) {
        return Ok("collision");
    }
    // 念のため、通常の status には現れない、変更検出を省く設定も確認する。
    for chunk in plan.files.chunks(32) {
        let mut args = vec!["--literal-pathspecs", "ls-files", "-v", "-z", "--"];
        args.extend(chunk.iter().map(String::as_str));
        if limited(top, &args)
            .await?
            .split(|&b| b == 0)
            .any(|entry| !entry.is_empty() && !entry.starts_with(b"H "))
        {
            return Ok("hidden");
        }
    }
    Ok("")
}

async fn unfinished_operation(top: &Path) -> Result<bool, String> {
    let git = PathBuf::from(
        git_path(top, "--absolute-git-dir")
            .await
            .map_err(|_| "BRANCH_GIT")?,
    );
    for name in ["BISECT_START", "index.lock", "HEAD.lock"] {
        if git.join(name).try_exists().map_err(|_| "BRANCH_GIT")? {
            return Ok(true);
        }
    }
    Ok(false)
}

async fn inspect(ws: &Path, target: Option<&str>) -> Result<Plan, String> {
    let root = git_path(ws, "--show-toplevel")
        .await
        .map_err(|_| "BRANCH_LOCATION")?;
    let top = Path::new(&root);
    let prefix = git_path(ws, "--show-prefix")
        .await
        .map_err(|_| "BRANCH_LOCATION")?;
    if !top.is_absolute()
        || !ws.is_absolute()
        || real(&top.join(&prefix))? != real(ws)?
        || !real(ws)?.starts_with(real(top)?)
    {
        return Err("BRANCH_LOCATION".into());
    }
    let (branch, head) = position(top).await?;
    let update = target.is_none();
    let target = match target {
        Some(name) => name.to_owned(),
        None => format!("origin/{}", upstream(top, &branch).await?),
    };
    let commit = resolve(top, &target, update).await?;
    let mut plan = Plan {
        workspace: ws.to_str().ok_or("BRANCH_LOCATION")?.into(),
        root: root.clone(),
        branch,
        head,
        target,
        commit,
        update,
        files: vec![],
        added: vec![],
        removed: vec![],
        can_apply: false,
        reason: String::new(),
    };
    let raw = limited(
        top,
        &[
            "diff",
            "--raw",
            "-z",
            "--no-renames",
            "--no-ext-diff",
            "--no-textconv",
            "--no-relative",
            "--ignore-submodules=none",
            &plan.head,
            &plan.commit,
            "--",
        ],
    )
    .await?;
    changes(&raw, &mut plan)?;
    plan.reason = reason(top, &prefix, &plan).await?.into();
    plan.can_apply = plan.reason.is_empty();
    if position(top).await? != (plan.branch.clone(), plan.head.clone()) {
        return Err("BRANCH_CHANGED".into());
    }
    Ok(plan)
}

pub(super) async fn exclusive(top: &Path, others: &[String]) -> Result<(), String> {
    let top = real(top)?;
    crate::project_action::check_switch(&top).await?;
    for raw in others {
        let path = Path::new(raw);
        if !path.try_exists().map_err(|_| "BRANCH_LOCATION")? {
            continue;
        }
        let other = real(path)?;
        if other.starts_with(&top) || top.starts_with(&other) {
            return Err("BRANCH_SHARED".into());
        }
    }
    Ok(())
}

async fn apply(ws: &Path, expected: &Plan, others: &[String]) -> Result<(), String> {
    let target = if expected.update {
        None
    } else {
        Some(expected.target.as_str())
    };
    let plan = inspect(ws, target).await?;
    if !plan.can_apply || plan != *expected {
        return Err("BRANCH_CHANGED".into());
    }
    let top = Path::new(&plan.root);
    let original = real(ws)?;
    exclusive(top, others).await?;
    if !clean(top).await?
        || !destinations(top, &plan.files, &plan.added)
        || resolve(top, &plan.target, plan.update).await? != plan.commit
        || position(top).await? != (plan.branch.clone(), plan.head.clone())
    {
        return Err("BRANCH_CHANGED".into());
    }
    // 勝手な退避、上書き、サブモジュールの更新、マージコミットの作成を避ける。
    let mut args = vec![
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "submodule.recurse=false",
        "-c",
        "merge.autoStash=false",
    ];
    if plan.update {
        args.extend([
            "merge",
            "--ff-only",
            "--no-autostash",
            "--no-overwrite-ignore",
            "--no-edit",
            &plan.commit,
        ]);
    } else {
        args.extend([
            "switch",
            "--no-guess",
            "--no-recurse-submodules",
            "--no-overwrite-ignore",
            "--",
            &plan.target,
        ]);
    }
    read(top, &args).await.map_err(|_| "BRANCH_APPLY")?;
    let after = if plan.update {
        &plan.branch
    } else {
        &plan.target
    };
    if !ws.is_dir()
        || real(ws).ok().as_ref() != Some(&original)
        || position(top).await? != (after.clone(), plan.commit)
        || !clean(top).await?
    {
        return Err("BRANCH_CHECK".into());
    }
    Ok(())
}

// 実際に通信するのは「取得」を押したときだけ。別の追跡先やタグを更新せず、作業場所にも触れない。
async fn fetch(ws: &Path, branch: &str, head: &str, expected: &str) -> Result<String, String> {
    if position(ws).await? != (branch.to_owned(), head.to_owned()) {
        return Err("BRANCH_CHANGED".into());
    }
    let name = upstream(ws, branch).await?;
    if format!("origin/{name}") != expected {
        return Err("BRANCH_CHANGED".into());
    }
    download(ws, &name).await?;
    if position(ws).await? != (branch.to_owned(), head.to_owned())
        || upstream(ws, branch).await? != name
    {
        return Err("BRANCH_CHANGED".into());
    }
    Ok(format!("origin/{name}"))
}

async fn download(ws: &Path, name: &str) -> Result<(), String> {
    download_from(ws, "origin", name).await
}

// 取得先は照合済みの接続名に限る。手元のブランチやタグには書かない。
pub(super) async fn download_from(ws: &Path, remote: &str, name: &str) -> Result<(), String> {
    let dest = format!("refs/remotes/{remote}/{name}");
    read(ws, &["check-ref-format", &dest])
        .await
        .map_err(|_| "BRANCH_UPSTREAM")?;
    // 名前が合っていても、別のブランチを指す参照には書き込まない。参照切れも検出する。
    let output = super::build_silent_command("git")
        .current_dir(ws)
        .args(["symbolic-ref", "-q", "--no-recurse", &dest])
        .stdin(std::process::Stdio::null())
        .output()
        .await
        .map_err(|_| "BRANCH_GIT")?;
    if output.status.code() != Some(1) {
        return Err("BRANCH_UPSTREAM".into());
    }
    let spec = format!("refs/heads/{name}:{dest}");
    let args = [
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "fetch.prune=false",
        "-c",
        "fetch.pruneTags=false",
        "fetch",
        "--no-tags",
        "--no-prune",
        "--no-recurse-submodules",
        "--no-write-fetch-head",
        "--no-auto-maintenance",
        "--refmap=",
        "--",
        remote,
        &spec,
    ];
    // 通信が途切れても他の作業場所の変更をいつまでも待たせない。接続先を含むログは画面に渡さない。
    let mut cmd = super::build_silent_command("git");
    cmd.current_dir(ws)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    for (k, v) in LOCAL {
        cmd.env(k, v);
    }
    let status = tokio::time::timeout(std::time::Duration::from_secs(60), cmd.status())
        .await
        .map_err(|_| "BRANCH_FETCH")?
        .map_err(|_| "BRANCH_FETCH")?;
    if !status.success() {
        return Err("BRANCH_FETCH".into());
    }
    Ok(())
}

pub(super) static WRITE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[tauri::command]
pub(super) async fn branch_preview(
    workspace: String,
    target: Option<String>,
) -> Result<Plan, String> {
    inspect(Path::new(&workspace), target.as_deref()).await
}

#[tauri::command]
pub(super) async fn branch_apply(
    workspace: String,
    expected: Plan,
    other_workspaces: Vec<String>,
) -> Result<(), String> {
    let _guard = WRITE.try_lock().map_err(|_| "BRANCH_SHARED")?;
    apply(Path::new(&workspace), &expected, &other_workspaces).await
}

#[tauri::command]
pub(super) async fn branch_fetch(
    workspace: String,
    branch: String,
    head: String,
    expected: String,
) -> Result<String, String> {
    let _guard = WRITE.try_lock().map_err(|_| "BRANCH_SHARED")?;
    fetch(Path::new(&workspace), &branch, &head, &expected).await
}

#[tauri::command]
pub(super) async fn branch_upstream(
    workspace: String,
    branch: String,
    head: String,
) -> Result<String, String> {
    let ws = Path::new(&workspace);
    if position(ws).await? != (branch.clone(), head) {
        return Err("BRANCH_CHANGED".into());
    }
    Ok(format!("origin/{}", upstream(ws, &branch).await?))
}

#[tauri::command]
pub(super) async fn branch_current(workspace: String) -> Result<String, String> {
    let (branch, _) = position(Path::new(&workspace)).await?;
    Ok(branch)
}

#[tauri::command]
pub(super) async fn branch_check(
    workspace: String,
    expected: Plan,
    other_workspaces: Vec<String>,
) -> Result<(), String> {
    let ws = Path::new(&workspace);
    let target = if expected.update {
        None
    } else {
        Some(expected.target.as_str())
    };
    let plan = inspect(ws, target).await?;
    if !plan.can_apply || plan != expected {
        return Err("BRANCH_CHANGED".into());
    }
    exclusive(Path::new(&plan.root), &other_workspaces).await
}

#[cfg(test)]
mod tests;
