//! 新しい作業場所で Git を始める。確認時は手元だけを調べる。
//! 取り込み先は T3 Code 64fe9a63 packages/shared/src/cloneUrl.ts の規則を HTTPS 用に変更。
//! Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::ErrorKind,
    path::{Component, Path, PathBuf},
    process::Stdio,
    time::Duration,
};
use tokio::process::Command;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(super) struct Request {
    folder: String,
    url: Option<String>,
    grouped: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub(super) struct Plan {
    #[serde(flatten)]
    request: Request,
    destination: String,
    identity: String,
}

const SOURCE: &str = "REPO_SOURCE";
const PATH: &str = "REPO_PATH";
const EXISTS: &str = "REPO_EXISTS";
const NESTED: &str = "REPO_NESTED";
const CHANGED: &str = "REPO_CHANGED";
const GIT: &str = "REPO_GIT";
const FAILED: &str = "REPO_FAILED";
const REDIRECT: &str = "REPO_REDIRECT";

fn segment(s: &str) -> bool {
    let name = s.split('.').next().unwrap_or("").to_ascii_lowercase();
    !s.is_empty()
        && s.len() <= 253
        && !s.starts_with(['.', '-'])
        && !s.ends_with('.')
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'.' | b'-' | b'_'))
        && !matches!(name.as_str(), "con" | "prn" | "aux" | "nul")
        && !(name.len() == 4
            && (name.starts_with("com") || name.starts_with("lpt"))
            && name.as_bytes()[3].is_ascii_digit())
}

fn relative(source: &str, grouped: bool) -> Result<Vec<&str>, &'static str> {
    let (host, path) = source
        .strip_prefix("https://")
        .and_then(|s| s.split_once('/'))
        .ok_or(SOURCE)?;
    if source.len() > 2048
        || !host.contains('.')
        || !segment(host)
        || !host
            .rsplit('.')
            .next()
            .and_then(|s| s.bytes().next())
            .is_some_and(|c| c.is_ascii_lowercase())
        || host.split('.').any(|s| {
            s.is_empty()
                || s.len() > 63
                || s.starts_with('-')
                || s.ends_with('-')
                || !s
                    .bytes()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
        })
    {
        return Err(SOURCE);
    }
    let path = path.strip_suffix(".git").unwrap_or(path);
    let mut parts: Vec<_> = path.split('/').collect();
    if parts.len() < 2 || !parts.iter().all(|s| segment(s)) {
        return Err(SOURCE);
    }
    if grouped {
        parts.insert(0, host);
    } else {
        parts.drain(..parts.len() - 1);
    }
    Ok(parts)
}

fn inspect(path: &Path) -> Result<Option<fs::Metadata>, &'static str> {
    match fs::symlink_metadata(path) {
        Ok(m) => Ok(Some(m)),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(None),
        Err(_) => Err(PATH),
    }
}

fn check_directory(path: &Path, hash: &mut Sha256) -> Result<(), &'static str> {
    let data = inspect(path)?.ok_or(PATH)?;
    if !data.is_dir() || data.is_symlink() {
        return Err(PATH);
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if data.file_attributes() & 0x400 != 0 {
            return Err(PATH);
        }
    }
    hash.update(super::directory_id::identity(path).map_err(|_| PATH)?);
    // 管理フォルダ、作業ツリーの参照ファイル、作業ファイルを持たないリポジトリ。
    if inspect(&path.join(".git"))?.is_some()
        || (inspect(&path.join("HEAD"))?.is_some()
            && inspect(&path.join("objects"))?.is_some()
            && inspect(&path.join("refs"))?.is_some())
    {
        return Err(NESTED);
    }
    Ok(())
}

fn review(request: Request) -> Result<Plan, &'static str> {
    let path = Path::new(&request.folder);
    if !path.is_absolute()
        || path.parent().is_none()
        || request
            .folder
            .chars()
            .any(|c| c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'))
        || path.components().any(|c| matches!(c, Component::ParentDir))
    {
        return Err(PATH);
    }
    #[cfg(windows)]
    if !matches!(path.components().next(),Some(Component::Prefix(p)) if matches!(p.kind(),std::path::Prefix::Disk(_)))
    {
        return Err(PATH);
    }
    let mut hash = Sha256::new();
    for folder in path.ancestors() {
        check_directory(folder, &mut hash)?;
    }
    let mut destination = path.to_path_buf();
    if let Some(url) = &request.url {
        let mut parts = relative(url, request.grouped)?;
        let leaf = parts.pop().ok_or(SOURCE)?;
        for name in parts {
            destination.push(name);
            if inspect(&destination)?.is_some() {
                check_directory(&destination, &mut hash)?;
            }
        }
        destination.push(leaf);
        if inspect(&destination)?.is_some() {
            return Err(EXISTS);
        }
    } else if request.grouped {
        return Err(SOURCE);
    }
    let destination = destination.to_str().ok_or(PATH)?.to_owned();
    hash.update(destination.as_bytes());
    hash.update([0]);
    hash.update(request.url.as_deref().unwrap_or_default());
    Ok(Plan {
        request,
        destination,
        identity: format!("{:x}", hash.finalize()),
    })
}

