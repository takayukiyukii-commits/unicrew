//! 端末間で確認した差分だけを、新規の作業場所へ渡す。元の場所の index と履歴には触れない。
use super::{
    branch_switch, git_out_env, git_path, git_stdin_env, owned_link, prepare_in, snapshot_tree_in,
    worktree_handoff::{destinations, limited, parse_for_tree, unfinished},
    worktrees_root, WorktreeInfo,
};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::{Manager, State, WebviewWindow};

const REPO: &str = "TRANSFER_REPOSITORY";
const CHANGED: &str = "TRANSFER_CHANGED";
const OMIT: &str = "TRANSFER_UNSUPPORTED";
const BAD: &str = "TRANSFER_FORMAT";
const MAX: usize = 160 * 1024;
const LOCAL: &[(&str, &str)] = &[
    ("GIT_NO_LAZY_FETCH", "1"),
    ("GIT_OPTIONAL_LOCKS", "0"),
    ("GIT_NO_REPLACE_OBJECTS", "1"),
    ("GIT_TERMINAL_PROMPT", "0"),
    ("GIT_LFS_SKIP_SMUDGE", "1"),
];

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Package {
    repository: String,
    base: String,
    patch: String,
}
#[derive(Serialize, Deserialize, Debug, Default, PartialEq)]
#[serde(deny_unknown_fields)]
struct Layers {
    staged: String,
    combined: String,
}
#[derive(Debug, Default)]
struct Delta {
    files: Vec<String>,
    added: Vec<String>,
    text: String,
}
#[derive(Serialize)]
pub(crate) struct Receipt {
    tree: WorktreeInfo,
    applied: bool,
}
struct Place {
    top: PathBuf,
    prefix: String,
    repository: String,
    base: String,
}

fn identity(remote: &str) -> Result<String, String> {
    let remote = remote.trim_end_matches('/');
    let raw = if let Some(host) = remote.strip_prefix("git@") {
        let (address, repo) = host.split_once(':').ok_or(REPO)?;
        format!("{address}/{repo}")
    } else {
        remote
            .strip_prefix("https://")
            .or_else(|| remote.strip_prefix("ssh://git@"))
            .ok_or(REPO)?
            .to_owned()
    };
    let (domain, path) = raw.split_once('/').ok_or(REPO)?;
    let slug = path.strip_suffix(".git").unwrap_or(path);
    if domain.is_empty()
        || !domain.contains('.')
        || !slug.contains('/')
        || !domain
            .split('.')
            .all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-'))
        || !slug.split('/').all(|p| {
            !p.is_empty()
                && !matches!(p, "." | "..")
                && p.bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        })
    {
        return Err(REPO.into());
    }
    Ok(format!("{}/{}", domain.to_ascii_lowercase(), slug))
}

async fn place(ws: &Path) -> Result<Place, String> {
    if !ws.is_absolute() || !ws.is_dir() {
        return Err(REPO.into());
    }
    let prefix = git_path(ws, "--show-prefix").await.map_err(|_| REPO)?;
    let top = PathBuf::from(git_path(ws, "--show-toplevel").await.map_err(|_| REPO)?);
    if !top.is_absolute()
        || prefix.chars().any(char::is_control)
        || prefix.contains(['#', '\\'])
        || top.join(&prefix).canonicalize().map_err(|_| REPO)?
            != ws.canonicalize().map_err(|_| REPO)?
        || unfinished(&top).await?
    {
        return Err(REPO.into());
    }
    let origin = git_out_env(ws, &["remote", "get-url", "origin"], LOCAL)
        .await
        .map_err(|_| REPO)?;
    let repository = format!("{}#{}", identity(&origin)?, prefix);
    let base = git_out_env(ws, &["rev-parse", "--verify", "HEAD^{commit}"], LOCAL)
        .await
        .map_err(|_| REPO)?;
    if repository.len() > 512 || !matches!(base.len(), 40 | 64) || !super::is_hex_oid(&base) {
        return Err(REPO.into());
    }
    Ok(Place {
        top,
        prefix,
        repository,
        base,
    })
}

