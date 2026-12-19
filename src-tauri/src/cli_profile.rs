//! 本人が選んだ設定フォルダを、その担当を動かす公式 CLI の子プロセスだけに渡す。
//! 会話には登録番号だけを保存する。ログイン情報は開かない。追加の道具の名前を調べる処理には選んだ場所を渡す。
use crate::providers::claude_sdk::plain_path;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    future::Future,
    path::{Path, PathBuf},
};
use tauri::{Manager, WebviewWindow};
use tokio::{process::Command, sync::Mutex};

pub(crate) mod google;
mod startup;
pub(crate) use startup::conversation as conversation_options;
mod manage;
pub(crate) use manage::*;
#[cfg(test)]
mod tests;

const CLEAN: &[&str] = &[
    "OPENAI_API_KEY",
    "CODEX_API_KEY",
    "OPENAI_BASE_URL",
    "CODEX_THREAD_ID",
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_BASE_URL",
    "CLAUDE_CODE_OAUTH_TOKEN",
    "CLAUDE_CODE_USE_BEDROCK",
    "CLAUDE_CODE_USE_VERTEX",
    "CLAUDE_CODE_USE_FOUNDRY",
    "CLAUDE_CODE_PROJECT_DIR_NAME",
    "CLAUDE_CODE_SESSION_ID",
    "CLAUDE_CONFIG_DIR",
    "CODEX_HOME",
];
const FAILED: &str = "CLI_PROFILE_UNAVAILABLE";
const MAX: usize = 16;
static WRITE: Mutex<()> = Mutex::const_new(());

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Profile {
    id: String,
    nonce: String,
    provider: String,
    name: String,
    folder: PathBuf,
    program: Option<PathBuf>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    google: Option<google::Google>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    startup: Vec<startup::OptionId>,
}

fn label(name: &str) -> bool {
    name.trim() == name
        && (1..=24).contains(&name.chars().count())
        && name
            .chars()
            .all(|c| c.is_alphanumeric() || " -_.・（）()".contains(c))
}
fn hex(text: &str) -> bool {
    text.len() == 64
        && text
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
fn local(path: &Path) -> bool {
    path.is_absolute()
        && path.parent().is_some()
        && path.to_str().is_some_and(|s| {
            s.len() <= 4096
                && !s.starts_with(r"\\")
                && !s.starts_with("//")
                && !s.chars().any(|c| {
                    c.is_control() || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}')
                })
        })
}
fn canonical(path: &Path) -> Result<PathBuf, String> {
    if !local(path) {
        return Err(FAILED.into());
    }
    let target = plain_path(&path.canonicalize().map_err(|_| FAILED)?);
    if !local(&target) {
        return Err(FAILED.into());
    }
    Ok(target)
}
fn valid_program(path: &Path, provider: &str) -> bool {
    if cfg!(windows) {
        path.file_name()
            .and_then(|s| s.to_str())
            .is_some_and(|name| name.eq_ignore_ascii_case(&format!("{provider}.exe")))
    } else {
        path.file_name().is_some_and(|file| file == provider)
    }
}

// フォルダの内容は CLI 自身が書き換える。フォルダそのものの入れ替えと実行ファイルの更新を検出する。
fn identity(path: &Path, program: bool) -> Result<String, String> {
    if canonical(path)? != path {
        return Err(FAILED.into());
    }
    let m = path.symlink_metadata().map_err(|_| FAILED)?;
    if !(if program { m.is_file() } else { m.is_dir() }) {
        return Err(FAILED.into());
    }
    #[cfg(unix)]
    let key = {
        use std::os::unix::fs::MetadataExt;
        if program && m.mode() & 0o111 == 0 {
            return Err(FAILED.into());
        }
        format!("{}-{}", m.dev(), m.ino())
    };
    #[cfg(not(unix))]
    let key = format!("{:?}", m.created().map_err(|_| FAILED)?);
    Ok(if program {
        format!("{key}-{}-{:?}", m.len(), m.modified().map_err(|_| FAILED)?)
    } else {
        key
    })
}

impl Profile {
    pub(crate) fn display_name(&self) -> &str { &self.name }
    fn shape(&self) -> bool {
        google::eligible(&self.provider, self.google.as_ref(), self.program.is_some())
            && startup::valid(&self.provider, &self.startup)
            && label(&self.name)
            && hex(&self.nonce)
            && local(&self.folder)
            && self
                .program
                .as_ref()
                .is_none_or(|p| local(p) && valid_program(p, &self.provider))
    }
    fn binding(&self) -> Result<String, String> {
        if !self.shape() {
            return Err(FAILED.into());
        }
        let home = identity(&self.folder, false)?;
        let app = self
            .program
            .as_ref()
            .map(|p| identity(p, true))
            .transpose()?;
        let raw = serde_json::to_vec(&(
            &self.nonce,
            &self.provider,
            &self.name,
            &self.folder,
            home,
            &self.program,
            app,
        ))
        .map_err(|_| FAILED)?;
        let mut digest = Sha256::new();
        digest.update(raw);
        if let Some(route) = &self.google {
            digest.update(serde_json::to_vec(route).map_err(|_| FAILED)?);
        }
        if !self.startup.is_empty() {
            digest.update(serde_json::to_vec(&self.startup).map_err(|_| FAILED)?);
        }
        Ok(format!("{:x}", digest.finalize()))
    }
    fn verify(&self) -> Result<(), String> {
        if !hex(&self.id) || self.binding()? != self.id {
            return Err(FAILED.into());
        }
        Ok(())
    }
    fn apply(&self, cmd: &mut Command) {
        let key = if self.provider == "codex" {
            "CODEX_HOME"
        } else {
            "CLAUDE_CONFIG_DIR"
        };
        for &item in CLEAN {
            cmd.env_remove(item);
        }
        cmd.env(key, &self.folder);
    }
}