#[tauri::command]
pub(super) async fn plan_repository_start(request: Request) -> Result<Plan, &'static str> {
    review(request)
}

pub(super) fn command(folder: &Path) -> Command {
    let mut cmd = super::build_silent_command("git");
    for key in [
        "GIT_DIR",
        "GIT_COMMON_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_OBJECT_DIRECTORY",
        "GIT_ALTERNATE_OBJECT_DIRECTORIES",
        "GIT_TEMPLATE_DIR",
        "GIT_CONFIG",
        "GIT_CONFIG_PARAMETERS",
        "GIT_CONFIG_COUNT",
    ] {
        cmd.env_remove(key);
    }
    cmd.current_dir(folder)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "Never")
        .env("GIT_LFS_SKIP_SMUDGE", "1")
        .env("GIT_ALLOW_PROTOCOL", "https")
        .args([
            "-c",
            "http.followRedirects=false",
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "submodule.recurse=false",
        ])
        .kill_on_drop(true)
        .stdin(Stdio::null())
        .stderr(Stdio::null());
    cmd
}

async fn check_git(plan: &Plan) -> Result<(), &'static str> {
    let mut cmd = command(Path::new(&plan.request.folder));
    if let Some(url) = &plan.request.url {
        // --get-url は Git 設定で展開した URL を通信せずに返す。確認先が変わる場合は進めない。
        cmd.args(["ls-remote", "--get-url", "--", url]);
    } else {
        cmd.arg("--version");
    }
    let out = tokio::time::timeout(Duration::from_secs(10), cmd.output())
        .await
        .map_err(|_| GIT)?
        .map_err(|_| GIT)?;
    if !out.status.success() {
        return Err(GIT);
    }
    if let Some(url) = &plan.request.url {
        if std::str::from_utf8(&out.stdout)
            .map_err(|_| REDIRECT)?
            .trim_end_matches(['\r', '\n'])
            != url
        {
            return Err(REDIRECT);
        }
    }
    Ok(())
}

fn reserve(plan: &Plan) -> Result<PathBuf, &'static str> {
    if review(plan.request.clone())? != *plan {
        return Err(CHANGED);
    }
    let mut folder = PathBuf::from(&plan.request.folder);
    if let Some(url) = &plan.request.url {
        let mut parts = relative(url, plan.request.grouped)?;
        let leaf = parts.pop().ok_or(SOURCE)?;
        for part in parts {
            folder.push(part);
            if inspect(&folder)?.is_none() {
                fs::create_dir(&folder).map_err(|_| PATH)?;
            }
            check_directory(&folder, &mut Sha256::new())?;
        }
        folder.push(leaf);
    } else {
        folder.push(".git");
    }
    // 確認済みの場所でも、別の操作が先に作ったディレクトリは使わない。
    fs::create_dir(&folder).map_err(|e| {
        if e.kind() == ErrorKind::AlreadyExists {
            EXISTS
        } else {
            PATH
        }
    })?;
    Ok(PathBuf::from(&plan.destination))
}

async fn run(
    mut cmd: Command,
    source: Option<&str>,
    destination: &Path,
) -> Result<(), &'static str> {
    if let Some(url) = source {
        cmd.args([
            "clone",
            "--quiet",
            "--no-recurse-submodules",
            "--template=",
            "--",
            url,
        ]);
    } else {
        cmd.args(["init", "--quiet", "--template=", "--"]);
    }
    // Git の出力は利用者名や取得先が混ざり得るので画面にもログにも転送しない。
    let status = tokio::time::timeout(
        Duration::from_secs(600),
        cmd.arg(destination).stdout(Stdio::null()).status(),
    )
    .await
    .map_err(|_| FAILED)?
    .map_err(|_| FAILED)?;
    if !status.success() || !destination.join(".git/HEAD").is_file() {
        return Err(FAILED);
    }
    Ok(())
}

#[tauri::command]
pub(super) async fn apply_repository_start(plan: Plan) -> Result<String, &'static str> {
    let _guard = super::branch_switch::WRITE
        .try_lock()
        .map_err(|_| "BRANCH_SHARED")?;
    if review(plan.request.clone())? != plan {
        return Err(CHANGED);
    }
    check_git(&plan).await?;
    let destination = reserve(&plan)?;
    run(
        command(Path::new(&plan.request.folder)),
        plan.request.url.as_deref(),
        &destination,
    )
    .await?;
    Ok(plan.destination)
}

#[cfg(test)]
mod tests {
    use super::*;
    const URL: &str = "https://git.example.com/team/sub/Tools.git";
    fn input(dir: &Path, clone: bool) -> Request {
        Request {
            folder: dir.to_str().unwrap().into(),
            url: clone.then(|| URL.into()),
            grouped: clone,
        }
    }