pub(super) fn allowed_path(file: &str) -> bool {
    if file.len() > 512 {
        return false;
    }
    file.split('/').all(|p| {
        let part = p.to_ascii_lowercase();
        !p.is_empty()
            && !p.ends_with([' ', '.'])
            && !p.contains(['\\', ':'])
            && !part.starts_with(".env")
            && !part.starts_with(".git")
            && !matches!(
                part.as_str(),
                ".ssh"
                    | ".aws"
                    | ".npmrc"
                    | ".netrc"
                    | ".config"
                    | ".claude"
                    | ".codex"
                    | ".vscode"
                    | ".idea"
                    | "secrets"
                    | "credentials"
                    | "secrets.json"
                    | "credentials.json"
                    | "id_ed25519"
                    | "id_rsa"
            )
            && ![
                ".pem", ".key", ".kdbx", ".pfx", ".p12", ".cer", ".exe", ".dll", ".lnk",
            ]
            .iter()
            .any(|x| part.ends_with(x))
    })
}

async fn diff(place: &Place, tree: Option<&str>) -> Result<Delta, String> {
    let mut args = vec![
        "-c",
        "core.quotePath=false",
        "-c",
        "diff.algorithm=myers",
        "diff",
        "--raw",
        "-z",
        "--patch",
        "--full-index",
        "--binary",
        "--no-renames",
        "--no-color",
        "--no-relative",
        "--no-ext-diff",
        "--no-textconv",
        "--src-prefix=a/",
        "--dst-prefix=b/",
        "--unified=3",
        "--ignore-submodules=none",
    ];
    if tree.is_none() {
        args.push("--cached")
    }
    args.push(&place.base);
    if let Some(tree) = tree {
        args.push(tree)
    }
    args.push("--");
    let only = format!(":(literal){}", place.prefix.trim_end_matches('/'));
    if !place.prefix.is_empty() {
        args.push(&only);
    }
    let data = limited(&place.top, &args).await?;
    let (files, added, text, regular) = parse_for_tree(&data, &place.prefix, true)?;
    if !regular
        || !files.iter().all(|f| allowed_path(f))
        || text.len() > MAX
        || text
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\r' | '\n' | '\t'))
    {
        return Err(OMIT.into());
    }
    Ok(Delta { files, added, text })
}

async fn capture(ws: &Path) -> Result<Package, String> {
    let place = place(ws).await?;
    let temp = tempfile::tempdir().map_err(|_| OMIT)?;
    let (tree, _) = snapshot_tree_in(temp.path().join("work"), ws)
        .await
        .map_err(|_| OMIT)?;
    let staged = diff(&place, None).await?.text;
    let combined = diff(&place, Some(&tree)).await?.text;
    // 変更をすべて確定の候補に入れているときは同じ本文を二重に送らない。
    let patch = if staged.is_empty() && combined.is_empty() {
        String::new()
    } else {
        serde_json::to_string(&Layers {
            staged: if staged == combined {
                "same".into()
            } else {
                staged
            },
            combined,
        })
        .map_err(|_| BAD)?
    };
    if patch.len() > MAX {
        return Err(OMIT.into());
    }
    let check = self::place(ws).await?;
    if place.repository != check.repository || place.base != check.base {
        return Err(CHANGED.into());
    }
    Ok(Package {
        repository: place.repository,
        base: place.base,
        patch,
    })
}

// 受信した文をそのまま作業場所に当てない。一時 index 上で Git から同じ差分を
// 再生成し、見えている範囲・ファイルの種類・本文がすべて一致したら採用する。
async fn reconstruct(place: &Place, text: &str) -> Result<(String, Delta), String> {
    if text.is_empty() {
        return Ok((place.base.clone(), Delta::default()));
    }
    let temp = tempfile::tempdir().map_err(|_| BAD)?;
    let path = temp.path().join("review");
    let mut env = LOCAL.to_vec();
    env.push(("GIT_INDEX_FILE", path.to_str().ok_or(BAD)?));
    git_out_env(&place.top, &["read-tree", &place.base], &env)
        .await
        .map_err(|_| BAD)?;
    git_stdin_env(
        &place.top,
        &["apply", "--cached", "--whitespace=nowarn", "-"],
        &env,
        text.as_bytes(),
    )
    .await
    .map_err(|_| BAD)?;
    let tree = git_out_env(&place.top, &["write-tree"], &env)
        .await
        .map_err(|_| BAD)?;
    let output = diff(place, Some(&tree)).await?;
    if output.text != text || output.files.is_empty() {
        return Err(BAD.into());
    }
    Ok((tree, output))
}

