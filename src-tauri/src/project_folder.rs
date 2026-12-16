//! 名前だけでプロジェクトを始めるときのフォルダを、ホームの下の UNICREW に作る。
//! T3 Code 64fe9a63 apps/server/src/project/ManagedProjectFolders.ts の流れ（番号を足して名前を取る・
//! 最初のコミットまで用意する）を参照。日本語の名前は消さずに残し、Git が無くてもフォルダは作る。
//! Copyright (c) 2026 T3 Tools Inc. (MIT, THIRD_PARTY_LICENSES/t3code/LICENSE)
use std::{
    fs,
    io::ErrorKind,
    path::{Path, PathBuf},
    process::Stdio,
    time::Duration,
};

const PATH: &str = "PROJECT_PATH";
const CHANGED: &str = "PROJECT_CHANGED";
const LENGTH: usize = 60;

/// プロジェクトの名前から、どの OS でも使えるフォルダ名を作る。
fn leaf(name: &str) -> String {
    let mut out = String::new();
    for c in name.trim().chars() {
        let hidden = matches!(c, '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}');
        let c = if c.is_whitespace() || c.is_control() || hidden || "<>:\"/\\|?*'`$%&;!^~#".contains(c) { '-' } else { c };
        if c == '-' && out.ends_with('-') {
            continue;
        }
        if out.chars().count() == LENGTH {
            break;
        }
        out.push(c);
    }
    let out = out.trim_matches(['.', '-', ' ']);
    if out.is_empty() {
        return "project".into();
    }
    let head = out.split('.').next().unwrap_or("").to_ascii_lowercase();
    let device = matches!(head.as_str(), "con" | "prn" | "aux" | "nul" | "conin$" | "conout$")
        || ((head.starts_with("com") || head.starts_with("lpt")) && head.chars().count() == 4);
    if device { format!("project-{out}") } else { out.into() }
}

/// まだ使われていない場所。
fn vacant(base: &Path, name: &str) -> Result<PathBuf, &'static str> {
    let leaf = leaf(name);
    for n in 1..=100 {
        let path = base.join(if n == 1 { leaf.clone() } else { format!("{leaf}-{n}") });
        match fs::symlink_metadata(&path) {
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(path),
            Err(_) => return Err(PATH),
            Ok(_) => {}
        }
    }
    Err(PATH)
}

/// 見せた場所と同じ所にだけ作る。間に誰かが同じ名前を使っていたら、見せ直す。
fn reserve(base: &Path, name: &str, shown: &str) -> Result<PathBuf, &'static str> {
    let path = vacant(base, name)?;
    if path.to_str() != Some(shown) {
        return Err(CHANGED);
    }
    fs::create_dir_all(base).map_err(|_| PATH)?;
    fs::create_dir(&path).map_err(|e| if e.kind() == ErrorKind::AlreadyExists { CHANGED } else { PATH })?;
    Ok(path)
}

async fn git(folder: &Path, args: &[&str]) -> Option<String> {
    let mut cmd = super::repository_start::command(folder);
    cmd.args(["-c", "commit.gpgsign=false"]).args(args).stdout(Stdio::piped());
    let out = tokio::time::timeout(Duration::from_secs(20), cmd.output()).await.ok()?.ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).trim().to_owned())
}

/// 変更の記録・巻き戻し・別フォルダがすぐ使えるよう、空のコミットまで用意する。
/// Git が無い・名前の設定が無いなど、どこかで止まったら、作りかけの .git だけを消して普通のフォルダにする。
async fn start_history(folder: &Path) -> bool {
    let branch = git(folder, &["config", "--get", "init.defaultBranch"]).await.filter(|b| !b.is_empty());
    let first = format!("--initial-branch={}", branch.as_deref().unwrap_or("main"));
    let ready = git(folder, &["init", "--quiet", "--template=", &first]).await.is_some()
        && git(folder, &["commit", "--quiet", "--allow-empty", "--no-verify", "-m", "Initial commit"]).await.is_some();
    if !ready {
        let _ = fs::remove_dir_all(folder.join(".git"));
    }
    ready
}

fn base() -> Result<PathBuf, &'static str> {
    dirs::home_dir().filter(|p| p.is_absolute()).map(|p| p.join("UNICREW")).ok_or(PATH)
}

/// 作る前に、できる場所を見せる。何も書かない。
#[tauri::command]
pub(super) async fn plan_project_folder(name: String) -> Result<String, &'static str> {
    vacant(&base()?, &name)?.to_str().map(str::to_owned).ok_or(PATH)
}

#[tauri::command]
pub(super) async fn create_project_folder(name: String, path: String) -> Result<String, &'static str> {
    let folder = reserve(&base()?, &name, &path)?;
    start_history(&folder).await;
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_becomes_a_folder_any_system_can_hold() {
        for (name, want) in [
            ("家計簿アプリ", "家計簿アプリ"),
            ("  My  New App ", "My-New-App"),
            ("a/b\\c:d*e", "a-b-c-d-e"),
            ("../..", "project"),
            ("-rf", "rf"),
            (".git", "git"),
            ("終わり。.", "終わり。"),
            ("", "project"),
            ("CON", "project-CON"),
            ("com1.txt", "project-com1.txt"),
            ("$(calc)", "(calc)"),
            ("x\u{202e}y", "x-y"),
        ] {
            assert_eq!(leaf(name), want, "{name}");
        }
        assert_eq!(leaf(&"長".repeat(200)).chars().count(), LENGTH);
    }

    #[test]
    fn only_the_shown_place_is_made_and_nothing_is_overwritten() {
        let tmp = tempfile::tempdir().unwrap();
        let base = tmp.path().join("UNICREW");
        let first = vacant(&base, "本 棚").unwrap();
        assert!(!base.exists());
        assert_eq!(reserve(&base, "本 棚", first.to_str().unwrap()).unwrap(), base.join("本-棚"));
        fs::write(first.join("a.txt"), "keep").unwrap();
        // 見せた後に同じ名前ができていたら、作らずに見せ直す。
        assert_eq!(reserve(&base, "本 棚", first.to_str().unwrap()), Err(CHANGED));
        assert_eq!(reserve(&base, "本 棚", tmp.path().join("other").to_str().unwrap()), Err(CHANGED));
        let second = vacant(&base, "本 棚").unwrap();
        assert_eq!(second, base.join("本-棚-2"));
        reserve(&base, "本 棚", second.to_str().unwrap()).unwrap();
        assert_eq!(fs::read_to_string(first.join("a.txt")).unwrap(), "keep");
    }

    #[tokio::test]
    async fn a_new_folder_has_a_first_commit_or_no_repository_at_all() {
        let tmp = tempfile::tempdir().unwrap();
        fs::write(tmp.path().join("note.txt"), "x").unwrap();
        let ready = start_history(tmp.path()).await;
        assert_eq!(ready, tmp.path().join(".git").exists());
        if ready {
            assert!(git(tmp.path(), &["rev-parse", "--verify", "HEAD"]).await.is_some());
            // 中にあるファイルは、勝手に記録しない。
            assert_eq!(git(tmp.path(), &["ls-files"]).await.as_deref(), Some(""));
        }
        assert_eq!(fs::read_to_string(tmp.path().join("note.txt")).unwrap(), "x");
        // 使えない Git の代わりに、途中で失敗する場所で確かめる。
        let broken = tempfile::tempdir().unwrap();
        fs::write(broken.path().join(".git"), "not a repository").unwrap();
        assert!(!start_history(broken.path()).await);
    }
}
