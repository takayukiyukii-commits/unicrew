//! 作業場所の設定は新規作成時だけ使う。既存の会話は記録した場所とブランチのまま。
use super::{classify_git_error, git_out_env};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Debug, Default, Deserialize)]
pub(super) struct Options {
    #[serde(default, rename = "parallelCheckout")]
    pub parallel_checkout: bool,
    pub directory: Option<String>,
    pub prefix: Option<String>,
    pub name: Option<String>,
    pub base: Option<Base>,
    pub origin: Option<super::worktree_origin::Fetched>,
    pub modules: Option<super::worktree_modules::Request>,
}

// Git の設定はこの一回に限る。並列展開を知らない版は追加した設定を使わない。
// 利用者の既存の設定は無効時には変えない。少ないファイルで子処理を増やさない。
pub(super) fn add_args<'a>(
    branch: &'a str,
    path: &'a str,
    head: &'a str,
    parallel: bool,
    cores: usize,
) -> Vec<&'a str> {
    let mut args = vec![
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "submodule.recurse=false",
    ];
    if parallel && cores >= 2 {
        let workers = match cores {
            2 => "checkout.workers=2",
            3 => "checkout.workers=3",
            _ => "checkout.workers=4",
        };
        args.extend(["-c", workers, "-c", "checkout.thresholdForParallelism=100"]);
    }
    args.extend(["worktree", "add", "-b", branch, path, head]);
    args
}

#[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
pub(super) struct Base {
    pub reference: String,
    pub commit: String,
}

async fn local(ws: &Path, args: &[&str]) -> Result<String, String> {
    git_out_env(
        ws,
        args,
        &[
            ("LC_ALL", "C"),
            ("GIT_NO_LAZY_FETCH", "1"),
            ("GIT_OPTIONAL_LOCKS", "0"),
        ],
    )
    .await
    .map_err(classify_git_error)
}

fn supported(reference: &str) -> bool {
    reference.starts_with("refs/heads/") || reference.starts_with("refs/remotes/origin/")
}

/// 参照先の取得は行わない。元のブランチを切り替えず、作成時に同じコミットか再確認する。
pub(super) async fn bases(ws: &Path) -> Result<Vec<Base>, String> {
    let list = local(
        ws,
        &[
            "for-each-ref",
            "--format=%(refname)%09%(objectname)%09%(symref)",
            "--sort=-committerdate",
            "--count=501",
            "refs/heads/",
            "refs/remotes/origin/",
        ],
    )
    .await?;
    Ok(list
        .lines()
        .filter_map(|line| {
            let mut fields = line.split('\t');
            let reference = fields.next()?;
            let commit = fields.next()?;
            if !supported(reference)
                || reference.ends_with("/HEAD")
                || !fields.next().unwrap_or("").is_empty()
                || commit.is_empty()
            {
                return None;
            }
            Some(Base {
                reference: reference.into(),
                commit: commit.into(),
            })
        })
        .take(500)
        .collect())
}

pub(super) async fn resolve(ws: &Path, base: Option<&Base>) -> Result<String, String> {
    let Some(base) = base else {
        return local(ws, &["rev-parse", "--verify", "--quiet", "HEAD^{commit}"])
            .await
            .map_err(|_| "NO_HEAD".into());
    };
    if !supported(&base.reference)
        || base.reference.ends_with("/HEAD")
        || local(ws, &["show-ref", "--verify", "--hash", &base.reference])
            .await
            .as_deref()
            != Ok(base.commit.as_str())
    {
        return Err("BASE_CHANGED".into());
    }
    Ok(base.commit.clone())
}

pub(super) async fn start(
    ws: &Path,
    base: Option<&Base>,
    origin: Option<&super::worktree_origin::Fetched>,
) -> Result<String, String> {
    match origin {
        Some(fetched) => super::worktree_origin::verify(ws, base, fetched).await,
        None => resolve(ws, base).await,
    }
}