fn store_file(window: &WebviewWindow) -> Result<PathBuf, String> {
    Ok(window
        .app_handle()
        .path()
        .app_local_data_dir()
        .map_err(|_| FAILED)?
        .join("cli-profiles.json"))
}
fn load(file: &Path) -> Result<Vec<Profile>, String> {
    use std::io::Read;
    let mut f = match std::fs::File::open(file) {
        Ok(f) => f.take(256 * 1024 + 1),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(vec![]),
        Err(_) => return Err(FAILED.into()),
    };
    let mut data = Vec::new();
    f.read_to_end(&mut data).map_err(|_| FAILED)?;
    if data.len() > 256 * 1024 {
        return Err(FAILED.into());
    }
    let list: Vec<Profile> = serde_json::from_slice(&data).map_err(|_| FAILED)?;
    if list.len() > MAX
        || list.iter().enumerate().any(|(i, p)| {
            !p.shape()
                || !hex(&p.id)
                || list[..i].iter().any(|q| {
                    p.id == q.id
                        || (p.provider == q.provider
                            && p.name.to_lowercase() == q.name.to_lowercase())
                })
        })
    {
        return Err(FAILED.into());
    }
    Ok(list)
}
fn lookup(file: &Path, provider: &str, id: &str) -> Result<Profile, String> {
    if !hex(id) {
        return Err(FAILED.into());
    }
    let item = load(file)?
        .into_iter()
        .find(|p| p.id == id && p.provider == provider)
        .ok_or(FAILED)?;
    item.verify()?;
    Ok(item)
}
pub(crate) fn resolve(
    window: &WebviewWindow,
    provider: &str,
    id: Option<&str>,
) -> Result<Option<Profile>, String> {
    id.map(|id| lookup(&store_file(window)?, provider, id))
        .transpose()
}

// 複数の会話が同時に動くので、親プロセスの環境も別の担当の環境も変更しない。
// CLI を組み立てるタスクだけで有効。別タスクの監視・端末・Git には継承しない。
tokio::task_local! {static SELECTED: Profile;}
pub(crate) async fn scope<T>(profile: Option<Profile>, job: impl Future<Output = T>) -> T {
    match profile {
        Some(p) => SELECTED.scope(p, job).await,
        None => job.await,
    }
}
pub(crate) fn selected(program: &str) -> bool {
    SELECTED
        .try_with(|p| p.provider == program)
        .unwrap_or(false)
}
pub(crate) fn folder(name: &str) -> Option<PathBuf> {
    SELECTED
        .try_with(|p| (p.provider == name).then(|| p.folder.clone()))
        .ok()
        .flatten()
}

#[tauri::command]
pub(crate) async fn profile_mcp_names(
    window: WebviewWindow,
    provider: String,
    id: String,
    workspace: Option<String>,
) -> Result<crate::mcp_names::Names, String> {
    if !matches!(provider.as_str(), "codex" | "claude") {
        return Err(FAILED.into());
    }
    let profile = resolve(&window, &provider, Some(&id))?;
    scope(
        profile,
        crate::mcp_names::agent_mcp_names(provider, workspace),
    )
    .await
}

pub(crate) fn program(name: &str) -> Option<PathBuf> {
    SELECTED
        .try_with(|p| {
            if p.provider == name {
                p.program.clone()
            } else {
                None
            }
        })
        .ok()
        .flatten()
}
pub(crate) fn configure(name: &str, cmd: &mut Command) {
    let _ = SELECTED.try_with(|p| {
        if p.provider == name {
            p.apply(cmd)
        }
    });
}
pub(crate) async fn signed_in(provider: &str) -> Result<(), String> {
    if selected(provider) && provider != "antigravity" {
        crate::short_text::subscription_ready(provider)
            .await
            .map_err(|_| "CLI_PROFILE_LOGIN".to_string())?;
    }
    Ok(())
}

pub(crate) fn login_terminal(cmd: &mut portable_pty::CommandBuilder) {
    let _ = SELECTED.try_with(|p| {
        if p.provider == "claude" {
            for &key in CLEAN {
                cmd.env_remove(key);
            }
            cmd.env("CLAUDE_CONFIG_DIR", &p.folder);
        }
    });
}

// 別の設定を使うときは WSL・API キーを混ぜない。既定のフォルダへの切り替えもしない。
pub(crate) fn check_mode(id: Option<&str>, place: Option<&str>, auth: &str) -> Result<(), String> {
    if id.is_some() && (place.is_some() || auth != "subscription") {
        Err("CLI_PROFILE_MODE".into())
    } else {
        Ok(())
    }
}

#[tauri::command]
pub(crate) async fn profile_models(
    window: WebviewWindow,
    provider: String,
    id: String,
    online: bool,
    requested: Option<String>,
) -> Result<crate::model_catalog::Catalog, String> {
    if !matches!(provider.as_str(), "codex" | "claude") {
        return Err(FAILED.into());
    }
    let profile = resolve(&window, &provider, Some(&id))?;
    let _guard = crate::cli_maintenance::start(&provider)?;
    scope(profile, async {
        if online {
            signed_in(&provider).await?;
            crate::model_catalog::online::agent_connected_models(provider, None).await
        } else {
            crate::model_catalog::read(&provider, requested.as_deref(), None).await
        }
    })
    .await
}
