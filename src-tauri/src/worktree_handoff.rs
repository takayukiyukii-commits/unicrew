//! 作業場所を切り替える確認と、別フォルダの変更を元に渡す確認は別々に行う。
use super::{
    build_silent_command, check_worktree, git_out_env, git_path, git_stdin_env, safe_rel_path,
};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use tokio::io::AsyncReadExt;

const LOCAL: &[(&str, &str)] = &[
    ("GIT_NO_LAZY_FETCH", "1"),
    ("GIT_OPTIONAL_LOCKS", "0"),
    ("GIT_LFS_SKIP_SMUDGE", "1"),
    ("GIT_NO_REPLACE_OBJECTS", "1"),
    ("GIT_TERMINAL_PROMPT", "0"),
];
const LIMIT: u64 = 2 * 1024 * 1024;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub(crate) struct Pair {
    pub(super) source: String,
    pub(super) workspace: String,
    pub(super) root: String,
    pub(super) branch: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Preview {
    pair: Pair,
    branch: String,
    head: String,
    worktree_head: String,
    base: String,
    files: Vec<String>,
    additions: Vec<String>,
    untracked: usize,
    patch: String,
    can_apply: bool,
    reason: String,
}

pub(super) struct Locations {
    pub(super) source: PathBuf,
    pub(super) prefix: String,
    pub(super) branch: String,
    pub(super) head: String,
    pub(super) worktree_head: String,
}

fn canonical(path: &Path) -> Result<PathBuf, String> {
    path.canonicalize().map_err(|_| "HANDOFF_LOCATION".into())
}

async fn common(folder: &Path) -> Result<PathBuf, String> {
    let git = git_path(folder, "--git-common-dir").await?;
    canonical(&folder.join(git))
}

pub(super) async fn identify(pair: &Pair) -> Result<Locations, String> {
    let source = Path::new(&pair.source);
    let work = Path::new(&pair.workspace);
    check_worktree(
        pair.workspace.clone(),
        pair.root.clone(),
        pair.branch.clone(),
        None,
    )
    .await?;
    let top = PathBuf::from(git_path(source, "--show-toplevel").await?);
    let prefix = git_path(source, "--show-prefix").await?;
    if !top.is_absolute()
        || canonical(&top)? == canonical(Path::new(&pair.root))?
        || common(source).await? != common(work).await?
        || prefix != git_path(work, "--show-prefix").await?
        || canonical(&top.join(&prefix))? != canonical(source)?
        || canonical(&Path::new(&pair.root).join(&prefix))? != canonical(work)?
    {
        return Err("HANDOFF_LOCATION".into());
    }
    let branch = git_out_env(
        source,
        &["symbolic-ref", "--quiet", "--short", "HEAD"],
        LOCAL,
    )
    .await
    .map_err(|_| "HANDOFF_DETACHED")?;
    let rev = ["rev-parse", "--verify", "HEAD^{commit}"];
    Ok(Locations {
        source: top,
        prefix,
        branch,
        head: git_out_env(source, &rev, LOCAL).await?,
        worktree_head: git_out_env(work, &rev, LOCAL).await?,
    })
}

// 大きな差分を最後までメモリに積んだり、途中で切った差分を適用したりしない。
pub(super) async fn limited(cwd: &Path, args: &[&str]) -> Result<Vec<u8>, String> {
    let mut command = build_silent_command("git");
    command
        .current_dir(cwd)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    for (key, value) in LOCAL {
        command.env(key, value);
    }
    let mut child = command.spawn().map_err(|_| "HANDOFF_GIT")?;
    let mut data = Vec::new();
    child
        .stdout
        .take()
        .ok_or("HANDOFF_GIT")?
        .take(LIMIT + 1)
        .read_to_end(&mut data)
        .await
        .map_err(|_| "HANDOFF_GIT")?;
    if data.len() as u64 > LIMIT {
        return Err("HANDOFF_SIZE".into());
    }
    if !child.wait().await.map_err(|_| "HANDOFF_GIT")?.success() {
        return Err("HANDOFF_GIT".into());
    }
    Ok(data)
}

// 差分本体とファイル一覧を一度の git diff から読む。改名や削除、特殊ファイルを暗黙に反映しない。
fn parse(data: &[u8], prefix: &str) -> Result<(Vec<String>, Vec<String>, String, bool), String> {
    parse_for_tree(data, prefix, false)
}

// まっさらな受け取り用の作業場所だけは、取り除いたファイルも再現できる。
pub(super) fn parse_for_tree(data: &[u8], prefix: &str, new_tree: bool) -> Result<(Vec<String>, Vec<String>, String, bool), String> {
    if data.is_empty() {
        return Ok((vec![], vec![], String::new(), true));
    }
    let split = data
        .windows(2)
        .position(|w| w == b"\0\0")
        .ok_or("HANDOFF_FORMAT")?;
    let raw = std::str::from_utf8(&data[..split]).map_err(|_| "HANDOFF_FORMAT")?;
    let patch = std::str::from_utf8(&data[split + 2..]).map_err(|_| "HANDOFF_FORMAT")?;
    let mut parts = raw.split('\0');
    let mut files = Vec::new();
    let mut additions = Vec::new();
    let mut regular = !patch.contains("\nGIT binary patch\n") && !patch.as_bytes().contains(&0);
    while let Some(meta) = parts.next() {
        let file = parts.next().ok_or("HANDOFF_FORMAT")?;
        if !file.starts_with(prefix)
            || !safe_rel_path(file)
            || file.contains('\\')
            || file.chars().any(char::is_control)
            || file.split('/').any(|p| p.eq_ignore_ascii_case(".git"))
        {
            return Err("HANDOFF_LOCATION".into());
        }
        let fields: Vec<_> = meta.split_whitespace().collect();
        regular &= (new_tree && matches!(fields.as_slice(),
            [":100644" | ":100755", "000000", _, _, "D"])) || matches!(
            fields.as_slice(),
            [":000000", "100644" | "100755", _, _, "A"]
                | [":100644", "100644", _, _, "M"]
                | [":100755", "100755", _, _, "M"]
        );
        if fields.last() == Some(&"A") {
            additions.push(file.to_owned());
        }
        files.push(file.to_owned());
        if files.len() > 200 {
            return Err("HANDOFF_SIZE".into());
        }
    }
    Ok((files, additions, patch.to_owned(), regular))
}

// マージ等が未完の間は、見かけ上の差分が空でも作業場所に書き込まない。
pub(super) async fn unfinished(folder: &Path) -> Result<bool, String> {
    let dir = folder.join(git_path(folder, "--absolute-git-dir").await?);
    for name in [
        "MERGE_HEAD",
        "REVERT_HEAD",
        "CHERRY_PICK_HEAD",
        "rebase-apply",
        "rebase-merge",
        "sequencer",
    ] {
        if dir.join(name).try_exists().map_err(|_| "HANDOFF_GIT")? {
            return Ok(true);
        }
    }
    let unmerged = limited(folder, &["ls-files", "-u", "-z"]).await?;
    Ok(!unmerged.is_empty())
}

fn exclusive(pair: &Pair, others: &[String]) -> Result<(), String> {
    let source = canonical(Path::new(&pair.source))?;
    let work = canonical(Path::new(&pair.root))?;
    for dir in [&source, &work] {
        crate::project_action::ensure_idle(dir).map_err(|_| "HANDOFF_BUSY")?;
    }
    for other in others {
        let path = canonical(Path::new(other))?;
        if [&source, &work]
            .iter()
            .any(|root| path.starts_with(root) || root.starts_with(&path))
        {
            return Err("HANDOFF_BUSY".into());
        }
    }
    Ok(())
}

// 上位のフォルダがリンクに置き換わっていたり、既存のファイルが隠れていたりしたら書かない。
pub(super) fn destinations(top: &Path, files: &[String], additions: &[String]) -> bool {
    let Ok(root) = canonical(top) else {
        return false;
    };
    let mut seen = std::collections::HashSet::new();
    for file in files {
        if !seen.insert(file.to_lowercase()) {
            return false;
        }
        let adding = additions.contains(file);
        let mut path = root.clone();
        let mut parts = file.split('/').peekable();
        while let Some(part) = parts.next() {
            if part.is_empty()
                || part == "."
                || part == ".."
                || part.contains(':')
                || part.ends_with([' ', '.'])
            {
                return false;
            }
            path.push(part);
            match std::fs::symlink_metadata(&path) {
                Ok(meta) => {
                    #[cfg(windows)]
                    {
                        use std::os::windows::fs::MetadataExt;
                        if meta.file_attributes() & 0x400 != 0 {
                            return false;
                        }
                    }
                    if meta.is_symlink() || canonical(&path).as_ref() != Ok(&path) {
                        return false;
                    }
                    if parts.peek().is_some() {
                        if !meta.is_dir() {
                            return false;
                        }
                    } else if adding || !meta.is_file() {
                        return false;
                    }
                }
                Err(e) if adding && e.kind() == std::io::ErrorKind::NotFound => {}
                Err(_) => return false,
            }
        }
    }
    true
}

const STATUS: &[&str] = &[
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=normal",
    "--ignore-submodules=none",
    "--",
    ".",
];

async fn comparison(
    work: &Path,
    base: &str,
    prefix: &str,
) -> Result<(Vec<String>, Vec<String>, String, bool, usize), String> {
    let data = limited(
        work,
        &[
            "-c",
            "core.quotePath=false",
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
            "--ignore-submodules=none",
            base,
            "--",
            ".",
        ],
    )
    .await?;
    let (files, additions, patch, regular) = parse(&data, prefix)?;
    let untracked = limited(
        work,
        &[
            "ls-files",
            "--others",
            "--exclude-standard",
            "-z",
            "--",
            ".",
        ],
    )
    .await?
    .iter()
    .filter(|&&x| x == 0)
    .count();
    Ok((files, additions, patch, regular, untracked))
}

async fn preview(pair: &Pair) -> Result<Preview, String> {
    let here = identify(pair).await?;
    let work = Path::new(&pair.workspace);
    let base = git_out_env(
        work,
        &["merge-base", &here.head, &here.worktree_head],
        LOCAL,
    )
    .await
    .map_err(|_| "HANDOFF_BASE")?;
    let (files, additions, patch, regular, untracked) =
        comparison(work, &base, &here.prefix).await?;
    let reason = if files.is_empty() || patch.is_empty() {
        "empty"
    } else if !regular {
        "unsupported"
    } else if unfinished(&here.source).await? || unfinished(Path::new(&pair.root)).await? {
        "unfinished"
    } else if !limited(Path::new(&pair.source), STATUS).await?.is_empty() {
        "dirty"
    } else {
        // 元の同じファイルが分岐後に変更されていれば、たとえ自動で合成できても止める。
        let mut args = vec![
            "--literal-pathspecs",
            "diff",
            "--quiet",
            "--no-ext-diff",
            "--no-textconv",
            &base,
            &here.head,
            "--",
        ];
        args.extend(files.iter().map(String::as_str));
        // Git が普段の変更検出を省く設定のファイルを対象にしない。
        let mut tracked = vec!["--literal-pathspecs", "ls-files", "-v", "-z", "--"];
        tracked.extend(files.iter().map(String::as_str));
        let flagged = limited(&here.source, &tracked)
            .await?
            .split(|&b| b == 0)
            .any(|entry| !entry.is_empty() && !entry.starts_with(b"H "));
        if flagged
            || !destinations(&here.source, &files, &additions)
            || git_out_env(&here.source, &args, LOCAL).await.is_err()
            || git_stdin_env(
                &here.source,
                &["apply", "--check", "--index", "--whitespace=nowarn"],
                LOCAL,
                patch.as_bytes(),
            )
            .await
            .is_err()
        {
            "conflict"
        } else {
            ""
        }
    };
    Ok(Preview {
        pair: pair.clone(),
        head: here.head,
        worktree_head: here.worktree_head,
        branch: here.branch,
        base,
        patch,
        files,
        additions,
        untracked,
        can_apply: reason.is_empty(),
        reason: reason.into(),
    })
}

// 実際のステージを更新せずに、適用時にも Git に変更前の内容と一致するかを検査させる。
struct TemporaryIndex(PathBuf);

impl Drop for TemporaryIndex {
    fn drop(&mut self) {
        for name in ["index", "index.lock"] {
            if let Err(e) = std::fs::remove_file(self.0.join(name)) {
                if e.kind() != std::io::ErrorKind::NotFound {
                    eprintln!("一時ファイルを片付けられませんでした: {e}");
                }
            }
        }
        if let Err(e) = std::fs::remove_dir(&self.0) {
            eprintln!("一時フォルダを片付けられませんでした: {e}");
        }
    }
}

async fn apply(pair: &Pair, expected: &Preview) -> Result<(), String> {
    let actual = preview(pair).await?;
    if !actual.can_apply || &actual != expected {
        return Err("HANDOFF_CHANGED".into());
    }
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|_| "HANDOFF_GIT")?
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("unicrew-transfer-{}-{nanos}", std::process::id()));
    std::fs::create_dir(&dir).map_err(|_| "HANDOFF_GIT")?;
    let temp = TemporaryIndex(dir);
    let path = temp.0.join("index");
    let mut envs = LOCAL.to_vec();
    envs.push(("GIT_INDEX_FILE", path.to_str().ok_or("HANDOFF_GIT")?));
    git_out_env(
        Path::new(&pair.source),
        &[
            "-c",
            "core.splitIndex=false",
            "read-tree",
            "--no-sparse-checkout",
            &actual.head,
        ],
        &envs,
    )
    .await?;
    // read-tree 直後は各ファイルの時刻などが未登録。元のステージに触れず、一時側だけで照合する。
    git_out_env(
        Path::new(&pair.source),
        &[
            "-c",
            "core.splitIndex=false",
            "update-index",
            "--ignore-submodules",
            "-q",
            "--refresh",
        ],
        &envs,
    )
    .await?;
    let here = identify(pair).await?;
    if here.head != actual.head
        || here.worktree_head != actual.worktree_head
        || here.branch != actual.branch
        || unfinished(&here.source).await?
        || unfinished(Path::new(&pair.root)).await?
        || !limited(Path::new(&pair.source), STATUS).await?.is_empty()
    {
        return Err("HANDOFF_CHANGED".into());
    }
    // 更新一時ファイルの準備中も、別フォルダでは未コミットの変更が増減しうる。
    let (files, additions, patch, regular, untracked) =
        comparison(Path::new(&pair.workspace), &actual.base, &here.prefix).await?;
    if !regular
        || files != actual.files
        || additions != actual.additions
        || patch != actual.patch
        || untracked != actual.untracked
        || !destinations(&here.source, &files, &additions)
    {
        return Err("HANDOFF_CHANGED".into());
    }
    // 画面から届いた文字列を直接適用しない。ステージやブランチは動かさない。
    git_stdin_env(
        &here.source,
        &[
            "-c",
            "core.splitIndex=false",
            "apply",
            "--index",
            "--whitespace=nowarn",
        ],
        &envs,
        actual.patch.as_bytes(),
    )
    .await
    .map_err(|_e| {
        #[cfg(test)]
        eprintln!("適用の検査: {_e}");
        "HANDOFF_CONFLICT"
    })?;
    Ok(())
}

#[tauri::command]
pub(crate) async fn worktree_handoff_preview(pair: Pair) -> Result<Preview, String> {
    preview(&pair).await
}

#[tauri::command]
pub(crate) async fn worktree_handoff_apply(
    pair: Pair,
    expected: Preview,
    other_workspaces: Vec<String>,
) -> Result<(), String> {
    let _guard = crate::branch_switch::WRITE.try_lock().map_err(|_| "HANDOFF_BUSY")?;
    exclusive(&pair, &other_workspaces)?;
    apply(&pair, &expected).await
}

#[tauri::command]
pub(crate) async fn worktree_handoff_verify(
    pair: Pair,
    other_workspaces: Vec<String>,
) -> Result<(), String> {
    exclusive(&pair, &other_workspaces)?;
    identify(&pair).await.map(|_| ())
}

#[cfg(test)]
mod tests;