pub(super) fn valid_part(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 32
        && s.as_bytes()[0].is_ascii_alphanumeric()
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
        && !matches!(
            s.to_ascii_uppercase().as_str(),
            "CON"
                | "NUL"
                | "AUX"
                | "PRN"
                | "COM1"
                | "COM2"
                | "COM3"
                | "COM4"
                | "COM5"
                | "COM6"
                | "COM7"
                | "COM8"
                | "COM9"
                | "LPT1"
                | "LPT2"
                | "LPT3"
                | "LPT4"
                | "LPT5"
                | "LPT6"
                | "LPT7"
                | "LPT8"
                | "LPT9"
        )
}

pub(super) fn valid_branch(branch: &str) -> bool {
    let mut parts = branch.split('/');
    let (Some(first), Some(id), Some(last), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return false;
    };
    valid_part(first) && valid_part(id) && valid_part(last)
}

// 選択された親フォルダの下だけを使い、リンク経由で別の場所に入る場合も作成前に止める。
fn child(parent: &Path, part: &str) -> Result<PathBuf, String> {
    let path = parent.join(part);
    match std::fs::create_dir(&path) {
        Ok(()) => (),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => (),
        Err(_) => return Err("BAD_DIRECTORY".into()),
    }
    let expected = parent
        .canonicalize()
        .map_err(|_| "BAD_DIRECTORY")?
        .join(part);
    if !path.is_dir()
        || path.canonicalize().map_err(|_| "BAD_DIRECTORY")? != expected
        || path.join(".git").try_exists().unwrap_or(true)
    {
        return Err("BAD_DIRECTORY".into());
    }
    Ok(path)
}

