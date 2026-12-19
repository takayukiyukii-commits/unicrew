//! Google で料金が発生し得る接続は本人が登録したものに限定する。
//! 通常の個人ログインとの相互切り替え、環境の鍵や指定されていないプロジェクトの継承はしない。
use super::*;
use crate::providers::{acp_transport, antigravity};
use crate::ui_lang::tr;

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum Google {
    Gemini,
    Platform { project: String, location: String },
}

fn cloud_label(s: &str, min: usize, max: usize) -> bool {
    (min..=max).contains(&s.len())
        && s.as_bytes()[0].is_ascii_lowercase()
        && !s.ends_with('-')
        && s.bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}
impl Google {
    pub(super) fn valid(&self) -> bool {
        match self {
            Self::Gemini => true,
            Self::Platform { project, location } => {
                cloud_label(project, 6, 30)
                    && (location == "global"
                        || (cloud_label(location, 4, 35)
                            && location.contains('-')
                            && location.as_bytes().last().is_some_and(u8::is_ascii_digit)))
            }
        }
    }
    pub(super) fn kind(&self) -> &'static str {
        match self {
            Self::Gemini => "gemini",
            Self::Platform { .. } => "platform",
        }
    }
    pub(super) fn label(&self) -> String {
        match self {
            Self::Gemini => "Gemini API".into(),
            Self::Platform { project, location } => {
                format!("Google Cloud · {project} · {location}")
            }
        }
    }
    fn method(&self) -> &'static str {
        match self {
            Self::Gemini => "gemini-api-key",
            Self::Platform { .. } => "agent-platform",
        }
    }
    fn apply(&self, cmd: &mut Command, folder: &Path, key: Option<&str>) -> Result<(), String> {
        if !self.valid() || !folder.is_absolute() {
            return Err(FAILED.into());
        }
        cmd.arg("--gemini-dir")
            .arg(folder)
            .args([
                "--app-data-dir",
                "antigravity-acp",
                "--include-default-customizations=false",
            ])
            .env("GEMINI_HOME", folder);
        match (self, key) {
            (Self::Gemini, Some(secret)) if !secret.is_empty() => {
                cmd.env("GEMINI_API_KEY", secret);
            }
            (Self::Platform { project, location }, None) => {
                cmd.env("GOOGLE_CLOUD_PROJECT", project)
                    .env("GOOGLE_CLOUD_LOCATION", location);
            }
            _ => return Err(FAILED.into()),
        }
        Ok(())
    }
}

pub(super) fn eligible(provider: &str, google: Option<&Google>, custom: bool) -> bool {
    match (provider, google) {
        ("antigravity", Some(route)) => !custom && route.valid(),
        ("codex" | "claude", None) => true,
        _ => false,
    }
}

pub(crate) async fn command() -> Result<(Command, &'static str), String> {
    let profile = SELECTED.try_with(Clone::clone).ok();
    let mut cmd = antigravity::acp_command();
    let Some(profile) = profile else {
        if crate::provider_account::signed_in().await != Some(true) {
            return Err("LOGIN".into());
        }
        return Ok((cmd, antigravity::AUTH_METHOD));
    };
    let google = profile.google.as_ref().ok_or(FAILED)?;
    let key = if matches!(google, Google::Gemini) {
        Some(
            crate::user_keys::resolve(crate::user_keys::Slot::Gemini)
                .await
                .map_err(|_| "CLI_PROFILE_KEY")?,
        )
    } else {
        None
    };
    profile.verify()?;
    google.apply(&mut cmd, &profile.folder, key.as_ref().map(|k| k.as_str()))?;
    Ok((cmd, google.method()))
}

fn model_id(model: &str) -> Result<&str, String> {
    model
        .strip_prefix("uc-acp:")
        .filter(|m| acp_transport::models::valid_id(m))
        .ok_or_else(|| "CLI_PROFILE_MODEL".into())
}