struct Prepared {
    combined: String,
    staged: String,
    changes: Delta,
}
async fn review(ws: &Path, input: &Package) -> Result<Prepared, String> {
    if input.patch.len() > MAX || input.patch.is_empty() {
        return Err(BAD.into());
    }
    let place = place(ws).await?;
    if input.repository != place.repository || input.base != place.base {
        return Err(CHANGED.into());
    }
    let layers: Layers = serde_json::from_str(&input.patch).map_err(|_| BAD)?;
    if layers.combined.is_empty() && (layers.staged.is_empty() || layers.staged == "same") {
        return Err(BAD.into());
    }
    let (combined, changes) = reconstruct(&place, &layers.combined).await?;
    let staged = if layers.staged == "same" {
        combined.clone()
    } else {
        reconstruct(&place, &layers.staged).await?.0
    };
    Ok(Prepared {
        combined,
        staged,
        changes,
    })
}

async fn install(tree: &WorktreeInfo, input: &Package, prepared: &Prepared) -> Result<(), String> {
    let place = place(Path::new(&tree.workspace)).await?;
    let (branch, head) = branch_switch::position(&place.top).await?;
    if place.base != input.base
        || place.repository != input.repository
        || head != tree.start
        || tree.start != input.base
        || branch != tree.branch
        || place.top.canonicalize().map_err(|_| CHANGED)?
            != Path::new(&tree.path).canonicalize().map_err(|_| CHANGED)?
        || !destinations(&place.top, &prepared.changes.files, &prepared.changes.added)
        || !limited(
            &place.top,
            &[
                "status",
                "--porcelain",
                "--ignored",
                "--untracked-files=all",
            ],
        )
        .await?
        .is_empty()
    {
        return Err(CHANGED.into());
    }
    // ここから先の書込対象は、この処理が新たに作った作業場所だけ。
    git_out_env(
        &place.top,
        &["read-tree", "-m", "-u", &input.base, &prepared.combined],
        LOCAL,
    )
    .await
    .map_err(|_| CHANGED)?;
    if prepared.combined != prepared.staged {
        git_out_env(&place.top, &["read-tree", &prepared.staged], LOCAL)
            .await
            .map_err(|_| CHANGED)?;
    }
    if capture(Path::new(&tree.workspace)).await? != *input {
        return Err(CHANGED.into());
    }
    Ok(())
}

// 新しい依頼は同じ履歴の、未保存の変更がない場所だけで始める。
// 照合は一回の依頼ごとに変わる要約で行い、URL・ブランチ・ローカルの場所を送らない。
async fn job_key(root: &Path, receipt: &str) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    if !owned_link::valid_id(receipt) {
        return Err(BAD.into());
    }
    let source = place(root).await?;
    let status = git_out_env(
        &source.top,
        &[
            "status",
            "--porcelain=v1",
            "-z",
            "--untracked-files=normal",
            "--ignore-submodules=none",
        ],
        LOCAL,
    )
    .await
    .map_err(|_| REPO)?;
    if !status.is_empty() {
        return Err(CHANGED.into());
    }
    let key = format!(
        "unicrew-job-v1\0{}\0{}\0{}",
        receipt, source.repository, source.base
    );
    Ok(format!("{:x}", Sha256::digest(key.as_bytes())))
}

#[tauri::command]
pub(crate) async fn device_job_key(
    window: WebviewWindow,
    state: State<'_, owned_link::OwnerState>,
    workspace: String,
    receipt: String,
    grant: Option<String>,
    scope: Option<String>,
    provider: Option<String>,
) -> Result<String, String> {
    if window.label() != "main" || !owned_link::AVAILABLE {
        return Err(BAD.into());
    }
    if let Some(name) = provider.as_deref() {
        super::short_text::subscription_ready(name).await?;
    }
    let key = {
        let _guard = branch_switch::WRITE.try_lock().map_err(|_| CHANGED)?;
        job_key(Path::new(&workspace), &receipt).await?
    };
    match (grant, scope) {
        (None, None) => {}
        (Some(id), Some(current)) => state.verify_transfer(&id, &current).await?,
        _ => return Err(BAD.into()),
    }
    Ok(key)
}

