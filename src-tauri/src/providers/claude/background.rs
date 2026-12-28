//! 作業の途中で強制中断を招かないよう、起動時に背景実行の禁止指定を調べる。
//! 値は解釈も保存もせず、指定がある場合や設定を判別できない場合は通常の追送に戻す。
use serde::{de::IgnoredAny, Deserialize};
use std::path::{Path, PathBuf};

#[derive(Deserialize, Default)]
struct Flags {
    #[serde(rename = "CLAUDE_CODE_DISABLE_BACKGROUND_TASKS")]
    disabled: Option<IgnoredAny>,
}

#[derive(Deserialize)]
struct Settings {
    #[serde(default)]
    env: Flags,
}

fn allows(root: &Path, parts: &[&str]) -> bool {
    match crate::mcp_names::file_at(root, parts) {
        Ok(None) => true,
        Ok(Some(bytes)) => {
            serde_json::from_slice::<Settings>(&bytes).is_ok_and(|s| s.env.disabled.is_none())
        }
        Err(_) => false,
    }
}

fn configured(user: &Path, workspace: &Path) -> bool {
    if !user.is_absolute() || !workspace.is_absolute() || !allows(user, &["settings.json"]) {
        return false;
    }
    let project = workspace.ancestors().find(|p| p.join(".git").exists());
    [Some(workspace), project.filter(|p| *p != workspace)]
        .into_iter()
        .flatten()
        .all(|p| {
            allows(p, &[".claude", "settings.json"])
                && allows(p, &[".claude", "settings.local.json"])
        })
}

pub(super) async fn enabled(workspace: Option<&str>) -> bool {
    if std::env::var_os("CLAUDE_CODE_DISABLE_BACKGROUND_TASKS").is_some() {
        return false;
    }
    let home = crate::cli_profile::folder("claude")
        .or_else(|| std::env::var_os("CLAUDE_CONFIG_DIR").map(PathBuf::from))
        .or_else(|| dirs::home_dir().map(|h| h.join(".claude")));
    let cwd = workspace
        .map(PathBuf::from)
        .or_else(|| std::env::current_dir().ok());
    let (Some(home), Some(cwd)) = (home, cwd) else {
        return false;
    };
    tokio::task::spawn_blocking(move || {
        #[cfg(windows)]
        let policy = Path::new(r"C:\Program Files\ClaudeCode");
        #[cfg(target_os = "macos")]
        let policy = Path::new("/Library/Application Support/ClaudeCode");
        #[cfg(not(any(windows, target_os = "macos")))]
        let policy = Path::new("/etc/claude-code");
        // 管理された設定の合成結果は CLI だけが知っている。
        !policy
            .join("managed-settings.json")
            .try_exists()
            .unwrap_or(true)
            && !policy
                .join("managed-settings.d")
                .try_exists()
                .unwrap_or(true)
            && configured(&home, &cwd)
    })
    .await
    .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn user_project_and_local_flags_prevent_backgrounding() {
        let root = tempfile::tempdir().unwrap();
        let user = root.path().join("profile");
        let project = root.path().join("work");
        let cwd = project.join("sub");
        for path in [
            user.clone(),
            project.join(".git"),
            project.join(".claude"),
            cwd.join(".claude"),
        ] {
            fs::create_dir_all(path).unwrap();
        }
        assert!(configured(&user, &cwd));
        for file in [
            user.join("settings.json"),
            project.join(".claude/settings.json"),
            project.join(".claude/settings.local.json"),
            cwd.join(".claude/settings.local.json"),
        ] {
            for invalid in [
                r#"{"env":{"CLAUDE_CODE_DISABLE_BACKGROUND_TASKS":"1"}}"#,
                "{",
                r#"{"env":1}"#,
            ] {
                fs::write(&file, invalid).unwrap();
                assert!(!configured(&user, &cwd));
            }
            fs::write(file, r#"{"env":{"OTHER":1}}"#).unwrap();
            assert!(configured(&user, &cwd));
        }
    }
}