async fn review(window: &WebviewWindow, profile: &Profile, detail: String) -> Result<(), String> {
    let google = profile.google.as_ref().ok_or(FAILED)?;
    if !cfg!(desktop) || window.label() != "main" {
        return Err("CLI_PROFILE_PAID".into());
    }
    let target = google.label();
    let verified = lookup(&store_file(window)?, "antigravity", &profile.id)?;
    if verified != *profile {
        return Err(FAILED.into());
    }
    let msg = format!(
        "{}\n{}\n\n{}",
        target,
        tr(
            "契約に応じて料金が発生します。公式 CLI で Google に接続します。",
            "The official CLI will connect to Google. Charges may apply under your plan."
        ),
        detail
    );
    manage::confirm(window, profile, msg).await?;
    if lookup(&store_file(window)?, "antigravity", &profile.id)? != verified {
        return Err(FAILED.into());
    }
    Ok(())
}

pub(crate) async fn start(
    window: &WebviewWindow,
    profile: Option<&Profile>,
    req: &crate::AgentStartRequest,
) -> Result<(), String> {
    let Some(profile) = profile.filter(|p| p.google.is_some()) else {
        return Ok(());
    };
    if req.permission_mode != "ask"
        || req.auth_mode != "subscription"
        || !req.tool_switches.empty()
        || req.prompt_suggestions
        || req.mcp_apps
        || req.wsl_distro.is_some()
    {
        return Err("CLI_PROFILE_PAID".into());
    }
    let model = model_id(&req.model)?;
    let folder = req
        .workspace
        .as_ref()
        .filter(|s| Path::new(s.as_str()).is_absolute())
        .ok_or(FAILED)?;
    let extra = if req.resume_cli_session_id.is_some() {
        tr(
            "この接続先の会話を再開します。",
            "Resume the conversation on this connection.",
        )
    } else {
        tr("新しい会話を開きます。", "Start a new conversation.")
    };
    review(
        window,
        profile,
        format!(
            "{model}\n{folder}\n{extra}\n{}",
            tr(
                "依頼の送信前にもう一度確認します。",
                "You’ll be asked again before sending."
            )
        ),
    )
    .await
}

pub(crate) async fn send(
    window: &WebviewWindow,
    profile: Option<&Profile>,
    text: &str,
    plain: bool,
) -> Result<(), String> {
    let Some(profile) = profile.filter(|p| p.google.is_some()) else {
        return Ok(());
    };
    if !plain || text.trim().is_empty() {
        return Err("CLI_PROFILE_PAID".into());
    }
    let n = text.chars().count();
    review(window,profile,tr("担当への指示・作業場所の情報を含む今回の依頼（{n}文字）を送りますか？ このやり取り中に道具を許可すると、その結果も共有されます。",
        "Send this request ({n} characters), including instructions and workspace information? Results of tools you approve during this turn are shared too.").replace("{n}",&n.to_string())).await
}

pub(super) async fn inspect(
    window: &WebviewWindow,
    profile: Profile,
    folder: PathBuf,
    model: Option<String>,
) -> Result<Vec<String>, String> {
    if model
        .as_deref()
        .is_some_and(|m| !acp_transport::models::valid_id(m))
        || !folder.is_absolute()
        || !folder.is_dir()
    {
        return Err(FAILED.into());
    }
    let name = model.as_deref().unwrap_or("");
    review(
        window,
        &profile,
        format!(
            "{}\n{}\n{name}",
            folder.display(),
            tr(
                "この場所でモデルの候補を調べます。依頼文は送りません。",
                "Check model options in this folder. No prompt will be sent."
            )
        ),
    )
    .await?;
    let _guard = crate::cli_maintenance::start("antigravity")?;
    scope(
        Some(profile),
        acp_transport::manage::antigravity_choices(folder, model),
    )
    .await
}

#[tauri::command]
pub(crate) async fn google_choices(
    window: WebviewWindow,
    id: String,
    workspace: String,
    model: Option<String>,
) -> Result<Vec<String>, String> {
    let profile = lookup(&store_file(&window)?, "antigravity", &id)?;
    inspect(&window, profile, PathBuf::from(workspace), model).await
}

#[cfg(test)]
mod tests;
