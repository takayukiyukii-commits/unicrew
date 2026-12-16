//! 別フォルダを取得先の先頭から始める。手元の確認と本人が選んだ取得を分ける。
use super::{
    branch_switch, git_out_env,
    worktree_plan::{self, Base},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::Path;

const UNAVAILABLE: &str = "WORKTREE_REMOTE_UNAVAILABLE";
const CHANGED: &str = "WORKTREE_REMOTE_CHANGED";
const NETWORK: &str = "WORKTREE_REMOTE_FETCH";

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub(super) struct RemoteStart {
    from: Base,
    current: bool,
    remote: String,
    branch: String,
    location: String,
}

#[derive(Debug, Deserialize)]
pub(super) struct Fetched {
    pub plan: RemoteStart,
    pub commit: String,
}

async fn read(ws: &Path, args: &[&str]) -> Result<String, String> {
    git_out_env(
        ws,
        args,
        &[
            ("LC_ALL", "C"),
            ("GIT_NO_LAZY_FETCH", "1"),
            ("GIT_OPTIONAL_LOCKS", "0"),
            ("GIT_NO_REPLACE_OBJECTS", "1"),
            ("GIT_TERMINAL_PROMPT", "0"),
            ("GCM_INTERACTIVE", "Never"),
        ],
    )
    .await
    .map_err(|_| UNAVAILABLE.to_owned())
}

// Git の出力のうち完全一致する1件だけ使う。記号参照や、独自の転送規則は扱わない。
async fn source(ws: &Path, from: &Base) -> Result<(String, String), String> {
    let raw = read(ws, &[
        "for-each-ref",
        "--format=%(refname)%09%(objectname)%09%(symref)%09%(upstream)%09%(upstream:remotename)%09%(upstream:remoteref)%09.",
        &from.reference,
    ]).await?;
    let parts: Vec<_> = raw.split('\t').collect();
    if parts.len() != 7
        || parts[0] != from.reference
        || parts[1] != from.commit
        || !parts[2].is_empty()
        || parts[6] != "."
    {
        return Err(CHANGED.into());
    }
    if let Some(name) = from.reference.strip_prefix("refs/remotes/origin/") {
        return Ok(("origin".to_owned(), name.to_owned()));
    }
    let name = from
        .reference
        .strip_prefix("refs/heads/")
        .ok_or(UNAVAILABLE)?;
    // 追跡先が別名ならそちらを使う。未指定の場合に限り origin の同名を使う。
    if parts[3..6].iter().all(|v| v.is_empty()) {
        // 不完全な追跡設定を同名の origin と取り違えない。
        for property in ["remote", "merge"] {
            if !read(
                ws,
                &[
                    "config",
                    "--default",
                    "",
                    "--get",
                    &format!("branch.{name}.{property}"),
                ],
            )
            .await?
            .is_empty()
            {
                return Err(UNAVAILABLE.into());
            }
        }
        return Ok(("origin".to_owned(), name.to_owned()));
    }
    let remote = parts[4];
    let branch = parts[5].strip_prefix("refs/heads/").ok_or(UNAVAILABLE)?;
    if parts[3] != format!("refs/remotes/{remote}/{branch}") {
        return Err(UNAVAILABLE.into());
    }
    Ok((remote.to_owned(), branch.to_owned()))
}

fn valid_names(remote: &str, branch: &str) -> bool {
    remote
        .as_bytes()
        .first()
        .is_some_and(|c| c.is_ascii_alphanumeric() || *c == b'_')
        && remote.len() <= 100
        && remote
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.'))
        && !branch.is_empty()
        && branch != "HEAD"
        && !branch.starts_with('-')
        && !branch.ends_with("/HEAD")
        && !branch.chars().any(|c| {
            c.is_control()
                || matches!(c, '\u{061c}' | '\u{200b}'..='\u{200f}' |
            '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}' | '\u{fffd}')
        })
}

async fn plan(ws: &Path, base: Option<&Base>) -> Result<RemoteStart, String> {
    let from = if let Some(b) = base {
        worktree_plan::resolve(ws, Some(b)).await?;
        b.clone()
    } else {
        let (name, commit) = branch_switch::position(ws).await.map_err(|_| UNAVAILABLE)?;
        Base {
            reference: format!("refs/heads/{name}"),
            commit,
        }
    };
    let (remote, branch) = source(ws, &from).await?;
    if !valid_names(&remote, &branch) || !read(ws, &["remote"]).await?.lines().any(|r| r == remote)
    {
        return Err(UNAVAILABLE.into());
    }
    read(ws, &["check-ref-format", &format!("refs/heads/{branch}")]).await?;
    // 接続先の文字列は画面や履歴に出さない。同じ名前の接続設定が変わったら取り消す。
    let mut key = Sha256::new();
    key.update(read(ws, &["rev-parse", "--absolute-git-dir"]).await?);
    key.update([0]);
    key.update(ws.to_string_lossy().as_bytes());
    key.update([0]);
    let address = read(ws, &["remote", "get-url", "--all", &remote]).await?;
    if address.is_empty() || address.lines().count() != 1 {
        return Err(UNAVAILABLE.into());
    }
    key.update(address);
    let location = format!("{:x}", key.finalize());
    Ok(RemoteStart {
        from,
        current: base.is_none(),
        remote,
        branch,
        location,
    })
}

impl RemoteStart {
    fn selected(&self) -> Option<&Base> {
        (!self.current).then_some(&self.from)
    }
    fn reference(&self) -> String {
        format!("refs/remotes/{}/{}", self.remote, self.branch)
    }
}

async fn downloaded(ws: &Path, expected: &RemoteStart) -> Result<String, String> {
    let reference = expected.reference();
    let commit = read(
        ws,
        &[
            "rev-parse",
            "--verify",
            "--quiet",
            &format!("{reference}^{{commit}}"),
        ],
    )
    .await?;
    let record = read(
        ws,
        &[
            "for-each-ref",
            "--format=%(refname)%09%(objectname)%09%(symref)%09.",
            &reference,
        ],
    )
    .await?;
    if record != format!("{reference}\t{commit}\t\t.") {
        return Err(CHANGED.into());
    }
    // 指定した取得済みの枝そのものを更新した場合だけ、参照元の新しい先頭を認める。
    let mut after = expected.clone();
    if after.from.reference == reference {
        after.from.commit = commit.clone();
    }
    if plan(ws, after.selected()).await.as_ref() != Ok(&after) {
        return Err(CHANGED.into());
    }
    Ok(commit)
}

pub(super) async fn verify(
    ws: &Path,
    base: Option<&Base>,
    fetched: &Fetched,
) -> Result<String, String> {
    if fetched.plan.selected() != base
        || !valid_names(&fetched.plan.remote, &fetched.plan.branch)
        || downloaded(ws, &fetched.plan).await.as_deref() != Ok(fetched.commit.as_str())
    {
        return Err(CHANGED.into());
    }
    Ok(fetched.commit.clone())
}

#[tauri::command]
pub(super) async fn worktree_origin_plan(
    workspace: String,
    base: Option<Base>,
) -> Result<RemoteStart, String> {
    plan(Path::new(&workspace), base.as_ref()).await
}

#[tauri::command]
pub(super) async fn worktree_origin_fetch(
    workspace: String,
    expected: RemoteStart,
) -> Result<String, String> {
    let _guard = branch_switch::WRITE
        .try_lock()
        .map_err(|_| "BRANCH_SHARED")?;
    fetch(Path::new(&workspace), expected).await
}

// 手動取得には適用しない。自動取得は現在の作業場所の、照合済みの追跡先だけ。
#[tauri::command]
pub(super) async fn background_git_fetch(
    window: tauri::WebviewWindow,
    workspace: String,
    expected: RemoteStart,
    pause_battery: bool,
    pause_saving: bool,
) -> Result<String, String> {
    if window.label() != "main" {
        return Err("BACKGROUND_WINDOW".into());
    }
    let _guard = branch_switch::WRITE
        .try_lock()
        .map_err(|_| "BRANCH_SHARED")?;
    let ws = Path::new(&workspace);
    automatic(ws, expected, || async {
        let power = super::background_power::background_power()
            .await
            .map_err(|_| "POWER_UNKNOWN")?;
        if let Some(reason) = power.pause(pause_battery, pause_saving) {
            return Err(reason);
        }
        if !window.is_visible().unwrap_or(false) || window.is_minimized().unwrap_or(true) {
            return Err("BACKGROUND_HIDDEN");
        }
        Ok(())
    })
    .await
}

async fn automatic<F, G>(ws: &Path, expected: RemoteStart, ready: F) -> Result<String, String>
where
    F: FnOnce() -> G,
    G: std::future::Future<Output = Result<(), &'static str>>,
{
    if !expected.current || plan(ws, None).await.as_ref() != Ok(&expected) {
        return Err(CHANGED.into());
    }
    ready().await?;
    download(ws, expected).await
}

async fn fetch(ws: &Path, expected: RemoteStart) -> Result<String, String> {
    if plan(ws, expected.selected()).await.as_ref() != Ok(&expected) {
        return Err(CHANGED.into());
    }
    download(ws, expected).await
}

async fn download(ws: &Path, expected: RemoteStart) -> Result<String, String> {
    branch_switch::download_from(ws, &expected.remote, &expected.branch)
        .await
        .map_err(|_| NETWORK)?;
    downloaded(ws, &expected).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{git_out, prepare_in};
    use std::fs;

    async fn git(p: &Path, args: &[&str]) -> String {
        let mut cmd = vec![
            "-c",
            "core.hooksPath=/dev/null",
            "-c",
            "commit.gpgsign=false",
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
        ];
        cmd.extend_from_slice(args);
        git_out(p, &cmd).await.unwrap()
    }
    async fn commit(dir: &Path, text: &str) -> String {
        fs::write(dir.join("work.txt"), text).unwrap();
        git(dir, &["add", "work.txt"]).await;
        git(dir, &["commit", "-qm", text]).await;
        git(dir, &["rev-parse", "HEAD"]).await
    }

    struct Local {
        _dir: tempfile::TempDir,
        ws: std::path::PathBuf,
        other: std::path::PathBuf,
        start: String,
        next: String,
    }
    impl Local {
        // 取得先も使い捨ての手元の Git。外部への接続も既存リポジトリの変更も不要。
        async fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            let ws = dir.path().join("local");
            let other = dir.path().join("separate folder");
            for p in [&ws, &other] {
                fs::create_dir(p).unwrap();
                git(p, &["init", "-qb", "main"]).await;
            }
            let start = commit(&other, "first").await;
            git(&ws, &["remote", "add", "origin", other.to_str().unwrap()]).await;
            git(
                &ws,
                &["fetch", "--no-tags", "--no-recurse-submodules", "origin"],
            )
            .await;
            git(
                &ws,
                &["checkout", "-q", "--no-track", "-b", "main", "origin/main"],
            )
            .await;
            let next = commit(&other, "second").await;
            Self {
                _dir: dir,
                ws,
                other,
                start,
                next,
            }
        }
    }

    #[tokio::test]
    async fn untracked_local_uses_same_name_and_creates_without_changing_source() {
        let r = Local::new().await;
        fs::write(r.ws.join("work.txt"), "editing").unwrap();
        let p = plan(&r.ws, None).await.unwrap();
        assert_eq!((p.remote.as_str(), p.branch.as_str()), ("origin", "main"));
        assert_eq!(p.from.commit, r.start);
        assert!(!serde_json::to_string(&p)
            .unwrap()
            .contains("separate folder"));
        assert_eq!(git(&r.ws, &["rev-parse", "origin/main"]).await, r.start);
        let commit = fetch(&r.ws, p.clone()).await.unwrap();
        assert_eq!(commit, r.next);
        let root = r._dir.path().join("out");
        fs::create_dir(&root).unwrap();
        let info = prepare_in(
            root,
            r.ws.to_string_lossy().into_owned(),
            "abc".into(),
            "chat".into(),
            worktree_plan::Options {
                origin: Some(Fetched { plan: p, commit }),
                ..Default::default()
            },
        )
        .await
        .unwrap();
        assert_eq!(info.start, r.next);
        assert_eq!(
            fs::read_to_string(Path::new(&info.workspace).join("work.txt")).unwrap(),
            "second"
        );
        assert_eq!(git(&r.ws, &["rev-parse", "HEAD"]).await, r.start);
        assert_eq!(
            fs::read_to_string(r.ws.join("work.txt")).unwrap(),
            "editing"
        );
    }

    #[tokio::test]
    async fn honors_named_tracking_branch_and_checks_before_writing() {
        let r = Local::new().await;
        git(&r.ws, &["remote", "rename", "origin", "team"]).await;
        git(&r.ws, &["branch", "feature/執筆", "--track", "team/main"]).await;
        let base = Base {
            reference: "refs/heads/feature/執筆".into(),
            commit: r.start,
        };
        let p = plan(&r.ws, Some(&base)).await.unwrap();
        assert!(!p.current);
        assert_eq!((p.remote.as_str(), p.branch.as_str()), ("team", "main"));
        let commit = fetch(&r.ws, p.clone()).await.unwrap();
        let f = Fetched { plan: p, commit };
        assert_eq!(verify(&r.ws, Some(&base), &f).await.unwrap(), r.next);
        assert!(verify(&r.ws, None, &f).await.is_err());
        git(
            &r.ws,
            &["update-ref", "refs/remotes/team/main", &base.commit],
        )
        .await;
        assert_eq!(verify(&r.ws, Some(&base), &f).await.unwrap_err(), CHANGED);
    }

    #[tokio::test]
    async fn an_explicit_cached_branch_can_be_refreshed_without_accepting_a_different_ref() {
        let r = Local::new().await;
        let mut base = Base {
            reference: "refs/remotes/origin/main".into(),
            commit: r.start,
        };
        let p = plan(&r.ws, Some(&base)).await.unwrap();
        let commit = fetch(&r.ws, p.clone()).await.unwrap();
        let f = Fetched { plan: p, commit };
        assert_eq!(verify(&r.ws, Some(&base), &f).await.unwrap(), r.next);
        base.reference = "refs/heads/main".to_owned();
        assert!(verify(&r.ws, Some(&base), &f).await.is_err());
        assert!(verify(&r.ws, None, &f).await.is_err());
    }

    #[tokio::test]
    async fn refuses_switched_source_changed_destination_missing_branch_and_detached_head() {
        let r = Local::new().await;
        let p = plan(&r.ws, None).await.unwrap();
        git(&r.ws, &["checkout", "-qb", "next"]).await;
        assert_eq!(fetch(&r.ws, p.clone()).await.unwrap_err(), CHANGED);
        let missing = plan(&r.ws, None).await.unwrap();
        assert_eq!(fetch(&r.ws, missing).await.unwrap_err(), NETWORK);
        git(&r.ws, &["checkout", "-q", "main"]).await;
        git(
            &r.ws,
            &["remote", "set-url", "origin", r.ws.to_str().unwrap()],
        )
        .await;
        assert_eq!(fetch(&r.ws, p).await.unwrap_err(), CHANGED);
        git(&r.ws, &["checkout", "-q", "--detach"]).await;
        assert_eq!(plan(&r.ws, None).await.unwrap_err(), UNAVAILABLE);
        assert_eq!(git(&r.other, &["rev-parse", "HEAD"]).await, r.next);
    }

    #[test]
    fn supports_plain_names_and_excludes_ambiguous_display_and_options() {
        assert!(valid_names("project-2", "feature/日本語"));
        for name in ["", "-a", "foo/bar", ".", "x y"] {
            assert!(!valid_names(name, "main"));
        }
        for name in ["", "HEAD", "foo/HEAD", "--all", "a\nb", "a\u{202e}b"] {
            assert!(!valid_names("origin", name));
        }
    }

    #[tokio::test]
    async fn background_only_updates_the_confirmed_tracking_branch_when_awake() {
        let r = Local::new().await;
        let p = plan(&r.ws, None).await.unwrap();
        let work = r.ws.join("work.txt");
        fs::write(&work, "editing").unwrap();
        for bad in [
            RemoteStart {
                current: false,
                ..p.clone()
            },
            RemoteStart {
                location: "other".into(),
                ..p.clone()
            },
            RemoteStart {
                branch: "other".into(),
                ..p.clone()
            },
        ] {
            assert_eq!(
                automatic(&r.ws, bad, || async { panic!("照合前の取得") }).await,
                Err(CHANGED.into())
            );
        }
        for reason in [
            "POWER_LOCKED",
            "POWER_SAVING",
            "POWER_BATTERY",
            "BACKGROUND_HIDDEN",
        ] {
            assert_eq!(
                automatic(&r.ws, p.clone(), || async { Err(reason) }).await,
                Err(reason.into())
            );
        }
        assert_eq!(git(&r.ws, &["rev-parse", "origin/main"]).await, r.start);
        assert_eq!(
            automatic(&r.ws, p, || async { Ok(()) }).await.unwrap(),
            r.next
        );
        assert_eq!(git(&r.ws, &["rev-parse", "origin/main"]).await, r.next);
        assert_eq!(git(&r.ws, &["rev-parse", "HEAD"]).await, r.start);
        assert_eq!(fs::read_to_string(work).unwrap(), "editing");
    }
}