    #[test]
    fn only_https_repositories_and_portable_paths() {
        assert_eq!(
            relative(URL, true).unwrap(),
            ["git.example.com", "team", "sub", "Tools"]
        );
        assert_eq!(relative(URL, false).unwrap(), ["Tools"]);
        for source in [
            "file:///tmp/not-web",
            "https://git.example.com/owner/..",
            "https://git.example.com/group//repo",
            "https://git.example.com/user/repo?name=x",
            "https://git.example.com/path/./repo",
            "https://git.example.com/user/CON.log",
            "https://example.test/project/.git",
            "https://git.example.com/a/dir%2Ffile",
            "http://git.example.com/project/tools",
            "https://git.example.com/x/REPO.",
            "https://user@git.example.com/owner/tools",
            "https://example.com/own/--version",
            "https://127.0.0.1/owner/name",
            "https://git.example.com/owner/.git/dir",
            "https://git.example.com/name",
            "https://git.example.com/user/abc:xyz",
        ] {
            assert_eq!(relative(source, true), Err(SOURCE), "{source}");
        }
    }

    #[test]
    fn read_only_review_refuses_nested_projects_and_late_changes() {
        let tmp = tempfile::tempdir().unwrap();
        let parent = tmp.path();
        let mut req = input(parent, true);
        let mut plan = review(req.clone()).unwrap();
        assert_eq!(fs::read_dir(parent).unwrap().count(), 0);
        let json = serde_json::to_value(&plan).unwrap();
        assert_eq!(json["url"], URL);
        assert_eq!(serde_json::from_value::<Plan>(json).unwrap(), plan);
        plan.destination.push('x');
        assert_eq!(reserve(&plan), Err(CHANGED));
        let old = review(req.clone()).unwrap();
        let host = parent.join("git.example.com");
        fs::create_dir(&host).unwrap();
        assert_eq!(reserve(&old), Err(CHANGED));
        fs::write(host.join(".git"), b"gitdir: other").unwrap();
        assert_eq!(review(req.clone()), Err(NESTED));
        req.grouped = false;
        let old = review(req.clone()).unwrap();
        fs::write(parent.join("Tools"), b"keep").unwrap();
        assert_eq!(reserve(&old), Err(EXISTS));
        assert_eq!(fs::read(parent.join("Tools")).unwrap(), b"keep");
        fs::create_dir(parent.join(".git")).unwrap();
        assert_eq!(review(req), Err(NESTED));
        assert_eq!(review(input(&host, false)), Err(NESTED));
    }

    #[tokio::test]
    async fn init_keeps_files_does_not_stage_commit_or_reinitialize() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("仕様 書");
        fs::create_dir(&folder).unwrap();
        fs::write(folder.join("note.md"), "before").unwrap();
        let req = input(&folder, false);
        let p = review(req.clone()).unwrap();
        assert!(!folder.join(".git").exists());
        check_git(&p).await.unwrap();
        let destination = reserve(&p).unwrap();
        run(command(&folder), None, &destination).await.unwrap();
        assert_eq!(destination, folder);
        assert_eq!(
            fs::read_to_string(folder.join("note.md")).unwrap(),
            "before"
        );
        assert!(!folder.join(".git/index").exists());
        assert!(folder.join(".git/HEAD").is_file());
        assert_eq!(review(req), Err(NESTED));
        assert_eq!(reserve(&p), Err(NESTED));
        assert_eq!(review(input(&folder, true)), Err(NESTED));
        assert!(command(&folder)
            .args(["ls-files", "--cached"])
            .output()
            .await
            .unwrap()
            .stdout
            .is_empty());
    }

    #[tokio::test]
    async fn clone_only_in_disposable_fixture() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("original");
        let dest = tmp.path().join("取得 先");
        fs::create_dir(&src).unwrap();
        fs::create_dir(&dest).unwrap();
        run(command(&src), None, &src).await.unwrap();
        fs::write(src.join("memo.txt"), b"original").unwrap();
        for args in [
            &["add", "--", "memo.txt"][..],
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=local@example.invalid",
                "commit",
                "--no-gpg-sign",
                "--quiet",
                "-m",
                "local fixture",
            ],
        ] {
            assert!(command(&src).args(args).status().await.unwrap().success());
        }
        let plan = review(input(&dest, true)).unwrap();
        check_git(&plan).await.unwrap();
        let target = reserve(&plan).unwrap();
        let mut git = command(&dest);
        // この試験専用の一時フォルダから複製。製品でローカルの取得元を許可しない。
        git.env("GIT_ALLOW_PROTOCOL", "file");
        run(git, src.to_str(), &target).await.unwrap();
        assert_eq!(target, dest.join("git.example.com/team/sub/Tools"));
        assert_eq!(fs::read(target.join("memo.txt")).unwrap(), b"original");
        assert_eq!(fs::read(src.join("memo.txt")).unwrap(), b"original");
        assert_eq!(reserve(&plan), Err(EXISTS));
    }
}