pub(super) fn destination(
    default: &Path,
    directory: Option<&str>,
    repo: &str,
    id: &str,
    slot: &str,
) -> Result<PathBuf, String> {
    let root = if let Some(folder) = directory {
        let parent = Path::new(folder);
        if !parent.is_absolute() || !parent.is_dir() {
            return Err("BAD_DIRECTORY".into());
        }
        let real = parent.canonicalize().map_err(|_| "BAD_DIRECTORY")?;
        if real.ancestors().any(|p| {
            p.join(".git").try_exists().unwrap_or(true)
                || p.file_name()
                    .is_some_and(|s| s.eq_ignore_ascii_case(".git"))
                || (p.join("HEAD").is_file() && p.join("objects").is_dir())
        }) {
            return Err("BAD_DIRECTORY".into());
        }
        child(parent, "unicrew-worktrees")?
    } else {
        std::fs::create_dir_all(default).map_err(|_| "BAD_DIRECTORY")?;
        default.to_owned()
    };
    Ok(child(&child(&root, repo)?, id)?.join(slot))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{check_worktree, git_out, prepare_in};

    #[test]
    fn parallel_checkout_is_optional_bounded_and_scoped_to_worktree_add() {
        let old: Options = serde_json::from_str("{}").unwrap();
        assert!(!old.parallel_checkout);
        let enabled: Options = serde_json::from_str(r#"{"parallelCheckout":true}"#).unwrap();
        assert!(enabled.parallel_checkout);
        assert!(serde_json::from_str::<Options>(r#"{"parallelCheckout":"yes"}"#).is_err());
        let args = |on, cores| add_args("my/folder/job", "D:/folder name", "deadbeef", on, cores);
        let ordinary = args(false, 12);
        assert!(!ordinary.iter().any(|s| s.contains("checkout.")));
        for cores in [0, 1] {
            assert_eq!(args(true, cores), ordinary);
        }
        for (cores, count) in [(2, 2), (3, 3), (4, 4), (64, 4)] {
            let parallel = args(true, cores);
            assert!(parallel.contains(&format!("checkout.workers={count}").as_str()));
            assert!(parallel.contains(&"checkout.thresholdForParallelism=100"));
            assert_eq!(&parallel[..4], &ordinary[..4]);
            assert_eq!(&parallel[8..], &ordinary[4..]);
        }
    }

    #[test]
    fn names_have_exactly_three_safe_parts() {
        for s in ["team/d12/docs", "unicrew/abc/chat", "dev-tools/123/i_2"] {
            assert!(valid_branch(s));
        }
        for s in [
            "--a/ab/c", "a/b/../c", "a//b", "a/b/.git", "a/b/c/d", "a/b/COM1", "a/b/d x", "/b/c",
        ] {
            assert!(!valid_branch(s));
        }
    }

    #[tokio::test]
    async fn selected_base_and_destination_are_checked_before_creation() {
        let dir = std::env::temp_dir().join(format!(
            "unicrew-options-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let source = dir.join("original");
        let dest = dir.join("other folder");
        std::fs::create_dir_all(&source).unwrap();
        std::fs::create_dir(&dest).unwrap();
        git_out(&source, &["init", "-q", "-b", "local"])
            .await
            .unwrap();
        let file = source.join("hello.txt");
        for value in ["first", "second"] {
            std::fs::write(&file, value).unwrap();
            git_out(&source, &["add", "."]).await.unwrap();
            git_out(
                &source,
                &[
                    "-c",
                    "user.email=test@example.invalid",
                    "-c",
                    "user.name=Test",
                    "-c",
                    "commit.gpgsign=false",
                    "commit",
                    "-m",
                    value,
                ],
            )
            .await
            .unwrap();
        }
        git_out(&source, &["branch", "topic/日本語", "HEAD~1"])
            .await
            .unwrap();
        git_out(
            &source,
            &["update-ref", "refs/remotes/origin/main", "HEAD~1"],
        )
        .await
        .unwrap();
        git_out(
            &source,
            &[
                "symbolic-ref",
                "refs/remotes/origin/HEAD",
                "refs/remotes/origin/main",
            ],
        )
        .await
        .unwrap();
        let list = bases(&source).await.unwrap();
        assert_eq!(list.len(), 3);
        let b = list
            .iter()
            .find(|b| b.reference == "refs/heads/topic/日本語")
            .unwrap();
        assert_eq!(
            resolve(
                &source,
                list.iter()
                    .find(|b| b.reference == "refs/remotes/origin/main")
            )
            .await
            .unwrap(),
            b.commit
        );
        let workspace = source.to_string_lossy().to_string();
        let options = |path: &Path| Options {
            parallel_checkout: true,
            directory: Some(path.to_string_lossy().into_owned()),
            prefix: Some("team".into()),
            name: Some("docs".into()),
            base: Some(b.clone()),
            origin: None,
            modules: None,
        };
        let make = |id: &str, opt| {
            prepare_in(
                dir.join("default"),
                workspace.clone(),
                id.into(),
                "chat".into(),
                opt,
            )
        };
        for path in [&source, &source.join(".git"), &source.join("missing")] {
            assert_eq!(
                make("one", options(path)).await.unwrap_err(),
                "BAD_DIRECTORY"
            );
        }
        assert!(!source.join("unicrew-worktrees").exists());
        let mut invalid = options(&dest);
        invalid.name = Some("../other".into());
        assert_eq!(make("one", invalid).await.unwrap_err(), "BAD_BRANCH_NAME");
        let job = make("one", options(&dest)).await.unwrap();
        assert_eq!(job.branch, "team/one/docs");
        assert!(Path::new(&job.path).starts_with(dest.join("unicrew-worktrees")));
        assert_eq!(
            std::fs::read_to_string(Path::new(&job.workspace).join("hello.txt")).unwrap(),
            "first"
        );
        assert_eq!(std::fs::read_to_string(file).unwrap(), "second");
        let alias = Path::new(&job.path).join("nested");
        std::fs::create_dir(&alias).unwrap();
        for conflict in [alias.clone(), alias.join(".."), dest.clone()] {
            let err = check_worktree(
                job.workspace.clone(),
                job.path.clone(),
                job.branch.clone(),
                Some(vec![conflict.to_string_lossy().into_owned()]),
            )
            .await
            .unwrap_err();
            assert_eq!(err, "WORKTREE_SHARED");
        }
        check_worktree(
            job.workspace,
            job.path,
            job.branch,
            Some(vec![workspace.clone()]),
        )
        .await
        .unwrap();
        git_out(&source, &["update-ref", "refs/heads/topic/日本語", "HEAD"])
            .await
            .unwrap();
        assert_eq!(
            make("two", options(&dest)).await.unwrap_err(),
            "BASE_CHANGED"
        );
        assert_eq!(
            git_out(&source, &["branch", "--show-current"])
                .await
                .unwrap(),
            "local"
        );
        assert!(git_out(
            &source,
            &["show-ref", "--verify", "refs/heads/team/two/docs"]
        )
        .await
        .is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