#[tauri::command]
pub(crate) async fn preview_device_changes(
    window: WebviewWindow,
    workspace: String,
) -> Result<Package, String> {
    if window.label() != "main" || !owned_link::AVAILABLE {
        return Err(BAD.into());
    }
    let _guard = branch_switch::WRITE.try_lock().map_err(|_| CHANGED)?;
    capture(Path::new(&workspace)).await
}

#[tauri::command]
pub(crate) async fn receive_device_changes(
    window: WebviewWindow,
    state: State<'_, owned_link::OwnerState>,
    workspace: String,
    receipt: String,
    grant: String,
    scope: String,
    package: Package,
) -> Result<Receipt, String> {
    if window.label() != "main" || !owned_link::AVAILABLE || !owned_link::valid_id(&receipt) {
        return Err(BAD.into());
    }
    state.verify_transfer(&grant, &scope).await?;
    let _guard = branch_switch::WRITE.try_lock().map_err(|_| CHANGED)?;
    let prepared = review(Path::new(&workspace), &package).await?;
    state.verify_transfer(&grant, &scope).await?;
    let tree = prepare_in(
        worktrees_root(window.app_handle())?,
        workspace,
        receipt,
        "received".into(),
        Default::default(),
    )
    .await?;
    let applied = match install(&tree, &package, &prepared).await {
        Ok(()) => true,
        // 途中失敗を成功にしない。復旧に使える新しい場所を伝え、人が作った変更を消さない。
        Err(_) => {
            eprintln!("受け取り用の作業場所を作成しましたが、差分の復元を確認できませんでした");
            false
        }
    };
    Ok(Receipt { tree, applied })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    async fn git(dir: &Path, args: &[&str]) -> String {
        super::super::git_out(dir, args).await.unwrap()
    }
    async fn pair(temp: &Path) -> (PathBuf, PathBuf) {
        let a = temp.join("from");
        let b = temp.join("to");
        fs::create_dir_all(&a).unwrap();
        git(&a, &["init", "-b", "main"]).await;
        git(&a, &["config", "core.autocrlf", "false"]).await;
        fs::write(a.join("資料.txt"), "one\ntwo\n").unwrap();
        fs::write(a.join("remove.txt"), "old\n").unwrap();
        fs::create_dir(a.join("part")).unwrap();
        fs::write(a.join("part/readme.txt"), "docs\n").unwrap();
        git(&a, &["add", "."]).await;
        git(
            &a,
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=qa@example.invalid",
                "commit",
                "-m",
                "start",
            ],
        )
        .await;
        git(
            temp,
            &[
                "clone",
                "-c",
                "core.autocrlf=false",
                "--local",
                "from",
                "to",
            ],
        )
        .await;
        git(&b, &["config", "core.autocrlf", "false"]).await;
        git(
            &a,
            &[
                "remote",
                "add",
                "origin",
                "git@example.invalid:team/demo.git",
            ],
        )
        .await;
        git(
            &b,
            &[
                "remote",
                "set-url",
                "origin",
                "https://example.invalid/team/demo.git",
            ],
        )
        .await;
        (a, b)
    }
    #[tokio::test]
    async fn balancing_rechecks_clean_repo_subfolder_revision_and_receipt() {
        let temp = tempfile::tempdir().unwrap();
        let (a, b) = pair(temp.path()).await;
        let receipt = "92843dbf-4854-4e25-a07a-8410d5475866";
        let key = job_key(&a, receipt).await.unwrap();
        assert_eq!(key.len(), 64);
        assert_eq!(key, job_key(&b, receipt).await.unwrap());
        assert_ne!(key, job_key(&b.join("part"), receipt).await.unwrap());
        assert_ne!(
            key,
            job_key(&b, "184b1086-b017-49f3-bdf8-7764a04c55e4")
                .await
                .unwrap()
        );
        assert!(job_key(&b, "other").await.is_err());
        fs::write(b.join("new"), "new").unwrap();
        assert_eq!(job_key(&b, receipt).await.unwrap_err(), CHANGED);
        git(&b, &["add", "new"]).await;
        assert_eq!(job_key(&b, receipt).await.unwrap_err(), CHANGED);
        git(
            &b,
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=qa@example.invalid",
                "commit",
                "-m",
                "next",
            ],
        )
        .await;
        assert_ne!(key, job_key(&b, receipt).await.unwrap());
    }
    async fn fresh(receive: &Path, base: &Path) -> WorktreeInfo {
        prepare_in(
            base.join("new"),
            receive.to_string_lossy().into_owned(),
            "184b1086-b017-49f3-bdf8-7764a04c55e4".into(),
            "received".into(),
            Default::default(),
        )
        .await
        .unwrap()
    }
    #[tokio::test]
    async fn carries_both_versions_of_work_without_touching_either_source() {
        let temp = tempfile::tempdir().unwrap();
        let (a, b) = pair(temp.path()).await;
        fs::write(a.join("資料.txt"), "staged\ntwo\n").unwrap();
        git(&a, &["add", "資料.txt"]).await;
        fs::write(a.join("資料.txt"), "staged\nextra\n").unwrap();
        fs::remove_file(a.join("remove.txt")).unwrap();
        fs::write(a.join("more.txt"), "new\n").unwrap();
        fs::write(b.join("資料.txt"), "local\n").unwrap();
        let original = git(&a, &["status", "--porcelain"]).await;
        let package = capture(&a).await.unwrap();
        let plan = review(&b, &package).await.unwrap();
        let tree = fresh(&b, temp.path()).await;
        install(&tree, &package, &plan).await.unwrap();
        let received = Path::new(&tree.workspace);
        assert_eq!(git(received, &["show", ":資料.txt"]).await, "staged\ntwo");
        assert_eq!(
            fs::read_to_string(received.join("資料.txt")).unwrap(),
            "staged\nextra\n"
        );
        assert!(!received.join("remove.txt").exists());
        assert_eq!(
            fs::read_to_string(received.join("more.txt")).unwrap(),
            "new\n"
        );
        assert_eq!(git(&a, &["status", "--porcelain"]).await, original);
        assert_eq!(fs::read_to_string(b.join("資料.txt")).unwrap(), "local\n");
        assert_eq!(git(&b, &["show", ":資料.txt"]).await, "one\ntwo");
        assert!(install(&tree, &package, &plan).await.is_err());
    }
    #[tokio::test]
    async fn rejects_another_base_another_project_an_unreviewed_patch_and_secret_files() {
        let temp = tempfile::tempdir().unwrap();
        let (a, b) = pair(temp.path()).await;
        fs::write(a.join("note.txt"), "QA\n").unwrap();
        let package = capture(&a).await.unwrap();
        assert!(review(&b, &package).await.is_ok());
        let mut bad = package.clone();
        bad.base = "1".repeat(40);
        assert!(review(&b, &bad).await.is_err());
        bad = package.clone();
        bad.repository = "example.invalid/team/other#".into();
        assert!(review(&b, &bad).await.is_err());
        bad = package;
        bad.patch = bad.patch.replace("+QA", "+different");
        assert!(review(&b, &bad).await.is_err());
        fs::write(a.join(".env.local"), "SAMPLE\n").unwrap();
        assert_eq!(capture(&a).await.unwrap_err(), OMIT);
        assert_eq!(git(&b, &["status", "--porcelain"]).await, "");
    }
    #[tokio::test]
    async fn checks_the_selected_subfolder_and_preserves_changes_made_during_review() {
        let temp = tempfile::tempdir().unwrap();
        let (a, b) = pair(temp.path()).await;
        fs::write(a.join("part/readme.txt"), "updated\n").unwrap();
        fs::write(a.join("outside.txt"), "not sent\n").unwrap();
        git(&a, &["add", "outside.txt"]).await;
        let part = capture(&a.join("part")).await.unwrap();
        assert!(!part.patch.contains("outside.txt"));
        assert!(part.patch.contains("updated"));
        assert!(review(&b, &part).await.is_err());
        assert!(review(&b.join("part"), &part).await.is_ok());
        fs::write(a.join("note.md"), "new\n").unwrap();
        let package = capture(&a).await.unwrap();
        let plan = review(&b, &package).await.unwrap();
        let tree = fresh(&b, temp.path()).await;
        let collision = Path::new(&tree.workspace).join("note.md");
        fs::write(&collision, "other\n").unwrap();
        assert!(install(&tree, &package, &plan).await.is_err());
        assert_eq!(fs::read_to_string(collision).unwrap(), "other\n");
        assert!(!allowed_path("team/.git/config"));
        assert!(!allowed_path(".aws/private"));
        assert!(identity("https://example.invalid/team/demo?extra=bad").is_err());
        assert!(identity("https://someone@example.invalid/team/demo").is_err());
    }
}
